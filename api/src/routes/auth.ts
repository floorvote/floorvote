import { legalDocuments } from '../lib/legalDocuments'
import { Hono, type Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { eq, and, isNull, gt, gte, lt, sql } from 'drizzle-orm'
import { getDb } from '../db/client'
import { users, userSessions, magicLinks, termsAcceptances, operatorHandoffsUsed } from '../db/schema'
import { nowDb } from '../lib/dbTime'
import { dbTsToEpoch } from '../../../shared/time'
import { generateToken, hashToken } from '../lib/crypto'
import { sendSignInLinkLogged } from '../lib/signInLink'
import { recordAuthEvent, authReqContext } from '../lib/authEvents'
import { getSuperAdminCookieDomain } from '../lib/superadmin'
import { parseAppDomains } from '../lib/appDomains'
import { findMemberByAddress, normalizeMemberAddress } from '../lib/memberAddress'
import { rememberInstance, forgetInstance } from '../lib/instanceHint'
import { verifySuperadminJwt } from '../../../shared/superadminJwt'
import { isSuperadminEmailViaCentral, superadminEmailStatus } from '../lib/superadminCentral'
import { applyTokenProfile, refreshProfileFromCentral } from '../lib/superadminProfile'
import { sessionListCheck } from '../lib/superadminRequest'
import { readCentralDashboardUrl } from '../lib/bodyEvents'
import { checkRateLimit } from '../../../shared/rateLimit'
import { verifyTurnstile } from '../../../shared/turnstile'
import { countActiveOwners } from '../lib/owners'
import { ensureDemoSession, demoSessionCookie } from '../lib/demoSession'
import { requireAuth } from '../middleware/auth'
import { termsAcceptanceState, isTermsExempt } from '../lib/termsAcceptance'
import type { AppEnv } from '../types'
import { isValidEmail } from '../../../shared/email'
import { confirmEmailChange, emailChangeLinkStatus, EMAIL_CHANGE_ERRORS } from '../lib/emailChange'
import { reportNotMe, notMeLinkStatus, NOT_ME_ERRORS } from '../lib/emailChangeReport'
import { digestDayForNewPeople } from '../lib/notificationEmails'

export const authRoutes = new Hono<AppEnv>()

const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
const MAGIC_LINK_DURATION_MS = 60 * 60 * 1000 // 60 minutes — wider window for slow (e.g. gov) mail gateways that delay/scan links
// Debounce the per-request users.last_active write: only persist when the stored
// value is missing or older than this. Avoids a DB write on every page load.
const LASTACTIVE_DEBOUNCE_MS = 5 * 60 * 1000 // 5 minutes

// Future instant in SQLite space format (UTC, no T/Z/fraction) for stored
// expires_at columns. ISO into these columns breaks string-compare ordering.
function expiryDb(durationMs: number): string {
  return new Date(Date.now() + durationMs).toISOString().slice(0, 19).replace('T', ' ')
}

// Start a 30-day session for `userId` and set its cookie. `superadmin` marks a
// session an operator handoff started (see GET /auth/operator/callback).
async function startSession(c: Context<AppEnv>, db: ReturnType<typeof getDb>, userId: string, opts: { superadmin?: boolean } = {}): Promise<void> {
  const sessionToken = await generateToken()
  await db.insert(userSessions).values({
    id: crypto.randomUUID(),
    userId,
    tokenHash: await hashToken(sessionToken),
    expiresAt: expiryDb(SESSION_DURATION_MS),
    superadmin: opts.superadmin ? 1 : 0,
    createdAt: sql`datetime('now')`,
  })
  setCookie(c, 'session', sessionToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    expires: new Date(Date.now() + SESSION_DURATION_MS),
  })
}

// Whether an account that exists only because its address is on central's
// superadmin list may sign in by emailed link now: only while the list names it.
// Any other account may.
async function provisionedAccountMaySignIn(env: AppEnv['Bindings'], user: { email: string; superadminProvisioned: number }): Promise<boolean> {
  if (user.superadminProvisioned !== 1) return true
  return (await superadminEmailStatus(env, user.email)) === 'yes'
}

/**
 * Where an operator handoff starts at central's dashboard, or null when this
 * instance cannot take one: no public key to verify central's token with, or no
 * dashboard address from central yet (it arrives with the hourly body-events sync).
 */
