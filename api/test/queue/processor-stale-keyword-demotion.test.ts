// A delivery that carries an explicit `matchType: null` says central no longer matches the bill
// for this tenant. The tenant used to keep the stored 'keyword' label, so the bill stayed listed as
// tracked, with an analysis that never re-ran (AI is gated on the derived match type). The processor
// now applies the same rule as the admin keyword resync: a stale keyword bill with no engagement and
// no priority goes to null (monitored only) and loses its analysis; one with engagement or a priority becomes 'manual', and
// central is told.
//
// `matchType: undefined` (a tenant-side re-queue), a group analysis, and a 'manual' bill are never
// touched.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { clearDb, seedBill, seedUser, seedComment, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { processCentralNotification } from '../../src/queue/processor'
import { bills, feedEvents, memberVotes, officialPositions, comments, notes } from '../../src/db/schema'
import { legacyHandle } from '../../../shared/billHandle'
import type { TenantQueueMessage } from '../../src/types'

vi.mock('../../src/lib/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/llm')>()
  return {
    ...actual,
    processBill: vi.fn().mockResolvedValue({ summary: 'Fresh summary', tags: ['Other'], relevanceScore: 5 }),
  }
})

const EXTERNAL_ID = 'bill:4410'
const VERSION = '2026-05-21T00:00:00Z'
const STALE_SUMMARY = 'Stale summary from the old match'

const testEnv = { ...env, TENANT_ID: 'test-org', CENTRAL_API_URL: 'https://central.test' }

function centralBill(over: Record<string, unknown> = {}) {
  return {
    billId: EXTERNAL_ID,
    sessionId: 'ri:2026',
    sessionName: '2026 Regular Session',
    state: 'RI',
    number: 'HB 4410',
    title: 'Parking Meter Rates Act',
    abstract: 'An act relating to parking meter rates',
    status: 'introduced',
    statusDate: '2026-05-01',
    updatedAt: VERSION,
    stateUrl: 'https://state.example/HB4410',
    textHash: 'hash-one',
    textR2Key: 'bills/4410/ver-1.html',
    texts: [{ docId: 'doc-1', note: 'Introduced', date: '2026-05-01', links: [{ url: 'https://state.example/HB4410.html', mediaType: 'text/html' }] }],
    actions: [{ description: 'Introduced in House', date: '2026-05-01', chamber: 'lower', classification: [], order: 1 }],
    sponsors: [{ name: 'Jane Smith', party: 'D', role: 'Representative', primary: true, personId: 'p1', url: null }],
    votes: [],
    relatedBills: [],
    ...over,
  }
}

type MatchTypeCall = { url: string; updates: Array<{ externalId: string; matchType: 'manual' | null }> }

/** Central serves the bill and answers the match-type update, unless `matchTypeStatus` says to fail it. */
function stubCentral(opts: { bill?: Record<string, unknown>; matchTypeStatus?: number | 'throw' } = {}) {
  const calls: MatchTypeCall[] = []
  const spy = stubFetch((url, init) => {
    if (url.includes('/admin/update-bill-match-types/')) {
      calls.push({ url, updates: JSON.parse(String(init?.body)).updates })
      if (opts.matchTypeStatus === 'throw') throw new TypeError('central unreachable')
      return new Response('{}', { status: opts.matchTypeStatus ?? 200 })
    }
    if (url.includes('/text')) return new Response(JSON.stringify({ type: 'html', content: '<p>Text</p>' }), { status: 200 })
    return new Response(JSON.stringify(centralBill(opts.bill)), { status: 200 })
  })
  return { calls, spy }
}

/** A bill the tenant holds, analyzed, at the version central still serves. */
async function seedHeldBill(over: Parameters<typeof seedBill>[0] = {}) {
  return seedBill({
    externalId: EXTERNAL_ID,
    title: 'Parking Meter Rates Act',
    billNumber: 'HB 4410',
    matchType: 'keyword',
    aiProcessedAt: '2026-05-22 00:00:00',
    providerUpdatedAt: VERSION,
    tenantSummary: STALE_SUMMARY,
    ...over,
  })
}

const row = (id: string) => getDb(env.DB).select().from(bills).where(eq(bills.id, id)).get()
const deliver = (msg: Partial<TenantQueueMessage>, e: object = testEnv) =>
  processCentralNotification({ tenantId: 'test-org', billId: EXTERNAL_ID, ...msg } as TenantQueueMessage, e as any, getDb(env.DB))

