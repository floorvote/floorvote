import { describe, it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildBillStatements } from './build-bill-statements'
import { planRepair, applyRepair, type RepairDb } from './dedupe-seed-child-rows'

const migrated = () => {
  const db = new DatabaseSync(':memory:')
  const dir = join(__dirname, '../../central/migrations')
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) db.exec(readFileSync(join(dir, file), 'utf8'))
  return db
}
const adapt = (db: DatabaseSync): RepairDb => ({
  query: async sql => db.prepare(sql).all() as Record<string, unknown>[],
  exec: async sql => { db.exec(sql) },
})
const bill = (id: number) => ({
  bill_id: id, change_hash: 'h', session_id: 1, state: 'XX', state_id: 1, bill_number: `HB${id}`, title: 'T', description: null, status: 1,
  history: [
    { date: '2026-01-01', action: 'Introduced', chamber: 'H', chamber_id: 1, importance: 1 },
    { date: '2026-01-02', action: 'Referred', chamber: 'H', chamber_id: 1, importance: 1 },
  ],
  sponsors: [{ people_id: 5, sponsor_type_id: 1, sponsor_order: 1 }],
  sasts: [{ type_id: 1, type: 'Same As', sast_bill_number: 'SB1', sast_bill_id: 900 }],
  subjects: [{ subject_id: 7, subject_name: 'Elections' }],
  referrals: [{ date: '2026-01-03', committee_id: 3, chamber: 'H', chamber_id: 1, name: 'Rules' }],
})
const seed = (db: DatabaseSync, id: number) => { for (const s of buildBillStatements(bill(id), 'XX', 1)) db.exec(s) }
const TABLES = ['bill_history', 'bill_sponsors', 'bill_sasts', 'bill_subjects', 'bill_referrals']
const clear = (db: DatabaseSync, id: number, tables = TABLES) => { for (const t of tables) db.prepare(`DELETE FROM ${t} WHERE bill_id = ?`).run(id) }
// Random-UUID-shaped ids, as central's ingest writes them.
const uuid = (n: number) => `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`
const ingestCopies = (db: DatabaseSync, id: number, tables = TABLES) => {
  const b = bill(id)
  let n = id * 100
  if (tables.includes('bill_history')) b.history.forEach((h, i) => db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, chamber, chamber_id, importance, seq) VALUES (?,?,?,?,?,?,?,?)`).run(uuid(n++), id, h.date, h.action, h.chamber, h.chamber_id, 1, i))
  if (tables.includes('bill_sponsors')) b.sponsors.forEach(s => db.prepare(`INSERT INTO bill_sponsors (id, bill_id, people_id, sponsor_type_id, sponsor_order) VALUES (?,?,?,?,?)`).run(uuid(n++), id, s.people_id, s.sponsor_type_id, s.sponsor_order))
  if (tables.includes('bill_sasts')) b.sasts.forEach(s => db.prepare(`INSERT INTO bill_sasts (id, bill_id, type_id, type, sast_bill_number, sast_bill_id) VALUES (?,?,?,?,?,?)`).run(uuid(n++), id, s.type_id, s.type, s.sast_bill_number, s.sast_bill_id))
  if (tables.includes('bill_subjects')) b.subjects.forEach(s => db.prepare(`INSERT INTO bill_subjects (id, bill_id, subject_id, subject_name) VALUES (?,?,?,?)`).run(uuid(n++), id, s.subject_id, s.subject_name))
  if (tables.includes('bill_referrals')) b.referrals.forEach(r => db.prepare(`INSERT INTO bill_referrals (id, bill_id, date, committee_id, chamber, chamber_id, name) VALUES (?,?,?,?,?,?,?)`).run(uuid(n++), id, r.date, r.committee_id, r.chamber, r.chamber_id, r.name))
  db.prepare(`UPDATE bills SET texts_fetched_at = '2026-03-01 00:00:00', updated_at = '2026-03-01 00:00:00' WHERE bill_id = ?`).run(id)
}
const count = (db: DatabaseSync, table: string, id: number) => (db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE bill_id = ?`).get(id) as any).n
const marker = (db: DatabaseSync, id: number) => (db.prepare('SELECT updated_at FROM bills WHERE bill_id = ?').get(id) as any).updated_at

// A bill doubled the way the pre-#969 seed did it: seeded, then ingested under UUID ids with no clean-up of the seed's rows.
const doubled = (db: DatabaseSync, id: number) => { seed(db, id); ingestCopies(db, id) }

describe('the seed over an already-ingested bill (#969 guard)', () => {
  it('leaves exactly one copy of each collection', () => {
    const db = migrated()
    seed(db, 1)
    clear(db, 1)
    ingestCopies(db, 1)
    seed(db, 1)
    expect(count(db, 'bill_history', 1)).toBe(2)
    expect(count(db, 'bill_sponsors', 1)).toBe(1)
    expect(count(db, 'bill_sasts', 1)).toBe(1)
    expect(count(db, 'bill_subjects', 1)).toBe(1)
    expect(count(db, 'bill_referrals', 1)).toBe(1)
    // The ingest's copy is the one that stays, and the seed adds no id of its own.
    for (const t of TABLES) {
      const ids = (db.prepare(`SELECT id FROM ${t} WHERE bill_id = 1`).all() as any[]).map(r => r.id)
      expect(ids.every((id: string) => id.includes('-aaaa-')), t).toBe(true)
    }
  })
})

