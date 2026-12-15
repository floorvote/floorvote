import { Hono } from 'hono'
import { drizzle } from 'drizzle-orm/d1'
import { and, eq, isNotNull } from 'drizzle-orm'
import * as schema from '../db/schema'
import { readAdminSession, type DashEnv } from '../lib/adminAuth'
import { mintHandoffToken } from '../lib/superadminIssuer'

// GET /admin/dash/handoff?instance=<origin>&state=<nonce>
//
// Operator sign-in to one instance. The instance starts it: it puts a nonce in a
// cookie of its own and sends the browser here. A superadmin signed in to the
// dashboard is sent back to that instance's callback with a one-minute token
// bound to the instance's origin and the nonce, so the token signs in nobody
// anywhere else, nor in any other browser.
//
// The browser's dashboard session is the only proof accepted: the bearer secret
// names no person. A browser with no session goes to the sign-in page. The
// session is checked before the query, so a stranger learns nothing about which
// instances are registered.
export const dashHandoffRoutes = new Hono<DashEnv>()

// A nonce as instances make it: base64url, 20 to 128 characters.
const STATE_RE = /^[A-Za-z0-9_-]{20,128}$/

function originOf(url: string): string | null {
  try {
    const origin = new URL(url).origin
    return origin === 'null' ? null : origin
  } catch {
    return null
  }
}

dashHandoffRoutes.get('/', async (c) => {
  const session = await readAdminSession(c)
  if (!session) return c.redirect(`${c.env.ADMIN_APP_URL ?? ''}/`, 302)

  const instance = c.req.query('instance') ?? ''
  const state = c.req.query('state') ?? ''
  if (!STATE_RE.test(state)) {
    return c.json({ error: { code: 'bad_request', message: 'Invalid state' } }, 400)
  }
  // `instance` must be exactly an origin, and the origin of a registered, active
  // instance's URL. The redirect below goes nowhere else.
  if (originOf(instance) !== instance) {
    return c.json({ error: { code: 'bad_request', message: 'Unknown instance' } }, 400)
  }
  const rows = await drizzle(c.env.DB, { schema })
    .select({ apiUrl: schema.tenants.apiUrl })
    .from(schema.tenants)
    .where(and(eq(schema.tenants.active, true), isNotNull(schema.tenants.apiUrl)))
    .all()
  if (!rows.some((r) => r.apiUrl && originOf(r.apiUrl) === instance)) {
    return c.json({ error: { code: 'bad_request', message: 'Unknown instance' } }, 400)
  }

  const token = await mintHandoffToken(c.env, session.email, instance, state)
  if (!token) {
    return c.json({ error: { code: 'not_configured', message: 'Operator sign-in is not configured' } }, 503)
  }
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'no-referrer')
  return c.redirect(`${instance}/api/auth/operator/callback?token=${encodeURIComponent(token)}`, 302)
})
