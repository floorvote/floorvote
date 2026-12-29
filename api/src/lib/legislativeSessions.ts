import { sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { bills, legislativeSessions } from '../db/schema'
import { centralFetch } from './centralFetch'
import type { AppDb, Env } from '../types'
import type { BillsTable } from './teamFields'

/**
 * The instance's copy of central's session order (#1207).
 *
 * Central defines, for each state, the order of its sessions (newest start year,
 * then highest sequence) and which are current: those at or after the state's
 * current regular session in that order, adjourned or not
 * (central/src/lib/sessionOrder.ts). It sends both through
 * `GET /tenants/:tenantId/sessions`. The hourly job keeps a copy in
 * `legislative_sessions`, so a bill list that holds more than one session can sort
 * the next session's bills above an ended session's, and the priority warning
 * (#1209) can tell a session that is over, with no call to central when a page
 * is read.
 *
 * - **Refresh.** One `db.batch`, which D1 runs as one transaction, replaces the
 *   whole copy with central's answer. A failed call, a malformed answer, or one with no
 *   sessions at all throws before anything is written, so the last copy stands, and an instance that has
 *   never had an answer has no copy.
 * - **No copy.** Every reader treats "no rows" as "not known yet" and does what
 *   it did before this table: the bill list sorts by `year_end` (see
 *   `sessionYearTier`), and the warning stays quiet (`billSessionCurrent`).
 */

/** One session as central sends it. */
interface CentralSession {
  sessionId: number | string
  name: string
  yearStart: number
  yearEnd: number
  special: boolean
  sequence: number
  sineDie: boolean
  current: boolean
}

function parseSessions(body: unknown): Record<string, CentralSession[]> {
  const bad = () => new Error('central sessions: the answer is not a session order')
  const states = (body as { states?: unknown } | null)?.states
  if (!states || typeof states !== 'object' || Array.isArray(states)) throw bad()
  const out: Record<string, CentralSession[]> = {}
  for (const [state, list] of Object.entries(states)) {
    if (!Array.isArray(list)) throw bad()
    for (const s of list as Partial<CentralSession>[]) {
      const ok = s && (typeof s.sessionId === 'number' || typeof s.sessionId === 'string')
        && typeof s.name === 'string' && Number.isFinite(s.yearStart) && Number.isFinite(s.yearEnd)
        && typeof s.special === 'boolean' && typeof s.sineDie === 'boolean' && typeof s.current === 'boolean'
        && Number.isFinite(s.sequence)
      if (!ok) throw bad()
    }
    out[state] = list as CentralSession[]
  }
  return out
}

// A row binds eleven parameters and D1 allows 100 in one statement.
const INSERT_CHUNK = 9

/** One band of the past order holds this many places: a state's sessions that ended in the same year. */
const BAND = 100

/**
 * Each past session's rank in the order of past sessions across states (#1329), and null for a current one.
 * Sessions order by end year, most recent first: each distinct end year is a band. Inside a band a state's
 * sessions keep the state's own order (a special sits above the regular session it followed), and sessions
 * of different states at the same place tie, as current sessions do. Lower is more recent. The sort reads it
 * as one lookup per bill; migration 0138 backfills stored rows with the same rule.
 */
export function withPastRanks<T extends { state: string; yearEnd: number; position: number; current: boolean }>(rows: T[]): (T & { pastRank: number | null })[] {
  const past = rows.filter(r => !r.current)
  const years = [...new Set(past.map(r => r.yearEnd))].sort((x, y) => y - x)
  const place = new Map<T, number>()
  const groups = new Map<string, T[]>()
  for (const r of past) {
    const k = `${r.state}\u0000${r.yearEnd}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  for (const g of groups.values()) g.sort((x, y) => x.position - y.position).forEach((r, i) => place.set(r, i))
  return rows.map(r => ({
    ...r,
    pastRank: r.current ? null : years.indexOf(r.yearEnd) * BAND + Math.min(place.get(r)!, BAND - 1),
  }))
}

/**
 * Replace the copy with central's answer for this instance's states. Throws, and
 * leaves the copy as it was, when central cannot be reached or answers badly.
 */
export async function syncLegislativeSessions(env: Env, db: AppDb): Promise<{ states: number; sessions: number }> {
  const res = await centralFetch(env, `/tenants/${env.TENANT_ID}/sessions`)
  if (!res.ok) throw new Error(`central sessions HTTP ${res.status}`)
  const byState = parseSessions(await res.json())

  const rows = Object.entries(byState).flatMap(([state, list]) => list.map((s, position) => ({
    state, sessionId: String(s.sessionId), name: s.name, yearStart: s.yearStart, yearEnd: s.yearEnd,
    special: s.special, sequence: s.sequence, sineDie: s.sineDie, current: s.current, position,
  })))
  const ranked = withPastRanks(rows)
  // Every instance covers a state with sessions, so an answer with none is central failing to read them, not
  // an instance that covers nothing: keep the last copy, as for an error.
  if (rows.length === 0) throw new Error('central sessions: the answer has no sessions')
  const inserts = []
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) inserts.push(db.insert(legislativeSessions).values(ranked.slice(i, i + INSERT_CHUNK)))
  await db.batch([db.delete(legislativeSessions), ...inserts] as [ReturnType<typeof db.delete>, ...typeof inserts])
  return { states: Object.values(byState).filter(l => l.length > 0).length, sessions: rows.length }
}

/**
 * Whether a bill's session is current, as one SQL value over `legislative_sessions`
 * for the bill table (or alias) `b`: 1 when it is, 0 when the session is over (not
 * its state's newest regular session, and not a special still meeting), and NULL
 * when the copy says nothing about it (no copy yet, or a session it does not list).
 * A draft is always 1, since it belongs to no session that can end.
 *
 * Every reader of "is this bill's session current" goes through this expression: the
 * default sort below, and the priority warning (#1209), so they cannot disagree.
 */
export function billSessionCurrent(b: BillsTable): SQL {
  return sql`CASE WHEN ${b.isDraft} THEN 1 ELSE (SELECT ls.current FROM legislative_sessions ls WHERE ls.state = ${b.state} AND ls.session_id = ${b.sessionId}) END`
}

/**
 * `billSessionCurrent` for the bills named by `ids` (a SQL list of bill ids), by bill id, as the API sends it: true,
 * false, or null when not known. One read through an alias, since the expression must name its columns by the
 * bill table's alias, not bare, or its `state` would bind to the lookup's own.
 */
export async function sessionCurrentOf(db: AppDb, ids: SQL): Promise<Map<string, boolean | null>> {
  const b = alias(bills, 'sc') as unknown as BillsTable
  const rows = await db.all(sql`SELECT sc.id AS id, ${billSessionCurrent(b)} AS cur FROM bills sc WHERE sc.id IN ${ids}`) as { id: string; cur: number | null }[]
  return new Map(rows.map(r => [r.id, sessionCurrentFlag(r.cur)]))
}

/**
 * `billSessionCurrent` for a query that selects from `bills` itself, not an alias: the same lookup with the table's
 * columns named in full (a bare `state` inside the subquery would bind to `legislative_sessions`' own). It lets a
 * statement that already reads the bills carry the flag, for the list's two-statement budget. Keep the two in step.
 */
export const billsSessionCurrent: SQL = sql`CASE WHEN "bills"."is_draft" THEN 1 ELSE (SELECT ls.current FROM legislative_sessions ls WHERE ls.state = "bills"."state" AND ls.session_id = "bills"."session_id") END`

/** `billSessionCurrent`'s value as the API sends it: true, false, or null for unknown. The web warns only on false. */
export function sessionCurrentFlag(v: number | null | undefined): boolean | null {
  return v === null || v === undefined ? null : Number(v) === 1
}

/** Sorts above every session's position, so current sessions tie at the top. */
export const CURRENT_TIER = 1_000_000
/** A session that is over starts here, less its past rank (its position in its state's order when the copy has no rank). */
const ENDED_TIER = 100_000

/**
 * The default order's first tier for bill table `b`, larger first: current
 * sessions at the top, tied across states, then every other session by its
 * past rank (end year, most recent first, across states, then each state's order).
 * Drafts sort as current.
 *
 * A bill whose session the copy does not list falls back on its `year_end`: a
 * session that ends this year or later counts as current, an earlier one sorts
 * below every session the copy placed. With no copy at all the tier is
 * `withoutCopy`, so the list sorts exactly as it did before this table.
 */
export function sessionYearTier(b: BillsTable, withoutCopy: SQL, currentYear: SQL): SQL {
  return sql`CASE WHEN NOT EXISTS (SELECT 1 FROM legislative_sessions) THEN ${withoutCopy} ELSE COALESCE(
    CASE WHEN ${b.isDraft} THEN ${sql.raw(String(CURRENT_TIER))} END,
    (SELECT CASE WHEN ls.current = 1 THEN ${sql.raw(String(CURRENT_TIER))} ELSE ${sql.raw(String(ENDED_TIER))} - COALESCE(ls.past_rank, ls.position) END
       FROM legislative_sessions ls WHERE ls.state = ${b.state} AND ls.session_id = ${b.sessionId}),
    CASE WHEN COALESCE(${b.yearEnd}, 0) >= ${currentYear} THEN ${sql.raw(String(CURRENT_TIER))} ELSE COALESCE(${b.yearEnd}, 0) END
  ) END`
}