async function operatorHandoffBase(env: AppEnv['Bindings'], db: ReturnType<typeof getDb>): Promise<string | null> {
  if (!env.SUPERADMIN_JWT_PUBLIC_KEY) return null
  return readCentralDashboardUrl(db)
}

/**
 * Whether a request to start a handoff came from this instance, the dashboard,
 * or the browser itself (typed, bookmarked), never from another site: another
 * site could otherwise start a handoff in a superadmin's browser and send it
 * through the dashboard. `Sec-Fetch-Site` of same-origin or none passes. Any
 * other value, or none (an older browser), passes only on a Referer whose origin
 * is one of `allowedOrigins`.
 */
function startedHere(secFetchSite: string | undefined, referer: string | undefined, allowedOrigins: string[]): boolean {
  if (secFetchSite === 'same-origin' || secFetchSite === 'none') return true
  if (!referer) return false
  try {
    return allowedOrigins.includes(new URL(referer).origin)
  } catch {
    return false
  }
}

// The handoff's nonce lives in this cookie between /operator/start and the
// callback, scoped to those two routes, for as long as a handoff should take.
// `__Host-`: the browser takes it only Secure, with Path=/ and no Domain, so a
// sibling host under the same parent domain can't plant a state of its own.
const OPERATOR_STATE_COOKIE = '__Host-operator_state'
const OPERATOR_STATE_PATH = '/'
const OPERATOR_STATE_MAX_AGE_SEC = 5 * 60

// GET /auth/demo-mode — unauthenticated login bootstrap; used by the Login page to
// show the demo button and to render the Turnstile widget. The sitekey is public
// (safe to ship); an empty string means no widget is rendered (fail-open, mirrors
// the TURNSTILE_SECRET_KEY server gate) — so a self-hoster who hasn't configured
// Turnstile gets a working login form.
authRoutes.get('/demo-mode', (c) => {
  return c.json({
    demoMode: c.env.DEMO_MODE === 'true',
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY ?? '',
  })
})

// POST /auth/demo-login — instant login as demo user; only available when DEMO_MODE=true
authRoutes.post('/demo-login', async (c) => {
  if (c.env.DEMO_MODE !== 'true') return c.json({ error: 'Not found' }, 404)

  const db = getDb(c.env.DB)
  const user = await db.select().from(users).where(eq(users.id, 'demo-user')).get()
  if (!user) return c.json({ error: 'Demo user not seeded' }, 500)

  // Hand out the ONE shared demo session rather than minting a row per call.
  // This endpoint is on the visitor entry path — web/src/pages/Login.tsx
  // auto-posts it whenever demoMode is true and the visit isn't manual — so a
  // fresh `user_sessions` row per request is the same unbounded growth from bot
  // traffic that ensureDemoSession was written to stop (see demoSession.ts).
  // Idempotent, and it now hands out the same session the HTML auto-login
  // middleware does instead of a second, divergent one.
  const sessionToken = await ensureDemoSession(c.env.DB)

  // Same cookie the auto-login middleware sets, built by the same helper so the
  // two can't drift. Appended raw because hono's setCookie rejects the
  // far-future Expires the shared session uses.
  const res = c.json({ redirect: '/' })
  res.headers.append('Set-Cookie', demoSessionCookie(sessionToken))
  return res
})

