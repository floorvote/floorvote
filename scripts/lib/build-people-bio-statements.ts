// The UPDATE statements for update-people-bio-json.ts. Pure, so a test can feed
// it a hostile LegiScan response without wrangler or a database.

import { esc } from './build-bill-statements'

/**
 * people_id is emitted UNQUOTED, and the response it comes from is `any`-typed,
 * so it must be proven a positive safe integer before it reaches SQL: a number,
 * or a string of digits and nothing else. Anything else is null.
 */
export function peopleId(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^[0-9]+$/.test(v) ? Number(v) : NaN
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/** One UPDATE per person with a valid people_id. The rest are counted in `skipped`, and none of their text is used. */
export function buildBioUpdates(people: any[]): { statements: string[]; skipped: number } {
  const statements: string[] = []
  let skipped = 0
  for (const p of people) {
    const id = peopleId(p?.people_id)
    if (id === null) { skipped++; continue }
    statements.push(`UPDATE people SET bio_json = ${esc(JSON.stringify(p.bio ?? null))} WHERE people_id = ${id};`)
  }
  return { statements, skipped }
}
