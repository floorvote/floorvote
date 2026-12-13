import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { clearDb, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig, bills, calendarEvents, feedEvents } from '../../src/db/schema'
import { processCentralNotification, processQueue, shedRetryDelay } from '../../src/queue/processor'
import { countStalledAiBills, healStalledAiBills } from '../../src/lib/healStalledAi'
import { processBill } from '../../src/lib/llm'
import type { TenantQueueMessage } from '../../src/types'

// A bill the instance has never stored, delivered while the AI provider sheds
// every analysis (#1189). The shed used to throw before the bill's row existed,
// so the shed record had nothing to stamp, the hourly heal could not see the
// bill, and once the queue's retries ran out the message was dead-lettered and
// the bill was gone. Now the delivery stores the bill, unanalyzed, before it
// asks for the retry.

vi.mock('../../src/lib/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/llm')>()
  return { ...actual, processBill: vi.fn() }
})

const BILL_ID = 'ocd-bill/test-uuid-00000000-0003'
const ANALYSIS = { summary: 'Changes how ballots are counted', tags: [], relevanceScore: 7 }
const SHED = () => Object.assign(new Error('This model is currently experiencing high demand.'), { status: 503 })

const centralBill = {
  billId: BILL_ID,
  sessionId: 'zz:2027',
  state: 'ZZ',
  number: 'HB 43',
  title: 'Election Administration Act',
  abstract: 'An act relating to election administration',
  status: 'introduced',
  statusDate: '2027-01-02',
  updatedAt: '2027-01-02T12:00:00Z',
  stateUrl: 'https://legislature.example/bills/HB43',
  textHash: 'hash-43',
  textR2Key: 'bills/test-uuid-00000000-0003/ver-001.html',
  providerData: null,
  texts: [{ docId: 'ver-43', note: 'Introduced', date: '2027-01-02', links: [{ url: 'https://legislature.example/HB43.html', mediaType: 'text/html' }] }],
  documents: [],
  actions: [{ description: 'Introduced', date: '2027-01-02', chamber: 'lower', classification: ['introduction'], order: 1 }],
  sponsors: [],
  votes: [],
  relatedBills: [],
}

// What central sends when a full pass first matches the bill for this instance.
const NEW_MATCH: TenantQueueMessage = { tenantId: 'test-org', billId: BILL_ID, matchType: 'keyword', matchProvenance: 'routine' }

const HOUR = 60 * 60 * 1000
const db = () => getDb(env.DB)

function testEnv() {
  const sent: TenantQueueMessage[] = []
  return {
    sent,
    env: {
      ...env,
      TENANT_ID: 'test-org',
      CENTRAL_API_URL: 'https://central.test',
      BILL_QUEUE: { send: async (m: TenantQueueMessage) => { sent.push(m) }, sendBatch: async () => {} },
    } as any,
  }
}

/** One delivery through the queue consumer, as the queue hands it over. */
async function deliver(t: ReturnType<typeof testEnv>, body: TenantQueueMessage, attempts: number) {
  const outcome = { acked: false, retried: [] as number[] }
  await processQueue([{
    body,
    attempts,
    ack: () => { outcome.acked = true },
    retry: (opts?: { delaySeconds?: number }) => { outcome.retried.push(opts?.delaySeconds ?? 0) },
  } as any], t.env, db())
  return outcome
}

const row = () => db().select().from(bills).where(eq(bills.externalId, BILL_ID)).get()
const events = (type: string) => db().select().from(feedEvents).where(eq(feedEvents.type, type as never)).all()