// POST /auth/magic-link
authRoutes.post('/magic-link', async (c) => {
  // Per-IP rate limit: the per-user active-link cap below can't stop
  // a flood across MANY different emails from one source (each also costs a
  // central superadmin-allowlist lookup). Cap by client IP first, before any
  // work. Fails open when the binding is absent (dev/tests).
  const ip = c.req.header('CF-Connecting-IP') || 'unknown'
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `magic-link:${ip}`))) {
    return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429)
  }

  const body = await c.req.json<{ email?: string; turnstileToken?: string }>().catch(() => ({} as { email?: string; turnstileToken?: string }))

  // Turnstile gate (stub): fails OPEN until the operator sets TURNSTILE_SECRET_KEY;
  // once set, a missing/invalid token is rejected. Frontend must POST `turnstileToken`.
  if (!(await verifyTurnstile(c.env.TURNSTILE_SECRET_KEY, body.turnstileToken, ip))) {
    return c.json({ error: 'Verification required.' }, 403)
  }

  if (!body.email || typeof body.email !== 'string') {
    return c.json({ error: 'email is required' }, 400)
  }
  if (!isValidEmail(body.email)) {
    return c.json({ error: 'Invalid email address' }, 400)
  }

  const db = getDb(c.env.DB)
  const normalizedEmail = normalizeMemberAddress(body.email)

  let user = await findMemberByAddress(db, normalizedEmail)

  // An account that exists only because central listed its address gets no link
  // once the list stops naming it, and is answered as an unknown address is.
  // A deactivated account is answered the same way, so the reply says nothing of its state.
  if (user && (user.deactivatedAt || !(await provisionedAccountMaySignIn(c.env, user)))) {
    user = undefined
  } else if (!user && (await isSuperadminEmailViaCentral(c.env, normalizedEmail))) {
    const id = crypto.randomUUID()
    await db.insert(users).values({ id, email: normalizedEmail, name: '', role: 'admin', superadminProvisioned: 1, emailDigestWeeklyDay: await digestDayForNewPeople(db) })
    user = await db.select().from(users).where(eq(users.id, id)).get() ?? undefined
  }

  if (user) {
    // Rate limit: max 5 active (unexpired, unused) magic links per user at a time.
    // Raised from 3 → 5: paired with the 60-min TTL so a confused user clicking
    // "resend" a few times isn't silently cut off before their first link expires.
    const activeLinks = await db
      .select({ id: magicLinks.id })
      .from(magicLinks)
      .where(and(eq(magicLinks.userId, user.id), isNull(magicLinks.usedAt), gt(sql`datetime(${magicLinks.expiresAt})`, sql`datetime('now')`)))
      .all()
    if (activeLinks.length >= 5) {
      await recordAuthEvent(db, { event: 'rate_limited', email: user.email, userId: user.id, linkType: 'login', ...authReqContext(c) })
      return c.json({ message: 'Check your email for a sign-in link.' })
    }

    const rawToken = await generateToken()
    const tokenHash = await hashToken(rawToken)
    const expiresAt = expiryDb(MAGIC_LINK_DURATION_MS)

    await db.insert(magicLinks).values({
      id: crypto.randomUUID(),
      userId: user.id,
      tokenHash,
      expiresAt,
    })

    await recordAuthEvent(db, { event: 'link_requested', email: user.email, userId: user.id, linkType: 'login', ...authReqContext(c) })

    const url = `${c.env.APP_URL}/auth/verify?token=${encodeURIComponent(rawToken)}`
    const sent = sendSignInLinkLogged(c.env, db, { to: user.email, link: 'login', url, userId: user.id })
    try {
      c.executionCtx.waitUntil(sent)
    } catch {
      // No ExecutionContext in test environments — fire and forget
    }
  } else {
    await recordAuthEvent(db, {
      event: 'link_requested_unknown',
      email: normalizedEmail,
      userId: null,
      linkType: 'login',
      ...authReqContext(c),
    })
  }

  return c.json({ message: 'Check your email for a sign-in link.' })
})

// GET /auth/verify?token=<raw_token>
authRoutes.get('/verify', async (c) => {
  const rawToken = c.req.query('token')
  if (!rawToken) return c.json({ error: 'token is required' }, 400)
  return c.redirect(`${c.env.APP_URL}/auth/verify?token=${encodeURIComponent(rawToken)}`, 302)
})

// GET /auth/verify/status?token=…
//
// What a token's fate is, WITHOUT consuming it. /auth/verify cannot answer
// this: it renders a button whose POST is the only thing that reads a link,
// and reading it spends it. AuthVerify needs the answer before deciding
// whether to bother a signed-in visitor at all -- for a spent link there is
// nothing to protect, and the click in front of it protects nothing.
//
// Writes nothing: no used_at, no session, no auth_events row.
authRoutes.get('/verify/status', async (c) => {
  // Own key, not magic-link's: sharing the bucket would let a burst of status
  // checks lock someone out of requesting an actual login link. Fails open
  // when the binding is absent (dev/tests), like every other use.
  const ip = c.req.header('CF-Connecting-IP') || 'unknown'
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `verify-status:${ip}`))) {
    return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429)
  }

  const rawToken = c.req.query('token')
  if (!rawToken) return c.json({ error: 'token is required' }, 400)

  const db = getDb(c.env.DB)
  const link = await db
    .select({ usedAt: magicLinks.usedAt, expiresAt: magicLinks.expiresAt, email: users.email })
    .from(magicLinks)
    .innerJoin(users, eq(users.id, magicLinks.userId))
    .where(eq(magicLinks.tokenHash, await hashToken(rawToken)))
    .get()

  if (!link) return c.json({ status: 'invalid' })
  if (link.usedAt) return c.json({ status: 'used' })
  if (dbTsToEpoch(link.expiresAt) < Date.now()) return c.json({ status: 'expired' })

  // The address rides along only here. Whoever holds a live token can already
  // learn it by spending the token and reading the profile, so naming it costs
  // a sliver of stealth and buys a warning the reader can act on. Once the
  // token is dead that argument dies with it -- hence no email above.
  return c.json({ status: 'valid', email: link.email })
})

