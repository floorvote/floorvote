import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'

// A cutover of Congress from LegiScan to GovInfo, for its first ingests
// (#1082, #836). The first pass after a cutover once queued a full GovInfo
// ingest for every moved bill, tracked or not, on the queue LegiScan shares:
// tens of thousands of ingests that every instance's LegiScan work waited
// behind. GovInfo has its own queue (GOVINFO_INGESTOR_QUEUE, the shared one
// when unbound). A moved bill an instance tracks, or one in a companion group
// with a tracked bill, gets its first ingest at once. GovInfo declares
// ingestAll (#836), so every other moved bill gets its first ingest in its
// turn, from the per-pass budget bills new to central share, and a stub while
// it waits for one. Recorded GovInfo files go in, with the network stubbed at
// fetch.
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
import { patchIngestAll } from '../helpers/ingestAll'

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
  // HB837 and SB296 name each other as the same measure, with LegiScan's
  // labels, as central holds them at a real cutover's first pass: nothing has
  // been ingested from GovInfo yet, so no row carries its "Identical bill".
  await db().insert(schema.billSasts).values([
    { id: 'ls-837-296', billId: HB837, typeId: 1, type: 'Same As', sastBillNumber: 'SB296', sastBillId: SB296 },
    { id: 'ls-296-837', billId: SB296, typeId: 1, type: 'Same As', sastBillNumber: 'HB837', sastBillId: HB837 },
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

/** Sets GovInfo's per-pass budget for the current test. */
const setPerPass = (perPass: number) => patchIngestAll(govinfo, { perPass })

describe('the first pass after a cutover to GovInfo', () => {
  it('moves all seven bills', async () => {
    const body = await cutover(makeRun())
    expect(body.bills.matched).toBe(7)
  })

  it('queues a first ingest for every moved bill within the budget, the untracked ones quiet and behind the tracked bills, and stubs none', async () => {
    const run = makeRun()
    await cutover(run)
    const order = queuedAnywhere(run)
    expect(order).toEqual(expect.arrayContaining([...TRACKED, ...GROUPED, ...UNTRACKED]))
    const lastMatched = Math.max(...[...TRACKED, ...GROUPED].map(id => order.indexOf(id)))
    for (const billId of UNTRACKED) {
      expect(order.indexOf(billId), `bill ${billId}`).toBeGreaterThan(lastMatched)
      expect(bodies(run.own).find(b => b.billId === billId)).toEqual({ billId, queuedBy: 'govinfo', firstFullIngest: true })
    }
    const stubs = stubbed(run)
    for (const billId of [...TRACKED, ...GROUPED, ...UNTRACKED]) expect(stubs, `bill ${billId}`).not.toContain(billId)
  })

  it('counts every moved bill as waiting for its first ingest, untracked ones too', async () => {
    const run = makeRun()
    await cutover(run)
    const us = (await loadStateRows(db(), run.env as any)).find(r => r.state === 'US')!
    expect(us.waitingFirstIngest).toBe(TRACKED.length + GROUPED.length + UNTRACKED.length)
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

/** The ingests a run queued, played through central's processor: the messages instances are then sent. */
async function drain(run: GovRun) {
  for (const body of [...bodies(run.own), ...bodies(run.ingestor as any)].filter(b => b.calendarRecheck === undefined)) {
    const m = { body, ack: vi.fn(), retry: vi.fn() }
    await processIngestorQueue({ messages: [m] } as any, run.env as any, db())
    expect(m.retry, `bill ${body.billId}`).not.toHaveBeenCalled()
  }
}
const sastRows = async (billId: number) =>
  (await env.DB.prepare('SELECT type, sast_bill_id FROM bill_sasts WHERE bill_id = ?').bind(billId).all<any>()).results

describe('a cutover\'s first pass reads a moved bill\'s relationships with the previous provider\'s vocabulary (#1083)', () => {
  // Central still holds LegiScan's "Same As" at the first pass, which GovInfo's
  // vocabulary reads as plain related. Read that way, no companion is tracked,
  // and an untracked identical companion was sent a stub carrying a status the
  // cutover moved: a bill_updated on the instance, and its identical links
  // re-synced as related and deleted.
  //
  // GovInfo declares ingestAll (#836), and with budget to spare every moved
  // bill gets a full ingest whether or not it is a companion, which would hide
  // what these tests check. They run with the budget spent (perPass 0), as a
  // Congress backfill leaves it for days: a companion must still be recognized
  // then, and an untracked bill that isn't one gets a stub while it waits.
  beforeEach(() => setPerPass(0))
  it('recognizes the untracked identical companion of a tracked bill, whose labels are LegiScan\'s', async () => {
    const run = makeRun()
    await cutover(run)
    expect(queuedAnywhere(run)).toContain(HB837)
  })

  it('sends the companion no stub, so nothing moves its status on the instance', async () => {
    const run = makeRun()
    await cutover(run)
    expect(stubbed(run)).not.toContain(HB837)
    expect(seam.sentToTenant(run).filter((m: any) => parseHandle(m.billId) === HB837 && m.stubOnly)).toEqual([])
  })

  it('gives the companion a quiet first ingest, which sends the instance no changes', async () => {
    const run = makeRun()
    await cutover(run)
    const message = bodies(run.own).find(b => b.billId === HB837)
    expect(message).toMatchObject({ billId: HB837, queuedBy: 'govinfo' })
    await drain(run)
    // GovInfo's documents replaced LegiScan's, whose "Same As" no longer stands.
    expect((await sastRows(HB837)).map(r => r.type)).not.toContain('Same As')
    const sent = seam.sentToTenant(run).filter((s: any) => parseHandle(s.billId) === HB837)
    expect(sent.filter((s: any) => !s.stubOnly).length).toBeGreaterThan(0)
    for (const s of sent) expect(s.changes, 'a change record the instance would write a feed event for').toBeUndefined()
  })

  it('keeps the companion\'s identical link on central until its ingest rewrites it', async () => {
    await cutover(makeRun())
    expect(await sastRows(HB837)).toEqual([{ type: 'Same As', sast_bill_id: SB296 }])
  })

  it('recognizes the companion when only the tracked bill names it', async () => {
    await env.DB.prepare('DELETE FROM bill_sasts WHERE bill_id = ?').bind(HB837).run()
    const run = makeRun()
    await cutover(run)
    expect(queuedAnywhere(run)).toContain(HB837)
    expect(stubbed(run)).not.toContain(HB837)
  })

  it('recognizes the companion when only the companion names the tracked bill', async () => {
    await env.DB.prepare('DELETE FROM bill_sasts WHERE bill_id = ?').bind(SB296).run()
    const run = makeRun()
    await cutover(run)
    expect(queuedAnywhere(run)).toContain(HB837)
    expect(stubbed(run)).not.toContain(HB837)
  })

  it('reads a label of each bill with the provider that wrote it: the tracked bill\'s is already GovInfo\'s', async () => {
    // SB296's first ingest has landed (carried_from cleared, rows rewritten), HB837's has not.
    await env.DB.prepare('DELETE FROM bill_sasts WHERE bill_id = ?').bind(SB296).run()
    await env.DB.prepare(`INSERT INTO bill_sasts (id, bill_id, type_id, type, sast_bill_number, sast_bill_id) VALUES ('gi-296-837', ?, 0, 'Identical bill', 'HB837', ?)`)
      .bind(SB296, HB837).run()
    const run = makeRun()
    await cutover(run)
    expect(queuedAnywhere(run)).toContain(HB837)
    expect(stubbed(run)).not.toContain(HB837)
  })

  it('still stubs a moved bill LegiScan only calls "Similar To" a tracked one, which is no companion', async () => {
    // LegiScan's "Similar To" is related, not identical, so HB131 is stubbed as any untracked moved bill is.
    await env.DB.prepare(`INSERT INTO bill_sasts (id, bill_id, type_id, type, sast_bill_number, sast_bill_id) VALUES ('ls-131-296', ?, 3, 'Similar To', 'SB296', ?)`)
      .bind(HB131, SB296).run()
    const run = makeRun()
    await cutover(run)
    expect(queuedAnywhere(run)).not.toContain(HB131)
    expect(stubbed(run)).toContain(HB131)
  })

  it('reads the companion\'s relationships with GovInfo\'s vocabulary once its first ingest has landed', async () => {
    const run = makeRun()
    await cutover(run)
    await drain(run)
    // Its ingest landed. (Central keeps carried_from while an ingest with no calendar waits for one, so
    // this stands in for the ingest of a measure that has meetings.)
    await env.DB.prepare('UPDATE bills SET carried_from = NULL WHERE bill_id = ?').bind(HB837).run()
    // A "Same As" label on a bill GovInfo has ingested is not an identical link: GovInfo's own labels decide.
    await env.DB.prepare('DELETE FROM bill_sasts WHERE bill_id = ?').bind(HB837).run()
    await env.DB.prepare(`INSERT INTO bill_sasts (id, bill_id, type_id, type, sast_bill_number, sast_bill_id) VALUES ('ls-late', ?, 1, 'Same As', 'SB296', ?)`)
      .bind(HB837, SB296).run()
    await env.DB.prepare(`UPDATE bills SET change_hash = 'older' WHERE bill_id = ?`).bind(HB837).run()
    const next = makeRun()
    await runSnapshotSync(govinfo, next.env as any, db(), { force: true })
    // GovInfo full-ingests every changed bill it has ingested (#836), so the bill is queued either way, but as
    // ingestAll's (naming GovInfo), not as a tracked bill's companion (`{ billId }` alone), and with no stub.
    expect(bodies(next.own).filter(b => b.billId === HB837)).toEqual([{ billId: HB837, queuedBy: 'govinfo', forChangeHash: expect.any(String) }])
    expect(stubbed(next)).not.toContain(HB837)
  })

  it('still queues a changed companion whose GovInfo-labelled link says identical, once it has been ingested', async () => {
    const run = makeRun()
    await cutover(run)
    await drain(run)
    await env.DB.prepare('UPDATE bills SET carried_from = NULL WHERE bill_id = ?').bind(HB837).run()
    await env.DB.prepare('DELETE FROM bill_sasts WHERE bill_id = ?').bind(HB837).run()
    await env.DB.prepare(`INSERT INTO bill_sasts (id, bill_id, type_id, type, sast_bill_number, sast_bill_id) VALUES ('gi-late', ?, 0, 'Identical bill', 'SB296', ?)`)
      .bind(HB837, SB296).run()
    await env.DB.prepare(`UPDATE bills SET change_hash = 'older' WHERE bill_id = ?`).bind(HB837).run()
    const next = makeRun()
    await runSnapshotSync(govinfo, next.env as any, db(), { force: true })
    // Queued as the tracked bill's companion, ahead of ingestAll's bills.
    expect(bodies(next.own).filter(b => b.billId === HB837)).toEqual([{ billId: HB837, forChangeHash: expect.any(String) }])
  })

  it('still recognizes a companion whose ingest has rewritten its labels but waits for a calendar before leaving carried_from', async () => {
    const run = makeRun()
    await cutover(run)
    await drain(run)
    expect(await carriedFrom(HB837)).toBe('legiscan')
    await env.DB.prepare('DELETE FROM bill_sasts WHERE bill_id = ?').bind(HB837).run()
    await env.DB.prepare(`INSERT INTO bill_sasts (id, bill_id, type_id, type, sast_bill_number, sast_bill_id) VALUES ('gi-wait', ?, 0, 'Identical bill', 'SB296', ?)`)
      .bind(HB837, SB296).run()
    await env.DB.prepare(`UPDATE bills SET change_hash = 'older' WHERE bill_id = ?`).bind(HB837).run()
    const next = makeRun()
    await runSnapshotSync(govinfo, next.env as any, db(), { force: true })
    expect(queuedAnywhere(next)).toContain(HB837)
  })

  it('regression: a normal GovInfo pass still sends an untracked bill\'s status move as a stub', async () => {
    const run = makeRun()
    await cutover(run)
    await drain(run)
    // HB2 is settled (its stub went at the cutover), not carried over any more, and GovInfo now lists it changed.
    await env.DB.prepare(`UPDATE bills SET carried_from = NULL, change_hash = 'older', status = 1 WHERE bill_id = ?`).bind(HB2).run()
    const next = makeRun()
    await runSnapshotSync(govinfo, next.env as any, db(), { force: true })
    expect(stubbed(next)).toContain(HB2)
    expect(queuedAnywhere(next)).not.toContain(HB2)
  })
})

const WITH_FIRST_INGEST = new Set([...TRACKED, ...GROUPED])
/** The bills a run queued only for their first ingest: everything but the tracked bills and the grouped companion, whose matches queue them. */
const backfill = (run: GovRun): number[] => queuedAnywhere(run).filter(id => !WITH_FIRST_INGEST.has(id))

describe('GovInfo\'s full ingest of Congress (#836)', () => {

  it('declares ingestAll at 2,000 a pass', () => {
    expect(govinfo.ingestAll).toEqual({ perPass: 2000 })
  })

  it('keeps the default full-pass hours: an hourly read costs too much for it', () => {
    expect(govinfo.fullHoursEt).toBeUndefined()
  })

  it('queues every changed bill it has already fully ingested, untracked too, on GovInfo\'s queue', async () => {
    await cutover(makeRun())
    // The bills new to central at the cutover, which nothing tracks, as if their first ingests had landed and GovInfo then changed them.
    await env.DB.prepare(`UPDATE bills SET texts_fetched_at = datetime('now'), detail_hash = 'gi-v1', change_hash = 'older',
      first_ingest_queued_at = NULL WHERE state = 'US' AND carried_from IS NULL`).run()
    const fresh = (await env.DB.prepare(`SELECT bill_id FROM bills WHERE state = 'US' AND change_hash = 'older'`).all<any>()).results.map(r => r.bill_id as number)
    expect(fresh.length).toBeGreaterThan(0)
    const next = makeRun()
    await runSnapshotSync(govinfo, next.env as any, db(), { force: true })
    expect(ingestIds(next.own)).toEqual(expect.arrayContaining(fresh))
    expect(stubbed(next).filter(id => fresh.includes(id))).toEqual([])
    expect(ingestIds(next.ingestor as any)).toEqual([])
  })

  it('queues at most perPass first ingests a pass, moved bills and bills new to central alike', async () => {
    setPerPass(2)
    const run = makeRun()
    await cutover(run)
    expect(backfill(run)).toHaveLength(2)
  })

  it('stubs the untracked moved bills a pass doesn\'t queue', async () => {
    setPerPass(0)
    const run = makeRun()
    await cutover(run)
    expect(queuedAnywhere(run).filter(id => UNTRACKED.includes(id))).toEqual([])
    expect(stubbed(run)).toEqual(expect.arrayContaining(UNTRACKED))
  })

  it('leaves a moved bill whose first ingest waits in the queue alone on the next pass', async () => {
    setPerPass(2000)
    const run = makeRun()
    await cutover(run)
    expect(backfill(run)).toEqual(expect.arrayContaining(UNTRACKED))
    const next = makeRun()
    await runSnapshotSync(govinfo, next.env as any, db(), { force: true })
    expect(queuedAnywhere(next).filter(id => UNTRACKED.includes(id))).toEqual([])
    expect(stubbed(next).filter(id => UNTRACKED.includes(id))).toEqual([])
  })

  it('drains every untracked moved bill over later passes, at most perPass a pass, and tells the instance of no change', async () => {
    // HB131 holds LegiScan's full ingest: its detail is another provider's, so it still needs GovInfo's first ingest.
    await env.DB.prepare(`UPDATE bills SET texts_fetched_at = datetime('now'), detail_hash = 'ls-v1' WHERE bill_id = ?`).bind(HB131).run()
    setPerPass(3)
    const perPass: number[] = []
    const sent: any[] = []
    for (let i = 0; i < 30; i++) {
      const run = makeRun()
      if (i === 0) await cutover(run)
      else await runSnapshotSync(govinfo, run.env as any, db(), { force: true })
      perPass.push(backfill(run).length)
      await drain(run)
      sent.push(...seam.sentToTenant(run).filter((m: any) => UNTRACKED.includes(parseHandle(m.billId)!) && !m.stubOnly))
      const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM bills WHERE state = 'US' AND carried_from IS NOT NULL`).first<any>()
      if (left.n === 0) break
    }
    expect(Math.max(...perPass)).toBeLessThanOrEqual(3)
    for (const billId of UNTRACKED) expect(await carriedFrom(billId), `bill ${billId}`).toBeNull()
    expect(sent.length).toBeGreaterThan(0)
    for (const m of sent) {
      expect(m.changes, 'a change record the instance would write a feed event for').toBeUndefined()
      expect(m.calendar?.changes ?? []).toEqual([])
    }
    const logged = await env.DB.prepare(`SELECT COUNT(*) AS n FROM bill_change_log WHERE bill_id IN (${UNTRACKED.join(',')})`).first<any>()
    expect(logged.n).toBe(0)
  })

  it('counts no try for a first ingest that waits for a calendar, so one failure and two waits still end in the ingest that clears carried_from', async () => {
    // With no Congress.gov key here, no GovInfo measure has a calendar, so a moved bill's first ingest waits
    // for one (keeping carried_from) up to MAX_CARRY_WAITS times. HB2's first run fails outright.
    const served = fetchMock.getMockImplementation()!
    let failing = true
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      if (failing && url.endsWith('/BILLSTATUS-119hr2.xml')) return new Response('unavailable', { status: 503 })
      return served(input)
    })
    const runs: string[] = []
    for (let i = 0; i < 8 && (i === 0 || await carriedFrom(HB2) !== null); i++) {
      const run = makeRun()
      if (i === 0) await cutover(run)
      else await runSnapshotSync(govinfo, run.env as any, db(), { force: true })
      const message = bodies(run.own).find(b => b.billId === HB2)
      if (!message) continue
      const m = { body: message, ack: vi.fn(), retry: vi.fn() }
      await processIngestorQueue({ messages: [m] } as any, run.env as any, db())
      runs.push(m.retry.mock.calls.length > 0 ? 'failed' : 'ran')
      failing = false
    }
    expect(runs).toEqual(['failed', 'ran', 'ran', 'ran'])
    expect(await carriedFrom(HB2)).toBeNull()
    const row = await env.DB.prepare('SELECT first_ingest_tries FROM bills WHERE bill_id = ?').bind(HB2).first<any>()
    // The failed run and the run that landed; the two waits handed theirs back.
    expect(row.first_ingest_tries).toBe(2)
  })

  it('gives a moved bill LegiScan had fully ingested a first ingest the ingestor runs', async () => {
    await env.DB.prepare(`UPDATE bills SET texts_fetched_at = datetime('now'), detail_hash = 'ls-v1' WHERE bill_id = ?`).bind(HB131).run()
    const run = makeRun()
    await cutover(run)
    const message = bodies(run.own).find(b => b.billId === HB131)
    expect(message).toMatchObject({ billId: HB131, queuedBy: 'govinfo', firstFullIngest: true })
    const m = { body: message, ack: vi.fn(), retry: vi.fn() }
    await processIngestorQueue({ messages: [m] } as any, run.env as any, db())
    const row = await env.DB.prepare('SELECT detail_hash, change_hash FROM bills WHERE bill_id = ?').bind(HB131).first<any>()
    expect(row.detail_hash).toBe(row.change_hash)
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
    expect(ingestIds(run.ingestor as any)).toEqual(expect.arrayContaining([...TRACKED, ...GROUPED, ...UNTRACKED]))
    expect(run.own.sendBatch).not.toHaveBeenCalled()
  })
})
