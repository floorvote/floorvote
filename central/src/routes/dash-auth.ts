import { Hono } from 'hono'
import { getCookie, deleteCookie } from 'hono/cookie'
import { drizzle } from 'drizzle-orm/d1'
import { eq, and, isNull, sql } from 'drizzle-orm'
import * as schema from '../db/schema'
import {
  generateToken,
  hashToken,
  isSuperAdmin,
  createAdminSession,
  readAdminSession,
  setAdminSessionCookie,
  deleteAdminSession,
  type DashEnv,
} from '../lib/adminAuth'
import { expireSuperadminCookie } from '../lib/superadminCookie'
import { sendAdminMagicLink } from '../lib/adminEmail'
import { hasConfiguredProvider } from '../../../shared/emailProviders'
import { nowDb } from '../lib/dbTime'
import { checkRateLimit } from '../../../shared/rateLimit'
import { verifyTurnstile } from '../../../shared/turnstile'
import { errorText } from '../../../shared/errorText'

export const dashAuthRoutes = new Hono<DashEnv>()

const MAGIC_LINK_TTL_MS = 30 * 60 * 1000

// Max active (unused, unexpired) magic links per address. Mirrors the tenant
// login cap (api auth.ts) — superadmin addresses are public, so without a cap an
// attacker could email-bomb one / burn Resend quota by spamming /login.
const MAX_ACTIVE_ADMIN_LINKS = 5

// GET /admin/dash/auth/config — public login bootstrap; serves the public Turnstile
// sitekey to the dashboard login form. Empty string = no widget (fail-open, mirrors
// the TURNSTILE_SECRET_KEY server gate) so a self-hoster without Turnstile can log in.
dashAuthRoutes.get('/config', (c) => {
  return c.json({
    data: { turnstileSiteKey: c.env.TURNSTILE_SITE_KEY ?? '' },
    meta: { generatedAt: new Date().toISOString() },
  })
})

// GET /admin/dash/auth/me — returns identity or 401. The dashboard session
// cookie is the only proof a browser can bring.
dashAuthRoutes.get('/me', async (c) => {
  const session = await readAdminSession(c)
  if (!session) {
    return c.json({ error: { code: 'unauthorized', message: 'Not signed in' } }, 401)
  }
  return c.json({ data: { email: session.email }, meta: { generatedAt: new Date().toISOString() } })
})

// POST /admin/dash/auth/login — request magic link
dashAuthRoutes.post('/login', async (c) => {
  // Per-IP rate limit (finding D2): the per-address active-link cap below is
  // keyed on the (allowlisted) email, so it can't throttle a flood from one
  // source probing the endpoint. Cap by client IP first. Fails open without the
  // binding (dev/tests).
  const ip = c.req.header('CF-Connecting-IP') || 'unknown'
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `dash-login:${ip}`))) {
    return c.json({ error: { code: 'rate_limited', message: 'Too many requests. Please wait and try again.' } }, 429)
  }

  const body = await c.req.json<{ email?: string; turnstileToken?: string }>().catch(() => ({} as { email?: string; turnstileToken?: string }))

  // Turnstile gate (stub): fails OPEN until TURNSTILE_SECRET_KEY is set; once set,
  // a missing/invalid token is rejected. Frontend must POST `turnstileToken`.
  if (!(await verifyTurnstile(c.env.TURNSTILE_SECRET_KEY, body.turnstileToken, ip))) {
    return c.json({ error: { code: 'verification_required', message: 'Verification required.' } }, 403)
  }

  const email = body.email?.toLowerCase().trim()
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  if (!email || !emailRegex.test(email)) {
    return c.json({ error: { code: 'bad_request', message: 'Invalid email' } }, 400)
  }

  // Always return 200 — no enumeration
  if (!isSuperAdmin(email, c.env.SUPERADMIN_EMAILS)) {
    return c.json({ data: { ok: true }, meta: { generatedAt: new Date().toISOString() } })
  }
  // Gate on "a sender is configured" (Resend's key, or the Cloudflare binding),
  // as the shared sender sees it, not on Resend specifically.
  const missing: string[] = []
  if (!hasConfiguredProvider(c.env)) {
    missing.push('an email sender (RESEND_API_KEY, or an EMAIL binding)')
  }
  if (!c.env.ADMIN_APP_URL) missing.push('ADMIN_APP_URL')
  if (missing.length > 0) {
    console.warn(`Admin /login: allowlisted email but ${missing.join(' and ')} not configured; no email sent`, { email })
    return c.json({ data: { ok: true }, meta: { generatedAt: new Date().toISOString() } })
  }

  // Everything past the sender check runs after the response is sent: the token, the
  // capped insert (count and insert in one statement), and the provider round-trip. A
  // listed address then does only what an unlisted one does (parse, allowlist, in-memory
  // config check, 200), so neither the timing nor a database failure tells them apart.
  // One job, one catch: a failure anywhere in it is logged, never thrown into the
  // response, and the promise handed to waitUntil never rejects. The email goes out only
  // after the link is stored.
  c.executionCtx.waitUntil(
    issueMagicLink(c.env, email).catch((err) =>
      console.error('Admin /login: background sign-in work failed', errorText(err), err),
    ),
  )
  return c.json({ data: { ok: true }, meta: { generatedAt: new Date().toISOString() } })
})