// POST /auth/verify
authRoutes.post('/verify', async (c) => {
  const body = await c.req.json<{ token?: string }>().catch(() => ({} as { token?: string }))
  if (!body.token || typeof body.token !== 'string') {
    return c.json({ error: 'token is required' }, 400)
  }

  const db = getDb(c.env.DB)
  const tokenHash = await hashToken(body.token)

  const result = await db
    .update(magicLinks)
    .set({ usedAt: nowDb() })
    .where(
      and(
        eq(magicLinks.tokenHash, tokenHash),
        isNull(magicLinks.usedAt),
        gt(sql`datetime(${magicLinks.expiresAt})`, sql`datetime('now')`),
      ),
    )
    .returning({ id: magicLinks.id, userId: magicLinks.userId })

  if (result.length === 0) {
    const link = await db
      .select({ expiresAt: magicLinks.expiresAt, usedAt: magicLinks.usedAt, userId: magicLinks.userId })
      .from(magicLinks)
      .where(eq(magicLinks.tokenHash, tokenHash))
      .get()

    const failEmail = link
      ? (await db.select({ email: users.email }).from(users).where(eq(users.id, link.userId)).get())?.email ?? 'unknown'
      : 'unknown'
    const reason = !link ? 'invalid' : link.usedAt ? 'used' : 'expired'
    await recordAuthEvent(db, { event: 'verify_failed', email: failEmail, userId: link?.userId ?? null, reason, linkType: null, ...authReqContext(c) })

    if (!link) {
      console.error('[auth/verify] Invalid token — no matching magic link found. Hash prefix:', tokenHash.slice(0, 8))
      return c.json({ error: 'invalid' }, 400)
    }
    if (link.usedAt) {
      console.error('[auth/verify] Token already used. Used at:', link.usedAt, 'Hash prefix:', tokenHash.slice(0, 8))
      return c.json({ error: 'used' }, 400)
    }
    console.error('[auth/verify] Token expired. Expired at:', link.expiresAt, 'Hash prefix:', tokenHash.slice(0, 8))
    return c.json({ error: 'expired' }, 400)
  }

  const { userId } = result[0]

  const verifiedUser = await db
    .select({ id: users.id, email: users.email, name: users.name, title: users.title, superadminProvisioned: users.superadminProvisioned, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, userId))
    .get()

  // A deactivated account gets no session from a link, including one issued before it was deactivated.
  // The rule POST /auth/magic-link applies, for a link sent while the address was listed.
  if (verifiedUser && (verifiedUser.deactivatedAt || !(await provisionedAccountMaySignIn(c.env, verifiedUser)))) {
    await recordAuthEvent(db, { event: 'verify_failed', email: verifiedUser.email, userId, reason: 'invalid', linkType: null, ...authReqContext(c) })
    return c.json({ error: 'invalid' }, 400)
  }

  await startSession(c, db, userId)
  rememberInstance(c, verifiedUser?.email)

  // A superadmin's name and title are kept in central. Refresh this instance's copy
  // on an emailed-link sign-in too; an unreachable central keeps the existing copy.
  // The superadmin check and the refresh both call central, so they run in
  // waitUntil, off the response path: no member's sign-in ever waits on central.
  // The cost is that a superadmin's new name and title show on their next page
  // load, not in this response. Without an execution context (some tests), run
  // it inline; it never throws.
  if (verifiedUser) {
    const refresh = refreshProfileFromCentral(c.env, db, verifiedUser)
    try {
      c.executionCtx.waitUntil(refresh)
    } catch {
      await refresh
    }
  }

  await recordAuthEvent(db, { event: 'verify_success', email: verifiedUser?.email ?? 'unknown', userId, linkType: null, ...authReqContext(c) })

  return c.json({ ok: true })
})