describe('a delivery with matchType null for a bill held as keyword', () => {
  beforeEach(async () => {
    await clearDb()
    vi.clearAllMocks()
  })

  describe('with no engagement and no priority', () => {
    it('demotes it to null (monitored only), with the version unchanged', async () => {
      const id = await seedHeldBill()
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      const after = await row(id)
      expect(after?.matchType).toBeNull()
      // Central's own answer is already null; it is told only of a protect.
      expect(calls).toHaveLength(0)
    })

    it('demotes it when the version also changed', async () => {
      const id = await seedHeldBill()
      stubCentral({ bill: { updatedAt: '2026-06-09T16:45:00Z', textHash: 'hash-two' } })

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBeNull()
      const { processBill } = await import('../../src/lib/llm')
      expect(processBill).not.toHaveBeenCalled()
    })

    it('demotes it on a stale delivery, one that read an older version than the one stored', async () => {
      const id = await seedHeldBill({ providerUpdatedAt: '2026-08-01T00:00:00Z' })
      stubCentral()

      await deliver({ matchType: null })

      const after = await row(id)
      expect(after?.matchType).toBeNull()
      // The stale version stored nothing else.
      expect(after?.providerUpdatedAt).toBe('2026-08-01T00:00:00Z')
      const { processBill } = await import('../../src/lib/llm')
      expect(processBill).not.toHaveBeenCalled()
    })

    it('demotes it on a stub-only delivery', async () => {
      const id = await seedHeldBill()
      stubCentral()

      await deliver({ matchType: null, stubOnly: true })

      expect((await row(id))?.matchType).toBeNull()
    })

    it('demotes it on a metadata-only delivery', async () => {
      const id = await seedHeldBill()
      stubCentral()

      await deliver({ matchType: null, metadataOnly: true })

      expect((await row(id))?.matchType).toBeNull()
    })

    it('clears its analysis and does not run AI again', async () => {
      const id = await seedHeldBill({ tags: ['Parking'], relevanceScore: 8 })
      await getDb(env.DB).update(bills).set({
        claimSources: '[{"claim":"c","quote":"q","status":"exact"}]', claimSourcesDocId: 'doc-1', claimSourcesTextHash: 'hash-1',
        lastAiTextHash: 'hash-1', lastAiTextDocId: 'doc-1', aiSkipReason: 'too_large', aiAttemptedAt: '2026-05-22 00:00:00',
        aiError: 'outage', aiHealAttempts: 2,
      }).where(eq(bills.id, id))
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      const after = await row(id)
      expect(after).toMatchObject({
        matchType: null, tenantSummary: null, relevanceScore: null, tags: '[]', claimSources: null, claimSourcesDocId: null,
        claimSourcesTextHash: null, aiProcessedAt: null, lastAiTextHash: null, lastAiTextDocId: null, aiSkipReason: null,
        aiAttemptedAt: null, aiError: null, aiHealAttempts: 0,
      })
      const { processBill } = await import('../../src/lib/llm')
      expect(processBill).not.toHaveBeenCalled()
      expect(calls).toHaveLength(0)
      expect(await getDb(env.DB).select().from(feedEvents).all()).toEqual([])
    })

    it('demotes it on a demo tenant too', async () => {
      const id = await seedHeldBill()
      stubCentral()

      await deliver({ matchType: null }, { ...testEnv, DEMO_MODE: 'true' })

      expect((await row(id))?.matchType).toBeNull()
    })

    it('is idempotent: a second delivery changes nothing', async () => {
      const id = await seedHeldBill()
      const { calls } = stubCentral()

      await deliver({ matchType: null })
      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBeNull()
      expect(calls).toHaveLength(0)
    })
  })

  describe('with engagement or a priority', () => {
    it('protects a bill with a member vote as manual and tells central', async () => {
      const id = await seedHeldBill()
      const userId = await seedUser({ email: 'voter@example.com' })
      await getDb(env.DB).insert(memberVotes).values({ id: crypto.randomUUID(), billId: id, userId, position: 'support' })
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBe('manual')
      expect(calls).toHaveLength(1)
      expect(calls[0].updates).toEqual([{ externalId: legacyHandle(EXTERNAL_ID), matchType: 'manual' }])
    })

    it('protects a bill with an official position as manual', async () => {
      const id = await seedHeldBill()
      const userId = await seedUser({ email: 'admin@example.com', role: 'admin' })
      await getDb(env.DB).insert(officialPositions).values({ id: crypto.randomUUID(), billId: id, position: 'support', setBy: userId })
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBe('manual')
      expect(calls[0].updates[0].matchType).toBe('manual')
    })

    it('protects a bill with a live comment as manual', async () => {
      const id = await seedHeldBill()
      const userId = await seedUser({ email: 'commenter@example.com' })
      await seedComment(id, userId)
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBe('manual')
      expect(calls[0].updates[0].matchType).toBe('manual')
    })

    it('protects a bill with a non-empty note as manual', async () => {
      const id = await seedHeldBill()
      const userId = await seedUser({ email: 'noter@example.com' })
      await getDb(env.DB).insert(notes).values({ id: crypto.randomUUID(), billId: id, userId, content: 'Watch the amendment' })
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBe('manual')
      expect(calls[0].updates[0].matchType).toBe('manual')
    })

    it('protects a bill with a priority and nothing else as manual', async () => {
      const id = await seedHeldBill({ priority: 'high' })
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      const after = await row(id)
      expect(after?.matchType).toBe('manual')
      expect(after?.priority).toBe('high')
      expect(calls[0].updates[0].matchType).toBe('manual')
    })

    it('does not count a deleted comment as engagement', async () => {
      const id = await seedHeldBill()
      const userId = await seedUser({ email: 'deleter@example.com' })
      const commentId = await seedComment(id, userId)
      await getDb(env.DB).update(comments).set({ deletedAt: '2026-05-23 00:00:00', deletedBy: userId }).where(eq(comments.id, commentId))
      stubCentral()

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBeNull()
    })

    it('does not count an empty note as engagement', async () => {
      const id = await seedHeldBill()
      const userId = await seedUser({ email: 'emptynote@example.com' })
      await getDb(env.DB).insert(notes).values({ id: crypto.randomUUID(), billId: id, userId, content: '' })
      stubCentral()

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBeNull()
    })

    it("counts only the delivered bill's own engagement", async () => {
      const id = await seedHeldBill()
      const otherId = await seedBill({ externalId: 'bill:4411', title: 'Other Bill', billNumber: 'HB 4411', matchType: 'keyword' })
      const userId = await seedUser({ email: 'other@example.com' })
      await getDb(env.DB).insert(memberVotes).values({ id: crypto.randomUUID(), billId: otherId, userId, position: 'oppose' })
      stubCentral()

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBeNull()
      expect((await row(otherId))?.matchType).toBe('keyword')
    })

    it.each([
      ['an unreachable central', 'throw' as const],
      ['a central that answers with an error', 500 as const],
    ])('still protects the bill and completes the delivery with %s', async (_label, matchTypeStatus) => {
      const id = await seedHeldBill({ priority: 'low' })
      const { calls } = stubCentral({ matchTypeStatus })
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      await expect(deliver({ matchType: null })).resolves.toBeUndefined()

      expect((await row(id))?.matchType).toBe('manual')
      expect(calls).toHaveLength(1)
      // Logged, not thrown.
      expect(errorSpy.mock.calls.length + warnSpy.mock.calls.length).toBeGreaterThan(0)
      errorSpy.mockRestore()
      warnSpy.mockRestore()
    })
  })

  describe('and the delivery brings a new version', () => {
    const NEW_VERSION = { updatedAt: '2026-06-09T16:45:00Z', textHash: 'hash-two' }

    it('analyzes a bill it protects as manual on that version, so the summary is not left stale', async () => {
      const id = await seedHeldBill({ priority: 'high' })
      stubCentral({ bill: NEW_VERSION })

      await deliver({ matchType: null })

      const after = await row(id)
      expect(after?.matchType).toBe('manual')
      const { processBill } = await import('../../src/lib/llm')
      expect(processBill).toHaveBeenCalledTimes(1)
      expect(after?.tenantSummary).toBe('Fresh summary')
      expect(after?.lastAiTextHash).toBe('hash-two')
    })

    it('then skips the unchanged version on the next manual delivery', async () => {
      const id = await seedHeldBill({ priority: 'high' })
      stubCentral({ bill: NEW_VERSION })

      await deliver({ matchType: null })
      await deliver({ matchType: 'manual' })

      const { processBill } = await import('../../src/lib/llm')
      expect(processBill).toHaveBeenCalledTimes(1)
      expect((await row(id))?.tenantSummary).toBe('Fresh summary')
    })

    it('R1: still analyzes the version when the AI is shed on the protecting delivery and the message is retried', async () => {
      const id = await seedHeldBill({ priority: 'high' })
      stubCentral({ bill: NEW_VERSION })
      const { processBill } = await import('../../src/lib/llm')
      vi.mocked(processBill).mockRejectedValueOnce(Object.assign(new Error('Service Unavailable'), { status: 503 }))

      await expect(deliver({ matchType: null })).rejects.toMatchObject({ message: 'AI gateway shed — will redeliver' })
      expect((await row(id))?.matchType).toBe('manual')

      await deliver({ matchType: null })

      expect(processBill).toHaveBeenCalledTimes(2)
      expect((await row(id))?.tenantSummary).toBe('Fresh summary')
    })

    it('R2: analyzes the next version when central never learned of the protect and still sends null', async () => {
      const id = await seedHeldBill({ priority: 'high' })
      const { calls } = stubCentral({ bill: NEW_VERSION, matchTypeStatus: 500 })
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await deliver({ matchType: null })
      const { processBill } = await import('../../src/lib/llm')
      expect(calls).toHaveLength(1)
      vi.mocked(processBill).mockClear()
      stubCentral({ bill: { updatedAt: '2026-07-01T00:00:00Z', textHash: 'hash-three' }, matchTypeStatus: 500 })

      await deliver({ matchType: null })

      expect(processBill).toHaveBeenCalledTimes(1)
      expect((await row(id))?.lastAiTextHash).toBe('hash-three')
    })

    it("analyzes a bill stored as 'manual' that central sends with matchType null and a new version", async () => {
      const id = await seedHeldBill({ matchType: 'manual' })
      const { calls } = stubCentral({ bill: NEW_VERSION })

      await deliver({ matchType: null })

      const { processBill } = await import('../../src/lib/llm')
      expect(processBill).toHaveBeenCalledTimes(1)
      const after = await row(id)
      expect(after?.matchType).toBe('manual')
      expect(after?.tenantSummary).toBe('Fresh summary')
      expect(calls).toHaveLength(0)
    })

    it("does not analyze a 'manual' bill sent null when its text did not change", async () => {
      const id = await seedHeldBill({ matchType: 'manual' })
      await getDb(env.DB).update(bills).set({ lastAiTextHash: 'hash-one' }).where(eq(bills.id, id))
      stubCentral({ bill: { updatedAt: '2026-06-09T16:45:00Z' } })

      await deliver({ matchType: null })

      const { processBill } = await import('../../src/lib/llm')
      expect(processBill).not.toHaveBeenCalled()
    })

    it('runs no AI for a demoted bill', async () => {
      const id = await seedHeldBill()
      stubCentral({ bill: NEW_VERSION })

      await deliver({ matchType: null })

      const after = await row(id)
      expect(after?.matchType).toBeNull()
      expect(after?.tenantSummary).toBeNull()
      const { processBill } = await import('../../src/lib/llm')
      expect(processBill).not.toHaveBeenCalled()
    })

    it('runs no AI for a protected bill whose text did not change', async () => {
      const id = await seedHeldBill({ priority: 'high' })
      await getDb(env.DB).update(bills).set({ lastAiTextHash: 'hash-one' }).where(eq(bills.id, id))
      stubCentral({ bill: { updatedAt: '2026-06-09T16:45:00Z' } })

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBe('manual')
      const { processBill } = await import('../../src/lib/llm')
      expect(processBill).not.toHaveBeenCalled()
    })
  })

  describe('and the bill is not a stale keyword bill', () => {
    it("never touches a 'manual' bill, with or without engagement", async () => {
      const id = await seedHeldBill({ matchType: 'manual' })
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBe('manual')
      expect(calls).toHaveLength(0)
    })

    it('leaves a bill central still matches as keyword unchanged', async () => {
      const id = await seedHeldBill()
      const { calls } = stubCentral()

      await deliver({ matchType: 'keyword' })

      expect((await row(id))?.matchType).toBe('keyword')
      expect(calls).toHaveLength(0)
    })

    it('changes nothing when matchType is undefined (a tenant-side re-queue)', async () => {
      const id = await seedHeldBill()
      const { calls } = stubCentral()

      await deliver({ forceMetadata: true })

      expect((await row(id))?.matchType).toBe('keyword')
      expect(calls).toHaveLength(0)
    })

    it('changes nothing for a group analysis', async () => {
      const id = await seedHeldBill()
      const { calls } = stubCentral()

      await deliver({ matchType: null, groupAnalysis: true })

      expect((await row(id))?.matchType).toBe('keyword')
      expect(calls).toHaveLength(0)
    })

    it('leaves an already-unmatched bill unmatched without telling central', async () => {
      const id = await seedHeldBill({ matchType: null })
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      expect((await row(id))?.matchType).toBeNull()
      expect(calls).toHaveLength(0)
    })

    it('tells central nothing for a bill the tenant does not hold yet', async () => {
      const { calls } = stubCentral()

      await deliver({ matchType: null })

      expect(calls).toHaveLength(0)
    })
  })
})