describe('a bill the instance has never stored, whose first analysis is shed', () => {
  beforeEach(async () => {
    await clearDb()
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-03T04:00:00Z'))
    await db().insert(associationConfig).values({ key: 'keywords', value: JSON.stringify(['election']) })
    stubFetch((url) => url.includes('/text')
      ? new Response(JSON.stringify({ type: 'html', content: '<p>Bill text</p>' }))
      : new Response(JSON.stringify(centralBill)))
    vi.mocked(processBill).mockRejectedValue(SHED())
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is stored unanalyzed, with its match and its source, and the delivery is still retried with the usual backoff', async () => {
    const t = testEnv()
    const outcome = await deliver(t, NEW_MATCH, 1)

    expect(outcome).toEqual({ acked: false, retried: [shedRetryDelay(60, 1)] })
    const stored = await row()
    expect(stored).toMatchObject({
      billNumber: 'HB 43',
      matchType: 'keyword',
      matchProvenance: 'routine',
      providerUpdatedAt: centralBill.updatedAt,
      aiProcessedAt: null,
      newMatchAt: null,
      // Never the text hash: the retry must not dedup itself into silence.
      lastAiTextHash: null,
    })
    expect(stored!.aiAttemptedAt).not.toBeNull()
    expect(stored!.aiError).toContain('attempt 1')
    // Not news yet: no match event, no new-matches row, nothing on the feed.
    expect(await db().select().from(feedEvents).all()).toEqual([])
  })

  it('is counted as stalled and analyzed by the hourly heal once the queue gives up, and flagged as a new match once, with its source', async () => {
    const t = testEnv()
    for (let attempt = 1; attempt <= 4; attempt++) await deliver(t, NEW_MATCH, attempt)
    // The fourth attempt is dead-lettered. The bill is still on the instance.

    vi.setSystemTime(Date.now() + 2 * HOUR)
    expect(await countStalledAiBills(db(), new Date())).toBe(1)

    vi.mocked(processBill).mockResolvedValue(ANALYSIS as any)
    expect((await healStalledAiBills(t.env, db(), { now: new Date() })).queued).toBe(1)
    expect(t.sent).toEqual([expect.objectContaining({ billId: BILL_ID, forceAI: true })])
    for (const msg of t.sent) await processCentralNotification(msg, t.env, db())

    const healed = await row()
    expect(healed).toMatchObject({ matchType: 'keyword', matchProvenance: 'routine', tenantSummary: ANALYSIS.summary, aiError: null, aiAttemptedAt: null })
    expect(healed!.newMatchAt).not.toBeNull()
    const matched = await events('bill_matched')
    expect(matched).toHaveLength(1)
    expect(JSON.parse(matched[0].metadata!)).toEqual({ matchProvenance: 'routine' })
    expect(await countStalledAiBills(db(), new Date())).toBe(0)
  })

  it('is analyzed and flagged as a new match once, with its source, when the queue\'s retry gets through', async () => {
    const t = testEnv()
    await deliver(t, NEW_MATCH, 1)

    vi.mocked(processBill).mockResolvedValue(ANALYSIS as any)
    expect(await deliver(t, NEW_MATCH, 2)).toEqual({ acked: true, retried: [] })

    // The model ran again: the stored row held no text hash to dedup on.
    expect(processBill).toHaveBeenCalledTimes(2)
    const analyzed = await row()
    expect(analyzed).toMatchObject({ tenantSummary: ANALYSIS.summary, lastAiTextHash: centralBill.textHash, aiError: null, matchProvenance: 'routine' })
    const flaggedAt = analyzed!.newMatchAt
    expect(flaggedAt).not.toBeNull()
    expect((await events('bill_matched')).map(e => JSON.parse(e.metadata!))).toEqual([{ matchProvenance: 'routine' }])

    // A later forced analysis is not news again.
    vi.setSystemTime(Date.now() + HOUR)
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, forceAI: true }, t.env, db())
    expect(await events('bill_matched')).toHaveLength(1)
    expect((await row())!.newMatchAt).toBe(flaggedAt)
  })

  it('announces no update or hearing on the retry that a first delivery would not have', async () => {
    const t = testEnv()
    const hearing = { identityKey: '43|cmte', date: '2027-01-20', time: '09:00:00', location: 'Room 1', description: 'Committee hearing', eventHash: 'h43' }
    const message: TenantQueueMessage = {
      ...NEW_MATCH,
      changes: [{ changeType: 'action_added', oldValue: null, newValue: 'Introduced', detail: '2027-01-02', detectedAt: '2027-01-03 03:59:00' }],
      calendar: { events: [hearing], changes: [{ changeType: 'hearing_added', ...hearing }] },
    }
    await deliver(t, message, 1)
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as any)
    await deliver(t, message, 2)

    expect(await db().select().from(calendarEvents).all()).toHaveLength(1)
    expect(await events('bill_updated')).toEqual([])
    expect(await events('hearing_added')).toEqual([])
    expect(await events('bill_matched')).toHaveLength(1)
  })

  it('still writes nothing but the shed record for a bill the instance already holds', async () => {
    const t = testEnv()
    await db().insert(bills).values({
      id: 'bill-43', externalId: BILL_ID, billNumber: 'HB 43', title: 'Old title', state: 'ZZ',
      matchType: 'keyword', providerUpdatedAt: '2027-01-01T00:00:00Z',
    } as typeof bills.$inferInsert).run()

    expect((await deliver(t, NEW_MATCH, 1)).retried).toEqual([shedRetryDelay(60, 1)])
    expect(await row()).toMatchObject({ title: 'Old title', providerUpdatedAt: '2027-01-01T00:00:00Z', aiProcessedAt: null })
    expect((await row())!.aiError).toContain('attempt 1')
  })

  it('stores the bill as manual and retries with no delay when an interactive promote sheds on both tiers', async () => {
    const t = testEnv()
    const outcome = await deliver(t, { tenantId: 'test-org', billId: BILL_ID, matchType: 'manual', interactive: true }, 1)

    expect(outcome).toEqual({ acked: false, retried: [0] })
    // Priority, then the standard fallback.
    expect(processBill).toHaveBeenCalledTimes(2)
    expect(await row()).toMatchObject({ billNumber: 'HB 43', matchType: 'manual', aiProcessedAt: null, newMatchAt: null, lastAiTextHash: null })
    expect((await row())!.aiError).toContain('attempt 1')
  })

  describe('two deliveries of the bill racing each other', () => {
    // Holds every analysis until the test lets the shed through, so each delivery reads the
    // instance as holding no row before either one commits.
    function gateAnalyses() {
      let open!: () => void
      const gate = new Promise<void>(resolve => { open = resolve })
      vi.mocked(processBill).mockImplementation(async () => { await gate; throw SHED() })
      return open
    }
    const untilAnalysisStarts = async (calls: number) => {
      for (let i = 0; i < 200 && vi.mocked(processBill).mock.calls.length < calls; i++) await new Promise(r => setTimeout(r, 5))
      expect(processBill).toHaveBeenCalledTimes(calls)
    }

    it('keeps one row and retries both with the shed backoff, the row stamped, when both shed', async () => {
      const t = testEnv()
      const open = gateAnalyses()
      const first = deliver(t, NEW_MATCH, 1)
      const second = deliver(t, NEW_MATCH, 1)
      await untilAnalysisStarts(2)
      open()

      expect(await Promise.all([first, second])).toEqual([
        { acked: false, retried: [shedRetryDelay(60, 1)] },
        { acked: false, retried: [shedRetryDelay(60, 1)] },
      ])
      expect(await db().select().from(bills).all()).toHaveLength(1)
      const stored = await row()
      expect(stored!.matchType).toBe('keyword')
      expect(stored!.aiAttemptedAt).not.toBeNull()
      expect(stored!.aiError).toContain('attempt 1')
    })

    it('stamps the match on a stub another delivery stored first, so the bill counts as stalled', async () => {
      const t = testEnv()
      const open = gateAnalyses()
      const matching = deliver(t, NEW_MATCH, 1)
      await untilAnalysisStarts(1)
      // The stub-only delivery of the same bill lands while the matching one waits on the model.
      expect(await deliver(t, { tenantId: 'test-org', billId: BILL_ID, stubOnly: true }, 1)).toEqual({ acked: true, retried: [] })
      expect(await row()).toMatchObject({ matchType: null })
      open()

      expect(await matching).toEqual({ acked: false, retried: [shedRetryDelay(60, 1)] })
      expect(await row()).toMatchObject({ matchType: 'keyword', matchProvenance: 'routine', aiProcessedAt: null })
      vi.setSystemTime(Date.now() + 2 * HOUR)
      expect(await countStalledAiBills(db(), new Date())).toBe(1)
    })
  })
})
