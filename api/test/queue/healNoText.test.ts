import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { clearDb, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig, bills, feedEvents } from '../../src/db/schema'
import { processCentralNotification, processQueue } from '../../src/queue/processor'
import { countStalledAiBills, healStalledAiBills, HEAL_MAX_ATTEMPTS } from '../../src/lib/healStalledAi'
import { processBill } from '../../src/lib/llm'
import type { TenantQueueMessage } from '../../src/types'

// The hourly AI heal and the queue consumer, run against each other: the heal
// queues a forced analysis, the consumer handles it, and the clock moves on.
// What is pinned here is which of those passes count toward the heal's cap.

vi.mock('../../src/lib/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/llm')>()
  return { ...actual, processBill: vi.fn() }
})

const BILL_ID = 'ocd-bill/test-uuid-00000000-0002'
const ANALYSIS = { summary: 'Changes how ballots are counted', tags: [], relevanceScore: 7 }

const centralBill = {
  billId: BILL_ID,
  sessionId: 'zz:2026',
  state: 'ZZ',
  number: 'HB 200',
  title: 'Election Administration Act',
  abstract: 'An act relating to election administration',
  status: 'introduced',
  statusDate: '2026-01-01',
  updatedAt: '2026-01-10T12:00:00Z',
  stateUrl: 'https://legislature.example/bills/HB200',
  textHash: 'hash-200',
  textR2Key: 'bills/test-uuid-00000000-0002/ver-001.html',
  providerData: null,
  texts: [{ docId: 'ver-200', note: 'Introduced', date: '2026-01-01', links: [{ url: 'https://legislature.example/HB200.html', mediaType: 'text/html' }] }],
  documents: [],
  actions: [],
  sponsors: [],
  votes: [],
  relatedBills: [],
}

const HOUR = 60 * 60 * 1000
const db = () => getDb(env.DB)

function testEnv(extra: Record<string, unknown> = {}) {
  const sent: TenantQueueMessage[] = []
  return {
    sent,
    env: {
      ...env,
      TENANT_ID: 'test-org',
      CENTRAL_API_URL: 'https://central.test',
      BILL_QUEUE: { send: async (m: TenantQueueMessage) => { sent.push(m) }, sendBatch: async () => {} },
      ...extra,
    } as any,
  }
}

/** What central answers with: the bill with its text, or the same bill before any text exists. */
function centralHasText(hasText: boolean) {
  stubFetch((url) => {
    if (url.includes('/text')) {
      return hasText
        ? new Response(JSON.stringify({ type: 'html', content: '<p>Bill text</p>' }))
        : new Response('{}', { status: 404 })
    }
    return new Response(JSON.stringify(hasText ? centralBill : { ...centralBill, texts: [], textHash: null, textR2Key: null }))
  })
}

async function seedBill(overrides: Partial<typeof bills.$inferInsert> = {}) {
  await db().insert(bills).values({
    id: 'bill-200', externalId: BILL_ID, billNumber: 'HB 200',
    title: 'Election Administration Act', state: 'ZZ', matchType: 'keyword',
    ...overrides,
  } as typeof bills.$inferInsert).run()
}

const row = async () => (await db().select().from(bills).where(eq(bills.externalId, BILL_ID)).get())!

/** Two hours on (past the heal's age floor), then one heal run and the delivery of everything it queued. */
async function healCycle(t: ReturnType<typeof testEnv>) {
  vi.setSystemTime(Date.now() + 2 * HOUR)
  const before = t.sent.length
  const result = await healStalledAiBills(t.env, db(), { now: new Date() })
  for (const msg of t.sent.slice(before)) await processCentralNotification(msg, t.env, db())
  return result
}

