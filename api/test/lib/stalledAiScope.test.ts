import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb } from '../helpers'
import { getDb } from '../../src/db/client'
import { bills } from '../../src/db/schema'
import { countStalledAiBills, oldestStalledAiAttemptedAt } from '../../src/lib/healStalledAi'
import { computeEngagementStats } from '../../src/lib/engagementStats'

const NOW = new Date()
function ago(hours: number): string {
  return new Date(NOW.getTime() - hours * 3_600_000).toISOString().slice(0, 19).replace('T', ' ')
}

async function seedBill(id: string, overrides: Partial<typeof bills.$inferInsert> = {}) {
  await getDb(env.DB).insert(bills).values({
    id,
    externalId: `legiscan:${id}`,
    billNumber: `SB${id}`,
    title: `Bill ${id}`,
    state: 'ZZ',
    aiAttemptedAt: ago(30),
    aiProcessedAt: null,
    aiSkipReason: null,
    ...overrides,
  } as typeof bills.$inferInsert).run()
}

describe('stalled AI count is scoped to bills the instance tracks or pulls in', () => {
  beforeEach(async () => { await clearDb() })

  it('does not count an untracked bill with a stale attempt stamp', async () => {
    await seedBill('u1', { matchType: null })
    const db = getDb(env.DB)
    expect(await countStalledAiBills(db, NOW)).toBe(0)
    expect(await oldestStalledAiAttemptedAt(db, NOW)).toBeNull()
    const stats = await computeEngagementStats(env, db)
    expect(stats.bills_ai_stalled).toBe(0)
    expect(stats.bills_ai_stalled_oldest_hours).toBe(0)
  })

  it('counts a tracked bill and a pulled companion, both stalled', async () => {
    await seedBill('t1', { matchType: 'keyword', groupKey: 't1' })
    await seedBill('t2', { matchType: null, groupKey: 't1' })
    const stats = await computeEngagementStats(env, getDb(env.DB))
    expect(stats.bills_ai_stalled).toBe(2)
  })

  it('counts a manually tracked bill', async () => {
    await seedBill('m1', { matchType: 'manual' })
    expect(await countStalledAiBills(getDb(env.DB), NOW)).toBe(1)
  })

  it('does not count an untracked bill whose group has no tracked member', async () => {
    await seedBill('g1', { matchType: null, groupKey: 'g1' })
    await seedBill('g2', { matchType: null, groupKey: 'g1' })
    expect(await countStalledAiBills(getDb(env.DB), NOW)).toBe(0)
  })

  it('does not count an untracked ungrouped bill next to an unrelated tracked bill', async () => {
    await seedBill('a1', { matchType: 'keyword' })
    await seedBill('a2', { matchType: null })
    expect(await countStalledAiBills(getDb(env.DB), NOW)).toBe(1)
  })

  it('oldest-stalled timestamp ignores an older untracked bill', async () => {
    await seedBill('o1', { matchType: null, aiAttemptedAt: ago(100) })
    await seedBill('o2', { matchType: 'keyword', aiAttemptedAt: ago(40) })
    expect(await oldestStalledAiAttemptedAt(getDb(env.DB), NOW)).toBe(ago(40))
  })

  it('still excludes processed and permanently skipped tracked bills', async () => {
    await seedBill('p1', { matchType: 'keyword', aiProcessedAt: ago(1) })
    await seedBill('p2', { matchType: 'keyword', aiSkipReason: 'pdf_too_large' })
    expect(await countStalledAiBills(getDb(env.DB), NOW)).toBe(0)
  })
})
