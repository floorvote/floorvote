import { describe, it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildBillStatements } from './build-bill-statements'
import { planRepair, applyRepair, migrationSql, type RepairDb } from './dedupe-seed-child-rows'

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
  })

  it('apply removes the seed-id rows and keeps the ingest copies', async () => {
    const db = migrated()
    doubled(db, 10)
    const plan = await applyRepair(adapt(db))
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
    const plan = await applyRepair(adapt(db))
    expect(plan.bills).toEqual([])
    expect(count(db, 'bill_history', 20)).toBe(2)
    expect(count(db, 'bill_sponsors', 20)).toBe(1)
  })

  it('leaves a bill that holds only ingest rows alone', async () => {
    const db = migrated()
    seed(db, 30)
    clear(db, 30)
    ingestCopies(db, 30)
    const plan = await applyRepair(adapt(db))
    expect(plan.bills).toEqual([])
    expect(count(db, 'bill_history', 30)).toBe(2)
  })

  it('repairs a table doubled on its own and leaves the clean ones', async () => {
    const db = migrated()
    seed(db, 40)
    clear(db, 40, TABLES.filter(t => t !== 'bill_history'))
    ingestCopies(db, 40, ['bill_history'])
    const plan = await applyRepair(adapt(db))
    expect(plan.bills).toEqual([{ billId: 40, rows: { bill_history: 2 } }])
    expect(count(db, 'bill_history', 40)).toBe(2)
    expect(count(db, 'bill_sponsors', 40)).toBe(0)
  })

  it('is idempotent: a second run finds nothing and moves no marker', async () => {
    const db = migrated()
    doubled(db, 10)
    await applyRepair(adapt(db))
    const rows = db.prepare('SELECT id FROM bill_history WHERE bill_id = 10 ORDER BY id').all()
    const second = await applyRepair(adapt(db))
    expect(second.bills).toEqual([])
    expect(db.prepare('SELECT id FROM bill_history WHERE bill_id = 10 ORDER BY id').all()).toEqual(rows)
  })

  it('writes nothing to the bills table', async () => {
    const db = migrated()
    doubled(db, 10)
    const before = db.prepare('SELECT * FROM bills ORDER BY bill_id').all()
    await applyRepair(adapt(db))
    expect(db.prepare('SELECT * FROM bills ORDER BY bill_id').all()).toEqual(before)
  })

  it('lists the repaired bill ids, and only those', async () => {
    const db = migrated()
    doubled(db, 10); seed(db, 20); doubled(db, 11)
    const plan = await applyRepair(adapt(db))
    expect(plan.bills.map(b => b.billId)).toEqual([10, 11])
  })

  it('does not touch another bill whose id starts with the same digits', async () => {
    const db = migrated()
    doubled(db, 10)
    seed(db, 100)
    await applyRepair(adapt(db))
    expect(count(db, 'bill_history', 100)).toBe(2)
  })

  it('leaves a row that is neither seed-shaped nor a UUID alone', async () => {
    const db = migrated()
    doubled(db, 10)
    db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, importance, seq) VALUES ('custom-id', 10, '2026-01-01', 'x', 1, 9)`).run()
    await applyRepair(adapt(db))
    expect(db.prepare(`SELECT id FROM bill_history WHERE id = 'custom-id'`).all()).toHaveLength(1)
  })

  it('does not delete a seed row when the same table holds a UUID row of another bill only', async () => {
    const db = migrated()
    seed(db, 20)
    doubled(db, 10)
    await applyRepair(adapt(db))
    expect(count(db, 'bill_history', 20)).toBe(2)
  })
})

describe('migration 0053', () => {
  const dir = join(__dirname, '../../central/migrations')
  const FILE = '0053_dedupe_seed_child_rows.sql'
  const before = () => {
    const db = new DatabaseSync(':memory:')
    for (const f of readdirSync(dir).filter(f => f.endsWith('.sql') && f < FILE).sort()) db.exec(readFileSync(join(dir, f), 'utf8'))
    return db
  }
  const pendingIds = (db: DatabaseSync) => (db.prepare('SELECT bill_id FROM pending_bill_resends ORDER BY bill_id').all() as any[]).map(r => r.bill_id)
  const dump = (db: DatabaseSync) => TABLES.flatMap(t => db.prepare(`SELECT '${t}' t, * FROM ${t} ORDER BY id`).all())
  // Doubled, doubled with an extra seed action, seed-only, and ingest-only bills.
  const populate = (db: DatabaseSync) => {
    doubled(db, 10); doubled(db, 11)
    seed(db, 12); db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, chamber, chamber_id, importance, seq) VALUES ('12-5', 12, '2026-02-01', 'Passed', 'H', 1, 1, 2)`).run()
    seed(db, 13)
    seed(db, 14); clear(db, 14); ingestCopies(db, 14)
    seed(db, 15); db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, chamber, chamber_id, importance, seq) VALUES ('15-2', 15, '2026-02-01', 'Passed', 'H', 1, 1, 2)`).run(); ingestCopies(db, 15)
    // Every table's seed rows differ from the ingest rows in some key: nothing to delete.
    seed(db, 16); ingestCopies(db, 16)
    db.prepare(`UPDATE bill_history SET action = 'Other' WHERE bill_id = 16 AND id LIKE '%-aaaa-%'`).run()
    db.prepare(`UPDATE bill_sponsors SET sponsor_order = 9 WHERE bill_id = 16 AND id LIKE '%-aaaa-%'`).run()
    db.prepare(`UPDATE bill_sasts SET sast_bill_id = 901 WHERE bill_id = 16 AND id LIKE '%-aaaa-%'`).run()
    db.prepare(`UPDATE bill_subjects SET subject_id = 8 WHERE bill_id = 16 AND id LIKE '%-aaaa-%'`).run()
    db.prepare(`UPDATE bill_referrals SET committee_id = 4 WHERE bill_id = 16 AND id LIKE '%-aaaa-%'`).run()
  }

  it('is the text the repair builders generate', () => {
    expect(readFileSync(join(dir, FILE), 'utf8')).toBe(migrationSql())
  })

  it('holds no semicolon in a comment, no bound value, and the IN form', () => {
    const sql = readFileSync(join(dir, FILE), 'utf8')
    for (const line of sql.split('\n').filter(l => l.startsWith('--'))) expect(line, line).not.toContain(';')
    // No bound parameter: the only ? are the GLOB pattern's wildcards.
    expect(sql.split('\n').filter(l => !l.startsWith('--')).join('\n').replace(/'[^']*'/g, "''")).not.toMatch(/\?|:\w+|@\w+/)
    expect(sql).toContain('bill_id IN (SELECT bill_id FROM')
  })

  it('does nothing on a database with no bills', () => {
    const db = before()
    const empty = dump(db)
    db.exec(readFileSync(join(dir, FILE), 'utf8'))
    expect(dump(db)).toEqual(empty)
  })

  it('leaves the same rows as the script\'s apply, over doubled, mismatched, seed-only, and ingest-only bills', async () => {
    const viaMigration = before(), viaScript = before()
    populate(viaMigration); populate(viaScript)
    viaMigration.exec(readFileSync(join(dir, FILE), 'utf8'))
    await applyRepair(adapt(viaScript))
    expect(dump(viaMigration)).toEqual(dump(viaScript))
    expect(pendingIds(viaScript)).toEqual(pendingIds(viaMigration))
    expect(count(viaMigration, 'bill_history', 10)).toBe(2)
    expect(count(viaMigration, 'bill_history', 12)).toBe(3) // seed-only: untouched
    expect(count(viaMigration, 'bill_history', 15)).toBe(5) // mismatched: untouched
    expect(count(viaMigration, 'bill_history', 14)).toBe(2) // ingest-only: untouched
  })

  it('records exactly the repaired bills for a resend: not unmatched, seed-only, or ingest-only ones', () => {
    const db = before()
    populate(db)
    db.exec(readFileSync(join(dir, FILE), 'utf8'))
    // 10 and 11 doubled in every table, 15 in the tables whose seed rows match.
    // 12 and 13 hold seed rows only, 14 ingest rows only, 16 holds nothing it can delete.
    expect(pendingIds(db)).toEqual([10, 11, 15])
    expect(db.prepare('SELECT attempts FROM pending_bill_resends WHERE bill_id = 10').get()).toEqual({ attempts: 0 })
  })

  it('records nothing on a database with no bills, and again on a second run', () => {
    const db = before()
    db.exec(readFileSync(join(dir, FILE), 'utf8'))
    expect(pendingIds(db)).toEqual([])
    populate(db)
    db.exec(readFileSync(join(dir, FILE), 'utf8'))
    db.exec('DELETE FROM pending_bill_resends')
    db.exec(readFileSync(join(dir, FILE), 'utf8'))
    expect(pendingIds(db)).toEqual([])
  })

  it('changes nothing when run again', () => {
    const db = before()
    populate(db)
    db.exec(readFileSync(join(dir, FILE), 'utf8'))
    const once = dump(db)
    db.exec(readFileSync(join(dir, FILE), 'utf8'))
    expect(dump(db)).toEqual(once)
  })
})

describe('the content match', () => {
  const ids = (db: DatabaseSync, t: string, id: number) => (db.prepare(`SELECT id FROM ${t} WHERE bill_id = ? ORDER BY id`).all(id) as any[]).map(r => r.id)

  // A pre-#969 seed over a bill newer than its last ingest: the seed copy holds an action the ingest's lacks.
  const seedHoldsExtraAction = (db: DatabaseSync, id: number) => {
    seed(db, id)
    db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, chamber, chamber_id, importance, seq) VALUES (?, ?, '2026-02-01', 'Passed', 'H', 1, 1, 2)`).run(`${id}-2`, id)
    ingestCopies(db, id)
  }

  it('leaves the table alone when its seed copy holds an action the ingest copy lacks, and reports it apart', async () => {
    const db = migrated()
    seedHoldsExtraAction(db, 10)
    const before = ids(db, 'bill_history', 10)
    const plan = await applyRepair(adapt(db))
    expect(ids(db, 'bill_history', 10)).toEqual(before)
    expect(plan.unmatched).toEqual([{ billId: 10, rows: { bill_history: 1 } }])
    expect(count(db, 'bill_history', 10)).toBe(5)
  })

  it('dry run reports the unmatched bill without deleting anything', async () => {
    const db = migrated()
    seedHoldsExtraAction(db, 10)
    doubled(db, 11)
    const plan = await planRepair(adapt(db))
    expect(plan.unmatched.map(b => b.billId)).toEqual([10])
    expect(plan.bills.map(b => b.billId)).toEqual([10, 11])
    expect(count(db, 'bill_history', 11)).toBe(4)
  })

  it('repairs the tables that match and leaves the one that does not, on the same bill', async () => {
    const db = migrated()
    seedHoldsExtraAction(db, 10)
    const plan = await applyRepair(adapt(db))
    expect(plan.bills).toEqual([{ billId: 10, rows: { bill_sponsors: 1, bill_sasts: 1, bill_subjects: 1, bill_referrals: 1 } }])
    expect(count(db, 'bill_sponsors', 10)).toBe(1)
    expect(count(db, 'bill_history', 10)).toBe(5)
  })

  it('is stable: an unmatched table stays unmatched on a second run', async () => {
    const db = migrated()
    seedHoldsExtraAction(db, 10)
    await applyRepair(adapt(db))
    const second = await applyRepair(adapt(db))
    expect(second.unmatched).toEqual([{ billId: 10, rows: { bill_history: 1 } }])
    expect(second.bills).toEqual([])
  })

  it('keeps one copy per ingest row when a bill repeats an action on one day', async () => {
    const db = migrated()
    const repeat = { date: '2026-01-01', action: 'Introduced', chamber: 'H', chamber_id: 1, importance: 1 }
    const b = { ...bill(10), history: [repeat, repeat, bill(10).history[1]] }
    for (const s of buildBillStatements(b, 'XX', 1)) db.exec(s)
    b.history.forEach((h, i) => db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, chamber, chamber_id, importance, seq) VALUES (?,?,?,?,?,?,?,?)`).run(uuid(1000 + i), 10, h.date, h.action, h.chamber, h.chamber_id, 1, i))
    await applyRepair(adapt(db))
    expect(count(db, 'bill_history', 10)).toBe(3)
    expect(ids(db, 'bill_history', 10).every((id: string) => id.includes('-aaaa-'))).toBe(true)
  })

  it('leaves the table alone and reports it when the seed holds an action more times than the ingest does', async () => {
    const db = migrated()
    const repeat = { date: '2026-01-01', action: 'Introduced', chamber: 'H', chamber_id: 1, importance: 1 }
    const b = { ...bill(10), sponsors: [], sasts: [], subjects: [], referrals: [], history: [repeat, repeat] }
    for (const s of buildBillStatements(b, 'XX', 1)) db.exec(s)
    db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, chamber, chamber_id, importance, seq) VALUES (?, 10, '2026-01-01', 'Introduced', 'H', 1, 1, 0)`).run(uuid(1))
    const plan = await applyRepair(adapt(db))
    expect(plan.bills).toEqual([])
    expect(plan.unmatched).toEqual([{ billId: 10, rows: { bill_history: 2 } }])
    expect(count(db, 'bill_history', 10)).toBe(3)
  })

  it('repairs when the seed holds an action as many times as the ingest does', async () => {
    const db = migrated()
    const repeat = { date: '2026-01-01', action: 'Introduced', chamber: 'H', chamber_id: 1, importance: 1 }
    const b = { ...bill(10), sponsors: [], sasts: [], subjects: [], referrals: [], history: [repeat, repeat] }
    for (const s of buildBillStatements(b, 'XX', 1)) db.exec(s)
    for (const n of [1, 2]) db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, chamber, chamber_id, importance, seq) VALUES (?, 10, '2026-01-01', 'Introduced', 'H', 1, 1, 0)`).run(uuid(n))
    await applyRepair(adapt(db))
    expect(count(db, 'bill_history', 10)).toBe(2)
  })

  it('does not match two committee sponsors at the same order', async () => {
    const db = migrated()
    const b = { ...bill(10), history: [], sasts: [], subjects: [], referrals: [],
      sponsors: [{ sponsor_type_id: 1, sponsor_order: 1, committee_sponsor: 1, committee_id: 3 }] }
    for (const s of buildBillStatements(b, 'XX', 1)) db.exec(s)
    db.prepare(`INSERT INTO bill_sponsors (id, bill_id, people_id, sponsor_type_id, sponsor_order, committee_sponsor, committee_id) VALUES (?, 10, NULL, 1, 1, 1, 4)`).run(uuid(8))
    const plan = await applyRepair(adapt(db))
    expect(plan.bills).toEqual([])
    expect(plan.unmatched).toEqual([{ billId: 10, rows: { bill_sponsors: 1 } }])
  })

  it('matches a seed row with an empty chamber to an ingest row with none', async () => {
    const db = migrated()
    const b = { ...bill(10), sponsors: [], sasts: [], subjects: [], referrals: [], history: [{ date: '2026-01-01', action: 'Introduced', chamber: '', chamber_id: 0, importance: 1 }] }
    for (const s of buildBillStatements(b, 'XX', 1)) db.exec(s)
    db.prepare(`INSERT INTO bill_history (id, bill_id, date, action, chamber, chamber_id, importance, seq) VALUES (?, 10, '2026-01-01', 'Introduced', NULL, 0, 1, 0)`).run(uuid(5))
    const plan = await applyRepair(adapt(db))
    expect(plan.bills).toEqual([{ billId: 10, rows: { bill_history: 1 } }])
  })

  it('matches a sponsor and a referral with no person or committee id (NULLs compare equal)', async () => {
    const db = migrated()
    const b = { ...bill(10), history: [], sasts: [], subjects: [],
      sponsors: [{ sponsor_type_id: 1, sponsor_order: 1 }],
      referrals: [{ date: '2026-01-03', chamber: 'H', chamber_id: 1, name: 'Rules' }] }
    for (const s of buildBillStatements(b, 'XX', 1)) db.exec(s)
    db.prepare(`INSERT INTO bill_sponsors (id, bill_id, people_id, sponsor_type_id, sponsor_order) VALUES (?, 10, NULL, 1, 1)`).run(uuid(6))
    db.prepare(`INSERT INTO bill_referrals (id, bill_id, date, committee_id, chamber, chamber_id, name) VALUES (?, 10, '2026-01-03', NULL, 'H', 1, 'Rules')`).run(uuid(7))
    const plan = await applyRepair(adapt(db))
    expect(plan.bills).toEqual([{ billId: 10, rows: { bill_sponsors: 1, bill_referrals: 1 } }])
  })

  it('does not match rows that differ in the key of each table', async () => {
    const db = migrated()
    seed(db, 10)
    ingestCopies(db, 10)
    db.prepare(`UPDATE bill_sponsors SET sponsor_order = 9 WHERE bill_id = 10 AND id LIKE '%-aaaa-%'`).run()
    db.prepare(`UPDATE bill_sasts SET sast_bill_id = 901 WHERE bill_id = 10 AND id LIKE '%-aaaa-%'`).run()
    db.prepare(`UPDATE bill_subjects SET subject_id = 8 WHERE bill_id = 10 AND id LIKE '%-aaaa-%'`).run()
    db.prepare(`UPDATE bill_referrals SET committee_id = 4 WHERE bill_id = 10 AND id LIKE '%-aaaa-%'`).run()
    const plan = await applyRepair(adapt(db))
    expect(plan.bills.map(b => Object.keys(b.rows))).toEqual([['bill_history']])
    expect(Object.keys(plan.unmatched[0].rows).sort()).toEqual(['bill_referrals', 'bill_sasts', 'bill_sponsors', 'bill_subjects'])
  })
})
