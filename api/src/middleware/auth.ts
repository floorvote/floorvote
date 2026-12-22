import { createMiddleware } from 'hono/factory'
import { getCookie } from 'hono/cookie'
import { eq, sql, getTableColumns } from 'drizzle-orm'
import { getDb } from '../db/client'
import { userSessions, users } from '../db/schema'
import { hashToken } from '../lib/crypto'
import { isTermsExempt } from '../lib/termsAcceptance'
import { sessionListCheck } from '../lib/superadminRequest'
import { dbTsToEpoch } from '../../../shared/time'
import { checkRateLimit } from '../../../shared/rateLimit'
import type { Env } from '../types'

// Attach { user } to the Hono context for protected routes.
// Returns 401 if the session cookie is absent, invalid, or expired.
// Returns 403 if the user account has been deactivated.

export type AuthVariables = {
  user: {
    id: string
    email: string
    name: string
    role: 'admin' | 'member' | 'owner'
    canVote: boolean
    /** The request came through an operator session (user_sessions.superadmin), re-checked against central's list. */
    operatorSession: boolean
    /** The signed-in account is superadmin-provisioned (users.superadmin_provisioned). */
    superadminProvisioned: boolean
  }
}

// The one route that must work while the terms gate is refusing everything else.
//
// Everything else is exempt by construction, which is why this list has a single
// entry: routes on authRoutes do not mount requireAuth (they cannot, being
// pre-auth), GET /auth/me and POST /auth/logout read the session cookie
// themselves, and /terms and /privacy are frontend routes that make no API call
// at all. accept-terms needs the exemption only because it *does* mount
// requireAuth, to get c.get('user').
//
// Exact-match, not DEMO_WRITE_ALLOWLIST's regex compilation: that list has
// `:param` segments and this one does not. What is worth borrowing is its test —
// termsGate.test.ts compares these entries against the live route table by
// string equality, so a renamed route fails loudly instead of silently
// exempting nothing.
export const TERMS_EXEMPT: ReadonlySet<string> = new Set([
  'POST /api/auth/accept-terms',
])

export const requireAuth = createMiddleware<{
  Bindings: Env
  Variables: AuthVariables
}>(async (c, next) => {
  const rawToken = getCookie(c, 'session')
  if (!rawToken) return c.json({ error: 'Not authenticated' }, 401)

  const db = getDb(c.env.DB)
  const tokenHash = await hashToken(rawToken)

  const session = await db
    .select()
    .from(userSessions)
    .where(eq(userSessions.tokenHash, tokenHash))
    .get()

  if (!session) return c.json({ error: 'Not authenticated' }, 401)
  // Parse via dbTsToEpoch: `new Date()` reads the SQLite space
  // format ("YYYY-MM-DD HH:MM:SS") as LOCAL time, so on any non-UTC runtime an
  // unexpired session could read as expired (or vice versa). dbTsToEpoch treats
  // both the space and ISO shapes as UTC.
  const expiryMs = dbTsToEpoch(session.expiresAt)
  if (isNaN(expiryMs) || expiryMs < Date.now()) {
    // Clean up the expired session row
    await db.delete(userSessions).where(eq(userSessions.id, session.id))
    return c.json({ error: 'Not authenticated' }, 401)
  }

  // The acceptance read rides the user fetch as a correlated subquery rather than
  // a third round trip. MAX(terms_updated), not the last row written: it answers
  // "the furthest version this user has accepted", so a stray older row -- a
  // replayed request, a backfill -- cannot un-accept somebody.
  const user = await db.select({
    ...getTableColumns(users),
    newestTermsAccepted: sql<string | null>`(
      SELECT MAX(terms_updated) FROM terms_acceptances WHERE user_id = users.id
    )`,
  }).from(users).where(eq(users.id, session.userId)).get()
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  // An operator session, and any session of a superadmin-provisioned account,
  // lasts only while central lists its address and began after any sign-out
  // cutoff for it. Otherwise the session ends; while the list can't be read it
  // is refused but kept. Any other session is never checked here.
  const listCheck = await sessionListCheck(c.env, session, user)
  if (listCheck === 'end') await db.delete(userSessions).where(eq(userSessions.id, session.id))
  if (listCheck !== 'ok') return c.json({ error: 'Not authenticated' }, 401)
  // Past the check, an operator session holds operator authority (isSuperadminRequest).
  const operator = session.superadmin === 1

  if (user.deactivatedAt && !operator) {
    return c.json({ error: 'Account deactivated' }, 403)
  }

  // The clickwrap gate. Inside requireAuth rather than composed alongside it: a
  // separate middleware would have to be remembered on every new route, and
  // forgetting it fails OPEN. Here, new routes are covered automatically and
  // every exemption is explicit in TERMS_EXEMPT.
  //
  // Unset or empty disarms it. Legal documents are an operator overlay, absent
  // from upstream forks and from the demo -- arming everywhere would put a
  // clickwrap in front of visitors with nothing to read.
  const termsUpdated = c.env.LEGAL_TERMS_UPDATED
  if (termsUpdated) {
    const key = `${c.req.method} ${new URL(c.req.url).pathname}`
    if (!TERMS_EXEMPT.has(key)) {
      // Lexicographic on YYYY-MM-DD. Never datetime() -- these are dates, not
      // timestamps, and wrapping either side invites a parse that disagrees.
      const accepted = user.newestTermsAccepted
      if ((!accepted || accepted < termsUpdated) && !(await isTermsExempt(c.env, user.email))) {
        return c.json({ error: 'Terms not accepted', code: 'terms_not_accepted' }, 403)
      }
    }
  }

  if (user.role !== 'admin' && user.role !== 'member' && user.role !== 'owner') {
    return c.json({ error: 'Not authenticated' }, 401)
  }

  c.set('user', {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    canVote: !!user.canVote,
    operatorSession: operator,
    superadminProvisioned: user.superadminProvisioned === 1,
  })

  await next()
})

