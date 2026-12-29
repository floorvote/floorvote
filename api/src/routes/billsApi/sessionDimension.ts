import { sql, type SQL } from 'drizzle-orm'
import type { AppDb } from '../../types'
import type { BillsCondition } from './query'
import { CUBE_SESSION, CUBE_STATE, CUBE_YEAR_START, type CubeRow } from './facetCounts'

/**
 * The Session dimension (#1330): `sessionStatus` (current or past), `year` (a year sessions met in), and `sessionName` (a named
 * session, `XX:<name>`). Every value resolves to a list of (state, session name) pairs, read from the instance's session copy
 * (`legislative_sessions`, lib/legislativeSessions.ts) and the bills' own sessions, and a bill meets a value when its state and
 * session are one of its pairs. The pairs test only the columns the facets cube groups by (state, session, year_start), so the
 * cube applies them to its rows, and its per-session counts are summed here into the counts of every value (`sessionValuesOf`).
 *
 * - **Current**: the copy's current sessions (central's rule: the newest regular session, and a special of its cycle), and drafts.
 * - **Past**: the copy's other sessions.
 * - **Year Y**: the sessions that started in or before Y and ended in or after it, and the drafts of year Y.
 * - **A named session**: that state's session of that name, or with no state, the name in every state.
 *
 * A session the copy does not list falls back on the bills' own years: current when a bill of it ends this year or later, the
 * sort's fallback (`sessionYearTier`). That is every session before the first copy arrives, the sessions of a state the copy does
 * not cover, and a session the copy no longer lists in a state it does (a provider cutover, or a session central renamed or
 * dropped while the bills keep its name). So every bill is current or past.
 *
 * Drafts belong to no session: they are stored with an empty session name, which is how the pairs and the cube's rows tell them
 * (`is_draft` is not one of the cube's columns). A tracked bill gets an empty name only when central sends it with neither a
 * session name nor a session id (`resolveSessionLabel`, queue/processor.ts), which no provider does today; such a bill would be
 * counted as a draft is, current and in its own start year, where the sort reads its end year. That is the one place the two
 * could disagree, and it needs a bill with no session at all.
 *
 * The pairs travel as one JSON value, as the committee filter's ids do (query.ts), so the condition binds the same few values
 * however many sessions it names: a 50-state Current filter stays within D1's 100.
 */

/** One session as the dimension reads it: its years and whether it is current. */
export type CatalogSession = {
  state: string; name: string; yearStart: number | null; yearEnd: number | null; current: boolean
  /** The session is in the instance's copy of central's list (`legislative_sessions`), not read from the bills' own years. */
  listed?: boolean
}

/** Every session the instance knows, by `sessionKey`. Read once a request (`loadSessionCatalog`). */
export type SessionCatalog = ReadonlyMap<string, CatalogSession>

export const EMPTY_CATALOG: SessionCatalog = new Map()

/** A catalog of the given sessions. */
export const catalogOf = (sessions: readonly CatalogSession[]): SessionCatalog => new Map(sessions.map(s => [sessionKey(s.state, s.name), s]))

const sessionKey = (state: string, name: string) => JSON.stringify([state, name])

/** A session's value as a `sessionName` filter value and facet key: `XX:<name>`. */
export const encodeSessionName = (state: string, name: string) => `${state}:${name}`

/** A `sessionName` value as its state and name. A value with no state prefix (two capital letters and a colon) names no state. */
export function decodeSessionName(value: string): { state: string | null; name: string } {
  const m = /^([A-Z]{2}):(.+)$/s.exec(value)
  return m ? { state: m[1], name: m[2] } : { state: null, name: value }
}

/**
 * The sessions the instance knows: the copy's, by state and name, and every other session its bills hold (every session, before
 * the first copy), from the bills' own years. A bill's (state, session) pairs are read from the covering facets index (7 ms for
 * 100,000 bills, where the planner's own choice, the state index, read every row: 90 ms), and only the bills of sessions the copy
 * lacks are read for their years, by the session index, so with a copy that lists every session no bill row is.
 *
 * A session the copy lacks is current as the sort's fallback says (`sessionYearTier`): a bill of it ends this year or later, a
 * missing end year counting as none. Its years for a year pick run from its first start year to its last end (or start) year.
 */
