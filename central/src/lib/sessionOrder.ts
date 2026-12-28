import { inArray } from 'drizzle-orm'
import { sessions } from '../db/schema'
import type { Db } from '../types'

/** One session in its state's order, as instances read it (GET /tenants/:tenantId/sessions). */
export interface OrderedSession {
  sessionId: number
  name: string
  yearStart: number
  yearEnd: number
  special: boolean
  sequence: number
  sineDie: boolean
  current: boolean
}

type Row = Pick<typeof sessions.$inferSelect, 'sessionId' | 'state' | 'sessionName' | 'yearStart' | 'yearEnd' | 'special' | 'sequence' | 'sineDie'>

/**
 * The state's newest regular session: highest year_start, and of two
 * providers' rows for one year (a cutover marks the old one ended), the one
 * still in progress. It stays current after it adjourns until a later regular
 * session is listed, as a pre-filed one is.
 */
function newestRegular(rows: Row[]): Row | undefined {
  return rows.filter(r => r.special === 0)
    .sort((a, b) => b.yearStart - a.yearStart || a.sineDie - b.sineDie || b.sessionId - a.sessionId)[0]
}

/**
 * Every session of each state, in the state's order: newest year_start first,
 * then highest sequence first, so a special that starts in a two-year regular
 * session's first year sorts above it, since it met later. A session is
 * current when it sits at or after the state's newest regular session in that
 * order: the regular session itself and any special from its cycle, adjourned
 * or not. Adjournment is not part of the rule, so it is the same for every
 * provider. A state whose provider lists no regular session anchors on its
 * newest session instead, so that session stays current until a newer one is
 * listed.
 *
 * A state with no sessions is left out. `*` in `states` (a tenant's coverage of
 * every state) means every state central holds sessions for.
 */
export async function orderedSessions(db: Db, states: readonly string[]): Promise<Record<string, OrderedSession[]>> {
  if (states.length === 0) return {}
  const query = db.select({
    sessionId: sessions.sessionId, state: sessions.state, sessionName: sessions.sessionName,
    yearStart: sessions.yearStart, yearEnd: sessions.yearEnd, special: sessions.special,
    sequence: sessions.sequence, sineDie: sessions.sineDie,
  }).from(sessions)
  const rows: Row[] = states.includes('*') ? await query.all() : await query.where(inArray(sessions.state, [...states])).all()

  const byState = new Map<string, Row[]>()
  for (const r of rows) byState.set(r.state, [...(byState.get(r.state) ?? []), r])

  const out: Record<string, OrderedSession[]> = {}
  for (const [state, stateRows] of byState) {
    // A state whose provider lists no regular session anchors on its newest session in the order.
    const regular = newestRegular(stateRows)
      ?? [...stateRows].sort((a, b) => b.yearStart - a.yearStart || b.sequence - a.sequence || a.sineDie - b.sineDie || b.sessionId - a.sessionId)[0]
    // At or after the current regular session in the state's order; a tied row is another provider's copy of a session, current only if it is the regular one.
    const isCurrent = (r: Row) => r === regular || (regular !== undefined
      && (r.yearStart > regular.yearStart || (r.yearStart === regular.yearStart && r.sequence > regular.sequence)))
    out[state] = stateRows
      .map(r => ({ r, current: isCurrent(r) }))
      // Rows tied on year and sequence are two providers' copies of one session: the current one first.
      .sort((a, b) => b.r.yearStart - a.r.yearStart || b.r.sequence - a.r.sequence
        || Number(b.current) - Number(a.current) || a.r.sineDie - b.r.sineDie || b.r.sessionId - a.r.sessionId)
      .map(({ r, current }) => ({
        sessionId: r.sessionId, name: r.sessionName, yearStart: r.yearStart, yearEnd: r.yearEnd,
        special: r.special === 1, sequence: r.sequence, sineDie: r.sineDie === 1, current,
      }))
  }
  return out
}
