import { describe, it, expect, vi, beforeEach } from 'vitest'
import { env, SELF } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { app } from '../../src/index'
import { clearDb, seedBill, seedSession, seedUser } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig, bills, feedEvents, memberVotes, teamEvents } from '../../src/db/schema'
import { syncIdenticalCompanions } from '../../src/lib/companionGroups'

// A bill that stops being tracked loses its analysis (#1296), so "analyzed and untracked" is not a state an
// instance can reach. Three paths untrack a bill: the keyword resync, central's `matchType: null` (the queue
// processor, tested in processor-stale-keyword-demotion.test.ts), and a group split that leaves a pulled
// companion with no tracked bill.

vi.mock('../../src/lib/centralFetch', () => ({
  centralFetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }),
}))
vi.mock('../../src/lib/email', () => ({ sendMagicLink: vi.fn().mockResolvedValue(undefined) }))

const db = () => getDb(env.DB)
const row = (id: string) => db().select().from(bills).where(eq(bills.id, id)).get()

/** The analysis columns a bill carries once the model has read it. */
const ANALYSIS = {
  tenantSummary: 'Changes how ballots are counted.',
  relevanceScore: 9,
  tags: ['Elections'],
  aiProcessedAt: '2026-10-01 00:00:00',
}

/** An analyzed bill, with the columns `seedBill` has no option for filled in too. */
async function seedAnalyzed(over: Parameters<typeof seedBill>[0] = {}) {
  const id = await seedBill({ ...ANALYSIS, ...over })
  await db().update(bills).set({
    claimSources: JSON.stringify([{ claim: 'Counts ballots', quote: 'ballots shall be counted', status: 'exact' }]),
    claimSourcesDocId: 'doc-1',
    claimSourcesTextHash: 'hash-1',
    lastAiTextHash: 'hash-1',
    lastAiTextDocId: 'doc-1',
    aiSkipReason: 'too_large',
    aiAttemptedAt: '2026-10-01 00:00:00',
    aiError: 'provider outage',
    aiHealAttempts: 2,
    affectedCitations: JSON.stringify(['Title 17, Section 3']),
  }).where(eq(bills.id, id))
  return id
}

/** What is left of an analysis, for a cleared bill to read as unanalyzed. */
const analysisOf = (b: NonNullable<Awaited<ReturnType<typeof row>>>) => ({
  matchType: b.matchType,
  tenantSummary: b.tenantSummary,
  relevanceScore: b.relevanceScore,
  tags: b.tags,
  claimSources: b.claimSources,
  claimSourcesDocId: b.claimSourcesDocId,
  claimSourcesTextHash: b.claimSourcesTextHash,
  aiProcessedAt: b.aiProcessedAt,
  lastAiTextHash: b.lastAiTextHash,
  lastAiTextDocId: b.lastAiTextDocId,
  aiSkipReason: b.aiSkipReason,
  aiAttemptedAt: b.aiAttemptedAt,
  aiError: b.aiError,
  aiHealAttempts: b.aiHealAttempts,
  affectedCitations: b.affectedCitations,
})
const CLEARED = {
  tenantSummary: null, relevanceScore: null, tags: '[]', claimSources: null, claimSourcesDocId: null,
  claimSourcesTextHash: null, aiProcessedAt: null, lastAiTextHash: null, lastAiTextDocId: null,
  aiSkipReason: null, aiAttemptedAt: null, aiError: null, aiHealAttempts: 0, affectedCitations: '[]',
}

