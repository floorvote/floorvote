import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../db/schema'
import type { Context, MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { Env } from '../types'
import { secretsMatch } from './auth'

type DB = ReturnType<typeof drizzle<typeof schema>>

export type DashEnv = { Bindings: Env; Variables: { adminEmail: string } }

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

// ---------- token utilities ----------

export async function generateToken(): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return toHex(bytes)
}

export async function hashToken(token: string): Promise<string> {
  const data = new TextEncoder().encode(token)
  const hashBuffer = await crypto.subtle.digest('SHA-256', data)
  return toHex(new Uint8Array(hashBuffer))
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('')
}

// ---------- superadmin email check ----------

export function isSuperAdmin(email: string, superAdminEmails: string | undefined): boolean {
  if (!superAdminEmails) return false
  const list = superAdminEmails.split(',').map(e => e.trim().toLowerCase()).filter(Boolean)
  return list.includes(email.toLowerCase())
}

// ---------- admin sessions (central-issued cookies) ----------

export async function createAdminSession(
  db: DB,
  email: string,
  opts: { ttlMs?: number } = {},
): Promise<{ rawToken: string; expiresAt: string }> {
  const rawToken = await generateToken()
  const tokenHash = await hashToken(rawToken)
  const ttl = opts.ttlMs ?? SESSION_TTL_MS
  const expiresAt = new Date(Date.now() + ttl).toISOString()
  await db.insert(schema.adminSessions).values({
    id: crypto.randomUUID(),
    email: email.toLowerCase(),
    tokenHash,
    expiresAt,
  })
  return { rawToken, expiresAt }
}

// A session in use is pushed back out to a full SESSION_TTL_MS once less than
// this much of it is left, so it slides like an instance member's and is
// written at most once a day.
const SESSION_RENEW_BELOW_MS = 29 * 24 * 60 * 60 * 1000

/**
 * The live session for `rawToken`, or null. A session is live while it is
 * unexpired AND its address is still on `superAdminEmails`: taking someone off
 * the list ends their dashboard access at once. A live session with less than
 * 29 days left is renewed to 30 days from now; `renewedExpiresAt` is then set,
 * and the caller re-sets the cookie with it.
 */
export async function lookupAdminSession(
  db: DB,
  rawToken: string,
  superAdminEmails: string | undefined,
): Promise<{ email: string; renewedExpiresAt?: string } | null> {
  const tokenHash = await hashToken(rawToken)
  const row = await db
    .select({ email: schema.adminSessions.email, expiresAt: schema.adminSessions.expiresAt })
    .from(schema.adminSessions)
    .where(eq(schema.adminSessions.tokenHash, tokenHash))
    .get()
  if (!row) return null
  const now = Date.now()
  const expiresMs = new Date(row.expiresAt).getTime()
  if (!(expiresMs >= now)) return null
  if (!isSuperAdmin(row.email, superAdminEmails)) return null
  if (expiresMs - now >= SESSION_RENEW_BELOW_MS) return { email: row.email }
  const renewedExpiresAt = new Date(now + SESSION_TTL_MS).toISOString()
  await db
    .update(schema.adminSessions)
    .set({ expiresAt: renewedExpiresAt })
    .where(eq(schema.adminSessions.tokenHash, tokenHash))
    .run()
  return { email: row.email, renewedExpiresAt }
}

/** Set the dashboard session cookie. */
export function setAdminSessionCookie(c: Context, rawToken: string, expiresAt: string): void {
  setCookie(c, 'admin_session', rawToken, {
    httpOnly: true, secure: true, sameSite: 'Lax', path: '/',
    expires: new Date(expiresAt),
  })
}

/**
 * The signed-in person for this request, from the `admin_session` cookie alone,
 * or null. Re-sets the cookie when the session was renewed.
 */
export async function readAdminSession(c: Context<DashEnv>): Promise<{ email: string } | null> {
  const rawToken = getCookie(c, 'admin_session')
  if (!rawToken) return null
  const session = await lookupAdminSession(drizzle(c.env.DB, { schema }), rawToken, c.env.SUPERADMIN_EMAILS)
  if (!session) return null
  if (session.renewedExpiresAt) setAdminSessionCookie(c, rawToken, session.renewedExpiresAt)
  return { email: session.email }
}

/** End every dashboard session for `email`. Returns how many there were. */
export async function deleteAdminSessionsFor(db: DB, email: string): Promise<number> {
  const result = await db
    .delete(schema.adminSessions)
    .where(eq(schema.adminSessions.email, email.toLowerCase().trim()))
    .run()
  return (result as { meta?: { changes?: number } })?.meta?.changes ?? 0
}

export async function deleteAdminSession(db: DB, rawToken: string): Promise<void> {
  const tokenHash = await hashToken(rawToken)
  await db.delete(schema.adminSessions).where(eq(schema.adminSessions.tokenHash, tokenHash))
}

// ---------- middleware ----------

export function requireAdmin(): MiddlewareHandler<DashEnv> {
  return async (c, next) => {
    // 1. Bearer secret (machine-to-machine). Constant-time compare (finding L2):
    // a plain `===` on the secret leaks length/prefix via timing.
    const authHeader = c.req.header('Authorization')
    if (authHeader && c.env.ADMIN_SECRET) {
      if (await secretsMatch(authHeader, `Bearer ${c.env.ADMIN_SECRET}`)) {
        c.set('adminEmail', '__bearer__')
        await next()
        return
      }
    }

    // 2. The dashboard session cookie, set only by an emailed-link sign-in.
    const session = await readAdminSession(c)
    if (session) {
      c.set('adminEmail', session.email)
      await next()
      return
    }

    return c.json({ error: { code: 'unauthorized', message: 'Not signed in' } }, 401)
  }
}