describe('the AI heal and a bill central holds no text for', () => {
  beforeEach(async () => {
    await clearDb()
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-02T06:00:00Z'))
    await db().insert(associationConfig).values({ key: 'keywords', value: JSON.stringify(['election']) })
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as any)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('still retries a matched bill once its text arrives, however often it was forced before it had one', async () => {
    const t = testEnv()
    await seedBill()
    centralHasText(false)
    // Forced over and over while central has no text: by an admin's reprocess,
    // and by whatever the heal makes of the row that leaves behind.
    for (let i = 0; i < HEAL_MAX_ATTEMPTS + 2; i++) {
      await healCycle(t)
      await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, forceAI: true }, t.env, db())
    }
    expect(processBill).not.toHaveBeenCalled()
    // Nothing for the heal to force: the bill is waiting for its text.
    expect(t.sent).toHaveLength(0)

    // The text arrives, and the model provider sheds the delivery that brings it.
    centralHasText(true)
    vi.mocked(processBill).mockRejectedValueOnce(Object.assign(new Error('Service Unavailable'), { status: 503 }))
    vi.setSystemTime(Date.now() + 2 * HOUR)
    await processQueue([{ body: { tenantId: 'test-org', billId: BILL_ID }, attempts: 1, ack: () => {}, retry: () => {} } as any], t.env, db())
    expect((await row()).aiProcessedAt).toBeNull()

    // The heal has a failed analysis to retry, and retries it.
    const healed = await healCycle(t)
    expect(healed).toMatchObject({ queued: 1, cappedOut: 0 })
    expect(await row()).toMatchObject({ tenantSummary: ANALYSIS.summary, aiHealAttempts: 0, aiAttemptedAt: null })
  })

  it('does the same when central lists a text but sends no hash for it', async () => {
    const t = testEnv()
    await seedBill({ aiHealAttempts: 3, aiAttemptedAt: '2026-01-01 00:00:00' })
    stubFetch((url) => url.includes('/text')
      ? new Response('{}', { status: 404 })
      : new Response(JSON.stringify({ ...centralBill, textHash: null })))

    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, forceAI: true }, t.env, db())

    expect(processBill).not.toHaveBeenCalled()
    expect(await row()).toMatchObject({ aiHealAttempts: 0, aiAttemptedAt: null })
  })

  it('releases a bill the heal had given up on when a forced pass finds central has no text', async () => {
    const t = testEnv()
    await seedBill({ aiHealAttempts: HEAL_MAX_ATTEMPTS, aiAttemptedAt: '2026-01-01 00:00:00', aiError: 'AI provider shed (attempt 3, status 503); will retry' })
    centralHasText(false)

    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, forceAI: true }, t.env, db())

    expect(processBill).not.toHaveBeenCalled()
    expect(await row()).toMatchObject({ aiHealAttempts: 0, aiAttemptedAt: null, aiError: null, aiProcessedAt: null })
  })

  it('does not count a bill waiting for its text as stalled', async () => {
    const t = testEnv()
    await seedBill()
    centralHasText(false)
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, forceAI: true }, t.env, db())

    vi.setSystemTime(Date.now() + 2 * HOUR)
    expect(await countStalledAiBills(db(), new Date())).toBe(0)
    expect(await healStalledAiBills(t.env, db(), { now: new Date() })).toEqual({ queued: 0, cappedOut: 0, remaining: 0 })
    expect(t.sent).toHaveLength(0)
  })

  it('still gives up after five retries on a bill whose text is there and whose analysis keeps failing', async () => {
    const t = testEnv()
    await seedBill()
    centralHasText(true)
    vi.mocked(processBill).mockRejectedValue(new Error('upstream exploded'))
    // The delivery that first fails, then more heal runs than the cap allows.
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID }, t.env, db())
    const runs = []
    for (let i = 0; i < HEAL_MAX_ATTEMPTS + 2; i++) runs.push(await healCycle(t))

    expect(runs.map(r => r.queued)).toEqual([1, 1, 1, 1, 1, 0, 0])
    expect(runs.at(-1)).toMatchObject({ queued: 0, cappedOut: 1 })
    expect(t.sent).toHaveLength(HEAL_MAX_ATTEMPTS)
    expect(processBill).toHaveBeenCalledTimes(HEAL_MAX_ATTEMPTS + 1)
    expect(await row()).toMatchObject({ aiHealAttempts: HEAL_MAX_ATTEMPTS, aiProcessedAt: null })
  })

  it('starts the count again after an analysis succeeds', async () => {
    const t = testEnv()
    await seedBill()
    centralHasText(true)
    vi.mocked(processBill).mockRejectedValue(new Error('upstream exploded'))
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID }, t.env, db())
    for (let i = 0; i < 3; i++) await healCycle(t)
    expect((await row()).aiHealAttempts).toBe(3)

    vi.mocked(processBill).mockResolvedValue(ANALYSIS as any)
    expect((await healCycle(t)).queued).toBe(1)

    expect(await row()).toMatchObject({ tenantSummary: ANALYSIS.summary, aiHealAttempts: 0, aiAttemptedAt: null })
    expect((await healCycle(t))).toEqual({ queued: 0, cappedOut: 0, remaining: 0 })
  })

  it('still counts a forced pass a demo declined, which no text would change', async () => {
    const t = testEnv({ DEMO_MODE: 'true' })
    await seedBill({ aiHealAttempts: 2, aiAttemptedAt: '2026-01-01 00:00:00' })
    centralHasText(true)

    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, forceAI: true }, t.env, db())

    expect(processBill).not.toHaveBeenCalled()
    const after = await row()
    expect(after.aiHealAttempts).toBe(2)
    expect(after.aiAttemptedAt).not.toBeNull()
    expect(after.aiAttemptedAt).not.toBe('2026-01-01 00:00:00')
  })

  it('keeps the claim on a pulled companion whose forced group analysis found no text', async () => {
    const t = testEnv()
    await seedBill({ matchType: null, groupKey: 'g1', aiHealAttempts: 2, aiAttemptedAt: '2026-01-01 00:00:00' })
    await db().insert(bills).values({ id: 'tracked', externalId: 'ocd-bill/test-uuid-00000000-0003', billNumber: 'SB 9', title: 'Companion', state: 'ZZ', matchType: 'keyword', groupKey: 'g1' } as typeof bills.$inferInsert).run()
    centralHasText(false)

    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, forceAI: true, groupAnalysis: true }, t.env, db())

    const after = await row()
    expect(after.aiHealAttempts).toBe(2)
    expect(after.aiAttemptedAt).not.toBeNull()
    expect(after.aiAttemptedAt).not.toBe('2026-01-01 00:00:00')
  })
})

