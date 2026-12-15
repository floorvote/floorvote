import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import { eq } from 'drizzle-orm'
import { getDb } from '../db/client'
import { userSessions, users } from '../db/schema'
import { hashToken } from './crypto'
import { superadminEmailStatus } from './superadminCentral'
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
 * What an operator session may do on this request, checked on every
 * authenticated request: `ok` while the address is listed, `end` once central's
 * list does not name it (the caller deletes the session), and `refuse` while the
 * list cannot be read (the caller answers 401 and keeps the session). A member's
 * session is always `ok`.
 */
export async function operatorSessionCheck(env: Env, session: { superadmin: number }, email: string): Promise<'ok' | 'end' | 'refuse'> {
  if (session.superadmin !== 1) return 'ok'
  const status = await superadminEmailStatus(env, email)
  return status === 'yes' ? 'ok' : status === 'no' ? 'end' : 'refuse'
}
