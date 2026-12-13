// The weekly subject refresh from LegiScan's bulk datasets (#1201). LegiScan
// adds subjects to a bill after publishing it, pre-filed bills especially,
// without moving the bill's change_hash, so the sync never fetches the bill
// again. The weekly dataset holds every bill's full record, so its subjects
// are compared with central's and the ones that differ are rewritten.
//
// A dataset ZIP built here with the network stubbed, run through the daily
// check and the queued load into a migrated central D1, then read back through
// central's bill API, the call log the budget counts, and the queues.
import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import { sql } from 'drizzle-orm'
import { zipSync, strToU8 } from 'fflate'
import * as schema from '../../src/db/schema'
import { clearDb } from '../helpers/migrations'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { app } from '../../src/index'
import { checkVoteDatasets, loadVoteDataset } from '../../src/cron/vote-datasets'
import { processIngestorQueue } from '../../src/queue/processor'
import type { IngestorMessage, VoteDatasetMessage } from '../../src/types'

const db = drizzle(env.DB, { schema })
const DIR = 'ZZ/2027-2027_Regular_Session'
const INGESTED = '2026-12-01 09:00:00'
const DATASET_DATE = '2026-12-10'

type Subject = { subject_id: number; subject_name: string }
const SCHOOLS = { subject_id: 100, subject_name: 'Schools' }
const TAXES = { subject_id: 200, subject_name: 'Taxes' }
const WATER = { subject_id: 300, subject_name: 'Water' }
const ROADS = { subject_id: 400, subject_name: 'Roads' }

type DatasetBill = { bill_id: number; change_hash: string; subjects: Subject[] }
const billFile = (b: DatasetBill) => ({ bill: { bill_number: `HB${b.bill_id}`, title: `Bill ${b.bill_id}`, ...b } })

/** A dataset ZIP laid out like LegiScan's: STATE/SESSION/{bill,vote,people}/*.json. */
function datasetZip(billsIn: DatasetBill[], extra: Record<string, Uint8Array> = {}): Uint8Array {
  const entries: Record<string, Uint8Array> = { ...extra }
  for (const b of billsIn) entries[`${DIR}/bill/HB${b.bill_id}.json`] = strToU8(JSON.stringify(billFile(b)))
  return zipSync(entries, { level: 1 })
}

function chunked(bytes: Uint8Array, size = 4096): ReadableStream<Uint8Array> {
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close()
      controller.enqueue(bytes.slice(offset, offset + size))
      offset += size
    },
  })
}

let datasetList: unknown[]
let zip: Uint8Array
function stubLegiscan() {
  fetchMock.mockImplementation(async (url: string) => {
    const op = new URL(url).searchParams.get('op')
    if (op === 'getDatasetList') return new Response(JSON.stringify({ status: 'OK', datasetlist: datasetList }))
    if (op === 'getDatasetRaw') return new Response(chunked(zip), { headers: { 'content-type': 'application/zip' } })
    throw new Error(`unexpected LegiScan op ${op}`)
  })
}

/** Everything sent to the ingestor queue, by send or sendBatch, in order. */
let queued: { body: IngestorMessage; opts?: unknown }[] = []
const tenantSend = vi.fn()
const mockEnv = () => ({
  ...(env as any),
  INGESTOR_QUEUE: {
    send: vi.fn(async (body: IngestorMessage, opts?: unknown) => { queued.push({ body, opts }) }),
    sendBatch: vi.fn(async (msgs: { body: IngestorMessage }[]) => { for (const m of msgs) queued.push({ body: m.body }) }),
  },
  TENANT_QUEUE_ACME: { send: tenantSend, sendBatch: tenantSend },
  LEGISCAN_API_KEY: 'test-key',
})

const datasetMessages = () => queued.filter(q => q.body.kind === 'vote-dataset').map(q => q.body as VoteDatasetMessage)
const billMessages = () => queued.filter(q => q.body.kind !== 'vote-dataset').map(q => q.body)

