// One-time repair for #1163: central's child tables hold two copies of a bill's
// rows when the bulk seed wrote them (ids like `<bill_id>-<seq>`) and central's
// ingest then wrote its own (random UUID ids) beside them. Before #969 the seed
// had no guard against an already-ingested bill. The ingest replaces a bill's
// rows only when the provider reports a change, so a bill that stopped moving
// keeps both copies.
//
// For every bill holding rows of both id schemes in one of these tables, the
// seed-id rows are deleted and the bill's `updated_at` is moved, since
// `updated_at` is the version tenants compare when central delivers a bill
// (api/src/queue/processor.ts), so the next delivery stores the repaired
// children instead of skipping the bill as unchanged. A bill holding only one
// scheme is never touched, and a repaired bill no longer qualifies, so a second
// run finds nothing.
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
  /** Seed-id rows per table. */
  rows: Record<string, number>
  totalRows: number
}

/** The tables the seed and the ingest both write under their own id schemes (build-bill-statements.ts, queue/processor.ts). */
export const REPAIRED_TABLES = ['bill_history', 'bill_sponsors', 'bill_sasts', 'bill_subjects', 'bill_referrals'] as const

// What crypto.randomUUID() writes: 36 characters in 8-4-4-4-12 groups.
const isUuid = (t: string) => `(length(${t}.id) = 36 AND ${t}.id GLOB '????????-????-????-????-????????????')`
// What the seed writes: `<bill_id>-...`. A row that is neither is left alone.
const isSeedId = (t: string) => `(NOT ${isUuid(t)} AND ${t}.id LIKE ${t}.bill_id || '-%')`
const hasIngestRows = (t: string) => `EXISTS (SELECT 1 FROM ${t} u WHERE u.bill_id = ${t}.bill_id AND ${isUuid('u')})`

/** Seed-id rows per bill and table, for bills that also hold ingest rows in that table. */
export function planSql(): string {
  return REPAIRED_TABLES.map(t =>
    `SELECT '${t}' AS tbl, bill_id, COUNT(*) AS n FROM ${t} WHERE ${isSeedId(t)} AND ${hasIngestRows(t)} GROUP BY bill_id`,
  ).join('\nUNION ALL\n') + '\nORDER BY bill_id, tbl;'
}

export function repairStatements(now: string): string[] {
  const q = `'${now.replace(/'/g, "''")}'`
  const affected = REPAIRED_TABLES.map(t =>
    `SELECT bill_id FROM ${t} WHERE ${isSeedId(t)} AND ${hasIngestRows(t)}`,
  ).join(' UNION ')
  return [
    // The marker moves first: a failure between the two statements leaves the
    // bill still qualifying, so a re-run finishes both, where the other order
    // could leave the rows deleted and the marker unmoved.
    `UPDATE bills SET updated_at = ${q} WHERE bill_id IN (${affected});`,
    ...REPAIRED_TABLES.map(t => `DELETE FROM ${t} WHERE ${isSeedId(t)} AND ${hasIngestRows(t)};`),
  ]
}

function toPlan(rows: Record<string, unknown>[]): RepairPlan {
  const byBill = new Map<number, Record<string, number>>()
  const perTable: Record<string, number> = {}
  let totalRows = 0
  for (const r of rows) {
    const billId = Number(r.bill_id), n = Number(r.n), tbl = String(r.tbl)
    byBill.set(billId, { ...byBill.get(billId), [tbl]: n })
    perTable[tbl] = (perTable[tbl] ?? 0) + n
    totalRows += n
  }
  return {
    bills: [...byBill].sort((a, b) => a[0] - b[0]).map(([billId, rows]) => ({ billId, rows })),
    rows: perTable,
    totalRows,
  }
}

/** What an apply would remove. Reads only. */
export async function planRepair(db: RepairDb): Promise<RepairPlan> {
  return toPlan(await db.query(planSql()))
}

/** Plans, then repairs. Returns the plan it acted on. Idempotent. */
export async function applyRepair(db: RepairDb, now: string): Promise<RepairPlan> {
  const plan = await planRepair(db)
  if (plan.bills.length === 0) return plan
  await db.exec(repairStatements(now).join('\n'))
  return plan
}
