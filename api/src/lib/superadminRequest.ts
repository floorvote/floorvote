import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import { eq } from 'drizzle-orm'
import { getDb } from '../db/client'
import { userSessions, users } from '../db/schema'
import { hashToken } from './crypto'
import { superadminEmailStatus, superadminNotBefore } from './superadminCentral'
import { dbTsToEpoch } from '../../../shared/time'
import type { Env } from '../types'

/**
 * Superadmin operator authority for the current request: its session was
 * started by an operator handoff (`user_sessions.superadmin`), and the session's
 * address is on central's superadmin list now. A superadmin who signed in by
 * emailed link holds a member's session and no operator authority, whatever
 * the list says. Recognizing a superadmin's account (superadminCentral.ts)
 * grants nothing on its own.
 */
export async function isSuperadminRequest<E extends { Bindings: Env }>(c: Context<E, any, any>): Promise<boolean> {
  const rawToken = getCookie(c, 'session')
  if (!rawToken) return false
  const row = await getDb(c.env.DB)
    .select({ superadmin: userSessions.superadmin, email: users.email })
    .from(userSessions)
    .innerJoin(users, eq(users.id, userSessions.userId))
    .where(eq(userSessions.tokenHash, await hashToken(rawToken)))
    .get()
  if (!row || row.superadmin !== 1) return false
  return (await superadminEmailStatus(c.env, row.email)) === 'yes'
}

/**
 * Whether a session may go on, checked on every authenticated request for an
 * operator session and for any session of a superadmin-provisioned account:
 * `ok` while central lists the address, `end` once it does not (the caller
 * deletes the session) or once central's sign-out-everywhere cutoff for the
 * address is at or after the session's start (a session with no recorded start
 * counts as before it), and `refuse` while the list cannot be read (the caller
 * answers 401 and keeps the session). Any other session is always `ok`.
 */
export async function sessionListCheck(
  env: Env,
  session: { superadmin: number; createdAt: string | null },
  user: { email: string; superadminProvisioned: number },
): Promise<'ok' | 'end' | 'refuse'> {
  if (session.superadmin !== 1 && user.superadminProvisioned !== 1) return 'ok'
  const status = await superadminEmailStatus(env, user.email)
  if (status === 'unknown') return 'refuse'
  if (status === 'no') return 'end'
  const notBefore = await superadminNotBefore(user.email)
  if (notBefore !== null) {
    const began = session.createdAt === null ? NaN : dbTsToEpoch(session.createdAt)
    if (Number.isNaN(began) || began <= notBefore * 1000) return 'end'
  }
  return 'ok'
}
