import { env, applyD1Migrations } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { legiscanMigrations, parseMigrations, setupDb, type MigrationFiles } from '../helpers/migrations'

// A central upgrading onto session sequences: built from the migrations before
// 0053, holding sessions from each provider, then migrated. The migration
// backfills what SQL can, and the next session refresh fills the rest.

const before0053: MigrationFiles = Object.fromEntries(
  Object.entries(legiscanMigrations).filter(([path]) => path.split('/').pop()! < '0053'))

// session id, state, provider, tag, start year, special
const SESSIONS: [number, string, string, string, number, number][] = [
  [4000000001, 'VA', 'lis', '20261', 2026, 0],
  [4000000002, 'VA', 'lis', '20262', 2026, 1],
  [4000000003, 'VA', 'lis', '20263', 2026, 1],
  [3000000001, 'MD', 'mga', '2026RS', 2026, 0],
  [3000000002, 'MD', 'mga', '2026S1', 2026, 1],
  [3000000003, 'MD', 'mga', '2026S2', 2026, 1],
  [1000000026, 'DC', 'lims', 'CP26', 2025, 0],
  // LegiScan: a regular session and three specials across two years, by id.
  [2100, 'AZ', 'legiscan', 'RS', 2026, 0],
  [2102, 'AZ', 'legiscan', 'SS2', 2026, 1],
  [2101, 'AZ', 'legiscan', 'SS1', 2026, 1],
  [2050, 'AZ', 'legiscan', 'SS', 2025, 1],
  // Another state's special in the same year counts apart.
  [2200, 'NM', 'legiscan', 'SS', 2026, 1],
]

beforeEach(async () => {
  await setupDb(before0053)
  await env.DB.batch(SESSIONS.map(([id, state, provider, tag, year, special]) => env.DB.prepare(
    `INSERT INTO sessions (session_id, state_id, state, year_start, year_end, special, session_tag, session_title, session_name, provider)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, state, year, year, special, tag, `s${id}`, `s${id}`, provider)))
  await applyD1Migrations(env.DB, parseMigrations(legiscanMigrations))
})

describe('session sequences on an upgraded central', () => {
  it('backfills Virginia and Maryland from the code, LegiScan specials by id within the year, and everything else to 0', async () => {
    const { results } = await env.DB.prepare('SELECT session_id, sequence FROM sessions').all<{ session_id: number; sequence: number }>()
    expect(Object.fromEntries(results.map(r => [r.session_id, r.sequence]))).toEqual({
      4000000001: 0, 4000000002: 2, 4000000003: 3,
      3000000001: 0, 3000000002: 1, 3000000003: 2,
      1000000026: 0,
      2100: 0, 2101: 1, 2102: 2, 2050: 1,
      2200: 1,
    })
  })

  it('gives a new row 0', async () => {
    await env.DB.prepare(`INSERT INTO sessions (session_id, state_id, state, year_start, year_end, session_title, session_name)
      VALUES (9, 1, 'RI', 2027, 2027, 'x', 'x')`).run()
    expect(await env.DB.prepare('SELECT sequence FROM sessions WHERE session_id = 9').first('sequence')).toBe(0)
  })
})