// The confirmation page for an email change (web: /auth/confirm-email) calls
// these two. Neither needs a session: the link may be opened on any device
// that reads the new inbox. Status writes nothing, so a scanner prefetching the
// page changes nothing. Only confirm commits, and it never signs anyone in.
// Both refuse to send a referrer, like the page itself (web/public/_headers).

// POST /auth/email-change/status  { token }
// A POST, not a GET, so the token stays out of the URL and so out of access
// logs. It still writes nothing.
authRoutes.post('/email-change/status', async (c) => {
  c.header('Referrer-Policy', 'no-referrer')
  const ip = c.req.header('CF-Connecting-IP') || 'unknown'
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `email-change-status:${ip}`))) {
    return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429)
  }
  const body = await c.req.json<{ token?: unknown }>().catch(() => ({} as { token?: unknown }))
  if (typeof body.token !== 'string' || !body.token) return c.json({ status: 'invalid' })
  return c.json(await emailChangeLinkStatus(getDb(c.env.DB), body.token))
})

// POST /auth/email-change/confirm  { token }
authRoutes.post('/email-change/confirm', async (c) => {
  c.header('Referrer-Policy', 'no-referrer')
  const ip = c.req.header('CF-Connecting-IP') || 'unknown'
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `email-change-confirm:${ip}`))) {
    return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429)
  }
  const body = await c.req.json<{ token?: unknown }>().catch(() => ({} as { token?: unknown }))
  if (typeof body.token !== 'string' || !body.token) return c.json({ error: EMAIL_CHANGE_ERRORS.invalidLink }, 404)
  const result = await confirmEmailChange(c.env, getDb(c.env.DB), body.token, authReqContext(c))
  if (!result.ok) return c.json({ error: result.error }, result.status)
  return c.json({ ok: true, email: result.email, ...(result.byAdmin ? { byAdmin: true } : {}) })
})

// "This wasn't me" in an old-address notice (web: /auth/not-me) calls these two,
// built like the pair above and for the same reasons: no session (the old
// inbox may be read anywhere), a POST so the token stays out of the URL, a
// status call that writes nothing so a scanner prefetching the page changes
// nothing, and a press that does the work. See lib/emailChangeReport.ts.

// POST /auth/email-change/not-me/status  { token }
authRoutes.post('/email-change/not-me/status', async (c) => {
  c.header('Referrer-Policy', 'no-referrer')
  const ip = c.req.header('CF-Connecting-IP') || 'unknown'
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `not-me-status:${ip}`))) {
    return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429)
  }
  const body = await c.req.json<{ token?: unknown }>().catch(() => ({} as { token?: unknown }))
  if (typeof body.token !== 'string' || !body.token) return c.json({ status: 'invalid' })
  return c.json(await notMeLinkStatus(getDb(c.env.DB), body.token))
})

// POST /auth/email-change/not-me  { token }
authRoutes.post('/email-change/not-me', async (c) => {
  c.header('Referrer-Policy', 'no-referrer')
  const ip = c.req.header('CF-Connecting-IP') || 'unknown'
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `not-me:${ip}`))) {
    return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429)
  }
  const body = await c.req.json<{ token?: unknown }>().catch(() => ({} as { token?: unknown }))
  if (typeof body.token !== 'string' || !body.token) return c.json({ error: NOT_ME_ERRORS.invalidLink }, 404)
  const result = await reportNotMe(c.env, getDb(c.env.DB), body.token, authReqContext(c))
  if (!result.ok) return c.json({ error: result.error }, result.status)
  return c.json({ ok: true, alerted: result.alerted, cancelled: result.cancelled })
})