describe('the repair of doubled child rows', () => {
  it('dry run reports bills and row counts and deletes nothing', async () => {
    const db = migrated()
    doubled(db, 10); doubled(db, 11)
    const plan = await planRepair(adapt(db))
    expect(plan.bills.map(b => b.billId)).toEqual([10, 11])
    expect(plan.bills[0].rows).toEqual({ bill_history: 2, bill_sponsors: 1, bill_sasts: 1, bill_subjects: 1, bill_referrals: 1 })
    expect(plan.rows.bill_history).toBe(4)
    expect(plan.totalRows).toBe(2 * 6)
    expect(count(db, 'bill_history', 10)).toBe(4)
    expect(marker(db, 10)).toBe('2026-03-01 00:00:00')
  })

  it('apply removes the seed-id rows and keeps the ingest copies', async () => {
    const db = migrated()
    doubled(db, 10)
    const plan = await applyRepair(adapt(db), '2026-12-05 00:00:00')
    expect(plan.totalRows).toBe(6)
    for (const t of TABLES) {
      const ids = (db.prepare(`SELECT id FROM ${t} WHERE bill_id = 10`).all() as any[]).map(r => r.id)
      expect(ids.length, t).toBe(t === 'bill_history' ? 2 : 1)
      expect(ids.every((id: string) => id.includes('-aaaa-')), t).toBe(true)
    }
  })

  it('leaves a bill that holds only seed-id rows alone', async () => {
    const db = migrated()
    seed(db, 20)
    const plan = await applyRepair(adapt(db), '2026-12-05 00:00:00')
    expect(plan.bills).toEqual([])
    expect(count(db, 'bill_history', 20)).toBe(2)
    expect(count(db, 'bill_sponsors', 20)).toBe(1)
  })

  it('leaves a bill that holds only ingest rows alone', async () => {
    const db = migrated()
    seed(db, 30)
    clear(db, 30)
    ingestCopies(db, 30)
    const plan = await applyRepair(adapt(db), '2026-12-05 00:00:00')
    expect(plan.bills).toEqual([])
    expect(count(db, 'bill_history', 30)).toBe(2)
    expect(marker(db, 30)).toBe('2026-03-01 00:00:00')
  })

  it('repairs a table doubled on its own and leaves the clean ones', async () => {
    const db = migrated()
    seed(db, 40)
    clear(db, 40, TABLES.filter(t => t !== 'bill_history'))
    ingestCopies(db, 40, ['bill_history'])
    const plan = await applyRepair(adapt(db), '2026-12-05 00:00:00')
    expect(plan.bills).toEqual([{ billId: 40, rows: { bill_history: 2 } }])
    expect(count(db, 'bill_history', 40)).toBe(2)
    expect(count(db, 'bill_sponsors', 40)).toBe(0)
  })

  it('is idempotent: a second run finds nothing and moves no marker', async () => {
    const db = migrated()
    doubled(db, 10)
    await applyRepair(adapt(db), '2026-12-05 00:00:00')
    const rows = db.prepare('SELECT id FROM bill_history WHERE bill_id = 10 ORDER BY id').all()
    const second = await applyRepair(adapt(db), '2026-12-06 00:00:00')
    expect(second.bills).toEqual([])
    expect(db.prepare('SELECT id FROM bill_history WHERE bill_id = 10 ORDER BY id').all()).toEqual(rows)
    expect(marker(db, 10)).toBe('2026-12-05 00:00:00')
  })

  it('moves updated_at only for repaired bills, so tenants re-pull exactly those', async () => {
    const db = migrated()
    doubled(db, 10)
    seed(db, 20)
    db.prepare(`UPDATE bills SET updated_at = '2026-03-01 00:00:00' WHERE bill_id = 20`).run()
    await applyRepair(adapt(db), '2026-12-05 00:00:00')
    expect(marker(db, 10)).toBe('2026-12-05 00:00:00')
    expect(marker(db, 20)).toBe('2026-03-01 00:00:00')
  })

  it('does not touch another bill whose id starts with the same digits', async () => {
    const db = migrated()
    doubled(db, 10)
    seed(db, 100)
    await applyRepair(adapt(db), '2026-12-05 00:00:00')
    expect(count(db, 'bill_history', 100)).toBe(2)
  })

  it('leaves a row that is neither seed-shaped nor a UUID alone', async () => {
    const db = migrated()
    doubled(db, 10)
    db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, importance, seq) VALUES ('custom-id', 10, '2026-01-01', 'x', 1, 9)`).run()
    await applyRepair(adapt(db), '2026-12-05 00:00:00')
    expect(db.prepare(`SELECT id FROM bill_history WHERE id = 'custom-id'`).all()).toHaveLength(1)
  })

  it('does not delete a seed row when the same table holds a UUID row of another bill only', async () => {
    const db = migrated()
    seed(db, 20)
    doubled(db, 10)
    await applyRepair(adapt(db), '2026-12-05 00:00:00')
    expect(count(db, 'bill_history', 20)).toBe(2)
  })
})
