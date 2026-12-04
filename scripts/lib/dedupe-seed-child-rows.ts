// One-time repair for #1163: central's child tables hold two copies of a bill's
// rows when the bulk seed wrote them (ids like `<bill_id>-<seq>`) and central's
// ingest then wrote its own (random UUID ids) beside them. Before #969 the seed
// had no guard against an already-ingested bill. The ingest replaces a bill's
// rows only when the provider reports a change, so a bill that stopped moving
// keeps both copies.
//
// In each table, a seed-id row is deleted only when a UUID row of the same bill
// matches it on content (the keys below). A bill whose seed rows include one the
// ingest copy lacks (the seed dump was newer than the bill's last ingest) is
// reported apart and left alone, since deleting would lose that row. Two rows of
// one scheme with the same content (a bill repeating an action on one day) each
// match, so one copy per ingest row remains. A bill holding one scheme is never
// touched, and a repaired table no longer qualifies, so a second run finds nothing.
//
// bill_calendar is not repaired. Since the ingest stopped deleting calendar rows
// (central/src/lib/billCalendar.ts), seed-id and UUID rows coexist legitimately,
// so the id scheme says nothing about a duplicate there.
//
// Tenants hold their own copy of a bill's history, so each repaired bill is also
// recorded in pending_bill_resends, which central's hourly job drains
// (cron/pending-resends.ts). POST /admin/resend-bills stays for a manual resend.
// The SQL is plain SQLite with no values computed by the app, so it
// would also run as a migration.
//
// Pure SQL builders over an injected database, so tests run them on SQLite and
// the CLI (scripts/dedupe-seed-child-rows.ts) runs them through wrangler.

export interface RepairDb {
  query(sql: string): Promise<Record<string, unknown>[]>
  exec(sql: string): Promise<void>
}

export interface RepairPlan {
  /** Bills to repair, by bill id, with the seed-id rows each table would lose. */
  bills: { billId: number; rows: Record<string, number> }[]
  /** Seed-id rows to delete per table. */
  rows: Record<string, number>
  totalRows: number
  /** Bills holding both schemes in a table whose seed rows do not all match an ingest row. Left alone. */
  unmatched: { billId: number; rows: Record<string, number> }[]
}

/** The tables the seed and the ingest both write under their own id schemes (build-bill-statements.ts, queue/processor.ts). */
export const REPAIRED_TABLES = ['bill_history', 'bill_sponsors', 'bill_sasts', 'bill_subjects', 'bill_referrals'] as const
type Table = typeof REPAIRED_TABLES[number]

// What a row duplicates on, per table. A value the seed writes as '' or 0 and the
// ingest writes as NULL (`h.chamber || null`, `s.people_id || null`) is normalized,
// and `IS` compares NULLs as equal.
const KEYS: Record<Table, (a: string) => string[]> = {
  bill_history: a => [`${a}.date`, `${a}.action`, `NULLIF(${a}.chamber, '')`],
  bill_sponsors: a => [`NULLIF(${a}.people_id, 0)`, `${a}.sponsor_order`],
  bill_sasts: a => [`${a}.sast_bill_id`, `${a}.type_id`],
  bill_subjects: a => [`${a}.subject_id`],
  bill_referrals: a => [`NULLIF(${a}.committee_id, 0)`, `${a}.date`],
}

// What crypto.randomUUID() writes: 36 characters in 8-4-4-4-12 groups.
const isUuid = (a: string) => `(length(${a}.id) = 36 AND ${a}.id GLOB '????????-????-????-????-????????????')`
// What the seed writes: `<bill_id>-...`. A row that is neither is left alone.
const isSeedId = (a: string) => `(NOT ${isUuid(a)} AND ${a}.id LIKE ${a}.bill_id || '-%')`

const uuidBills = (t: Table) => `SELECT bill_id FROM ${t} WHERE ${isUuid(t)}`
const sameContent = (t: Table) => KEYS[t](t).map((e, i) => `${e} IS ${KEYS[t]('u')[i]}`).join(' AND ')
const matched = (t: Table) =>
  `EXISTS (SELECT 1 FROM ${t} u WHERE u.bill_id = ${t}.bill_id AND ${isUuid('u')} AND ${sameContent(t)})`
// A seed row of a bill that also holds ingest rows in the table.
const seedOfDoubled = (t: Table) => `${isSeedId(t)} AND ${t}.bill_id IN (${uuidBills(t)})`
const unmatchedBills = (t: Table) => `SELECT bill_id FROM ${t} WHERE ${seedOfDoubled(t)} AND NOT ${matched(t)}`
// Deletable: a seed row matching an ingest row, in a table where every seed row does.
const deletable = (t: Table) => `${seedOfDoubled(t)} AND ${matched(t)} AND ${t}.bill_id NOT IN (${unmatchedBills(t)})`

