import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'

// A cutover of Congress from LegiScan to GovInfo, for its first ingests
// (#1082). The first pass after a cutover used to queue a full GovInfo ingest
// for every moved bill, tracked or not, on the queue LegiScan shares, since
// GovInfo declared none of its own: tens of thousands of ingests that every
// instance's LegiScan work waited behind. Now GovInfo has its own queue
// (GOVINFO_INGESTOR_QUEUE, the shared one when unbound), and only a moved bill
// an instance tracks, or one in a companion group with a tracked bill, gets a
// first ingest. Every other moved bill gets a stub, and isn't queued again.
// Recorded GovInfo files go in, with the network stubbed at fetch.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { govinfo } from '../../src/providers/govinfo'
import { clearRollCallCaches } from '../../src/providers/govinfo/client'
import { runSnapshotSync } from '../../src/cron/sync-snapshots'
import { processIngestorQueue } from '../../src/queue/processor'
import { parseHandle, toHandle } from '../../src/lib/billHandle'
import { loadStateRows } from '../../src/lib/stateRows'
import { mainSeam, resetCentral } from '../helpers/mainSeam'
import { buildZip, fileType, fixtureFiles, listingResponse, serveZip } from '../helpers/govinfoZip'
import { rollCallBillFiles, rollCallNetwork } from '../helpers/govinfoRollCalls'

const ZIP_URL = /^https:\/\/www\.govinfo\.gov\/bulkdata\/BILLSTATUS\/(\d+)\/([a-z]+)\/BILLSTATUS-\d+-([a-z]+)\.zip$/
const FILE_URL = /^https:\/\/www\.govinfo\.gov\/bulkdata\/BILLSTATUS\/(\d+)\/([a-z]+)\/(BILLSTATUS-\d+[a-z]+\d+\.xml)$/
const PDF_URL = /^https:\/\/www\.govinfo\.gov\/content\/pkg\/([A-Za-z0-9-]+)\/pdf\/\1\.pdf$/

const TENANT = 'usteam'
const seam = mainSeam(govinfo, { tenantId: TENANT })
const db = () => drizzle(env.DB, { schema })

// LegiScan's 119th Congress, as an instance left it: seven bills, of which
// two are tracked and one is the identical companion of a tracked bill.
const LS_SESSION = 2140
const US = 52
const HB766 = 3100766       // tracked by keyword ("sewer"), which GovInfo's title still matches
const SB296 = 3200296       // tracked by hand
const HB837 = 3100837       // untracked, the identical companion of SB296, so in its group
const HB2 = 3100002         // untracked
const HB131 = 3100131       // untracked
const HB361 = 3100361       // untracked
const SB2503 = 3202503      // untracked
const TRACKED = [HB766, SB296]
const GROUPED = [HB837]
const UNTRACKED = [HB2, HB131, HB361, SB2503]

/** A queue a test binds, standing in for GovInfo's own. */
const mockQueue = () => ({ sendBatch: vi.fn().mockResolvedValue(undefined), send: vi.fn().mockResolvedValue(undefined) })
const bodies = (q: ReturnType<typeof mockQueue>): any[] => q.sendBatch.mock.calls.flatMap(c => c[0].map((m: any) => m.body))
const ingestIds = (q: ReturnType<typeof mockQueue>): number[] =>
  bodies(q).filter(b => b.calendarRecheck === undefined).map(b => b.billId as number)