// Operator sign-in: a superadmin opens this instance from central's dashboard.
//
// GET /auth/operator/start puts a fresh secret in a cookie only this browser
// holds and sends the browser to the dashboard, naming this instance and the
// secret's SHA-256 (the state). The dashboard, signed in, sends it back to the
// callback with a token central signed for this instance's origin and that
// state, good for a minute and accepted once.
// The callback signs the superadmin in only if the token verifies against both,
// and their address is on central's superadmin list now. The session it starts
// carries operator authority and is re-checked against the list on every
// request (requireAuth, GET /auth/me). Every refusal goes to the sign-in page.
authRoutes.get('/operator/start', async (c) => {
  // The handoff cookie is host-only, so it must be set on APP_URL's host, the one
  // central sends the browser back to. A request on any other host goes to the
  // sign-in page there, setting nothing. It cannot loop.
  const appOrigin = new URL(c.env.APP_URL).origin
  if (new URL(c.req.url).host !== new URL(c.env.APP_URL).host) return c.redirect(`${c.env.APP_URL}/login`, 302)

  const ip = c.req.header('CF-Connecting-IP') || 'unknown'
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `operator-start:${ip}`))) {
    return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429)
  }
  const base = await operatorHandoffBase(c.env, getDb(c.env.DB))
  if (!base) return c.redirect(`${c.env.APP_URL}/login`, 302)
  if (!startedHere(c.req.header('Sec-Fetch-Site'), c.req.header('Referer'), [appOrigin, new URL(base).origin])) {
    return c.redirect(`${c.env.APP_URL}/login`, 302)
  }

  // The cookie holds a secret that never leaves this browser and this instance.
  // The dashboard, and the token it signs, get only its SHA-256, so holding the
  // callback URL is not enough to rebuild the cookie.
  const secret = await generateToken()
  const state = await hashToken(secret)
  setCookie(c, OPERATOR_STATE_COOKIE, secret, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: OPERATOR_STATE_PATH,
    maxAge: OPERATOR_STATE_MAX_AGE_SEC,
  })
  const to = new URL(`${base}/admin/dash/handoff`)
  to.searchParams.set('instance', new URL(c.env.APP_URL).origin)
  to.searchParams.set('state', state)
  return c.redirect(to.toString(), 302)
})

// GET /auth/operator/callback?token=…
authRoutes.get('/operator/callback', async (c) => {
  const ip = c.req.header('CF-Connecting-IP') || 'unknown'
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `operator-callback:${ip}`))) {
    return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429)
  }
  const secret = getCookie(c, OPERATOR_STATE_COOKIE)
  // One try per handoff in this browser, whatever happens next.
  deleteCookie(c, OPERATOR_STATE_COOKIE, { path: OPERATOR_STATE_PATH, httpOnly: true, secure: true, sameSite: 'Lax' })
  const refuse = () => c.redirect(`${c.env.APP_URL}/login`, 302)

  const token = c.req.query('token')
  const publicKey = c.env.SUPERADMIN_JWT_PUBLIC_KEY
  if (!token || !secret || !publicKey) return refuse()
  const payload = await verifySuperadminJwt(token, publicKey, { aud: new URL(c.env.APP_URL).origin, state: await hashToken(secret) })
  if (!payload) return refuse()
  // Each token signs in once. The row outlives the token's 60 seconds, and rows
  // past that are cleared here, so the table stays a few rows long.
  const db = getDb(c.env.DB)
  await db.delete(operatorHandoffsUsed).where(lt(operatorHandoffsUsed.expiresAt, sql`datetime('now')`))
  const [redeemed] = await db.insert(operatorHandoffsUsed)
    .values({ jti: payload.jti, expiresAt: sql`datetime('now', '+10 minutes')` })
    .onConflictDoNothing()
    .returning({ jti: operatorHandoffsUsed.jti })
  if (!redeemed) return refuse()
  if ((await superadminEmailStatus(c.env, payload.email)) !== 'yes') return refuse()

  let user = await findMemberByAddress(db, payload.email)
  if (!user) {
    const id = crypto.randomUUID()
    // A double navigation can run two first callbacks at once: the second insert
    // does nothing and both read back the one row.
    await db.insert(users).values({
      id,
      email: normalizeMemberAddress(payload.email),
      name: payload.name,
      role: 'admin',
      superadminProvisioned: 1,
      emailDigestWeeklyDay: await digestDayForNewPeople(db),
    }).onConflictDoNothing()
    user = await findMemberByAddress(db, payload.email)
    if (!user) return refuse()
  } else if (user.role === 'admin' && user.invitedBy === null && user.superadminProvisioned === 0) {
    // An account the earlier operator sign-in created: an admin nobody invited.
    await db.update(users).set({ superadminProvisioned: 1 }).where(eq(users.id, user.id))
  }
  // Central keeps the superadmin's name and title. Each handoff refreshes this copy.
  user = await applyTokenProfile(db, user, payload)

  await startSession(c, db, user.id, { superadmin: true })
  rememberInstance(c, user.email)
  await db.update(users).set({ lastActive: nowDb() }).where(eq(users.id, user.id))
  await recordAuthEvent(db, { event: 'verify_success', email: user.email, userId: user.id, reason: 'operator', linkType: null, ...authReqContext(c) })
  return c.redirect(`${c.env.APP_URL}/`, 302)
})