/** Deliver what was queued, as the ingestor consumer would, one message per invocation. */
async function drain() {
  for (let rounds = 0; queued.length > 0 && rounds < 50; rounds++) {
    const next = queued.shift()!
    const message = { body: next.body, ack: vi.fn(), retry: vi.fn() }
    await processIngestorQueue({ messages: [message] } as unknown as MessageBatch<IngestorMessage>, mockEnv(), db)
    expect(message.retry).not.toHaveBeenCalled()
  }
}

async function callsLogged(): Promise<Record<string, number>> {
  await new Promise(r => setTimeout(r, 20))
  const rows = await db.select({ callType: schema.apiCallLog.callType }).from(schema.apiCallLog).all()
  const counts: Record<string, number> = {}
  for (const r of rows) counts[r.callType] = (counts[r.callType] ?? 0) + 1
  return counts
}

async function subjectsOf(billId: number): Promise<string[]> {
  const res = await app.request(`/api/bills/legiscan:${billId}`, { headers: { 'x-admin-secret': 'test-secret' } }, env)
  const body = await res.json() as { subjects: string[] }
  return [...body.subjects].sort()
}

const updatedAt = async (billId: number) =>
  (await env.DB.prepare('SELECT updated_at FROM bills WHERE bill_id = ?').bind(billId).first<{ updated_at: string }>())!.updated_at

const session = async (sessionId: number) => (await db.select().from(schema.sessions).where(sql`session_id = ${sessionId}`).get())!

/** A bill central has fully ingested, with these subjects, as of INGESTED. */
async function addBill(billId: number, subjects: Subject[], opts: { sessionId?: number; changeHash?: string; textsFetchedAt?: string | null; detailHash?: string | null; provider?: string; carriedFrom?: string | null } = {}) {
  await db.insert(schema.bills).values({
    billId, sessionId: opts.sessionId ?? 1, state: 'ZZ', stateId: 60, billNumber: `HB${billId}`, title: `Bill ${billId}`,
    changeHash: opts.changeHash ?? `ch-${billId}`, status: 1, provider: opts.provider ?? 'legiscan',
    textsFetchedAt: opts.textsFetchedAt === undefined ? INGESTED : opts.textsFetchedAt,
    detailHash: opts.detailHash === undefined ? opts.changeHash ?? `ch-${billId}` : opts.detailHash, carriedFrom: opts.carriedFrom ?? null,
    updatedAt: INGESTED, createdAt: INGESTED,
  })
  for (const s of subjects) {
    await db.insert(schema.billSubjects).values({ id: crypto.randomUUID(), billId, subjectId: s.subject_id, subjectName: s.subject_name })
  }
}

const weekPasses = () => db.run(sql`UPDATE sessions SET votes_checked_at = datetime('now', '-7 days'), subjects_checked_at = datetime('now', '-7 days')`)

beforeEach(async () => {
  await clearDb()
  fetchMock.mockReset()
  tenantSend.mockReset()
  queued = []
  stubLegiscan()
  datasetList = [{ session_id: 1, state_id: 60, dataset_hash: 'd1', dataset_date: DATASET_DATE, dataset_size: 1000, access_key: 'k1' }]

  await db.insert(schema.tenants).values({ tenantId: 'acme', name: 'Acme', stateCoverage: JSON.stringify(['ZZ']), active: true })
  // A pre-filed session: bills, and no roll calls at all.
  await db.insert(schema.sessions).values({
    sessionId: 1, state: 'ZZ', stateId: 60, yearStart: 2027, yearEnd: 2027, sessionName: '2027 Regular', sessionTitle: 'Regular', prefile: 1,
  })
  // 501 gained subjects at LegiScan under the same change_hash; 502 is unchanged.
  await addBill(501, [SCHOOLS])
  await addBill(502, [TAXES, WATER])
  await db.insert(schema.billTenants).values([
    { billId: 501, tenantId: 'acme', matchType: 'keyword' },
    { billId: 502, tenantId: 'acme', matchType: 'keyword' },
  ])
  zip = datasetZip([
    { bill_id: 501, change_hash: 'ch-501', subjects: [SCHOOLS, TAXES, ROADS] },
    // Same subjects, another order.
    { bill_id: 502, change_hash: 'ch-502', subjects: [WATER, TAXES] },
  ])
})