// Use this on routes that require an admin role.
// Must be used AFTER requireAuth (depends on c.get('user') being set).
export const requireAdmin = createMiddleware<{
  Bindings: Env
  Variables: AuthVariables
}>(async (c, next) => {
  const user = c.get('user')
  if (!user) {
    // requireAdmin must be used after requireAuth — user should always be set here
    throw new Error('requireAdmin called without requireAuth')
  }
  if (user.role !== 'admin' && user.role !== 'owner') {
    return c.json({ error: 'Forbidden' }, 403)
  }
  await next()
})

export const requireOwner = createMiddleware<{
  Bindings: Env
  Variables: AuthVariables
}>(async (c, next) => {
  const user = c.get('user')
  if (!user) {
    throw new Error('requireOwner called without requireAuth')
  }
  if (user.role !== 'owner') {
    return c.json({ error: 'Forbidden' }, 403)
  }
  await next()
})

// Demo instances allow the additive member actions and refuse everything else.
// Mounted globally on /api/* in index.ts rather than applied per-route: there
// are ~68 write routes, and an opt-in guard silently fails to cover the next one
// somebody adds. Deny-by-default mirrors the posture central takes in
// central/src/lib/tenantSurface.ts.
//
// Why not invert this to allow-by-default with a denylist, now that most member
// actions are open: a newly added *additive* route being dead in the demo until
// someone notices is annoying; a newly added *destructive* route being live
// until someone notices is how the demo gets defaced. Deny-by-default fails
// safe. demoReadOnly.test.ts closes the annoying half by refusing to pass while
// any registered non-GET route is uncategorised.
//
// Superadmin gets NO exemption — nobody edits a demo through the GUI, and
// POST /api/internal/demo-reset is the repair mechanism.
//
// Entries are `METHOD <hono path>`, exactly as app.routes reports them, so the
// test can compare them against the live route table by string equality.
export const DEMO_WRITE_ALLOWLIST: ReadonlySet<string> = new Set([
  'POST /api/auth/demo-login',              // the auto-login path itself
  'PUT /api/admin/config',                  // self-limits to modules-only (see adminApi.ts)
  'POST /api/admin/keyword-match-summary',  // read-only count; a POST only so the keyword list fits in the body

  // Additive member actions — a visitor doing these is the demo working.
  'POST /api/bills/:id/comments',
  'PATCH /api/comments/:id',                // own comment only (discussion/routes/comments.ts checks userId)
  'POST /api/bills/:id/votes',
  'DELETE /api/bills/:id/votes',            // clearing your own vote
  'POST /api/comments/:id/reactions',
  'DELETE /api/comments/:id/reactions/:emoji',
  'PUT /api/bills/:id/note',                // personal note
  'PUT /api/bills/:id/mute',                // muting a bill's comments for yourself
  'DELETE /api/bills/:id/mute',
  'PATCH /api/bills/:id/priority',
  'PATCH /api/bills/:id/triage-dismiss',    // single-bill; bulk-dismiss stays denied
  'POST /api/bills/:id/position',
  'DELETE /api/bills/:id/position',
  'PUT /api/bills/:id/custom-fields',

  // Per-user read state. Invisible to other visitors, and locking it leaves the
  // notification badge permanently stuck.
  'POST /api/feed/seen',
  'POST /api/notifications/mark-read',
  'POST /api/notifications/mark-read/:commentId',
  'POST /api/notifications/mark-read-by-bill/:billId',

  // A read, sent as a POST so the token stays out of the URL. Writes nothing.
  'POST /api/auth/email-change/status',
  'POST /api/auth/email-change/not-me/status',
])