// GET /auth/me
authRoutes.get('/me', async (c) => {
  const rawToken = getCookie(c, 'session')

  if (!rawToken) return c.json({ error: 'Not authenticated' }, 401)

  const db = getDb(c.env.DB)
  const tokenHash = await hashToken(rawToken)

  const sessionWithUser = await db
    .select({
      sessionId: userSessions.id,
      sessionExpiry: userSessions.expiresAt,
      superadmin: userSessions.superadmin,
      createdAt: userSessions.createdAt,
      userId: users.id,
      superadminProvisioned: users.superadminProvisioned,
      email: users.email,
      name: users.name,
      role: users.role,
      title: users.title,
      canVote: users.canVote,
      emailDigestEnabled: users.emailDigestEnabled,
      emailDigestMatchesEnabled: users.emailDigestMatchesEnabled,
      emailDigestWeeklyDay: users.emailDigestWeeklyDay,
      emailWeekAheadEnabled: users.emailWeekAheadEnabled,
      emailRepliesEnabled: users.emailRepliesEnabled,
      lastSeenFeed: users.lastSeenFeed,
      lastActive: users.lastActive,
      profilePromptDismissedAt: users.profilePromptDismissedAt,
    })
    .from(userSessions)
    .innerJoin(users, eq(userSessions.userId, users.id))
    .where(eq(userSessions.tokenHash, tokenHash))
    .get()

  if (!sessionWithUser) return c.json({ error: 'Not authenticated' }, 401)
  // sessionExpiry may be space format ("YYYY-MM-DD HH:MM:SS", UTC); dbTsToEpoch
  // normalizes both shapes so the compare is UTC-correct (raw `new Date()` on the
  // space form would be parsed as local time by V8).
  if (dbTsToEpoch(sessionWithUser.sessionExpiry) < Date.now()) {
    return c.json({ error: 'Session expired' }, 401)
  }

  // The same re-check requireAuth makes (sessionListCheck).
  const listCheck = await sessionListCheck(c.env, sessionWithUser, sessionWithUser)
  if (listCheck === 'end') await db.delete(userSessions).where(eq(userSessions.id, sessionWithUser.sessionId))
  if (listCheck !== 'ok') return c.json({ error: 'Not authenticated' }, 401)

  const newExpiryInstant = new Date(Date.now() + SESSION_DURATION_MS)
  await db
    .update(userSessions)
    .set({ expiresAt: expiryDb(SESSION_DURATION_MS), lastActive: nowDb() })
    .where(eq(userSessions.id, sessionWithUser.sessionId))

  // Debounce: only write users.last_active when it's missing or stale (>5 min).
  // The user_sessions update above (expiresAt + its own last_active) always runs.
  if (
    !sessionWithUser.lastActive ||
    dbTsToEpoch(sessionWithUser.lastActive) < Date.now() - LASTACTIVE_DEBOUNCE_MS
  ) {
    await db
      .update(users)
      .set({ lastActive: nowDb() })
      .where(eq(users.id, sessionWithUser.userId))
  }

  setCookie(c, 'session', rawToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    expires: newExpiryInstant,
  })
  rememberInstance(c, sessionWithUser.email)

  return c.json({
    id: sessionWithUser.userId,
    email: sessionWithUser.email,
    name: sessionWithUser.name,
    role: sessionWithUser.role,
    title: sessionWithUser.title,
    canVote: !!sessionWithUser.canVote,
    emailDigestEnabled: sessionWithUser.emailDigestEnabled === 1,
    emailDigestMatchesEnabled: sessionWithUser.emailDigestMatchesEnabled === 1,
    emailDigestWeeklyDay: sessionWithUser.emailDigestWeeklyDay ?? null,
    emailWeekAheadEnabled: sessionWithUser.emailWeekAheadEnabled === 1,
    emailRepliesEnabled: sessionWithUser.emailRepliesEnabled === 1,
    lastSeenFeed: sessionWithUser.lastSeenFeed ?? null,
    profilePromptDismissed: sessionWithUser.profilePromptDismissedAt !== null,
    // Whether central lists this address. True whenever the session holds
    // operator authority (an operator session past the check above), and also
    // for a listed superadmin signed in by emailed link, whose profile the
    // Profile page then shows as managed centrally, as PATCH /users/me enforces.
    isSuperadmin: await isSuperadminEmailViaCentral(c.env, sessionWithUser.email),
    isLastOwner: sessionWithUser.role === 'owner' && (await countActiveOwners(db)) <= 1,
    ...(await termsAcceptanceState(db, c.env, sessionWithUser.userId, sessionWithUser.email)),
  })
})