describe('weekly subject refresh from the dataset', () => {
  it('refreshes a pre-filed session with no roll calls, with no getBill', async () => {
    await checkVoteDatasets(mockEnv(), db)
    expect(datasetMessages()).toEqual([{
      kind: 'vote-dataset', providerId: 'legiscan', sessionId: 1, key: 'k1', hash: 'd1', date: DATASET_DATE, votes: false, subjects: true,
    }])
    await drain()

    expect(await subjectsOf(501)).toEqual(['Roads', 'Schools', 'Taxes'])
    expect(await subjectsOf(502)).toEqual(['Taxes', 'Water'])
    expect(await callsLogged()).toEqual({ getDatasetList: 1, getDatasetRaw: 1 })
    expect((await session(1)).subjectsDatasetHash).toBe('d1')
  })

  it('moves updated_at only for the bill whose subjects changed, and delivers only it', async () => {
    await checkVoteDatasets(mockEnv(), db)
    const [load] = queued.splice(0)
    await loadVoteDataset(load.body as VoteDatasetMessage, mockEnv(), db)

    expect(await updatedAt(501)).not.toBe(INGESTED)
    expect(await updatedAt(502)).toBe(INGESTED)
    // One skipFetch delivery, naming no documents: no getBill, no text download.
    expect(billMessages()).toEqual([{ billId: 501, skipFetch: true, docIds: [] }])

    await drain()
    expect(tenantSend).toHaveBeenCalledTimes(1)
    expect(tenantSend.mock.calls[0][0]).toMatchObject({ tenantId: 'acme', billId: expect.stringMatching(/:501$/), forceAI: false, forceMetadata: false })
    expect(tenantSend.mock.calls[0][0]).not.toHaveProperty('changes')
    expect(fetchMock.mock.calls.map(c => new URL(c[0] as string).searchParams.get('op'))).toEqual(['getDatasetList', 'getDatasetRaw'])
  })

  it('writes no change record: nothing reaches a Feed', async () => {
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    const log = await env.DB.prepare('SELECT COUNT(*) AS n FROM bill_change_log').first<{ n: number }>()
    expect(log!.n).toBe(0)
  })

  it('removes subjects the dataset no longer lists', async () => {
    zip = datasetZip([
      { bill_id: 501, change_hash: 'ch-501', subjects: [] },
      { bill_id: 502, change_hash: 'ch-502', subjects: [TAXES] },
    ])
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await subjectsOf(501)).toEqual([])
    expect(await subjectsOf(502)).toEqual(['Taxes'])
    expect(await updatedAt(502)).not.toBe(INGESTED)
  })

  it('sends nothing and moves nothing when every bill\'s subjects match, in any order', async () => {
    zip = datasetZip([
      { bill_id: 501, change_hash: 'ch-501', subjects: [SCHOOLS] },
      { bill_id: 502, change_hash: 'ch-502', subjects: [WATER, TAXES] },
    ])
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await updatedAt(501)).toBe(INGESTED)
    expect(await updatedAt(502)).toBe(INGESTED)
    expect(tenantSend).not.toHaveBeenCalled()
    expect((await session(1)).subjectsDatasetHash).toBe('d1')
  })

  it('downloads nothing while the dataset hash is unchanged', async () => {
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    fetchMock.mockClear()

    // The next day: nothing is due.
    await checkVoteDatasets(mockEnv(), db)
    expect(fetchMock).not.toHaveBeenCalled()

    // A week on, the list call finds the same hash: no download, nothing queued.
    await weekPasses()
    await checkVoteDatasets(mockEnv(), db)
    expect(fetchMock.mock.calls.map(c => new URL(c[0] as string).searchParams.get('op'))).toEqual(['getDatasetList'])
    expect(queued).toEqual([])
    expect((await session(1)).subjectsCheckedAt).not.toBeNull()
  })

  it('reads the new dataset when its hash moves the next week', async () => {
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    zip = datasetZip([{ bill_id: 501, change_hash: 'ch-501', subjects: [SCHOOLS, TAXES, ROADS, WATER] }])
    datasetList = [{ session_id: 1, dataset_hash: 'd2', dataset_date: '2026-12-17', access_key: 'k2' }]
    await weekPasses()
    await checkVoteDatasets(mockEnv(), db)
    expect(datasetMessages()).toEqual([expect.objectContaining({ hash: 'd2', subjects: true, votes: false })])
    await drain()
    expect(await subjectsOf(501)).toEqual(['Roads', 'Schools', 'Taxes', 'Water'])
    expect((await session(1)).subjectsDatasetHash).toBe('d2')
  })

  it('skips a bill whose change_hash in the dataset differs from central\'s: the sync fetches that one', async () => {
    zip = datasetZip([{ bill_id: 501, change_hash: 'ch-501-older', subjects: [SCHOOLS, TAXES] }])
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await subjectsOf(501)).toEqual(['Schools'])
    expect(await updatedAt(501)).toBe(INGESTED)
  })

  it('skips a bill central fetched on or after the dataset\'s date, whose subjects are newer', async () => {
    await db.run(sql`UPDATE bills SET texts_fetched_at = '2026-12-10 15:00:00' WHERE bill_id = 501`)
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await subjectsOf(501)).toEqual(['Schools'])
    expect(tenantSend).not.toHaveBeenCalled()
  })

  it('refreshes and delivers a bulk-seeded bill, which has its detail hash but no ingest stamp', async () => {
    // As the seed writes it: detail_hash = change_hash, texts_fetched_at never stamped, and linked to an instance.
    await addBill(503, [SCHOOLS], { textsFetchedAt: null })
    await db.insert(schema.billTenants).values({ billId: 503, tenantId: 'acme', matchType: 'keyword' })
    zip = datasetZip([{ bill_id: 503, change_hash: 'ch-503', subjects: [SCHOOLS, TAXES] }])
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await subjectsOf(503)).toEqual(['Schools', 'Taxes'])
    expect(await updatedAt(503)).not.toBe(INGESTED)
    expect(tenantSend.mock.calls.map(c => c[0].billId)).toEqual([expect.stringMatching(/:503$/)])
  })

  it('leaves alone a seeded bill whose hash moved since its seed: the sync fetches that one', async () => {
    await addBill(503, [SCHOOLS], { textsFetchedAt: null, changeHash: 'ch-503', detailHash: 'ch-503-seeded' })
    zip = datasetZip([{ bill_id: 503, change_hash: 'ch-503', subjects: [SCHOOLS, TAXES] }])
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await subjectsOf(503)).toEqual(['Schools'])
  })

  it('leaves alone a masterlist stub, a bill central has not got, and a bill another provider carried', async () => {
    await addBill(503, [], { textsFetchedAt: null, detailHash: null })
    await db.insert(schema.billTenants).values({ billId: 503, tenantId: 'acme', matchType: 'keyword' })
    await addBill(504, [SCHOOLS], { carriedFrom: 'lims' })
    zip = datasetZip([
      { bill_id: 503, change_hash: 'ch-503', subjects: [TAXES] },
      { bill_id: 504, change_hash: 'ch-504', subjects: [TAXES] },
      { bill_id: 599, change_hash: 'ch-599', subjects: [TAXES] },
    ])
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await subjectsOf(503)).toEqual([])
    expect(await subjectsOf(504)).toEqual(['Schools'])
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM bills WHERE bill_id = 599').first<{ n: number }>()).toEqual({ n: 0 })
    expect(tenantSend).not.toHaveBeenCalled()
  })

  it('still delivers a rewritten bill when the delivery send fails once and the load is retried', async () => {
    await checkVoteDatasets(mockEnv(), db)
    const [load] = queued.splice(0)
    const failing = mockEnv()
    failing.INGESTOR_QUEUE.sendBatch = vi.fn(async () => { throw new Error('queue unavailable') })
    const first = { body: load.body, ack: vi.fn(), retry: vi.fn(), attempts: 1 }
    await processIngestorQueue({ messages: [first] } as unknown as MessageBatch<IngestorMessage>, failing, db)
    expect(first.retry).toHaveBeenCalled()
    expect((await session(1)).subjectsDatasetHash).toBeNull()

    // The queue redelivers the same message.
    const second = { body: load.body, ack: vi.fn(), retry: vi.fn(), attempts: 2 }
    await processIngestorQueue({ messages: [second] } as unknown as MessageBatch<IngestorMessage>, mockEnv(), db)
    expect(second.ack).toHaveBeenCalled()
    expect(billMessages()).toEqual([{ billId: 501, skipFetch: true, docIds: [] }])
    await drain()
    expect(tenantSend.mock.calls.map(c => c[0].billId)).toEqual([expect.stringMatching(/:501$/)])
    expect((await session(1)).subjectsDatasetHash).toBe('d1')
  })

  it("doesn't overwrite subjects an ingest wrote while the dataset was downloading", async () => {
    await checkVoteDatasets(mockEnv(), db)
    const [load] = queued.splice(0)
    // Mid-download, an ingest fetches bill 501 with newer subjects.
    const bytes = zip
    fetchMock.mockImplementation(async (url: string) => {
      const op = new URL(url).searchParams.get('op')
      if (op !== 'getDatasetRaw') throw new Error(`unexpected LegiScan op ${op}`)
      let offset = 0
      return new Response(new ReadableStream({
        async pull(controller) {
          if (offset === 0) {
            await db.run(sql`UPDATE bills SET texts_fetched_at = datetime('now'), updated_at = datetime('now') WHERE bill_id = 501`)
            await db.run(sql`DELETE FROM bill_subjects WHERE bill_id = 501`)
            await db.insert(schema.billSubjects).values({ id: 'fresh-1', billId: 501, subjectId: 900, subjectName: 'Newer' })
          }
          if (offset >= bytes.length) return controller.close()
          controller.enqueue(bytes.slice(offset, offset + 4096))
          offset += 4096
        },
      }), { headers: { 'content-type': 'application/zip' } })
    })
    await loadVoteDataset(load.body as VoteDatasetMessage, mockEnv(), db)
    expect(await subjectsOf(501)).toEqual(['Newer'])
    expect(billMessages()).toEqual([])
  })

  it('rewrites the subjects of a bill no instance tracks, with no delivery', async () => {
    await db.run(sql`DELETE FROM bill_tenants WHERE bill_id = 501`)
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await subjectsOf(501)).toEqual(['Roads', 'Schools', 'Taxes'])
    expect(await updatedAt(501)).not.toBe(INGESTED)
    expect(tenantSend).not.toHaveBeenCalled()
  })

  it('keeps the subjects hash when a bill file is malformed, after writing the ones that parse', async () => {
    zip = datasetZip(
      [{ bill_id: 501, change_hash: 'ch-501', subjects: [SCHOOLS, TAXES] }],
      { [`${DIR}/bill/HB999.json`]: strToU8('{"bill": {"bill_id": "not a number"}}') },
    )
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await subjectsOf(501)).toEqual(['Schools', 'Taxes'])
    expect((await session(1)).subjectsDatasetHash).toBeNull()
  })

  it('applies with no date guard when the provider gives no dataset date', async () => {
    datasetList = [{ session_id: 1, dataset_hash: 'd1', access_key: 'k1' }]
    await checkVoteDatasets(mockEnv(), db)
    expect(datasetMessages()[0]).not.toHaveProperty('date')
    await drain()
    expect(await subjectsOf(501)).toEqual(['Roads', 'Schools', 'Taxes'])
  })

  it('reads votes only, leaving subjects alone, for a message queued before the refresh existed', async () => {
    const old: VoteDatasetMessage = { kind: 'vote-dataset', providerId: 'legiscan', sessionId: 1, key: 'k1', hash: 'd1' }
    await loadVoteDataset(old, mockEnv(), db)
    expect(await subjectsOf(501)).toEqual(['Schools'])
    expect((await session(1)).subjectsDatasetHash).toBeNull()
    expect((await session(1)).votesDatasetHash).toBe('d1')
  })
})