describe('the AI heal and a bill whose matching delivery is shed', () => {
  beforeEach(async () => {
    await clearDb()
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-02T06:00:00Z'))
    await db().insert(associationConfig).values({ key: 'keywords', value: JSON.stringify(['election']) })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // A stub central had not matched, then matches (a keyword edit, a promote).
  // The delivery bringing the match is shed on every queue retry, so the match
  // never reaches the bill unless the shed records it, and the heal retries only matched bills.
  it.each([
    ['keyword', { matchType: 'keyword' as const, forceAI: true }],
    ['manual', { matchType: 'manual' as const, matchProvenance: 'routine' as const }],
  ])('retries a %s match, and records it once', async (matchType, delivered) => {
    const t = testEnv()
    await seedBill({ matchType: null })
    centralHasText(true)
    vi.mocked(processBill).mockRejectedValue(Object.assign(new Error('Service Unavailable'), { status: 503 }))
    for (let attempt = 1; attempt <= 3; attempt++) {
      await processQueue([{ body: { tenantId: 'test-org', billId: BILL_ID, ...delivered }, attempts: attempt, ack: () => {}, retry: () => {} } as any], t.env, db())
    }
    expect(await row()).toMatchObject({ matchType, aiProcessedAt: null, newMatchAt: null })

    vi.mocked(processBill).mockResolvedValue(ANALYSIS as any)
    expect((await healCycle(t)).queued).toBe(1)

    const after = await row()
    expect(after).toMatchObject({ matchType, tenantSummary: ANALYSIS.summary, aiHealAttempts: 0 })
    if ('matchProvenance' in delivered) expect(after.matchProvenance).toBe(delivered.matchProvenance)
    const matched = await db().select().from(feedEvents).where(eq(feedEvents.type, 'bill_matched')).all()
    expect(matched).toHaveLength(matchType === 'keyword' ? 1 : 0)
  })

  it('leaves the match type a bill already has', async () => {
    const t = testEnv()
    await seedBill({ matchType: 'manual' })
    centralHasText(true)
    vi.mocked(processBill).mockRejectedValue(Object.assign(new Error('Service Unavailable'), { status: 503 }))
    await processQueue([{ body: { tenantId: 'test-org', billId: BILL_ID, matchType: 'keyword' }, attempts: 1, ack: () => {}, retry: () => {} } as any], t.env, db())
    expect((await row()).matchType).toBe('manual')
  })

  it('keeps the source of a match already recorded', async () => {
    const t = testEnv()
    await seedBill({ matchType: null, newMatchAt: '2026-01-01 00:00:00', matchProvenance: 'bulk' })
    centralHasText(true)
    vi.mocked(processBill).mockRejectedValue(Object.assign(new Error('Service Unavailable'), { status: 503 }))
    await processQueue([{ body: { tenantId: 'test-org', billId: BILL_ID, matchType: 'keyword', matchProvenance: 'routine' }, attempts: 1, ack: () => {}, retry: () => {} } as any], t.env, db())
    expect(await row()).toMatchObject({ matchType: 'keyword', matchProvenance: 'bulk' })
  })

    it('records no match from a shed group analysis', async () => {
    const t = testEnv()
    await seedBill({ matchType: null })
    centralHasText(true)
    vi.mocked(processBill).mockRejectedValue(Object.assign(new Error('Service Unavailable'), { status: 503 }))
    await processQueue([{ body: { tenantId: 'test-org', billId: BILL_ID, groupAnalysis: true, matchType: 'keyword' }, attempts: 1, ack: () => {}, retry: () => {} } as any], t.env, db())
    expect((await row()).matchType).toBeNull()
  })
})

describe('the AI heal and a bill that does not match', () => {
  const NOW = new Date('2026-03-02T06:00:00Z')
  const stale = '2026-03-01 00:00:00'

  beforeEach(async () => {
    await clearDb()
  })

  it('never selects an unmatched bill, in a group or out of one', async () => {
    const t = testEnv()
    await seedBill({ matchType: null, aiAttemptedAt: stale })
    // In a group, but with no tracked bill to pull it in.
    await db().insert(bills).values([
      { id: 'u1', externalId: 'ocd-bill/u1', billNumber: 'HB 1', title: 'One', state: 'ZZ', matchType: null, groupKey: 'g2', aiAttemptedAt: stale },
      { id: 'u2', externalId: 'ocd-bill/u2', billNumber: 'SB 1', title: 'Two', state: 'ZZ', matchType: null, groupKey: 'g2' },
    ] as (typeof bills.$inferInsert)[]).run()

    expect(await healStalledAiBills(t.env, db(), { now: NOW })).toEqual({ queued: 0, cappedOut: 0, remaining: 0 })
    expect(t.sent).toHaveLength(0)
    expect(await countStalledAiBills(db(), NOW)).toBe(0)
    expect((await db().select().from(bills).all()).every(b => b.aiHealAttempts === 0)).toBe(true)
  })

  it('does not report an unmatched bill at the cap as given up on', async () => {
    const t = testEnv()
    await seedBill({ matchType: null, aiAttemptedAt: stale, aiHealAttempts: HEAL_MAX_ATTEMPTS })
    expect((await healStalledAiBills(t.env, db(), { now: NOW })).cappedOut).toBe(0)
  })

  it('still selects a matched bill, and an unmatched one its group pulls in', async () => {
    const t = testEnv()
    await seedBill({ aiAttemptedAt: stale })
    await db().insert(bills).values([
      { id: 'p1', externalId: 'ocd-bill/p1', billNumber: 'HB 2', title: 'Pulled', state: 'ZZ', matchType: null, groupKey: 'g3', aiAttemptedAt: stale },
      { id: 'p2', externalId: 'ocd-bill/p2', billNumber: 'SB 2', title: 'Tracked', state: 'ZZ', matchType: 'manual', groupKey: 'g3' },
    ] as (typeof bills.$inferInsert)[]).run()

    expect((await healStalledAiBills(t.env, db(), { now: NOW })).queued).toBe(2)
    expect(t.sent).toEqual(expect.arrayContaining([
      { tenantId: 'test-org', billId: BILL_ID, forceAI: true },
      { tenantId: 'test-org', billId: 'ocd-bill/p1', forceAI: true, groupAnalysis: true },
    ]))
  })
})