export async function loadSessionCatalog(db: AppDb, thisYear = new Date().getUTCFullYear()): Promise<SessionCatalog> {
  const copied = await db.all(sql`SELECT state, name, MIN(year_start) AS ys, MAX(year_end) AS ye, MAX(current) AS cur
    FROM legislative_sessions GROUP BY state, name`) as Array<{ state: string; name: string; ys: number; ye: number; cur: number }>
  const catalog = new Map<string, CatalogSession>()
  for (const r of copied) catalog.set(sessionKey(r.state, r.name), { state: r.state, name: r.name, yearStart: r.ys, yearEnd: r.ye, current: Number(r.cur) === 1, listed: true })

  // COUPLING: this statement names idx_bills_facets (migration 0124), and SQLite refuses a statement whose INDEXED BY names no
  // index. A migration that drops or renames that index, or takes state or session out of it, must change this statement in
  // the same change: without it the planner reads the table through idx_bills_state, about 13 times slower.
  const held = await db.all(sql`SELECT DISTINCT state, session AS name FROM bills INDEXED BY idx_bills_facets WHERE session <> ''`) as Array<{ state: string; name: string }>
  const missing = held.filter(r => !catalog.has(sessionKey(r.state, r.name)))
  if (missing.length === 0) return catalog
  const names = [...new Set(missing.map(r => r.name))]
  const own = await db.all(sql`SELECT state, session AS name, MIN(year_start) AS ys, MAX(COALESCE(year_end, year_start)) AS ye,
      MAX(COALESCE(year_end, 0)) AS ends
    FROM bills WHERE session IN (SELECT value FROM json_each(${JSON.stringify(names)})) GROUP BY state, session`) as Array<{ state: string; name: string; ys: number | null; ye: number | null; ends: number }>
  for (const r of own) {
    const key = sessionKey(r.state, r.name)
    if (catalog.has(key)) continue
    catalog.set(key, { state: r.state, name: r.name, yearStart: r.ys, yearEnd: r.ye, current: Number(r.ends) >= thisYear })
  }
  return catalog
}

/** One pair a value matches: a state (or any, null), a session name ('' for drafts), and for a draft its year (or any, null). */
type Pair = readonly [state: string | null, name: string, year: number | null]

const metIn = (s: CatalogSession, year: number) =>
  s.yearStart !== null && s.yearStart <= year && (s.yearEnd ?? s.yearStart) >= year

/** The pairs of a session status: the sessions that are current (with the drafts) or past. */
export function statusPairs(catalog: SessionCatalog, status: 'current' | 'past'): Pair[] {
  const pairs: Pair[] = [...catalog.values()].filter(s => s.current === (status === 'current')).map(s => [s.state, s.name, null])
  return status === 'current' ? [...pairs, [null, '', null]] : pairs
}

/** The pairs of the years sessions met in, with the drafts of those years. */
export function yearPairs(catalog: SessionCatalog, years: readonly number[]): Pair[] {
  const sessions = [...catalog.values()].filter(s => years.some(y => metIn(s, y)))
  return [...sessions.map((s): Pair => [s.state, s.name, null]), ...years.map((y): Pair => [null, '', y])]
}

/** The pairs of named sessions: a state's session, or a name in every state. */
export function namePairs(values: readonly string[]): Pair[] {
  return values.map(decodeSessionName).filter(v => v.name !== '').map((v): Pair => [v.state, v.name, null])
}

/**
 * A bill meets one of `pairs`. Each kind of pair is one membership test against a list bound as one JSON value, which SQLite reads
 * once a statement into a table it looks each bill up in: a state's session by the (state, session) row value, a name in any state
 * by the session alone, and a draft by its year. (An EXISTS over the pairs, correlated with each bill, parsed the list again for
 * every bill: 0.6 to 3 s for a Current filter over 93,000 bills. A key joined from the state and the session cost three times the
 * row value.)
 *
 * The tests are the branches of a CASE, so each is read as true or not, never NULL. The counts and the cube test a fact where its
 * NULL matters (`COALESCE(<fact>, 0)`), and there a row value's IN, which is NULL when the bill matches no pair but the list holds
 * a NULL, scans the whole list for every bill to tell: a Past menu read the list once a bill, and took 25 times as long as
 * the CASE, which reads each bill once.
 *
 * `steer` leads the list's test with the bill's session among the pairs' names, which seeks the session index: worth it for a pick
 * of few sessions (Current, a named session), and 120 to 160 ms slower than the scan on a large instance for a pick of many
 * (Past, a year, which take most bills). The facets never take it: they read only the facets index's columns (`facets`), as the
 * year and the stage do (#1023).
 */
