import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb } from '../helpers/migrations'
import { repairStatements } from '../../../scripts/lib/dedupe-seed-child-rows'

// Migration 0053 runs on D1, not node:sqlite, so its statements run here on env.DB too:
// a doubled bill, a bill whose seed copy holds an action the ingest copy lacks, and a
// seed-only bill. The statements come from the same builders the migration file is
// generated from (scripts/lib/dedupe-seed-child-rows.test.ts checks the file equals them).

const U = (n: number) => `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`
const run = (sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).run()
const ids = async (table: string, billId: number) =>
  (await env.DB.prepare(`SELECT id FROM ${table} WHERE bill_id = ? ORDER BY id`).bind(billId).all<{ id: string }>()).results.map(r => r.id)

beforeEach(async () => { await clearDb() })

describe('migration 0053 statements on D1', () => {
  async function seed() {
    for (const id of [10, 11, 12]) {
      await run(`INSERT INTO bills (bill_id, change_hash, session_id, state, state_id, bill_number, title, status) VALUES (?, 'h', 1, 'XX', 1, ?, 'T', 1)`, id, `HB${id}`)
    }
    const h = (id: string, bill: number, action: string, seq: number) =>
      run(`INSERT INTO bill_history (id, bill_id, date, action, chamber, chamber_id, importance, seq) VALUES (?, ?, '2026-01-01', ?, 'H', 1, 1, ?)`, id, bill, action, seq)
    await h('10-0', 10, 'Introduced', 0); await h(U(1), 10, 'Introduced', 0)
    await h('11-0', 11, 'Introduced', 0); await h('11-1', 11, 'Passed', 1); await h(U(2), 11, 'Introduced', 0)
    await h('12-0', 12, 'Introduced', 0)
    await run(`INSERT INTO bill_sponsors (id, bill_id, people_id, sponsor_type_id, sponsor_order) VALUES ('10-5-1', 10, 5, 1, 1), (?, 10, 5, 1, 1)`, U(3))
  }
  const apply = () => env.DB.batch(repairStatements().map(s => env.DB.prepare(s)))

  it('deletes the matching seed rows, leaves the mismatched and seed-only bills, and records the repaired bill', async () => {
    await seed()
    await apply()
    expect(await ids('bill_history', 10)).toEqual([U(1)])
    expect(await ids('bill_sponsors', 10)).toEqual([U(3)])
    expect(await ids('bill_history', 11)).toEqual([U(2), '11-0', '11-1'])
    expect(await ids('bill_history', 12)).toEqual(['12-0'])
    const pending = await env.DB.prepare('SELECT bill_id, attempts FROM pending_bill_resends ORDER BY bill_id').all()
    expect(pending.results).toEqual([{ bill_id: 10, attempts: 0 }])
  })

  it('does nothing on a second run', async () => {
    await seed()
    await apply()
    await env.DB.prepare('DELETE FROM pending_bill_resends').run()
    await apply()
    expect((await env.DB.prepare('SELECT COUNT(*) n FROM pending_bill_resends').first<{ n: number }>())!.n).toBe(0)
    expect(await ids('bill_history', 10)).toEqual([U(1)])
  })
})