beforeEach(async () => {
  await resetCentral()
  clearRollCallCaches()
  const files = new Map([...fixtureFiles, ...rollCallBillFiles])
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
  await seam.addTenant('US', ['sewer'])

  await db().insert(schema.sessions).values({
    sessionId: LS_SESSION, state: 'US', stateId: US, yearStart: 2025, yearEnd: 2026, special: 0,
    sessionTitle: '119th Congress', sessionName: '119th Congress', sessionTag: '119', slug: '119th-congress',
  })
  const bill = (billId: number, billNumber: string, title: string) =>
    ({ billId, billNumber, title, sessionId: LS_SESSION, state: 'US', stateId: US, changeHash: 'ls-v1', status: 1 })
  for (const row of [
    bill(HB766, 'HB766', 'SEWER Act'),
    bill(SB296, 'SB296', 'Finish the Arkansas Valley Conduit Act'),
    bill(HB837, 'HB837', 'To require the Secretary of Agriculture to convey a ranger district site'),
    bill(HB2, 'HB2', 'Reserved for the Speaker'),
    bill(HB131, 'HB131', 'Agriculture Appropriations Act'),
    bill(HB361, 'HB361', 'An act about an island'),
    bill(SB2503, 'SB2503', 'ROTOR Act'),
  ]) await db().insert(schema.bills).values(row)
  await db().insert(schema.billTenants).values([
    { billId: HB766, tenantId: TENANT, matchType: 'keyword' },
    { billId: SB296, tenantId: TENANT, matchType: 'manual' },
    ...[...GROUPED, ...UNTRACKED].map(billId => ({ billId, tenantId: TENANT, matchType: null })),
  ])
  // HB837 and SB296 name each other as the same measure. Which provider's
  // label a cutover's first pass reads them with is #1083's; the pair carries
  // LegiScan's label one way and GovInfo's the other, so either reading finds it.
  await db().insert(schema.billSasts).values([
    { id: 'ls-837-296', billId: HB837, typeId: 1, type: 'Same As', sastBillNumber: 'SB296', sastBillId: SB296 },
    { id: 'ls-296-837', billId: SB296, typeId: 1, type: 'Identical bill', sastBillNumber: 'HB837', sastBillId: HB837 },
  ])
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A run of central with GovInfo's own queue bound, or (`bound: false`) only the shared one. */
function makeRun({ bound = true } = {}) {
  const run = seam.makeRun()
  const own = mockQueue()
  if (bound) run.env.GOVINFO_INGESTOR_QUEUE = own
  else delete run.env.GOVINFO_INGESTOR_QUEUE
  return { ...run, own }
}
type GovRun = ReturnType<typeof makeRun>

async function cutover(run: GovRun) {
  const res = await seam.central('POST', '/admin/state-providers/US/cutover?confirm=true', run, { provider: 'govinfo' })
  const body = await res.json() as any
  expect(res.status, JSON.stringify(body)).toBe(200)
  expect(body.sync?.error, JSON.stringify(body.sync)).toBeUndefined()
  return body
}

/** The bills the instance got a stub for, by central id, whichever handle form it reads. */
const stubbed = (run: GovRun): number[] => seam.sentToTenant(run).filter((m: any) => m.stubOnly).map((m: any) => parseHandle(m.billId)!)
/** The bills a run queued for an ingest, on GovInfo's queue or the shared one. */
const queuedAnywhere = (run: GovRun): number[] => [...ingestIds(run.own), ...ingestIds(run.ingestor as any)]
const carriedFrom = async (billId: number) =>
  (await env.DB.prepare('SELECT carried_from FROM bills WHERE bill_id = ?').bind(billId).first<any>())?.carried_from ?? null

describe('the first pass after a cutover to GovInfo', () => {
  it('moves all seven bills', async () => {
    const body = await cutover(makeRun())
    expect(body.bills.matched).toBe(7)
  })

  it('queues a first ingest only for the tracked bills and the companion grouped with one, and stubs the rest', async () => {
    const run = makeRun()
    await cutover(run)
    expect(queuedAnywhere(run).sort()).toEqual([...TRACKED, ...GROUPED].sort())
    const stubs = stubbed(run)
    for (const billId of UNTRACKED) expect(stubs, `bill ${billId}`).toContain(billId)
    for (const billId of TRACKED) expect(stubs, `bill ${billId}`).not.toContain(billId)
  })

  it('leaves an untracked moved bill waiting for nothing once its stub is sent', async () => {
    const run = makeRun()
    await cutover(run)
    const us = (await loadStateRows(db(), run.env as any)).find(r => r.state === 'US')!
    // Only the tracked bills still wait for a first ingest; the untracked ones are settled.
    expect(us.waitingFirstIngest).toBe(TRACKED.length)
  })

  it('queues none of the untracked moved bills on a second pass, and sends them no second stub', async () => {
    await cutover(makeRun())
    const next = makeRun()
    await runSnapshotSync(govinfo, next.env as any, db(), { force: true })
    const again = queuedAnywhere(next)
    // The tracked ones are queued again until their first ingest has run.
    expect(again).toEqual(expect.arrayContaining(TRACKED))
    for (const billId of UNTRACKED) expect(again, `bill ${billId}`).not.toContain(billId)
    for (const billId of UNTRACKED) expect(stubbed(next), `bill ${billId}`).not.toContain(billId)
  })

  it('gives an untracked moved bill its quiet first ingest once an instance starts to track it', async () => {
    await cutover(makeRun())
    await runSnapshotSync(govinfo, makeRun().env as any, db(), { force: true })
    expect(await carriedFrom(HB361)).toBe('legiscan')

    // The instance adds a keyword HB361's GovInfo title matches.
    await db().insert(schema.keywordRegistry).values({ tenantId: TENANT, keyword: 'greenland' })
    const later = makeRun()
    await runSnapshotSync(govinfo, later.env as any, db(), { force: true })
    const message = bodies(later.own).find(b => b.billId === HB361)
    expect(message).toMatchObject({ billId: HB361, queuedBy: 'govinfo' })

    const m = { body: message, ack: vi.fn(), retry: vi.fn() }
    await processIngestorQueue({ messages: [m] } as any, later.env as any, db())
    expect(m.retry).not.toHaveBeenCalled()
    // GovInfo's documents replace LegiScan's (with no meetings key, carried_from
    // stays only while the ingest waits for a calendar, lib/cutover.ts).
    expect((await seam.getJson(`/bills/${toHandle(HB361)}`)).texts.length).toBeGreaterThan(0)
    // Quiet: the instance hears of the match, but of no change.
    const sent = seam.sentToTenant(later).filter((s: any) => parseHandle(s.billId) === HB361 && !s.stubOnly)
    expect(sent).toContainEqual(expect.objectContaining({ matchType: 'keyword' }))
    for (const s of sent) expect(s.changes).toBeUndefined()
  })
})

describe('GovInfo\'s ingest queue', () => {
  it('takes GovInfo\'s ingests when GOVINFO_INGESTOR_QUEUE is bound, and the shared queue gets none', async () => {
    const run = makeRun()
    await cutover(run)
    expect(ingestIds(run.own).length).toBeGreaterThan(0)
    expect(run.ingestor.sendBatch).not.toHaveBeenCalled()
  })

  it('falls back to INGESTOR_QUEUE when GOVINFO_INGESTOR_QUEUE is unbound', async () => {
    const run = makeRun({ bound: false })
    await cutover(run)
    expect(ingestIds(run.ingestor as any).sort()).toEqual([...TRACKED, ...GROUPED].sort())
  })
})
