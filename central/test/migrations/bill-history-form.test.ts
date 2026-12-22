import { env, applyD1Migrations } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { legiscanMigrations, parseMigrations, setupDb, type MigrationFiles } from '../helpers/migrations'

// A central upgrading onto bills.history_form (0058, #1318): built from the
// migrations before it, holding bills, then migrated. Every bill reads the
// plain form (null), so the next ingest that names a form is its first.

const before0058: MigrationFiles = Object.fromEntries(
  Object.entries(legiscanMigrations).filter(([path]) => path.split('/').pop()! < '0058'))

beforeEach(async () => {
  await setupDb(before0058)
  await env.DB.batch(([[4000000101, 'lis'], [3000000001, 'legiscan']] as const).map(([billId, provider]) =>
    env.DB.prepare(`INSERT INTO bills (bill_id, change_hash, session_id, state, state_id, bill_number, title, provider)
      VALUES (?, 'h', 1, 'VA', 46, 'HB1', 'Test bill', ?)`).bind(billId, provider)))
  await applyD1Migrations(env.DB, parseMigrations(legiscanMigrations))
})

describe('bills.history_form on an upgraded central', () => {
  it('reads null for every bill already stored, which keeps its other fields', async () => {
    const rows = (await env.DB.prepare('SELECT bill_id, provider, title, history_form FROM bills ORDER BY bill_id').all()).results
    expect(rows).toEqual([
      { bill_id: 3000000001, provider: 'legiscan', title: 'Test bill', history_form: null },
      { bill_id: 4000000101, provider: 'lis', title: 'Test bill', history_form: null },
    ])
  })
})