/**
 * Per bill and table: the seed rows a repair would delete ('repair') and those with no
 * ingest match ('unmatched'). One query each, since D1 limits a compound SELECT to a few terms.
 */
export function planQueries(): string[] {
  return REPAIRED_TABLES.flatMap(t => [
    `SELECT '${t}' AS tbl, 'repair' AS kind, bill_id, COUNT(*) AS n FROM ${t} WHERE ${deletable(t)} GROUP BY bill_id ORDER BY bill_id;`,
    `SELECT '${t}' AS tbl, 'unmatched' AS kind, bill_id, COUNT(*) AS n FROM ${t} WHERE ${seedOfDoubled(t)} AND NOT ${matched(t)} GROUP BY bill_id ORDER BY bill_id;`,
  ])
}

const PENDING_TABLE = `CREATE TABLE IF NOT EXISTS pending_bill_resends (
  bill_id   INTEGER PRIMARY KEY,
  queued_at TEXT NOT NULL DEFAULT (datetime('now')),
  attempts  INTEGER NOT NULL DEFAULT 0
);`

/**
 * The repair: the pending-resend table, then each repaired bill recorded in it (while the
 * rows that make it repairable still exist), then the deletes. Central's hourly job
 * (cron/pending-resends.ts) sends the recorded bills to the tenants that track them.
 */
export function repairStatements(): string[] {
  return [
    PENDING_TABLE,
    ...REPAIRED_TABLES.map(t => `INSERT OR IGNORE INTO pending_bill_resends (bill_id) SELECT DISTINCT bill_id FROM ${t} WHERE ${deletable(t)};`),
    ...REPAIRED_TABLES.map(t => `DELETE FROM ${t} WHERE ${deletable(t)};`),
  ]
}

// No semicolons in the header: a migration runner may split on them.
const MIGRATION_HEADER = `-- Remove the doubled child rows an old bulk seed left in central (#1163).
--
-- Before #969 the bulk seed wrote a bill's history, sponsors, same-as links,
-- subjects, and referrals under ids like <bill_id>-<seq> beside the rows central's
-- ingest wrote under random UUIDs, on a bill the ingest had already fetched.
-- The ingest replaces a bill's rows only when its provider reports a change,
-- so a bill that stopped moving still lists each of those rows twice.
--
-- Per table, this deletes a seed-id row only when a UUID row of the same bill
-- matches it on content (history: date, action, chamber. sponsors: person and
-- order. same-as links: bill and type. subjects: subject. referrals: committee
-- and date). A table where any seed row has no match is left alone, since that
-- seed row holds data the ingest copy lacks. A bill with one id scheme is never
-- touched, so this does nothing on a fresh or clean database, and a second run
-- finds nothing. bill_calendar is not repaired, its rows legitimately coexist.
--
-- Tenants keep their own copy of a bill's history and re-read it only when central
-- sends the bill. So before deleting, each repaired bill is recorded in
-- pending_bill_resends, and central's hourly job sends those bills to the tenants
-- that track them and clears the rows. Nothing else needs doing after a deploy.
-- Generated from scripts/lib/dedupe-seed-child-rows.ts, and a test keeps them equal.
`

/** The text of central/migrations/0053_dedupe_seed_child_rows.sql. */
export function migrationSql(): string {
  return MIGRATION_HEADER + '\n' + repairStatements().join('\n\n') + '\n'
}

function toPlan(rows: Record<string, unknown>[]): RepairPlan {
  const repair = new Map<number, Record<string, number>>()
  const unmatched = new Map<number, Record<string, number>>()
  const perTable: Record<string, number> = {}
  let totalRows = 0
  for (const r of rows) {
    const billId = Number(r.bill_id), n = Number(r.n), tbl = String(r.tbl)
    const into = r.kind === 'repair' ? repair : unmatched
    into.set(billId, { ...into.get(billId), [tbl]: n })
    if (r.kind === 'repair') { perTable[tbl] = (perTable[tbl] ?? 0) + n; totalRows += n }
  }
  const list = (m: Map<number, Record<string, number>>) =>
    [...m].sort((a, b) => a[0] - b[0]).map(([billId, rows]) => ({ billId, rows }))
  return { bills: list(repair), rows: perTable, totalRows, unmatched: list(unmatched) }
}

/** What an apply would remove. Reads only. */
export async function planRepair(db: RepairDb): Promise<RepairPlan> {
  const rows: Record<string, unknown>[] = []
  for (const q of planQueries()) rows.push(...await db.query(q))
  return toPlan(rows)
}

/** Plans, then repairs. Returns the plan it acted on. Idempotent. */
export async function applyRepair(db: RepairDb): Promise<RepairPlan> {
  const plan = await planRepair(db)
  if (plan.bills.length === 0) return plan
  await db.exec(repairStatements().join('\n'))
  return plan
}
