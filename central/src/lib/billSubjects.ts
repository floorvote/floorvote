// A bill's subjects in central's `bill_subjects` (#1201). LegiScan adds
// subjects to a bill after first publishing it without moving the bill's
// change_hash, so a subject change is found two ways: by the ingest, which
// compares getBill's subjects with the stored ones, and by the weekly dataset
// refresh (cron/vote-datasets.ts). Either way a bill whose subjects changed
// moves its `updated_at`, so instances store the new subjects on the next
// delivery, with no change record: nothing a member is told about.

import { sql } from 'drizzle-orm'
import type { Db } from '../types'

export type Subject = { subjectId: number; subjectName: string }

/**
 * A bill's subjects as one comparable value: order and repeats don't count,
 * a renamed subject does.
 */
export function subjectsKey(subjects: Subject[]): string {
  return JSON.stringify([...new Set(subjects.map(s => JSON.stringify([s.subjectId, s.subjectName])))].sort())
}

/** Whether two lists of a bill's subjects differ by more than order. */
export function subjectsDiffer(a: Subject[], b: Subject[]): boolean {
  return subjectsKey(a) !== subjectsKey(b)
}

/** The subjects central stores for one bill. */
export function storedSubjects(db: Db, billId: number): Promise<Subject[]> {
  return db.all<Subject>(sql`SELECT subject_id AS subjectId, subject_name AS subjectName FROM bill_subjects WHERE bill_id = ${billId}`)
}

/**
 * Cap on one statement's JSON parameter: D1 caps a statement at 100 KB, as in
 * lib/rollCallVotes.
 */
const MAX_JSON_CHARS = 60_000

/**
 * Replace the subjects of each given bill and move its `updated_at`, in one
 * batch (a transaction), so no bill is left with half its subjects or with
 * new subjects instances would never be sent. The one writer of
 * `bill_subjects`: a subject a bill lists twice is stored once, so a re-read
 * of the same list always compares equal. The ingest passes `touch: false`,
 * since it moves `updated_at` itself. Each statement carries many
 * bills as one JSON parameter, so thousands of bills take a few statements.
 *
 * Returns how many statements ran.
 */
export async function replaceBillSubjects(
  d1: D1Database,
  changed: { billId: number; subjects: Subject[] }[],
  { touch = true }: { touch?: boolean } = {},
): Promise<number> {
  const groups: { ids: number[]; rows: unknown[][]; chars: number }[] = []
  for (const b of changed) {
    const unique = [...new Map(b.subjects.map(s => [`${s.subjectId}\u0000${s.subjectName}`, s])).values()]
    const rows = unique.map(s => [b.billId, s.subjectId, s.subjectName])
    const chars = JSON.stringify(rows).length + String(b.billId).length + 1
    let group = groups.at(-1)
    if (!group || group.chars + chars > MAX_JSON_CHARS) {
      group = { ids: [], rows: [], chars: 0 }
      groups.push(group)
    }
    group.ids.push(b.billId)
    group.rows.push(...rows)
    group.chars += chars
  }
  if (groups.length === 0) return 0

  const remove = d1.prepare(`DELETE FROM bill_subjects WHERE bill_id IN (SELECT value FROM json_each(?))`)
  const insert = d1.prepare(`
    INSERT INTO bill_subjects (id, bill_id, subject_id, subject_name)
    SELECT lower(hex(randomblob(16))), json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]')
    FROM json_each(?)`)
  const moveUpdatedAt = d1.prepare(`UPDATE bills SET updated_at = datetime('now') WHERE bill_id IN (SELECT value FROM json_each(?))`)
  const stmts = groups.flatMap(g => [
    remove.bind(JSON.stringify(g.ids)),
    ...(g.rows.length > 0 ? [insert.bind(JSON.stringify(g.rows))] : []),
    ...(touch ? [moveUpdatedAt.bind(JSON.stringify(g.ids))] : []),
  ])
  await d1.batch(stmts)
  return stmts.length
}
