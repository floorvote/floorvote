import { govinfoNativeKey, toGovInfoEntry, type GovInfoRecord } from './map'

/**
 * The SQL that gives a Congress's bills the rows the snapshot sync gives one no
 * instance tracks, without the sync (#1150): `provider_ids`, `provider_records`,
 * and `bills`. It is for a load an operator runs by hand into one central, so
 * it writes nothing the sync's other effects need and does nothing they do:
 * no `bill_tenants` link, no queue message, no notification, no session row.
 *
 * What it writes is what the sync writes for the same file, plus the two dated
 * fields the loader asks `parseBillFile` for (`dated`, map.ts), which the sync
 * never writes. The record and its hash come from `parseBillFile`, the bill's
 * columns from `toGovInfoEntry` (the entry the sync's own `toEntry` returns),
 * and the rest are the columns the sync leaves to their defaults. So on a
 * central with no Congress.gov key (a key puts meetings into the hash the sync
 * compares, which this does not), the sync's later pass finds the hash unchanged
 * and rewrites nothing. It does link the bill to every instance tracking US, as
 * it does any bill it lists, so it must not run on the central after the load.
 * A sync that did rewrite a stub (a changed file) would store it without the
 * dated fields.
 *
 * Every table is written with a conflict ignored, so a bill central already
 * holds (a tracked bill's ingest, an earlier load, a sync) keeps every column
 * it has, and a second run changes nothing. A bill on the skip list gets no
 * statement at all, and so does a bill a cutover from LegiScan carried (it is
 * filed under its carried id, so the key's own id is not the bill's). The session's id is read from `provider_ids`, where the sync
 * minted it, so a central that has never synced the Congress fails on the first
 * bill (the bill's session is NOT NULL) rather than loading bills with no session.
 */

export interface StubBill { record: GovInfoRecord; hash: string }

/** The most central bill ids one run can skip. A native key costs the statements nothing, so a long list is keys. */
export const MAX_SKIPPED_IDS = 1000

/** A SQL string literal. */
const lit = (value: string): string => `'${value.replace(/'/g, "''")}'`
/** A SQL literal for a nullable string. */
const orNull = (value: string | null | undefined): string => (value == null ? 'NULL' : lit(value))

/**
 * Three statements for each bill not skipped, in the order they must run.
 * `skip` holds native keys (`119/HR3132`) and central bill ids (`3000000012`).
 */
export function govinfoStubStatements(bills: readonly StubBill[], opts: { skip?: ReadonlySet<string> } = {}): string[] {
  const skip = opts.skip ?? new Set<string>()
  const skippedIds = [...skip].filter(s => /^\d+$/.test(s))
  // The list is written into each statement, up to three times, and D1 takes 100 KB of SQL in one.
  if (skippedIds.length > MAX_SKIPPED_IDS) {
    throw new Error(`${skippedIds.length} skipped bill ids would put the statements over D1's size limit (at most ${MAX_SKIPPED_IDS}). Skip by native keys (119/HR3132) instead, which cost nothing`)
  }
  const notSkippedId = skippedIds.length === 0 ? '' : ` AND id NOT IN (${skippedIds.join(', ')})`
  const out: string[] = []
  for (const { record, hash } of bills) {
    const key = govinfoNativeKey(record.congress, record.type, record.number)
    if (skip.has(key)) continue
    // The bill's own id, from the key, so the next two statements need no id of ours. None when a cutover from
    // LegiScan carried the bill: the sync files it under its carried id, not the one minted for the key.
    const bill = `(SELECT id FROM provider_ids WHERE provider = 'govinfo' AND kind = 'bill' AND native_key = ${lit(key)}${notSkippedId}`
      + ` AND NOT EXISTS (SELECT 1 FROM cutover_bills cb JOIN cutovers c ON c.id = cb.cutover_id WHERE cb.native_key = ${lit(key)} AND c.to_provider = 'govinfo' AND c.undone_at IS NULL))`
    // A record central holds for the key under another id is the carried bill's own (the same unique key), so it is left be.
    const recordElsewhere = (sameId: boolean) => `NOT EXISTS (SELECT 1 FROM provider_records WHERE provider = 'govinfo' AND native_key = ${lit(key)}${sameId ? '' : ` AND bill_id <> ${bill}`})`
    const session = `(SELECT id FROM provider_ids WHERE provider = 'govinfo' AND kind = 'session' AND native_key = ${lit(String(record.congress))})`
    const e = toGovInfoEntry(record, 0, hash)
    out.push(
      `INSERT OR IGNORE INTO provider_ids (provider, kind, native_key) VALUES ('govinfo', 'bill', ${lit(key)});`,
      `INSERT INTO provider_records (bill_id, provider, native_key, session_id, raw_json, raw_hash) SELECT ${bill}, 'govinfo', ${lit(key)}, ${session}, ${lit(JSON.stringify(record))}, ${lit(hash)} WHERE ${bill} IS NOT NULL AND ${recordElsewhere(true)} ON CONFLICT (bill_id) DO NOTHING;`,
      `INSERT INTO bills (bill_id, change_hash, session_id, state, provider, state_id, bill_number, title, description, status, status_date, last_action, last_action_date, state_link, bill_type) SELECT ${bill}, ${lit(hash)}, ${session}, 'US', 'govinfo', 0, ${lit(e.number)}, ${lit(e.title ?? e.number)}, ${orNull(e.description)}, ${Number(e.status ?? 1)}, ${orNull(e.status_date)}, ${orNull(e.last_action)}, ${orNull(e.last_action_date)}, ${orNull(e.state_link)}, ${lit(e.bill_type ?? 'B')} WHERE ${bill} IS NOT NULL AND ${recordElsewhere(false)} ON CONFLICT (bill_id) DO NOTHING;`,
    )
  }
  return out
}
