// A reset puts the bills table back by clearing the triage latch, the new-match flag, and stray
// priorities. On a demo that holds a whole session's bills (31,624 on the dated demo) rewriting
// every row for that, four times a day, overloaded D1 mid-reset on 2026-12-09 and left the demo
// with no comments or feed until the next run. A reset must write only the bills it changes.
import { describe, it, expect, afterEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, seedBill } from '../helpers'
import { runDemoReset } from '../../src/lib/demoReset'
import { DEMO_SEEDS } from '../../src/lib/demoSeeds'

async function billWritesDuring(run: () => Promise<void>): Promise<number> {
  await env.DB.exec('CREATE TABLE bill_writes (id TEXT)')
  await env.DB.exec('CREATE TRIGGER count_bill_writes AFTER UPDATE ON bills BEGIN INSERT INTO bill_writes VALUES (NEW.id); END')
  try {
    await run()
    const row = await env.DB.prepare('SELECT count(*) AS n FROM bill_writes').first<{ n: number }>()
    return row!.n
  } finally {
    await env.DB.exec('DROP TRIGGER count_bill_writes')
    await env.DB.exec('DROP TABLE bill_writes')
  }
}

describe.each(Object.entries(DEMO_SEEDS))('a reset of %s', (_slug, seed) => {
  afterEach(async () => { await clearDb() })

  async function seedBills() {
    await clearDb()
    for (const [i, p] of seed.priorities.entries()) {
      await seedBill({ id: `bill-${i}`, externalId: p.externalId, billNumber: `B${1000 + i}`, title: `Bill ${i}`, state: 'MI' })
    }
    for (let i = 0; i < 5; i++) {
      await seedBill({ id: `other-${i}`, externalId: `legiscan:9${i}`, billNumber: `X${i}`, title: `Other ${i}`, state: 'MI' })
    }
  }

  it('writes no bill when the bills are already in the seeded state', async () => {
    await seedBills()
    await runDemoReset(env.DB, seed)
    expect(await billWritesDuring(() => runDemoReset(env.DB, seed))).toBe(0)
  })

  it('writes only the bills a visitor changed, and puts them back', async () => {
    await seedBills()
    await runDemoReset(env.DB, seed)
    await env.DB.prepare(`UPDATE bills SET triaged_at = '2026-03-06 10:00:00', triaged_by = 'demo-user' WHERE id = 'other-0'`).run()
    await env.DB.prepare(`UPDATE bills SET new_match_at = '2026-03-06 10:00:00' WHERE id = 'other-1'`).run()
    await env.DB.prepare(`UPDATE bills SET priority = 'high', priority_set_at = '2026-03-06 10:00:00' WHERE id = 'other-2'`).run()
    await env.DB.prepare(`UPDATE bills SET priority = NULL WHERE id = 'bill-0'`).run()

    const writes = await billWritesDuring(() => runDemoReset(env.DB, seed))
    expect(writes).toBeGreaterThan(0)
    expect(writes).toBeLessThanOrEqual(5)

    const { results } = await env.DB.prepare(
      `SELECT id, priority, triaged_at, triaged_by, new_match_at FROM bills WHERE id IN ('other-0', 'other-1', 'other-2', 'bill-0') ORDER BY id`,
    ).all()
    expect(results).toEqual([
      { id: 'bill-0', priority: seed.priorities[0].priority, triaged_at: null, triaged_by: null, new_match_at: null },
      { id: 'other-0', priority: null, triaged_at: null, triaged_by: null, new_match_at: null },
      { id: 'other-1', priority: null, triaged_at: null, triaged_by: null, new_match_at: null },
      { id: 'other-2', priority: null, triaged_at: null, triaged_by: null, new_match_at: null },
    ])
  })
})