async function issueMagicLink(env: DashEnv['Bindings'], email: string): Promise<void> {
  const db = drizzle(env.DB, { schema })

  const rawToken = await generateToken()
  const tokenHash = await hashToken(rawToken)
  const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS).toISOString()

  // Per-address active-link cap (finding D4): refuse silently (the response is already
  // the same 200, no enumeration) once too many unused, unexpired links exist for this
  // address, so a known superadmin email can't be email-bombed and Resend quota can't be
  // burned. Expired/used links don't count. The count and the insert are ONE statement,
  // so the cap holds however requests interleave: the response no longer waits for a
  // read-then-insert, so a client's next request can arrive before this one has
  // inserted, and a separate count would read a stale number. One D1 round trip, and the
  // email goes out only when this statement wrote the row (`changes` is the rows the
  // statement itself inserted; `rows_written` would also count the index writes).
  const result = await db.run(sql`
    INSERT INTO magic_links (id, email, token_hash, expires_at)
    SELECT ${crypto.randomUUID()}, ${email}, ${tokenHash}, ${expiresAt}
    WHERE (
      SELECT COUNT(*) FROM magic_links
      WHERE email = ${email} AND used_at IS NULL AND datetime(expires_at) > datetime('now')
    ) < ${MAX_ACTIVE_ADMIN_LINKS}
  `)
  if (((result as any)?.meta?.changes ?? 0) !== 1) return

  const url = `${env.ADMIN_APP_URL}/admin/dash/auth/callback?token=${encodeURIComponent(rawToken)}`
  await sendAdminMagicLink(email, url, env)
}

// GET /admin/dash/auth/callback?token=... — two-step verify (scanner pre-fetch
// protection, mirrors the tenant /auth/verify). This GET does NOT consume the
// token: it redirects to the SPA interstitial, which POSTs to consume it. Email
// security appliances that pre-fetch the link only hit this idempotent redirect,
// so the human's later click still works.
dashAuthRoutes.get('/callback', (c) => {
  const token = c.req.query('token')
  if (!token) return c.json({ error: { code: 'bad_request', message: 'Missing token' } }, 400)
  const base = c.env.ADMIN_APP_URL ?? ''
  return c.redirect(`${base}/auth/verify?token=${encodeURIComponent(token)}`, 302)
})

// POST /admin/dash/auth/callback — consume the token and start the dashboard
// session. Called by the SPA interstitial.
dashAuthRoutes.post('/callback', async (c) => {
  const body = await c.req.json<{ token?: string }>().catch(() => ({} as { token?: string }))
  const token = body.token
  if (!token) return c.json({ error: { code: 'bad_request', message: 'Missing token' } }, 400)
  const db = drizzle(c.env.DB, { schema })
  const tokenHash = await hashToken(token)
  const link = await db.select().from(schema.magicLinks).where(eq(schema.magicLinks.tokenHash, tokenHash)).get()
  if (!link) return c.json({ error: { code: 'unauthorized', message: 'Invalid token' } }, 401)
  if (link.usedAt) return c.json({ error: { code: 'unauthorized', message: 'Token already used' } }, 401)
  if (new Date(link.expiresAt).getTime() < Date.now()) {
    return c.json({ error: { code: 'unauthorized', message: 'Token expired' } }, 401)
  }
  // Re-check allowlist — the email may have been removed since the link was issued
  if (!isSuperAdmin(link.email, c.env.SUPERADMIN_EMAILS)) {
    return c.json({ error: { code: 'forbidden', message: 'Email no longer authorized' } }, 403)
  }
  // Atomic "mark used": conditional UPDATE that only succeeds if used_at IS NULL.
  // Two concurrent requests with the same token could both pass the SELECT check above,
  // so we guard here: only the first UPDATE wins (rows_written = 1); the second gets 0.
  const updateResult = await db
    .update(schema.magicLinks)
    .set({ usedAt: nowDb() })
    .where(and(eq(schema.magicLinks.id, link.id), isNull(schema.magicLinks.usedAt)))
    .run()
  const rowsChanged = (updateResult as any)?.meta?.rows_written ?? 0
  if (rowsChanged === 0) {
    return c.json({ error: { code: 'unauthorized', message: 'Token already used' } }, 401)
  }
  const { rawToken: sessionToken, expiresAt } = await createAdminSession(db, link.email)
  setAdminSessionCookie(c, sessionToken, expiresAt)
  // The dashboard session is the only cookie central sets. Instances are signed
  // in to one at a time through GET /admin/dash/handoff.
  expireSuperadminCookie(c, c.env.ADMIN_APP_URL)

  return c.json({ data: { ok: true }, meta: { generatedAt: new Date().toISOString() } })
})

// POST /admin/dash/auth/logout — clear session
dashAuthRoutes.post('/logout', async (c) => {
  const sessionToken = getCookie(c, 'admin_session')
  if (sessionToken) {
    const db = drizzle(c.env.DB, { schema })
    await deleteAdminSession(db, sessionToken)
  }
  deleteCookie(c, 'admin_session', { path: '/' })
  expireSuperadminCookie(c, c.env.ADMIN_APP_URL)
  return c.json({ data: { ok: true }, meta: { generatedAt: new Date().toISOString() } })
})