authRoutes.get('/legal', requireAuth, c => legalDocuments(c, true))
authRoutes.get('/public-legal', c => legalDocuments(c, false))

authRoutes.post('/accept-terms', requireAuth, async (c) => {
  const termsUpdated = c.env.LEGAL_TERMS_UPDATED
  // Disarmed: there is no version to record an acceptance against. 204 anyway,
  // so a client that posts optimistically is not handed an error it cannot act on.
  if (!termsUpdated) return new Response(null, { status: 204 })

  const db = getDb(c.env.DB)
  const user = c.get('user')

  // Operator staff are not bound by the Terms, so there is nothing for them to
  // accept and no record is written.
  if (await isTermsExempt(c.env, user.email)) return new Response(null, { status: 204 })

  // Compare and insert in one statement. Publishing while a tab is open
  // must never record the new pair against the old checkbox.
  const body = await c.req.json().catch(() => null)
  const stale = () => c.json({ error: 'Reload to review the current documents.' }, 409)
  if (body?.termsUpdated !== termsUpdated || typeof body.termsHash !== 'string'
    || typeof body.privacyHash !== 'string' || c.env.DEMO_MODE === 'true') return stale()
  const result = await c.env.DB.prepare(`
    INSERT INTO terms_acceptances (id, user_id, terms_updated, accepted_at, terms_hash, privacy_hash)
    SELECT ?1, ?2, ?3, datetime('now'), terms_hash, privacy_hash
    FROM legal_publications
    WHERE id = (SELECT MAX(id) FROM legal_publications WHERE terms_updated = ?3)
      AND terms_hash = ?4 AND privacy_hash = ?5
      AND NOT EXISTS (SELECT 1 FROM terms_acceptances WHERE user_id = ?2 AND terms_updated >= ?3)
  `).bind(crypto.randomUUID(), user.id, termsUpdated, body.termsHash, body.privacyHash).run()
  if (!result.meta.changes) {
    const accepted = await db.select({ id: termsAcceptances.id }).from(termsAcceptances)
      .where(and(eq(termsAcceptances.userId, user.id), gte(termsAcceptances.termsUpdated, termsUpdated))).get()
    if (!accepted) return stale()
  }
  return new Response(null, { status: 204 })
})

// POST /auth/logout
authRoutes.post('/logout', async (c) => {
  const rawToken = getCookie(c, 'session')
  if (rawToken) {
    const db = getDb(c.env.DB)
    const tokenHash = await hashToken(rawToken)
    const session = await db.select({ userId: userSessions.userId }).from(userSessions).where(eq(userSessions.tokenHash, tokenHash)).get()
    if (session) {
      const u = await db.select({ email: users.email }).from(users).where(eq(users.id, session.userId)).get()
      await recordAuthEvent(db, { event: 'logout', email: u?.email ?? 'unknown', userId: session.userId, ...authReqContext(c) })
    }
    await db.delete(userSessions).where(eq(userSessions.tokenHash, tokenHash))
  }
  deleteCookie(c, 'session', { path: '/', httpOnly: true, secure: true, sameSite: 'Lax' })
  forgetInstance(c)
  // Expire any superadmin cookie left from before operator handoffs. Nothing reads it.
  const cookieDomain = getSuperAdminCookieDomain(c.env.APP_URL, parseAppDomains(c.env.APP_DOMAINS))
  deleteCookie(c, 'superadmin_jwt', {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    ...(cookieDomain ? { domain: cookieDomain } : {}),
  })
  return c.json({ ok: true })
})
