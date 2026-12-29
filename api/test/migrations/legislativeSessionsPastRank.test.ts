import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { resetDb, applyMigrations } from '../helpers'

// Migration 0138 adds legislative_sessions.past_rank (#1329) and ranks the rows already stored,
// so a bill list sorts right before the next hourly refresh. Invented sessions.
describe('migration 0138_legislative_sessions_past_rank', () => {
  beforeEach(async () => {
    await resetDb()
    await applyMigrations({ before: '0138' })
  })

  const insert = (state: string, id: string, yearEnd: number, current: number, position: number) =>
    env.DB.prepare('INSERT INTO legislative_sessions (state, session_id, name, year_start, year_end, current, position) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(state, id, id, yearEnd, yearEnd, current, position).run()
  const ranks = async () => Object.fromEntries((await env.DB.prepare('SELECT session_id, past_rank FROM legislative_sessions').all<{ session_id: string; past_rank: number | null }>()).results.map(r => [r.session_id, r.past_rank]))

  it('ranks stored past sessions by end year across states, then the state\'s order, and leaves current ones null', async () => {
    await insert('AA', 'aa26', 2026, 1, 0)
    await insert('AA', 'aa25s', 2025, 0, 1)
    await insert('AA', 'aa25', 2025, 0, 2)
    await insert('AA', 'aa24', 2024, 0, 3)
    await insert('BB', 'bb24', 2024, 0, 0)
    await applyMigrations()
    expect(await ranks()).toEqual({ aa26: null, aa25s: 0, aa25: 1, aa24: 100, bb24: 100 })
  })

  it('applies to an empty table', async () => {
    await applyMigrations()
    expect(await ranks()).toEqual({})
  })
})
