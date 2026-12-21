import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { resetDb, applyMigrations, parseMigration, seedUser } from '../helpers'
import { getDb } from '../../src/db/client'
import { buildViewSections } from '../../src/lib/digestViews'
import migration0132 from '../../migrations/0132_bills_view_new_at.sql?raw'

// 0132 adds bills.view_new_at, when a bill became new in a saved view's digest (#1222), and backfills it as the
// view news read it before: a keyword match's new_match_at (NULL while it has none, or created_at for one
// permanently skipped, which that read announced when stored), any other bill's created_at.
// Invented bills throughout.

type Row = { id: string; match: 'keyword' | 'manual' | null; created: string; newMatch: string | null; skip?: string }

async function insert(r: Row) {
  await env.DB.prepare(`INSERT INTO bills (id, bill_number, title, state, status, session, match_type, created_at, new_match_at, ai_skip_reason)
    VALUES (?, ?, 't', 'TX', 's', 's', ?, ?, ?, ?)`).bind(r.id, r.id.toUpperCase(), r.match, r.created, r.newMatch, r.skip ?? null).run()
}
async function viewNewAt(): Promise<Record<string, string | null>> {
  const { results } = await env.DB.prepare('SELECT id, view_new_at FROM bills ORDER BY id').all<{ id: string; view_new_at: string | null }>()
  return Object.fromEntries(results.map(r => [r.id, r.view_new_at]))
}

const ROWS: Row[] = [
  { id: 'k-analyzed', match: 'keyword', created: '2026-03-01 10:00:00', newMatch: '2026-03-02 09:00:00' },
  { id: 'k-waiting', match: 'keyword', created: '2026-03-01 10:00:00', newMatch: null },
  // Permanently skipped, so it never got new_match_at: the view news announced it when stored, and must not again.
  { id: 'k-skipped', match: 'keyword', created: '2026-03-02 10:00:00', newMatch: null, skip: 'unreadable_document' },
  { id: 'manual', match: 'manual', created: '2026-03-03 10:00:00', newMatch: null },
  { id: 'manual-was-keyword', match: 'manual', created: '2026-03-04 10:00:00', newMatch: '2026-03-05 10:00:00' },
  { id: 'untracked', match: null, created: '2026-03-06 10:00:00', newMatch: null },
]
const EXPECTED = {
  'k-analyzed': '2026-03-02 09:00:00',
  'k-skipped': '2026-03-02 10:00:00',
  'k-waiting': null,
  'manual': '2026-03-03 10:00:00',
  'manual-was-keyword': '2026-03-04 10:00:00',
  'untracked': '2026-03-06 10:00:00',
}

describe('migration 0132: bills.view_new_at', () => {
  beforeEach(async () => {
    await resetDb()
    await applyMigrations({ before: '0132_bills_view_new_at' })
    for (const r of ROWS) await insert(r)
    await applyMigrations()
  })

  it('backfills a keyword match from new_match_at and every other bill from created_at', async () => {
    expect(await viewNewAt()).toEqual(EXPECTED)
  })

  it('leaves every row as it is when the backfill runs again', async () => {
    const backfill = parseMigration(migration0132, '0132_bills_view_new_at').queries.at(-1)!
    await env.DB.prepare(backfill).run()
    expect(await viewNewAt()).toEqual(EXPECTED)
  })

  it('never overwrites a stamp already written, on a run again', async () => {
    await env.DB.prepare(`UPDATE bills SET view_new_at = '2026-04-01 00:00:00', new_match_at = '2026-04-09 00:00:00' WHERE id = 'k-waiting'`).run()
    const backfill = parseMigration(migration0132, '0132_bills_view_new_at').queries.at(-1)!
    await env.DB.prepare(backfill).run()
    expect((await viewNewAt())['k-waiting']).toBe('2026-04-01 00:00:00')
  })

  it('leaves the old Worker\'s insert working, with no stamp', async () => {
    await insert({ id: 'old-worker', match: null, created: '2026-03-07 10:00:00', newMatch: null })
    expect((await viewNewAt())['old-worker']).toBeNull()
  })

  it('lists a backfilled skipped keyword bill in its stored window, and a waiting one in none, in a saved view', async () => {
    const userId = await seedUser({ email: 'ada@example.com', role: 'member' })
    await env.DB.prepare('INSERT INTO saved_views (id, name, query, slug, created_by, display_order) VALUES (?, ?, ?, ?, ?, 0)')
      .bind('v-tx', 'Everything', 'state=TX', 'everything', userId).run()
    await env.DB.prepare('INSERT INTO saved_view_subscriptions (user_id, view_id) VALUES (?, ?)').bind(userId, 'v-tx').run()
    const listed = async (since: string, now: string) => {
      const sections = await buildViewSections(env, getDb(env.DB), { userIds: [userId], since, now, shownKeys: () => new Set() })
      return (sections.get(userId)?.[0]?.newBills ?? []).map(b => b.billId).sort()
    }
    expect(await listed('2026-03-02 00:00:00', '2026-03-03 00:00:00')).toEqual(['k-analyzed', 'k-skipped'])
    expect(await listed('2026-03-03 00:00:00', '2030-01-01 00:00:00')).toEqual(['manual', 'manual-was-keyword', 'untracked'])
  })
})