// The guard runs before route matching (mounted on /api/*), so it cannot ask
// Hono which route matched — it compiles each allowlist path into a regex and
// matches the request pathname itself. `:param` matches one path segment.
const ALLOW_MATCHERS = [...DEMO_WRITE_ALLOWLIST].map(entry => {
  const [method, path] = entry.split(' ')
  const source = path
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/:[A-Za-z0-9_]+/g, '[^/]+')
  return { method, re: new RegExp(`^${source}$`) }
})

export const demoReadOnly = createMiddleware<{
  Bindings: Env
  Variables: AuthVariables
}>(async (c, next) => {
  if (c.env.DEMO_MODE !== 'true') return await next()

  // HEAD and OPTIONS must pass — refusing OPTIONS breaks CORS preflight.
  const method = c.req.method
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return await next()

  const path = new URL(c.req.url).pathname

  // Operator surface, already gated by internalAuthFail's shared secret. Left
  // open so the reset cron and ops scripts keep working on a demo tenant; a 403
  // here would shadow that route's own 401.
  if (path.startsWith('/api/internal/')) return await next()

  if (ALLOW_MATCHERS.some(m => m.method === method && m.re.test(path))) {
    // Demo auto-login (index.ts) hands any caller a valid session with no
    // interaction, so every allowed write here is anonymous and scriptable from
    // a public host. Nothing leaks and the reset repairs it, but a script can
    // add unbounded rows between resets — and the reset's own unqualified
    // DELETEs get slower the more there are.
    //
    // Keyed by IP, not user: every visitor shares the one `demo-user` identity,
    // so a per-user key would be a single global bucket and the first script
    // would throttle everybody. IP is the only key with signal here.
    //
    // Checked HERE, after the allowlist has already decided the request is
    // permitted, so GETs, HEAD/OPTIONS, non-demo tenants, and refused writes are
    // all untouched — reads are not the abuse surface, and the lock's 403 must
    // keep winning over a 429 (a permanently locked route must never read as
    // "try again shortly"). Fails open when the binding is absent, exactly like
    // the magic-link limiter, so tenants that never declare it are unaffected.
    //
    // demo-login is exempt: it is the visitor's way IN (Login.tsx auto-posts it
    // on entry), and it is idempotent — it reuses the one shared demo session
    // and writes nothing per call, so it adds no growth to throttle. Limiting it
    // would only lock entry for everyone behind one shared IP (a conference, an
    // office) on exactly the link that is meant to spread. It stays in the
    // allowlist — removing it there would make the guard 403 it outright.
    if (path === '/api/auth/demo-login') return await next()

    const ip = c.req.header('CF-Connecting-IP') || 'unknown'
    if (!(await checkRateLimit(c.env.DEMO_WRITE_RATE_LIMITER, `demo-write:${ip}`))) {
      return c.json({ error: 'Too many changes from this connection — try again shortly' }, 429)
    }
    return await next()
  }

  return c.json({ error: 'This action is locked in the demo' }, 403)
})