describe('which sessions the refresh checks', () => {
  it('skips a session with sync turned off', async () => {
    await db.run(sql`UPDATE sessions SET sync_enabled = 0`)
    await checkVoteDatasets(mockEnv(), db)
    expect(fetchMock).not.toHaveBeenCalled()
    expect((await session(1)).subjectsCheckedAt).toBeNull()
  })

  it('skips a session in a state no instance tracks', async () => {
    await db.update(schema.tenants).set({ stateCoverage: JSON.stringify(['YY']) })
    await checkVoteDatasets(mockEnv(), db)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('checks an adjourned session too, once, then only the shared list call', async () => {
    await db.run(sql`UPDATE sessions SET sine_die = 1`)
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    expect(await subjectsOf(501)).toEqual(['Roads', 'Schools', 'Taxes'])
    fetchMock.mockClear()
    await weekPasses()
    await checkVoteDatasets(mockEnv(), db)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(queued).toEqual([])
  })

  it('marks the session checked, with nothing queued, when the provider no longer lists its dataset', async () => {
    datasetList = []
    await checkVoteDatasets(mockEnv(), db)
    expect(queued).toEqual([])
    expect((await session(1)).subjectsCheckedAt).not.toBeNull()
  })
})

describe('a session due for both votes and subjects', () => {
  beforeEach(async () => {
    // A roll call central has, so the vote load is due too.
    await db.insert(schema.rollCalls).values({ rollCallId: 31, billId: 502, date: '2026-12-05', description: 'Passage', yea: 2, nay: 0, total: 2, passed: 1, chamber: 'H' })
    zip = datasetZip(
      [{ bill_id: 501, change_hash: 'ch-501', subjects: [SCHOOLS, TAXES, ROADS] }],
      {
        [`${DIR}/vote/31.json`]: strToU8(JSON.stringify({ roll_call: { roll_call_id: 31, votes: [{ people_id: 1, vote_id: 1, vote_text: 'Yea' }, { people_id: 2, vote_id: 1, vote_text: 'Yea' }] } })),
      },
    )
  })

  it('downloads the dataset once and does both', async () => {
    await checkVoteDatasets(mockEnv(), db)
    expect(datasetMessages()).toEqual([expect.objectContaining({ sessionId: 1, votes: true, subjects: true })])
    await drain()

    expect(await callsLogged()).toEqual({ getDatasetList: 1, getDatasetRaw: 1 })
    expect(await subjectsOf(501)).toEqual(['Roads', 'Schools', 'Taxes'])
    const votes = await env.DB.prepare('SELECT COUNT(*) AS n FROM roll_call_votes WHERE roll_call_id = 31').first<{ n: number }>()
    expect(votes!.n).toBe(2)
    const s = await session(1)
    expect(s.votesDatasetHash).toBe('d1')
    expect(s.subjectsDatasetHash).toBe('d1')
  })

  it('reads votes alone when the subjects already came from this dataset', async () => {
    await db.run(sql`UPDATE sessions SET subjects_dataset_hash = 'd1'`)
    await checkVoteDatasets(mockEnv(), db)
    expect(datasetMessages()).toEqual([expect.objectContaining({ votes: true, subjects: false })])
    await drain()
    expect(await subjectsOf(501)).toEqual(['Schools'])
  })

  it('takes the subjects too when only the vote load was due, since the download is made anyway', async () => {
    await db.run(sql`UPDATE sessions SET subjects_checked_at = datetime('now', '-1 days')`)
    await checkVoteDatasets(mockEnv(), db)
    expect(datasetMessages()).toEqual([expect.objectContaining({ votes: true, subjects: true })])
  })

  it('keeps the votes hash when only a bill file is malformed', async () => {
    zip = datasetZip([], {
      [`${DIR}/bill/HB999.json`]: strToU8('not json'),
      [`${DIR}/vote/31.json`]: strToU8(JSON.stringify({ roll_call: { roll_call_id: 31, votes: [{ people_id: 1, vote_id: 1, vote_text: 'Yea' }] } })),
    })
    await checkVoteDatasets(mockEnv(), db)
    await drain()
    const s = await session(1)
    expect(s.votesDatasetHash).toBe('d1')
    expect(s.subjectsDatasetHash).toBeNull()
  })
})

describe('a session of 10,000+ bills', () => {
  const N = 10_050

  beforeEach(async () => {
    await db.run(sql`DELETE FROM bills`)
    await db.run(sql`DELETE FROM bill_subjects`)
    await db.run(sql`DELETE FROM bill_tenants`)
    // Central holds every bill with one subject. Bulk-inserted in one statement each.
    const ids = Array.from({ length: N }, (_, i) => 10_000 + i)
    for (let i = 0; i < ids.length; i += 2000) {
      const chunk = JSON.stringify(ids.slice(i, i + 2000))
      await env.DB.prepare(`
        INSERT INTO bills (bill_id, session_id, state, state_id, bill_number, title, change_hash, status, provider, texts_fetched_at, detail_hash, updated_at, created_at)
        SELECT value, 1, 'ZZ', 60, 'HB' || value, 'Bill ' || value, 'ch-' || value, 1, 'legiscan', ?, 'ch-' || value, ?, ?
        FROM json_each(?)`).bind(INGESTED, INGESTED, INGESTED, chunk).run()
      await env.DB.prepare(`
        INSERT INTO bill_subjects (id, bill_id, subject_id, subject_name)
        SELECT 's-' || value, value, 100, 'Schools' FROM json_each(?)`).bind(chunk).run()
    }
    await db.insert(schema.billTenants).values([{ billId: 10_002, tenantId: 'acme', matchType: 'keyword' }])
    // Every third bill gained a subject.
    zip = datasetZip(ids.map(id => ({
      bill_id: id, change_hash: `ch-${id}`, subjects: id % 3 === 0 ? [SCHOOLS, TAXES] : [SCHOOLS],
    })))
  })

  const changed = Array.from({ length: N }, (_, i) => 10_000 + i).filter(id => id % 3 === 0).length

  it('finishes in one load within the statement budget', async () => {
    await checkVoteDatasets(mockEnv(), db)
    const [load] = queued.splice(0)
    await loadVoteDataset(load.body as VoteDatasetMessage, mockEnv(), db)

    // No continuation was needed: the hash is recorded and the dataset isn't queued again.
    expect(datasetMessages()).toEqual([])
    expect((await session(1)).subjectsDatasetHash).toBe('d1')
    const two = await env.DB.prepare(`SELECT COUNT(*) AS n FROM (SELECT bill_id FROM bill_subjects GROUP BY bill_id HAVING COUNT(*) = 2)`).first<{ n: number }>()
    expect(two!.n).toBe(changed)
    const moved = await env.DB.prepare(`SELECT COUNT(*) AS n FROM bills WHERE updated_at <> ?`).bind(INGESTED).first<{ n: number }>()
    expect(moved!.n).toBe(changed)
    // Only the tracked bill is delivered.
    expect(billMessages()).toEqual([{ billId: 10_002, skipFetch: true, docIds: [] }])
  }, 60_000)

  it('resumes across invocations when the budget runs out, without redoing what was written', async () => {
    await checkVoteDatasets(mockEnv(), db)
    const [load] = queued.splice(0)
    const msg = load.body as VoteDatasetMessage
    const limits = { flushRollCalls: 300, statementBudget: 4, flushBills: 1000 }

    await loadVoteDataset(msg, mockEnv(), db, limits)
    // Stopped partway and handed the rest to a fresh message, hash not yet recorded.
    expect(datasetMessages()).toEqual([msg])
    expect((await session(1)).subjectsDatasetHash).toBeNull()
    const firstPass = await env.DB.prepare(`SELECT COUNT(*) AS n FROM bills WHERE updated_at <> ?`).bind(INGESTED).first<{ n: number }>()
    expect(firstPass!.n).toBeGreaterThan(0)
    expect(firstPass!.n).toBeLessThan(changed)

    let passes = 1
    while (datasetMessages().length > 0 && passes < 50) {
      queued = queued.filter(q => q.body.kind !== 'vote-dataset')
      await loadVoteDataset(msg, mockEnv(), db, limits)
      passes++
    }
    expect(passes).toBeGreaterThan(1)
    expect((await session(1)).subjectsDatasetHash).toBe('d1')
    const moved = await env.DB.prepare(`SELECT COUNT(*) AS n FROM bills WHERE updated_at <> ?`).bind(INGESTED).first<{ n: number }>()
    expect(moved!.n).toBe(changed)
    // The tracked bill was delivered once, not once per pass.
    expect(billMessages()).toEqual([{ billId: 10_002, skipFetch: true, docIds: [] }])
  }, 120_000)
})
