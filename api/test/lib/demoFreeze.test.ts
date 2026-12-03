import { describe, it, expect, vi, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { eq, inArray } from 'drizzle-orm'
import worker, { app } from '../../src/index'
import { getDb } from '../../src/db/client'
import {
  bills, billTexts, comments, commentReactions, memberVotes, officialPositions, notes, feedEvents,
  calendarEvents, calendarEventBills, teamEvents, billSubjects, billMutes, notifications, billIdenticalLinks, associationConfig,
} from '../../src/db/schema'
import { freezeDemoBills, DEMO_FREEZE_KEY } from '../../src/lib/demoFreeze'
import { recomputeGroups } from '../../src/lib/companionGroups'
import { clearDb, seedBill, seedBillText, seedUser, seedComment, seedCalendarEvent, stubFetch } from '../helpers'

vi.mock('../../src/lib/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/llm')>()
  return { ...actual, processBill: vi.fn().mockResolvedValue({ summary: 's', tags: [], relevanceScore: 5, affectedCitations: [] }) }
})

// The real regrouping, wrapped so a test can make one call fail.
vi.mock('../../src/lib/companionGroups', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/companionGroups')>()
  return { ...actual, recomputeGroups: vi.fn(actual.recomputeGroups) }
})

const CUTOFF = '2026-03-06'
const base = { ...env, TENANT_ID: 'test-org', CENTRAL_API_URL: 'https://central.test', CENTRAL_ADMIN_SECRET: 'test-secret-word' }
/** A demo whose seed declares a date. */
const dated = { ...base, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' } as any
/** The existing demo: a seed with no date. */
const undatedDemo = { ...base, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' } as any
/** A normal instance. */
const normal = { ...base } as any

type Held = { status: string; statusStage: string | null; statusRank: number; statusDate: string } | null
/** What the stubbed central says each bill's status was on the date, by central bill id. */
let heldByBill: Record<string, Held>
/** The central bill ids the stubbed central says were introduced after the date, and those it has no dated action for. */
let introducedAfter: Set<string>
let undatedInCentral: Set<string>
/** What the stubbed central serves for `GET /bills/:id`, when a test delivers a bill. */
let centralBill: Record<string, unknown> | null
let fetchSpy: ReturnType<typeof stubFetch>
/** Which of a test's calls for statuses the stubbed central answers 503 (1 is the first). 0: none. */
let centralDownOnCall: number
let statusCalls: number

const INTRODUCED: Held = { status: 'Introduced', statusStage: 'introduced', statusRank: 103, statusDate: '2025-12-02' }
const PASSED: Held = { status: 'Passed', statusStage: 'enacted', statusRank: 701, statusDate: '2026-03-04' }

beforeEach(async () => {
  await clearDb()
  heldByBill = {}
  introducedAfter = new Set()
  undatedInCentral = new Set()
  centralBill = null
  centralDownOnCall = 0
  statusCalls = 0
  fetchSpy = stubFetch(async (url, init) => {
    if (url.endsWith('/api/bills/status-as-of')) {
      if (++statusCalls === centralDownOnCall) return new Response('down', { status: 503 })
      const { ids, date } = JSON.parse(String(init?.body)) as { ids: string[]; date: string }
      const byId: Record<string, { introducedAfter: boolean | null; status: Held }> = {}
      for (const id of ids) {
        const n = id.replace(/^(bill|legiscan):/, '')
        if (introducedAfter.has(n)) byId[n] = { introducedAfter: true, status: null }
        else if (undatedInCentral.has(n)) byId[n] = { introducedAfter: null, status: heldByBill[n] ?? null }
        else if (n in heldByBill) byId[n] = { introducedAfter: false, status: heldByBill[n] }
      }
      return new Response(JSON.stringify({ date, byId }), { status: 200 })
    }
    if (centralBill && /\/api\/bills\/legiscan:\d+$/.test(url)) return new Response(JSON.stringify(centralBill), { status: 200 })
    return new Response('{}', { status: 200 })
  })
})

/** Every row of every table, for "nothing changed" and "twice is once". */
async function dump(): Promise<Record<string, unknown[]>> {
  const tables = (await env.DB.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' ORDER BY name`,
  ).all<{ name: string }>()).results
  const out: Record<string, unknown[]> = {}
  for (const { name } of tables) {
    const rows = (await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results
    // Sorted here, since not every table has a rowid to order by.
    out[name] = rows.map(r => JSON.stringify(r)).sort()
  }
  return out
}

const billRow = (id: string) => getDb(env.DB).select().from(bills).where(eq(bills.id, id)).get()

/** A bill that passed its first chamber in April: on March 6 it was Introduced and its last action was a February hearing. */
async function seedChangedBill(): Promise<string> {
  const id = await seedBill({
    id: 'bill-changed', externalId: 'bill:1', state: 'MI', billNumber: 'HB 1',
    status: 'Engrossed', statusStage: 'passed_one_chamber', statusRank: 301,
    lastAction: 'Referred to Senate committee', lastActionDate: '2026-05-07',
    history: [
      { date: '2025-12-02', action: 'Introduced', chamber: 'H' },
      { date: '2026-02-20', action: 'Committee hearing held', chamber: 'H' },
      { date: '2026-04-29', action: 'Passed House', chamber: 'H' },
      { date: '2026-05-07', action: 'Referred to Senate committee', chamber: 'S' },
    ],
    tenantSummary: 'A summary of the April text.', aiProcessedAt: '2026-05-01 10:00:00', textR2Key: 'texts/1002.html', textStatus: 'in_r2',
  })
  await seedBillText(id, { docId: '1001', type: 'Introduced', date: '2025-12-02' })
  await seedBillText(id, { docId: '1002', type: 'Engrossed', date: '2026-04-29' })
  await getDb(env.DB).update(bills).set({ lastAiTextDocId: '1002', lastAiTextHash: 'hash-abc' }).where(eq(bills.id, id))
  heldByBill['1'] = INTRODUCED
  return id
}

/** A bill whose last movement was two days before the date. */
async function seedUnchangedBill(): Promise<string> {
  const id = await seedBill({
    id: 'bill-unchanged', externalId: 'bill:3', state: 'IN', billNumber: 'SB 6',
    status: 'Passed', statusStage: 'enacted', statusRank: 701,
    lastAction: 'Public Law 1', lastActionDate: '2026-03-04',
    history: [{ date: '2025-12-08', action: 'Introduced', chamber: 'S' }, { date: '2026-03-04', action: 'Signed by the Governor', chamber: 'S' }],
    tenantSummary: 'A summary.', aiProcessedAt: '2026-03-05 10:00:00', textR2Key: 'texts/3001.html', textStatus: 'in_r2',
  })
  await seedBillText(id, { docId: '3001', type: 'Enrolled', date: '2026-02-24' })
  await getDb(env.DB).update(bills).set({ lastAiTextDocId: '3001' }).where(eq(bills.id, id))
  heldByBill['3'] = PASSED
  return id
}

/** A bill introduced four days after the date, with one of everything a bill can have hanging off it. */
async function seedLaterBill(): Promise<string> {
  const db = getDb(env.DB)
  const userId = await seedUser()
  const id = await seedBill({
    id: 'bill-later', externalId: 'bill:2', state: 'MI', billNumber: 'HB 2', status: 'Introduced', statusStage: 'introduced', statusRank: 103,
    lastAction: 'Introduced', lastActionDate: '2026-03-10', history: [{ date: '2026-03-10', action: 'Introduced', chamber: 'H' }],
  })
  await seedBillText(id, { docId: '2001', date: '2026-03-10' })
  introducedAfter.add('2')
  const commentId = await seedComment(id, userId)
  await db.insert(commentReactions).values({ id: 'r1', commentId, userId, emoji: '👍' })
  await db.insert(notifications).values({ id: 'n1', recipientId: userId, kind: 'mention', billId: id, commentId, actorId: userId, data: '{}' } as any)
  await db.insert(memberVotes).values({ id: 'v1', billId: id, userId, position: 'support' } as any)
  await db.insert(officialPositions).values({ id: 'p1', billId: id, position: 'support', setBy: userId } as any)
  await db.insert(notes).values({ id: 'note1', billId: id, userId, content: 'a note' } as any)
  await db.insert(feedEvents).values({ id: 'f1', type: 'bill_added', billId: id, userId })
  await db.insert(teamEvents).values({ id: 't1', billId: id, type: 'field_changed', metadata: '{}' } as any)
  await db.insert(billSubjects).values({ billId: id, state: 'MI', subjectName: 'Water' } as any)
  await db.insert(billMutes).values({ userId, billId: id })
  await db.insert(billIdenticalLinks).values({ externalId: 'bill:2', companionExternalId: 'bill:99' })
  const eventId = await seedCalendarEvent(id, { date: '2026-03-20' })
  await db.insert(calendarEventBills).values({ eventId, billId: id })
  return id
}

const DEPENDENTS = [billTexts, comments, commentReactions, notifications, memberVotes, officialPositions, notes, feedEvents, teamEvents,
  billSubjects, billMutes, billIdenticalLinks, calendarEvents, calendarEventBills] as const
const countAll = async () => {
  const db = getDb(env.DB)
  return Promise.all(DEPENDENTS.map(async t => (await db.select().from(t).all()).length))
}

describe('freezeDemoBills on a dated demo', () => {
  it('sets a bill that changed after the date to the status, stage, and last action in force on the date', async () => {
    const id = await seedChangedBill()
    const result = await freezeDemoBills(dated)
    expect(await billRow(id)).toMatchObject({
      status: 'Introduced', statusStage: 'introduced', statusRank: 103,
      lastAction: 'Committee hearing held', lastActionDate: '2026-02-20',
      history: JSON.stringify([
        { date: '2025-12-02', action: 'Introduced', chamber: 'H' },
        { date: '2026-02-20', action: 'Committee hearing held', chamber: 'H' },
      ]),
    })
    expect(result).toMatchObject({ cutoff: CUTOFF, bills: 1, trimmed: 1, deleted: 0, unchanged: 0 })
  })

  it('keeps only the texts dated on or before the date', async () => {
    const id = await seedChangedBill()
    await freezeDemoBills(dated)
    const texts = await getDb(env.DB).select({ docId: billTexts.docId }).from(billTexts).where(eq(billTexts.billId, id)).all()
    expect(texts).toEqual([{ docId: '1001' }])
  })

  it('leaves a summary written from a later text as it is, and counts it', async () => {
    const id = await seedChangedBill()
    await seedUnchangedBill()
    const result = await freezeDemoBills(dated)
    expect(await billRow(id)).toMatchObject({ tenantSummary: 'A summary of the April text.', lastAiTextDocId: '1002', aiProcessedAt: '2026-05-01 10:00:00' })
    expect(result.summariesFromLaterText).toBe(1)
  })

  it('deletes a bill introduced after the date, with everything that hangs off it', async () => {
    const id = await seedLaterBill()
    expect(await countAll()).toEqual(DEPENDENTS.map(() => 1))
    const result = await freezeDemoBills(dated)
    expect(await billRow(id)).toBeUndefined()
    expect(await countAll()).toEqual(DEPENDENTS.map(() => 0))
    expect(result).toMatchObject({ bills: 1, deleted: 1, trimmed: 0 })
  })

  it('keeps the rows of the bills it keeps when it deletes another', async () => {
    const kept = await seedUnchangedBill()
    await seedLaterBill()
    const userId = await seedUser()
    await seedComment(kept, userId)
    await freezeDemoBills(dated)
    const db = getDb(env.DB)
    expect(await db.select({ billId: comments.billId }).from(comments).all()).toEqual([{ billId: kept }])
    expect(await db.select({ docId: billTexts.docId }).from(billTexts).all()).toEqual([{ docId: '3001' }])
  })

  it('leaves a bill unchanged since before the date as it was', async () => {
    const id = await seedUnchangedBill()
    const before = await billRow(id)
    const result = await freezeDemoBills(dated)
    expect(await billRow(id)).toEqual(before)
    expect(result).toMatchObject({ bills: 1, unchanged: 1, trimmed: 0, deleted: 0, summariesFromLaterText: 0 })
  })

  it('leaves a bill whole, and names it, when central cannot say what its status was on the date', async () => {
    // A federal bill whose status changed after the date: central holds no dated status events for it.
    const id = await seedBill({
      id: 'bill-federal', externalId: 'bill:4', state: 'US', billNumber: 'HB 10', status: 'Passed House', statusStage: 'passed_one_chamber', statusRank: 301,
      lastAction: 'Received in the Senate', lastActionDate: '2026-06-02',
      history: [{ date: '2025-01-09', action: 'Introduced in House', chamber: 'H' }, { date: '2026-06-02', action: 'Received in the Senate', chamber: 'S' }],
    })
    await seedBillText(id, { docId: '4002', date: '2026-06-01' })
    heldByBill['4'] = null
    const before = await billRow(id)
    const result = await freezeDemoBills(dated)
    expect(await billRow(id)).toEqual(before)
    expect(await getDb(env.DB).select().from(billTexts).all()).toHaveLength(1)
    expect(result).toMatchObject({ bills: 1, trimmed: 0, deleted: 0, unchanged: 0, unresolved: [{ state: 'US', billNumber: 'HB 10' }] })
  })

  it('says a bill has no text when its only texts are dated after the date', async () => {
    const id = await seedBill({
      id: 'bill-late-text', externalId: 'bill:5', state: 'WI', billNumber: 'AB 5', status: 'Introduced', statusStage: 'introduced', statusRank: 103,
      lastAction: 'Introduced', lastActionDate: '2026-02-01', history: [{ date: '2026-02-01', action: 'Introduced', chamber: 'A' }],
      textR2Key: 'texts/5001.html', textStatus: 'in_r2',
    })
    await seedBillText(id, { docId: '5001', date: '2026-03-20' })
    heldByBill['5'] = { status: 'Introduced', statusStage: 'introduced', statusRank: 103, statusDate: '2026-02-01' }
    const result = await freezeDemoBills(dated)
    expect(await billRow(id)).toMatchObject({ textR2Key: null, textStatus: 'no_texts', status: 'Introduced', lastActionDate: '2026-02-01' })
    expect(result).toMatchObject({ trimmed: 1, unchanged: 0 })
  })

  it('takes a deleted bill out of the companion group it was in', async () => {
    const kept = await seedUnchangedBill()
    const later = await seedLaterBill()
    const db = getDb(env.DB)
    await db.insert(billIdenticalLinks).values({ externalId: 'bill:3', companionExternalId: 'bill:2' })
    await db.update(bills).set({ groupKey: kept }).where(inArray(bills.id, [kept, later]))
    await freezeDemoBills(dated)
    expect((await billRow(kept))?.groupKey).toBeNull()
  })

  it('leaves a draft bill alone', async () => {
    const id = await seedBill({ id: 'bill-draft', isDraft: true, billNumber: 'DRAFT-1', lastActionDate: '2026-05-01' })
    const before = await billRow(id)
    const result = await freezeDemoBills(dated)
    expect(await billRow(id)).toEqual(before)
    expect(result.bills).toBe(0)
  })

  it('gives the same database when run twice as when run once', async () => {
    await seedChangedBill()
    await seedUnchangedBill()
    await seedLaterBill()
    const first = await freezeDemoBills(dated)
    const once = await dump()
    const second = await freezeDemoBills(dated)
    expect(await dump()).toEqual(once)
    expect(second).toMatchObject({ bills: 2, deleted: 0, trimmed: 0, unchanged: 2, summariesFromLaterText: first.summariesFromLaterText })
  })

  it('leaves the bills as they were when central fails, with deliveries already stopped, and can be run again', async () => {
    const id = await seedChangedBill()
    const before = await billRow(id)
    centralDownOnCall = 1
    await expect(freezeDemoBills(dated)).rejects.toThrow(/503/)
    expect(await billRow(id)).toEqual(before)
    expect(await getDb(env.DB).select().from(associationConfig).where(eq(associationConfig.key, DEMO_FREEZE_KEY)).all()).toHaveLength(1)
    await freezeDemoBills(dated)
    expect((await billRow(id))?.status).toBe('Introduced')
  })
})

describe('a run that failed partway, run again', () => {
  /** A kept bill grouped with a bill introduced after the date. */
  async function seedGroupedPair(): Promise<string> {
    const kept = await seedUnchangedBill()
    const later = await seedLaterBill()
    const db = getDb(env.DB)
    await db.insert(billIdenticalLinks).values({ externalId: 'bill:3', companionExternalId: 'bill:2' })
    await db.update(bills).set({ groupKey: kept }).where(inArray(bills.id, [kept, later]))
    return kept
  }

  it('leaves no bill grouped with one a failed run deleted, when central failed in a later round', async () => {
    const kept = await seedGroupedPair()
    // Enough bills for a second round, which the pair's ids sort ahead of.
    for (let i = 0; i < 89; i++) await seedBill({ id: `zfill-${String(i).padStart(3, '0')}`, externalId: `bill:${1000 + i}`, state: 'MI', billNumber: `HB ${1000 + i}` })
    centralDownOnCall = 2
    await expect(freezeDemoBills(dated)).rejects.toThrow(/503/)
    expect(await billRow('bill-later')).toBeUndefined()
    await freezeDemoBills(dated)
    expect((await billRow(kept))?.groupKey).toBeNull()
  })

  it('leaves no bill grouped with one a failed run deleted, when the regrouping itself failed', async () => {
    const kept = await seedGroupedPair()
    vi.mocked(recomputeGroups).mockRejectedValueOnce(new Error('database unavailable'))
    await expect(freezeDemoBills(dated)).rejects.toThrow(/database unavailable/)
    expect(await billRow('bill-later')).toBeUndefined()
    expect((await billRow(kept))?.groupKey).toBe(kept)
    await freezeDemoBills(dated)
    expect((await billRow(kept))?.groupKey).toBeNull()
    // Nothing is left waiting: a third run finds the database as the second left it.
    const settled = await dump()
    await freezeDemoBills(dated)
    expect(await dump()).toEqual(settled)
  })
})

describe('freezeDemoBills anywhere else', () => {
  it.each([
    ['a normal instance', normal],
    ['a demo whose seed has no date', undatedDemo],
    ['a demo with no seed named', { ...undatedDemo, DEMO_SEED: undefined }],
    ['a normal instance that names the dated seed', { ...normal, DEMO_SEED: 'lake-michigan-2026-03' }],
  ])('throws and changes nothing on %s', async (_name, instanceEnv) => {
    await seedChangedBill()
    await seedLaterBill()
    const before = await dump()
    await expect(freezeDemoBills(instanceEnv)).rejects.toThrow(/dated demo/)
    expect(await dump()).toEqual(before)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('is not found on the internal route of a normal instance', async () => {
    await seedChangedBill()
    const before = await dump()
    const res = await app.request('/api/internal/demo-freeze', { method: 'POST', headers: { 'x-admin-secret': 'test-secret-word' } }, normal)
    expect(res.status).toBe(404)
    expect(await dump()).toEqual(before)
  })

  it('is refused on the internal route of a demo whose seed has no date, which changes nothing', async () => {
    await seedChangedBill()
    const before = await dump()
    const res = await app.request('/api/internal/demo-freeze', { method: 'POST', headers: { 'x-admin-secret': 'test-secret-word' } }, undatedDemo)
    expect(res.status).toBe(409)
    expect(await dump()).toEqual(before)
  })
})

describe('the internal route on a dated demo', () => {
  it('needs the admin secret', async () => {
    const id = await seedChangedBill()
    const res = await app.request('/api/internal/demo-freeze', { method: 'POST' }, dated)
    expect(res.status).toBe(401)
    expect((await billRow(id))?.status).toBe('Engrossed')
  })

  it('runs the step and reports what it did', async () => {
    const id = await seedChangedBill()
    const res = await app.request('/api/internal/demo-freeze', { method: 'POST', headers: { 'x-admin-secret': 'test-secret-word' } }, dated)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, cutoff: CUTOFF, trimmed: 1 })
    expect((await billRow(id))?.status).toBe('Introduced')
  })
})

describe('bill deliveries from central', () => {
  /** Central's current copy of the unchanged bill, as if it had since moved on. */
  const movedOn = () => ({
    billId: 'legiscan:3', sessionId: 's', sessionName: '2026', yearStart: 2026, yearEnd: 2026, state: 'IN', number: 'SB 6', title: 'Test Bill',
    abstract: null, status: 'Chaptered', statusStage: 'enacted', statusRank: 703, statusDate: '2026-07-01',
    lastAction: 'Effective', lastActionDate: '2026-07-01', updatedAt: '2026-07-01 00:00:00', stateUrl: null, textHash: null, textR2Key: null,
    texts: [], actions: [{ description: 'Effective', date: '2026-07-01', chamber: 'S', classification: [], order: 1 }], sponsors: [], votes: [], relatedBills: [],
  })
  /** Each kind of message that gets through the existing demo gate, plus an ordinary one. */
  const deliveries = [{ forceMetadata: true }, { metadataOnly: true }, { stubOnly: true, forceMetadata: true }, {}]
  const deliver = async (instanceEnv: any, flags: object) => {
    const message = { body: { tenantId: 'test-org', billId: 'bill:3', ...flags }, attempts: 1, ack: vi.fn(), retry: vi.fn() }
    await worker.queue({ messages: [message] } as any, instanceEnv)
    return message
  }

  it.each(deliveries)('change nothing on a dated demo once its bills are frozen (%o)', async (flags) => {
    await seedUnchangedBill()
    await freezeDemoBills(dated)
    const before = await dump()
    centralBill = movedOn()
    const message = await deliver(dated, flags)
    expect(await dump()).toEqual(before)
    expect(message.retry).not.toHaveBeenCalled()
  })

  it('still reach a dated demo before its bills are frozen, so its bills can arrive', async () => {
    const id = await seedUnchangedBill()
    centralBill = movedOn()
    await deliver(dated, { forceMetadata: true })
    expect((await billRow(id))?.status).toBe('Chaptered')
  })

  it('still reach a demo whose seed has no date, as they do today', async () => {
    const id = await seedUnchangedBill()
    // Even with the marker a frozen dated demo carries: only a dated demo reads it.
    await getDb(env.DB).insert(associationConfig).values({ key: 'demo_bills_frozen', value: JSON.stringify(CUTOFF) })
    centralBill = movedOn()
    await deliver(undatedDemo, { forceMetadata: true })
    expect((await billRow(id))?.status).toBe('Chaptered')
  })

  it('still reach a normal instance, as they do today', async () => {
    const id = await seedUnchangedBill()
    await getDb(env.DB).insert(associationConfig).values({ key: 'demo_bills_frozen', value: JSON.stringify(CUTOFF) })
    centralBill = movedOn()
    await deliver(normal, {})
    expect((await billRow(id))?.status).toBe('Chaptered')
  })
})

// The dated demo's own filter (lib/centralAsOf.ts) cuts a delivery's actions and texts to the date before they
// are stored, and leaves the status as central has it today. These run a real delivery through it, then the step.
describe('after a delivery through the dated demo\'s filter', () => {
  const delivered = (n: number, over: Record<string, unknown>) => ({
    billId: `legiscan:${n}`, sessionId: 's', sessionName: '2026', yearStart: 2026, yearEnd: 2026, state: 'MI', number: `HB ${n}`, title: 'Delivered bill',
    abstract: null, updatedAt: '2026-07-01 00:00:00', stateUrl: null, textHash: null, textR2Key: null, texts: [], sponsors: [], votes: [], relatedBills: [],
    ...over,
  })
  const deliver = async (n: number) => {
    const message = { body: { tenantId: 'test-org', billId: `bill:${n}`, forceMetadata: true }, attempts: 1, ack: vi.fn(), retry: vi.fn() }
    await worker.queue({ messages: [message] } as any, dated)
    expect(message.retry).not.toHaveBeenCalled()
    return getDb(env.DB).select().from(bills).where(inArray(bills.externalId, [`bill:${n}`, `legiscan:${n}`])).get()
  }

  it('deletes a bill introduced after the date, which the filter stored with no history to place it by', async () => {
    centralBill = delivered(7, {
      status: 'Introduced', statusStage: 'introduced', statusRank: 103, statusDate: '2026-03-10', lastAction: 'Introduced', lastActionDate: '2026-03-10',
      actions: [{ description: 'Introduced', date: '2026-03-10', chamber: 'H', classification: [], order: 1 }],
      texts: [{ docId: '7001', note: 'Introduced', date: '2026-03-10', links: [] }],
    })
    const stored = await deliver(7)
    expect(stored).toMatchObject({ billNumber: 'HB 7', history: null, lastActionDate: null })
    introducedAfter.add('7')
    const result = await freezeDemoBills(dated)
    expect(await getDb(env.DB).select().from(bills).all()).toEqual([])
    expect(result).toMatchObject({ bills: 1, deleted: 1, undated: 0 })
  })

  it('sets the status of a bill whose history the filter already cut, and has nothing else to cut', async () => {
    centralBill = delivered(8, {
      status: 'Engrossed', statusStage: 'passed_one_chamber', statusRank: 301, statusDate: '2026-04-29', lastAction: 'Passed House', lastActionDate: '2026-04-29',
      actions: [
        { description: 'Introduced', date: '2025-12-02', chamber: 'H', classification: [], order: 1 },
        { description: 'Passed House', date: '2026-04-29', chamber: 'H', classification: [], order: 2 },
      ],
      texts: [{ docId: '8001', note: 'Introduced', date: '2025-12-02', links: [] }, { docId: '8002', note: 'Engrossed', date: '2026-04-29', links: [] }],
    })
    const stored = await deliver(8)
    // The filter's work: one action and one text left. Not the filter's: today's status.
    expect(stored).toMatchObject({ status: 'Engrossed', lastAction: 'Introduced', lastActionDate: '2025-12-02' })
    expect(JSON.parse(stored!.history!)).toHaveLength(1)
    expect(await getDb(env.DB).select({ docId: billTexts.docId }).from(billTexts).all()).toEqual([{ docId: '8001' }])
    heldByBill['8'] = INTRODUCED
    const result = await freezeDemoBills(dated)
    expect(await billRow(stored!.id)).toEqual({ ...stored, status: 'Introduced', statusStage: 'introduced', statusRank: 103 })
    expect(result).toMatchObject({ bills: 1, trimmed: 1, deleted: 0 })
  })

  it('leaves whole a bill central has no dated action for, since nothing places it', async () => {
    const id = await seedBill({ id: 'bill-undated', externalId: 'bill:9', state: 'MI', billNumber: 'HB 9', status: 'Introduced' })
    undatedInCentral.add('9')
    const before = await billRow(id)
    const result = await freezeDemoBills(dated)
    expect(await billRow(id)).toEqual(before)
    expect(result).toMatchObject({ bills: 1, undated: 1, deleted: 0, trimmed: 0 })
  })
})