export function pairsCondition(pairs: readonly Pair[], options: { facets?: boolean; steer: boolean }): BillsCondition {
  const unique = <T,>(xs: T[]) => [...new Map(xs.map(x => [JSON.stringify(x), x])).values()]
  const qualified = unique(pairs.filter(p => p[0] !== null && p[1] !== '').map(p => [p[0], p[1]]))
  const anywhere = unique(pairs.filter(p => p[0] === null && p[1] !== '').map(p => p[1]))
  const drafts = pairs.filter(p => p[1] === '')
  const anyDraft = drafts.some(p => p[2] === null)
  const draftYears = unique(drafts.map(p => p[2]).filter((y): y is number => y !== null))
  const names = unique(pairs.map(p => p[1]))
  const json = (values: unknown[]) => JSON.stringify(values)
  return t => {
    const tests: SQL[] = []
    if (qualified.length > 0) {
      tests.push(sql`(${t.state}, ${t.session}) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${json(qualified)}))`)
    }
    if (anywhere.length > 0) tests.push(sql`${t.session} IN (SELECT value FROM json_each(${json(anywhere)}))`)
    if (anyDraft) tests.push(sql`${t.session} = ''`)
    else if (draftYears.length > 0) tests.push(sql`(${t.session} = '' AND ${t.yearStart} IN (SELECT value FROM json_each(${json(draftYears)})))`)
    // No pair: no bill.
    if (tests.length === 0) return sql`0 = 1`
    const exact = sql`(CASE ${sql.join(tests.map(test => sql`WHEN ${test} THEN 1`), sql` `)} ELSE 0 END)`
    return options.facets || !options.steer ? exact : sql`unlikely(${t.session} IN (SELECT value FROM json_each(${json(names)}))) AND ${exact}`
  }
}

/** Every bill, for a pick of both current and past. */
export const everySession: BillsCondition = () => sql`1 = 1`

/**
 * A cube row's value of each key of the dimension, tagged by key (`status:`, `year:`, `name:`), as `pairsCondition` matches it.
 * Read once for each state, session, and start year, which the cube's rows (about 9,000 grouped ones on the largest instance) share.
 */
export function sessionValuesOf(catalog: SessionCatalog): (r: CubeRow) => readonly string[] {
  const seen = new Map<string, readonly string[]>()
  const read = (state: string, session: string, yearStart: number | null): readonly string[] => {
    if (session === '') return ['status:current', ...(yearStart === null ? [] : [`year:${yearStart}`])]
    const out = [`name:${encodeSessionName(state, session)}`]
    const known = catalog.get(sessionKey(state, session))
    if (!known) return out
    out.push(known.current ? 'status:current' : 'status:past')
    if (known.yearStart !== null) for (let y = known.yearStart; y <= (known.yearEnd ?? known.yearStart); y++) out.push(`year:${y}`)
    return out
  }
  return r => {
    const [state, session, yearStart] = [String(r.values[CUBE_STATE]), String(r.values[CUBE_SESSION] ?? ''), (r.values[CUBE_YEAR_START] ?? null) as number | null]
    const key = sessionKey(state, session) + String(yearStart)
    let values = seen.get(key)
    if (!values) seen.set(key, values = read(state, session, yearStart))
    return values
  }
}

/**
 * Each named session counted, with its state, whether it is current (null when the copy and the bills say nothing of it), and
 * its years from the instance's session copy, which the menu orders by (#1332). A session the copy does not list has no years
 * here (null): the catalog holds the bills' own years for it, which are no list of the session's own, and no bill is read for them.
 */
export function sessionInfoOf(catalog: SessionCatalog, keys: readonly string[]): Record<string, { state: string; name: string; current: boolean | null; yearStart: number | null; yearEnd: number | null }> {
  return Object.fromEntries(keys.map(k => {
    const { state, name } = decodeSessionName(k)
    const session = catalog.get(sessionKey(state ?? '', name))
    const years = session?.listed ? session : null
    return [k, { state: state ?? '', name, current: session?.current ?? null, yearStart: years?.yearStart ?? null, yearEnd: years?.yearEnd ?? null }]
  }))
}
