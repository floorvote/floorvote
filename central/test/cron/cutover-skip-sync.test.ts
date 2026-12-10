import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'

// A cutover confirmed with ?sync=false (#1085): a central that should keep exactly the bills it
// holds (a demo with a seeded set, or one with no scheduled sync) moves its bills and legislators,
// then queues a first ingest for each moved bill only. No snapshot pass runs, so no bill central
// didn't already hold is created, and none is sent to an instance. The snapshot here lists 25
// bills; central holds three of them.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { govinfo } from '../../src/providers/govinfo'
import { clearRollCallCaches } from '../../src/providers/govinfo/client'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { processIngestorQueue } from '../../src/queue/processor'
import { mainSeam, resetCentral, type Run } from '../helpers/mainSeam'
import { buildZip, fileType, fixtureFiles, listingResponse, serveZip } from '../helpers/govinfoZip'
import { rollCallBillFiles, rollCallNetwork } from '../helpers/govinfoRollCalls'

const ZIP_URL = /^https:\/\/www\.govinfo\.gov\/bulkdata\/BILLSTATUS\/(\d+)\/([a-z]+)\/BILLSTATUS-\d+-([a-z]+)\.zip$/
const FILE_URL = /^https:\/\/www\.govinfo\.gov\/bulkdata\/BILLSTATUS\/(\d+)\/([a-z]+)\/(BILLSTATUS-\d+[a-z]+\d+\.xml)$/
const PDF_URL = /^https:\/\/www\.govinfo\.gov\/content\/pkg\/([A-Za-z0-9-]+)\/pdf\/\1\.pdf$/

const seam = mainSeam(govinfo, { tenantId: 'usteam' })
const db = () => drizzle(env.DB, { schema })

const LS_SESSION = 2140
const US = 52
const TRACKED = 3100043     // an instance tracks it
const UNTRACKED_A = 3100002
const UNTRACKED_B = 3100361
const HELD = [TRACKED, UNTRACKED_A, UNTRACKED_B]

let snapshotSize = 0