describe('POST /admin/keyword-resync clears the analysis of a bill it stops tracking', () => {
  let cookie: string
  const resync = () => app.request('/api/admin/keyword-resync', { method: 'POST', headers: { Cookie: cookie } },
    { ...env, BILL_QUEUE: { sendBatch: vi.fn().mockResolvedValue(undefined) } })

  beforeEach(async () => {
    await clearDb()
    await db().delete(associationConfig)
    await db().insert(associationConfig).values({ key: 'keywords', value: JSON.stringify(['tax']) })
    cookie = `session=${await seedSession(await seedUser({ role: 'admin', email: 'admin@example.com' }))}`
  })

  it('leaves a bill that no longer matches monitored only and unanalyzed', async () => {
    const id = await seedAnalyzed({ externalId: 'legiscan:1', title: 'Ballot Counting Act', matchType: 'keyword' })

    expect((await resync()).status).toBe(200)

    expect(analysisOf((await row(id))!)).toEqual({ matchType: null, ...CLEARED })
  })

  it('keeps the analysis of an engaged bill and makes it manual', async () => {
    const id = await seedAnalyzed({ externalId: 'legiscan:2', title: 'Ballot Counting Act', matchType: 'keyword' })
    const userId = await seedUser({ email: 'voter@example.com' })
    await db().insert(memberVotes).values({ id: crypto.randomUUID(), billId: id, userId, position: 'support' })
    const before = analysisOf((await row(id))!)

    await resync()

    expect(analysisOf((await row(id))!)).toEqual({ ...before, matchType: 'manual' })
  })

  it('keeps the analysis of a prioritized bill and makes it manual', async () => {
    const id = await seedAnalyzed({ externalId: 'legiscan:3', title: 'Ballot Counting Act', matchType: 'keyword', priority: 'low' })
    const before = analysisOf((await row(id))!)

    await resync()

    expect(analysisOf((await row(id))!)).toEqual({ ...before, matchType: 'manual' })
  })

  it('records no feed event or team event, and queues nothing for the digest', async () => {
    await seedAnalyzed({ externalId: 'legiscan:4', title: 'Ballot Counting Act', matchType: 'keyword' })
    const events = async () => [(await db().select().from(feedEvents).all()).length, (await db().select().from(teamEvents).all()).length]

    await resync()

    expect(await events()).toEqual([0, 0])
  })

  it("drops the cleared bill's tags from its group's tags", async () => {
    // The stale bill leads its group (further along), so the group's tags are its own.
    const stale = await seedAnalyzed({ id: 'a190', billNumber: 'A190', state: 'NJ', externalId: 'legiscan:190', title: 'Ballot Counting Act', matchType: 'keyword', statusRank: 300 })
    const other = await seedBill({ id: 'b1713', billNumber: 'S1713', state: 'NJ', externalId: 'legiscan:1713', title: 'Tax Credit Act', matchType: 'manual' })
    await syncIdenticalCompanions(db(), 'legiscan:1713', [{ sastBillId: 190, kind: 'identical' }])
    expect((await row(other))!.groupTags).toBe('["Elections"]')

    await resync()

    expect((await row(stale))!.matchType).toBeNull()
    expect((await row(other))!.groupTags).toBe('[]')
    expect((await row(stale))!.groupTags).toBe('[]')
  })

  it('sorts a cleared bill as unscored in the relevance sort', async () => {
    const stale = await seedAnalyzed({ externalId: 'legiscan:5', title: 'Ballot Counting Act', billNumber: 'HB 5', matchType: 'keyword' })
    const scored = await seedBill({ externalId: 'legiscan:6', title: 'Tax Credit Act', billNumber: 'HB 6', matchType: 'keyword', relevanceScore: 3, aiProcessedAt: '2026-10-01 00:00:00' })

    await resync()

    const res = await SELF.fetch('https://x/api/bills?sort=relevance&dir=desc', { headers: { Cookie: cookie } })
    const body = await res.json() as { bills: Array<{ id: string; relevanceScore: number | null }> }
    expect(body.bills.map(b => [b.id, b.relevanceScore])).toEqual([[scored, 3], [stale, null]])
  })
})

describe('a group split clears a pulled companion left with no tracked bill', () => {
  const link = (handle: string, ...others: number[]) =>
    syncIdenticalCompanions(db(), handle, others.map(sastBillId => ({ sastBillId, kind: 'identical' })))

  beforeEach(async () => {
    await clearDb()
    // A190 is tracked. S1713 and S1714 didn't match, and were pulled in by the group.
    await seedAnalyzed({ id: 'a190', billNumber: 'A190', state: 'NJ', externalId: 'legiscan:190', matchType: 'keyword', tags: ['Elections'] })
    await seedAnalyzed({ id: 'b1713', billNumber: 'S1713', state: 'NJ', externalId: 'legiscan:1713', matchType: null, tags: ['Taxes'] })
    await seedAnalyzed({ id: 'c1714', billNumber: 'S1714', state: 'NJ', externalId: 'legiscan:1714', matchType: null, tags: ['Taxes'] })
    await link('legiscan:1713', 190)
    await link('legiscan:1714', 190)
  })

  it('keeps the analysis of a pulled companion while it is grouped with a tracked bill', async () => {
    const before = analysisOf((await row('b1713'))!)

    await link('legiscan:1714') // S1714 leaves; S1713 is still with A190

    expect(analysisOf((await row('b1713'))!)).toEqual(before)
    expect(analysisOf((await row('c1714'))!)).toEqual({ matchType: null, ...CLEARED })
  })

  it('clears a pulled companion left with no tracked bill, and not the tracked bill it left', async () => {
    const tracked = analysisOf((await row('a190'))!)

    await link('legiscan:1713') // S1713 leaves A190
    await link('legiscan:1714') // then S1714 leaves too

    expect(analysisOf((await row('b1713'))!)).toEqual({ matchType: null, ...CLEARED })
    expect(analysisOf((await row('c1714'))!)).toEqual({ matchType: null, ...CLEARED })
    expect(analysisOf((await row('a190'))!)).toEqual(tracked)
  })

  it("follows the cleared analysis in the group's tags and records no event", async () => {
    await link('legiscan:1714')
    await link('legiscan:1713', 1714) // S1713 and S1714, both pulled, are one group with no tracked bill

    expect((await row('b1713'))!.groupTags).toBe('[]')
    expect((await row('c1714'))!.groupTags).toBe('[]')
    expect(await db().select().from(feedEvents).all()).toEqual([])
    // The split lines are the grouping events, `split` and `grouped`, never a tag or analysis change.
    const types = new Set((await db().select().from(teamEvents).all()).map(e => e.type))
    expect([...types].every(t => t === 'split' || t === 'grouped')).toBe(true)
  })
})