beforeEach(async () => {
  await resetCentral()
  clearRollCallCaches()
  const files = new Map([...fixtureFiles, ...rollCallBillFiles])
  snapshotSize = [...files.keys()].filter(name => name.startsWith('BILLSTATUS-119')).length
  const served = rollCallNetwork()
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    const zip = ZIP_URL.exec(url)
    if (zip && zip[2] === zip[3]) {
      return serveZip(buildZip([...files].filter(([name]) => fileType(name) === zip[2]).map(([name, data]) => ({ name, data }))),
        { headers: { 'last-modified': 'Sat, 17 Oct 2026 00:19:30 GMT' } }).response
    }
    const listing = listingResponse(url, files, () => '2026-07-18T23:27:00Z')
    if (listing) return listing
    const f = FILE_URL.exec(url)
    if (f) {
      const data = files.get(f[3])
      return data === undefined ? new Response('not found', { status: 404 }) : new Response(data, { headers: { 'content-type': 'application/xml' } })
    }
    if (PDF_URL.test(url)) return new Response('%PDF-1.7\n%%EOF\n', { headers: { 'content-type': 'application/pdf' } })
    const answer = served.get(url)
    if (answer) return answer()
    return new Response('not found', { status: 404 })
  })
  await seam.addTenant('US', ['choice for veterans'])
  await db().insert(schema.sessions).values({
    sessionId: LS_SESSION, state: 'US', stateId: US, yearStart: 2025, yearEnd: 2026, special: 0,
    sessionTitle: '119th Congress', sessionName: '119th Congress', sessionTag: '119', slug: '119th-congress',
  })
  const bill = (billId: number, billNumber: string, title: string) =>
    ({ billId, billNumber, title, sessionId: LS_SESSION, state: 'US', stateId: US, changeHash: 'ls-v1', status: 1 })
  await db().insert(schema.bills).values([
    bill(TRACKED, 'HB43', 'Alaska Native Settlement Trust Eligibility Act'),
    bill(UNTRACKED_A, 'HB2', 'Secure the Border Act of 2025'),
    bill(UNTRACKED_B, 'HB361', 'A Bill Nobody Tracks'),
  ])
  await db().insert(schema.billTenants).values({ billId: TRACKED, tenantId: 'usteam', matchType: 'keyword' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const cutover = (query: string, run?: Run) => seam.central('POST', `/admin/state-providers/US/cutover${query}`, run, { provider: 'govinfo' })
const count = async (sql: string, ...binds: unknown[]) =>
  (await env.DB.prepare(sql).bind(...binds).first<{ n: number }>())!.n
/** Hand queued messages to the ingestor, as the consumer would. */
async function consume(bodies: unknown[], run: Run) {
  const messages = bodies.map(body => ({ body, ack: vi.fn(), retry: vi.fn() }))
  await processIngestorQueue({ messages } as any, run.env as any, db())
  return messages
}
const billCount = () => count("SELECT COUNT(*) AS n FROM bills WHERE state = 'US'")

describe('a cutover confirmed without its first sync', () => {
  it('keeps exactly the bills central holds, and queues one first ingest for each', async () => {
    const run = seam.makeRun()
    const res = await cutover('?confirm=true&sync=false', run)
    const body = await res.json() as any
    expect(res.status, JSON.stringify(body)).toBe(200)

    expect(snapshotSize).toBeGreaterThan(HELD.length * 5)
    expect(await billCount()).toBe(HELD.length)
    expect(await count("SELECT COUNT(*) AS n FROM bills WHERE state = 'US' AND provider = 'govinfo'")).toBe(HELD.length)
    expect(seam.queuedIds(run).sort()).toEqual([...HELD].sort())
    expect(seam.queued(run)).toHaveLength(HELD.length)
  })

  it('sends instances no stub for a bill central did not already hold', async () => {
    const run = seam.makeRun()
    expect((await cutover('?confirm=true&sync=false', run)).status).toBe(200)
    expect(seam.sentToTenant(run)).toEqual([])
    for (const m of await consume(seam.queued(run), run)) expect(m.retry, JSON.stringify(m.body)).not.toHaveBeenCalled()
    expect(new Set(seam.sentToTenant(run).map((m: any) => m.billId))).toEqual(new Set([toLegacyHandle(TRACKED)]))
  })

  it('queues the same quiet first ingests a normal confirm does for the moved bills', async () => {
    const run = seam.makeRun()
    expect((await cutover('?confirm=true&sync=false', run)).status).toBe(200)
    const byBill = new Map(seam.queued(run).map(m => [m.billId, m]))
    expect(byBill.get(TRACKED)).toMatchObject({ queuedBy: 'govinfo' })
    expect(byBill.get(UNTRACKED_A)).toMatchObject({ firstIngestFor: 'govinfo' })
    expect(byBill.get(UNTRACKED_B)).toMatchObject({ firstIngestFor: 'govinfo' })
  })

  it('lets each queued ingest run on its stored record, taking the GovInfo detail and sending the tracked bill no changes', async () => {
    const run = seam.makeRun()
    expect((await cutover('?confirm=true&sync=false', run)).status).toBe(200)
    for (const m of await consume(seam.queued(run), run)) expect(m.retry, JSON.stringify(m.body)).not.toHaveBeenCalled()
    // Each bill took GovInfo's detail, so it has had its first ingest. (carried_from stays until a bill's calendar arrives.)
    expect(await count("SELECT COUNT(*) AS n FROM bills WHERE state = 'US' AND provider = 'govinfo' AND detail_hash IS NOT NULL")).toBe(HELD.length)
    expect(await billCount()).toBe(HELD.length)
    const sent = seam.sentToTenant(run).find((m: any) => m.billId === toLegacyHandle(TRACKED) && !m.stubOnly)
    expect(sent, 'the instance that holds the tracked bill hears of it').toBeDefined()
    expect(sent.changes).toBeUndefined()
    // The moved bill's old documents are replaced by the new provider's, as in a normal cutover.
    expect(await count('SELECT COUNT(*) AS n FROM bill_texts WHERE bill_id = ?', TRACKED)).toBeGreaterThan(0)
  })

  it('writes a stored record for each moved bill and nothing else, so the ingest finds its record', async () => {
    expect((await cutover('?confirm=true&sync=false')).status).toBe(200)
    const rows = (await env.DB.prepare('SELECT bill_id FROM provider_records ORDER BY bill_id').all<{ bill_id: number }>()).results
    expect(rows.map(r => r.bill_id)).toEqual([...HELD].sort())
  })

  it('reports the option and the ingests it queued', async () => {
    const res = await cutover('?confirm=true&sync=false')
    const body = await res.json() as any
    expect(res.status).toBe(200)
    expect(body.sync).toEqual({ skipped: true, ingestsQueued: 3, tracked: 1, untracked: 2, sessionsSyncOff: 1 })
    expect(body.bills.matched).toBe(3)
  })

  it('still moves the bills\' session, slug, and legislators as a normal confirm does', async () => {
    expect((await cutover('?confirm=true&sync=false')).status).toBe(200)
    const row = await env.DB.prepare(
      `SELECT b.provider, b.carried_from, s.provider AS session_provider, s.slug FROM bills b JOIN sessions s ON s.session_id = b.session_id WHERE b.bill_id = ?`)
      .bind(TRACKED).first<any>()
    expect(row).toEqual({ provider: 'govinfo', carried_from: 'legiscan', session_provider: 'govinfo', slug: '119th-congress' })
    expect(await count("SELECT COUNT(*) AS n FROM state_providers WHERE state = 'US' AND provider = 'govinfo'")).toBe(1)
  })

  it('answers 200 with the error, the cutover kept, when the ingests could not be queued', async () => {
    const run = seam.makeRun()
    run.queue.sendBatch.mockRejectedValue(new Error('queue down'))
    const res = await cutover('?confirm=true&sync=false', run)
    const body = await res.json() as any
    expect(res.status, JSON.stringify(body)).toBe(200)
    expect(body.sync).toMatchObject({ skipped: true, error: 'queue down' })
    expect(await count("SELECT COUNT(*) AS n FROM bills WHERE provider = 'govinfo'")).toBe(HELD.length)
    expect(await billCount()).toBe(HELD.length)
  })

  it('can be undone like any cutover, back to the bills central held', async () => {
    expect((await cutover('?confirm=true&sync=false')).status).toBe(200)
    const res = await seam.central('POST', '/admin/state-providers/US/undo-cutover?confirm=true')
    expect(res.status, await res.clone().text()).toBe(200)
    expect(await count("SELECT COUNT(*) AS n FROM bills WHERE provider = 'legiscan'")).toBe(HELD.length)
  })

  it('changes nothing in a dry run, whatever the option says', async () => {
    const before = await env.DB.prepare('SELECT * FROM bills ORDER BY bill_id').all()
    const res = await cutover('?sync=false')
    const body = await res.json() as any
    expect(res.status).toBe(200)
    expect(body.dryRun).toBe(true)
    expect((await env.DB.prepare('SELECT * FROM bills ORDER BY bill_id').all()).results).toEqual(before.results)
    expect(await count('SELECT COUNT(*) AS n FROM provider_records')).toBe(0)
  })
})

describe('after a cutover confirmed without its first sync', () => {
  it('leaves the new provider\'s session with its sync off', async () => {
    expect((await cutover('?confirm=true&sync=false')).status).toBe(200)
    expect(await count("SELECT COUNT(*) AS n FROM sessions WHERE provider = 'govinfo' AND sync_enabled = 1")).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM sessions WHERE provider = 'govinfo' AND sync_enabled = 0")).toBe(1)
  })

  it('syncs nothing new at a scheduled full pass', async () => {
    const confirm = seam.makeRun()
    expect((await cutover('?confirm=true&sync=false', confirm)).status).toBe(200)
    const scheduled = seam.makeRun()
    await seam.sync(scheduled) // the hourly sync, at 5 ET, a full-pass hour
    expect(await billCount()).toBe(HELD.length)
    expect(seam.queued(scheduled)).toEqual([])
    expect(seam.sentToTenant(scheduled)).toEqual([])
  })

  it('brings in the whole state once an operator switches the session\'s sync back on', async () => {
    expect((await cutover('?confirm=true&sync=false')).status).toBe(200)
    await env.DB.prepare("UPDATE sessions SET sync_enabled = 1 WHERE provider = 'govinfo'").run()
    await seam.sync()
    expect(await billCount()).toBe(snapshotSize)
  })
})

describe('the sync a cutover switched off', () => {
  const undo = () => seam.central('POST', '/admin/state-providers/US/undo-cutover?confirm=true')
  const syncing = (flag: 0 | 1) => count('SELECT COUNT(*) AS n FROM sessions WHERE provider = ? AND sync_enabled = ?', 'govinfo', flag)

  it('goes back on with the undo', async () => {
    expect((await cutover('?confirm=true&sync=false')).status).toBe(200)
    expect(await syncing(0)).toBe(1)
    expect((await undo()).status).toBe(200)
    expect(await syncing(0)).toBe(0)
  })

  it('leaves the session syncing after sync=false, an undo, and a plain confirm', async () => {
    expect((await cutover('?confirm=true&sync=false')).status).toBe(200)
    expect((await undo()).status).toBe(200)
    expect((await cutover('?confirm=true')).status).toBe(200)
    expect(await syncing(0)).toBe(0)
    expect(await syncing(1)).toBe(1)
  })

  it('never switches on a session an operator switched off by hand', async () => {
    expect((await cutover('?confirm=true')).status).toBe(200)
    await env.DB.prepare("UPDATE sessions SET sync_enabled = 0 WHERE provider = 'govinfo'").run()
    expect((await undo()).status).toBe(200)
    expect((await cutover('?confirm=true')).status).toBe(200)
    expect(await syncing(0)).toBe(1)
    // Nor does an undo of a plain confirm.
    expect((await undo()).status).toBe(200)
    expect(await syncing(0)).toBe(1)
  })

  it('counts only the sessions this confirm switched off', async () => {
    expect((await cutover('?confirm=true')).status).toBe(200)
    await env.DB.prepare("UPDATE sessions SET sync_enabled = 0 WHERE provider = 'govinfo'").run()
    expect((await undo()).status).toBe(200)
    const body = await (await cutover('?confirm=true&sync=false')).json() as any
    expect(body.sync.sessionsSyncOff).toBe(0)
    // Undoing that confirm leaves the operator's switch as it was.
    expect((await undo()).status).toBe(200)
    expect(await syncing(0)).toBe(1)
  })
})

describe('a cutover confirmed as before', () => {
  it('runs its first sync, which brings every bill the snapshot lists', async () => {
    const run = seam.makeRun()
    const res = await cutover('?confirm=true', run)
    const body = await res.json() as any
    expect(res.status, JSON.stringify(body)).toBe(200)
    expect(body.sync.passes).toBeDefined()
    expect(body.sync.skipped).toBeUndefined()
    expect(await billCount()).toBe(snapshotSize)
    // The default first sync queues the tracked moved bill for its first ingest, and, since GovInfo declares
    // ingestAll (#836), the untracked ones for theirs from its per-pass budget, which holds every bill here.
    const byBill = new Map(seam.queued(run).map(m => [m.billId, m]))
    expect(byBill.get(TRACKED)).toMatchObject({ queuedBy: 'govinfo' })
    expect(byBill.get(UNTRACKED_A)).toEqual({ billId: UNTRACKED_A, queuedBy: 'govinfo', firstFullIngest: true })
    expect(byBill.get(UNTRACKED_B)).toEqual({ billId: UNTRACKED_B, queuedBy: 'govinfo', firstFullIngest: true })
  })

  it('leaves the new provider\'s sessions with their sync on', async () => {
    expect((await cutover('?confirm=true')).status).toBe(200)
    expect(await count("SELECT COUNT(*) AS n FROM sessions WHERE provider = 'govinfo' AND sync_enabled = 0")).toBe(0)
  })

  it('takes any value but "false" for the default', async () => {
    const res = await cutover('?confirm=true&sync=true')
    const body = await res.json() as any
    expect(res.status).toBe(200)
    expect(body.sync.passes).toBeDefined()
    expect(await billCount()).toBe(snapshotSize)
  })
})
