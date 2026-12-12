import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { getCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { authRoutes } from './routes/auth'
import { billsApiRouter } from './routes/billsApi'
import { commentsApiRouter } from './discussion/routes/comments'
import { attachmentsRouter } from './discussion/routes/attachments'
import { purgeAttachments } from './discussion/attachments'
import { feedRouter } from './routes/feed'
import { usersRouter, rolesRouter } from './routes/users'
import { statsRouter } from './routes/stats'
import { feedbackRouter } from './routes/feedback'
import { adminApiRouter } from './routes/adminApi'
import { notificationsRouter } from './discussion/routes/notifications'
import { configRouter } from './routes/configApi'
import { calendarRouter } from './routes/calendarApi'
import { savedViewsRouter } from './routes/savedViewsApi'
import { muteLinkRouter } from './discussion/routes/muteLink'
import { registerWithCentral } from './cron/sync'
import { withDemoBootstrap } from './lib/demoBootstrap'
import { runDemoReset } from './lib/demoReset'
import { resolveDemoSeed } from './lib/demoSeeds'
import { runDigest } from './lib/digest'
import { runWeekAhead } from './lib/weekAhead'
import { runHearingAlerts } from './lib/hearingAlerts'
import { sendSampleEmail, isSampleEmailType } from './lib/sampleEmails'
import { hashToken, secretsMatch } from './lib/crypto'
import { isAllowedOrigin } from './lib/cors'
import { parseAppDomains } from './lib/appDomains'
import { errorHandler } from './lib/errorHandler'
import { setSecurityHeaders } from '../../shared/securityHeaders'
import { centralFetch } from './lib/centralFetch'
import { processQueue } from './queue/processor'
import { processInviteEmails } from './queue/inviteEmails'
import { getDb } from './db/client'
import { computeEngagementSnapshot } from './lib/engagementSnapshot'
import { refreshMetadata } from './lib/refreshMetadata'
import { demoResetAndSeed } from './lib/demoResetAndSeed'
import { demoBillsFrozen, freezeDemoBills } from './lib/demoFreeze'
import { demoCutoffDate } from './lib/demoCutoff'
import { runJob } from './lib/jobAlert'
import { healStalledAiBills, HEAL_MAX_ATTEMPTS } from './lib/healStalledAi'
import { syncBodyEvents } from './lib/bodyEvents'
import { syncLegislativeSessions } from './lib/legislativeSessions'
import { nowDb } from './lib/dbTime'
import { runEmailHealth } from './lib/emailHealthJob'
import { runInviteBounceCheck } from './lib/inviteBounces'
import { notifyInviteBounces } from './lib/inviteBounceEmail'
import { ensureDemoSession, demoSessionCookie } from './lib/demoSession'
import { demoReadOnly } from './middleware/auth'
import type { Env, AppEnv, QueueMessage, InviteEmailMessage, TenantQueueMessage } from './types'
import { errorText } from '../../shared/errorText'

const app = new Hono<AppEnv>()

// Safety net for uncaught errors: structured 500, no detail leak (HTTPExceptions
// pass through). Route-level try/catch and explicit error responses still win.
app.onError(errorHandler)

app.use('*', async (c, next) => {
  c.res.headers.set('X-Robots-Tag', 'noindex, nofollow')
  await next()
})

// Security response headers (CSP enforcing, X-Frame-Options, nosniff). Set
// BEFORE next() so they merge onto the final response, including immutable
// Workers-Assets responses. See shared/securityHeaders.ts.
app.use('*', async (c, next) => {
  setSecurityHeaders(c.res.headers)
  await next()
})

app.use('*', async (c, next) => {
  const appDomains = parseAppDomains(c.env.APP_DOMAINS)
  return cors({
    origin: (origin) => (isAllowedOrigin(origin, c.env.APP_URL, appDomains) ? origin : null),
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
    credentials: true,
  })(c, next)
})

// Demo auto-login — when DEMO_MODE=true, visitors without a valid session are logged in as demo-user.
// Injects Set-Cookie directly into the HTML response (no redirect round-trip).
// The /login path is excluded so the login form remains accessible at demo.example.com/login.
app.use('*', async (c, next) => {
  if (c.env.DEMO_MODE !== 'true') return await next()
  const path = new URL(c.req.url).pathname
  if (path.startsWith('/api/') || path === '/login') return await next()

  // Finding D1: reuse ONE shared demo session instead of minting a fresh
  // `user_sessions` row per request (bot traffic to no-store demo HTML previously
  // accumulated one row per hit). Only fall back to the shared session when
  // there's no valid existing session, so a real admin/superadmin session on
  // the demo isn't clobbered.
  let setDemoCookie = false
  const existingCookie = getCookie(c, 'session')
  let valid = false
  if (existingCookie) {
    const existingHash = await hashToken(existingCookie)
    // expires_at may be space format (UTC); compare via datetime() so the raw
    // string compare (" " < "T") can't mis-order a future expiry below now.
    valid = !!(await c.env.DB.prepare(
      "SELECT 1 FROM user_sessions WHERE token_hash = ? AND datetime(expires_at) > datetime(?) LIMIT 1"
    ).bind(existingHash, nowDb()).first())
  }
  if (!valid) {
    await ensureDemoSession(c.env.DB)
    setDemoCookie = true
  }

  await next()

  // Only modify HTML responses (not JS/CSS/font assets which can stay cached)
  const contentType = c.res.headers.get('content-type') ?? ''
  if (!contentType.includes('text/html')) return

  const h = new Headers(c.res.headers)
  // Disable CDN caching for demo HTML — Cloudflare caches index.html by default,
  // which means the Worker never runs for cached requests and auto-login is skipped.
  h.set('Cache-Control', 'no-store, no-cache')
  if (setDemoCookie) {
    h.append('Set-Cookie', demoSessionCookie())
  }
  // A dated demo's first render also needs its date, offset, and organization before /config answers.
  // That HTML is never cached (above), so the offset, which changes at midnight in the seed's zone,
  // is always today's. Returns the response untouched on every other instance.
  c.res = await withDemoBootstrap(new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers: h }), c.env)
})

// Writes come only from the instance's own pages. A state-changing /api request
// that a browser marks cross-site, or whose Origin is neither this instance nor
// one the CORS config above allows, is refused before any handler runs. A
// request with neither header passes: mail providers' one-click unsubscribe,
// scripts, and central's internal calls send none. Sign-in links and the
// operator handoff arrive as GET navigations, which this leaves alone. The
// one-click mute route is exempt: it acts only on its signed token and never
// reads the session (routes/muteLink.ts), and a mail client may post it from
// another site.
const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
app.use('/api/*', async (c, next) => {
  if (!STATE_CHANGING.has(c.req.method) || c.req.path === '/api/mute-link') return await next()
  const origin = c.req.header('Origin')
  const crossSite = c.req.header('Sec-Fetch-Site') === 'cross-site'
  const foreignOrigin = origin !== undefined && origin !== new URL(c.req.url).origin
    && !isAllowedOrigin(origin, c.env.APP_URL, parseAppDomains(c.env.APP_DOMAINS))
  if (crossSite || foreignOrigin) return c.json({ error: 'Cross-site requests are not allowed' }, 403)
  await next()
})

// Demo tenants allow the additive member actions and refuse every other non-GET
// request (see DEMO_WRITE_ALLOWLIST in middleware/auth.ts). Mounted before every
// /api route so a write route added later is locked by default rather than by
// remembering to guard it.
app.use('/api/*', demoReadOnly)

// Cap the body on the public, unauthenticated auth endpoints. Their
// JSON payloads are tiny ({ email, turnstileToken }); 16 KB is generous. Fronts
// the routes so an oversized POST is rejected (413) before any handler work.
app.use('/api/auth/*', bodyLimit({ maxSize: 16 * 1024 }))
app.route('/api/auth', authRoutes)
app.route('/api/bills', billsApiRouter)
app.route('/api/comments', commentsApiRouter)
app.route('/api/attachments', attachmentsRouter)
app.route('/api/admin', adminApiRouter)
app.route('/api/config', configRouter)
app.route('/api/feed', feedRouter)
app.route('/api/users', usersRouter)
app.route('/api/roles', rolesRouter)
app.route('/api/views', savedViewsRouter)
app.route('/api/stats', statsRouter)
app.route('/api/feedback', feedbackRouter)
app.route('/api/notifications', notificationsRouter)
app.route('/api/calendar', calendarRouter)
// No session: a reply email's signed mute link (discussion/routes/muteLink.ts).
app.route('/api/mute-link', muteLinkRouter)

app.get('/api/health', (c) => c.json({ ok: true, build: BUILD_SHA }))

// Returns true when the request should be rejected: secret unset (prod lockdown)
// or header mismatch (wrong caller). In local dev CENTRAL_ADMIN_SECRET is set in
// .dev.vars so the check still applies; callers just pass the same value.
// Uses a timing-safe compare (matches central's route guards) so the header
// can't be probed byte-by-byte.
async function internalAuthFail(c: { req: { header(n: string): string | undefined }; env: Env }): Promise<boolean> {
  if (!c.env.CENTRAL_ADMIN_SECRET) return true
  return !(await secretsMatch(c.req.header('x-admin-secret'), c.env.CENTRAL_ADMIN_SECRET))
}

app.post('/api/internal/force-register', async (c) => {
  if (await internalAuthFail(c)) return c.json({ error: 'unauthorized' }, 401)
  try {
    const db = getDb(c.env.DB)
    const ok = await registerWithCentral(c.env, db)
    return c.json({ ok })
  } catch (err: any) {
    return c.json({ ok: false, error: err.message }, 500)
  }
})

app.post('/api/internal/demo-reset', async (c) => {
  if (c.env.DEMO_MODE !== 'true') return c.json({ error: 'Not found' }, 404)
  if (await internalAuthFail(c)) return c.json({ error: 'unauthorized' }, 401)
  const r = await demoResetAndSeed(c.env)
  return c.json({ ok: r.ok, message: 'Demo data reset complete', billsSeeded: r.billsSeeded })
})

// Freeze a dated demo's stored bills at its date (lib/demoFreeze.ts): run by
// hand once the bills have arrived, a slice a call until it says done, and safe to run again. A demo whose seed
// has no date is refused here, and the step itself throws anywhere but a dated demo.
app.post('/api/internal/demo-freeze', async (c) => {
  if (c.env.DEMO_MODE !== 'true') return c.json({ error: 'Not found' }, 404)
  if (await internalAuthFail(c)) return c.json({ error: 'unauthorized' }, 401)
  if (!demoCutoffDate(c.env)) return c.json({ error: 'This demo\'s seed has no date, so its bills are not frozen' }, 409)
  // One slice a call (`rounds` bills-of-90 rounds, optional): `done: false` means call again.
  const body = await c.req.json<{ rounds?: unknown }>().catch(() => ({} as { rounds?: unknown }))
  const rounds = typeof body.rounds === 'number' ? body.rounds : undefined
  return c.json({ ok: true, ...(await freezeDemoBills(c.env, { rounds })) })
})

app.post('/api/internal/run-digest', async (c) => {
  if (await internalAuthFail(c)) return c.json({ error: 'unauthorized' }, 401)
  const db = getDb(c.env.DB)
  const result = await runDigest(c.env, db, { ignoreSchedule: true })
  return c.json(result)
})

// Send one sample email (rendered from fixed data) to a single address — a QA
// tool for the email templates that bypasses recipient lists and schedules.
// Sends ONLY to the given `to`, via the real send path.
app.post('/api/internal/send-sample-email', async (c) => {
  if (await internalAuthFail(c)) return c.json({ error: 'unauthorized' }, 401)
  const body = await c.req.json<{ to?: string; type?: string }>().catch(() => ({} as { to?: string; type?: string }))
  if (!body.to || !body.type) return c.json({ error: 'to and type are required' }, 400)
  if (!isSampleEmailType(body.type)) {
    return c.json({ error: 'type must be one of: login, invite, week-ahead, digest' }, 400)
  }
  const result = await sendSampleEmail(c.env, getDb(c.env.DB), body.to, body.type)
  return c.json({ ok: result.ok, type: body.type, to: body.to, provider: result.provider, error: result.error }, result.ok ? 200 : 502)
})

app.post('/api/internal/refresh-metadata', async (c) => {
  if (await internalAuthFail(c)) return c.json({ error: 'unauthorized' }, 401)
  if (!c.env.BILL_QUEUE) return c.json({ error: 'Queue not configured' }, 503)
  return c.json(await refreshMetadata(c.env, getDb(c.env.DB)))
})

app.post('/api/internal/register', async (c) => {
  if (await internalAuthFail(c)) return c.json({ error: 'unauthorized' }, 401)
  try {
    const db = getDb(c.env.DB)
    const res = await centralFetch(c.env, '/tenants/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: c.env.TENANT_ID,
        name: c.env.ASSOCIATION_NAME ?? c.env.TENANT_ID,
        stateCoverage: [c.env.STATE ?? '*'],
        keywords: [],
      }),
    })
    const result = await res.json()
    return c.json({ ok: res.ok, status: res.status, central: result })
  } catch (err: any) {
    return c.json({ ok: false, error: err.message }, 500)
  }
})

app.get('/api/internal/engagement-stats', async (c) => {
  if (await internalAuthFail(c)) return c.json({ error: 'unauthorized' }, 401)
  const raw = c.req.query('excludeDomains')
  const excludeDomains = raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : undefined
  const snap = await computeEngagementSnapshot(getDb(c.env.DB), excludeDomains)
  return c.json({ data: snap, meta: { generatedAt: snap.computedAt } })
})

app.get('*', (c) => {
  if (!c.env.ASSETS) {
    return c.json({ error: 'not found' }, 404)
  }
  return c.env.ASSETS.fetch(c.req.raw)
})

export { app }
export { CentralApi } from './centralApi'

export default {
  fetch: app.fetch,

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    const db = getDb(env.DB)
    if (env.DEMO_MODE === 'true') {
      ctx.waitUntil(runJob(env, 'demo-reset', () => runDemoReset(env.DB, resolveDemoSeed(env.DEMO_SEED))))   // demo: reset only; no digests
      return
    }
    if (event.cron === '0 11 * * *') {
      // Sequential: both jobs upsert association_config; concurrent writes cause D1 SQLITE_BUSY
      ctx.waitUntil(
        runJob(env, 'digest', () => runDigest(env, db))
          .then(() => runJob(env, 'week-ahead', () => runWeekAhead(env, db)))
      )
      return
    }
    // Hourly: re-queue bills whose AI analysis was shed and never retried.
    // An explicit branch with its own return — the fall-through below is
    // registerWithCentral, and this must not re-register the tenant every hour.
    if (event.cron === '0 * * * *') {
      // Email provider health. Placed before heal-ai on purpose: it must not wait
      // behind, or be skipped by, anything else in this branch.
      ctx.waitUntil(runJob(env, 'email-health', async () => {
        try {
          await runEmailHealth(env, db, new Date(event.scheduledTime))
        } catch (err) {
          // Same reasoning as heal-ai below: a transient D1 read failure (or a
          // tenant running before migration 0073) must not email ALERT_EMAILS
          // "cron failed: email-health". Log the cause chain and try next hour.
          console.error(`[email-health] check failed, skipping this run: ${errorText(err)}`)
        }
      }))
      // Bounced invites: record delivery outcomes of emails to pending invites,
      // then email whoever should hear about the new bounces. Only the check's
      // initial D1 query can throw, before anything is recorded, so that run is
      // retried next hour rather than emailed to ALERT_EMAILS. Once recording
      // starts nothing throws (a failed lookup or insert writes nothing and is
      // retried), so every recorded bounce reaches the notification. Bounces are
      // recorded before any email goes out, so a failed send never stops them
      // being recorded.
      ctx.waitUntil(runJob(env, 'invite-bounces', async () => {
        try {
          const bounces = await runInviteBounceCheck(env, db, new Date(event.scheduledTime))
          await notifyInviteBounces(env, db, bounces)
        } catch (err) {
          console.error(`[invite-bounces] check failed, skipping this run: ${errorText(err)}`)
        }
      }))
      ctx.waitUntil(runJob(env, 'heal-ai', async () => {
        let result
        try {
          result = await healStalledAiBills(env, db)
        } catch (err) {
          // Sibling to the cap-out warn below: a real but non-actionable-per-
          // occurrence failure that must not reach runJob's throw path. The
          // diagnosed incident was a transient D1 read failure on one of this
          // function's two COUNT(*) queries (~1.4% of hourly runs fleet-wide,
          // no side effects) — genuinely nothing to do about a single blip, and
          // letting it throw would email ALERT_EMAILS "cron failed: heal-ai"
          // a few times a day for a cron that is, on the whole, fine.
          //
          // Unlike the cap-out, THIS failure mode was hard to diagnose in the
          // first place: Drizzle wraps the real D1 error as "Failed query:
          // <sql>" and hangs the actual error off `.cause`, and a plain
          // console.error(err) stringifies only the wrapper — the D1 message
          // that would have told us what actually went wrong never reached the
          // logs. Walk the cause chain so a recurring failure is diagnosable
          // from Workers Logs alone, without needing to reproduce it again.
          console.error(`[heal-ai] sweep failed, skipping this run: ${errorText(err)}`)
          return
        }
        if (result.queued > 0 || result.cappedOut > 0) {
          console.log(`[heal-ai] queued=${result.queued} cappedOut=${result.cappedOut} remaining=${result.remaining}`)
        }
        // Cap-outs are NOT a job failure and deliberately do not throw. Nothing
        // decrements ai_heal_attempts, so cappedOut is a standing condition: one
        // permanently broken bill would email ALERT_EMAILS "cron failed: heal-ai"
        // 24 times a day, forever, about a cron that ran fine. Alert fatigue is
        // how the next real silent failure gets missed — which is the failure
        // mode this whole sweep exists to close.
        //
        // The operator surface for cap-outs is the ops dashboard's "AI stalled"
        // column, which is a level reading and reads correctly when the number
        // stops moving. This warn is its greppable counterpart in the logs.
        if (result.cappedOut > 0) {
          console.warn(
            `[heal-ai] ${result.cappedOut} bill(s) have hit the ${HEAL_MAX_ATTEMPTS}-attempt heal cap and need manual review`,
          )
        }
      }))
      // The legislature's own calendar for covered states whose provider
      // publishes one (lib/bodyEvents.ts). Logged rather than thrown, like the
      // jobs above: a central blip changes no event, and the next hour retries.
      ctx.waitUntil(runJob(env, 'body-events', async () => {
        try {
          const r = await syncBodyEvents(env, db)
          if (r && (r.upserted || r.cancelled || r.removed || r.covered)) {
            console.log(`[body-events] upserted=${r.upserted} cancelled=${r.cancelled} removed=${r.removed} covered=${r.covered}`)
          }
        } catch (err) {
          console.error(`[body-events] sync failed, skipping this run: ${errorText(err)}`)
        }
      }))
      // The copy of central's session order the bill list sorts by (lib/legislativeSessions.ts, #1207).
      // Logged rather than thrown, like body-events: a central blip leaves the last copy standing, and
      // the next hour retries.
      ctx.waitUntil(runJob(env, 'legislative-sessions', async () => {
        try {
          const r = await syncLegislativeSessions(env, db)
          if (r.sessions > 0) console.log(`[legislative-sessions] states=${r.states} sessions=${r.sessions}`)
        } catch (err) {
          console.error(`[legislative-sessions] refresh failed, keeping the last copy: ${errorText(err)}`)
        }
      }))
      // Short-notice hearing alerts (#1074): hearings on priority bills recorded
      // since the last run that start within two business days. A throw leaves
      // the cursor where it was, so the next hour sends them, and the operator
      // hears of it. A demo never gets here (the branch above returns first).
      ctx.waitUntil(runJob(env, 'hearing-alerts', () => runHearingAlerts(env, db, { now: new Date(event.scheduledTime) })))
      // Comment attachments (#465): uploads never posted, after a day, and
      // deleted comments' files, 30 days on. Does nothing without the bucket.
      ctx.waitUntil(runJob(env, 'attachments-purge', async () => {
        try {
          const n = await purgeAttachments(env, db, new Date(event.scheduledTime))
          if (n > 0) console.log(`[attachments-purge] purged=${n}`)
        } catch (err) {
          console.error(`[attachments-purge] failed, skipping this run: ${errorText(err)}`)
        }
      }))
      return
    }
    ctx.waitUntil(runJob(env, 'register', () => registerWithCentral(env, db)))
  },

  async queue(batch: MessageBatch<QueueMessage>, env: Env) {
    const isInvite = (m: Message<QueueMessage>): m is Message<InviteEmailMessage> =>
      (m.body as { type?: string }).type === 'invite-email'

    // In demo mode, freeze the bill set — except allow explicit reseeds
    // (forceMetadata), metadata-only refreshes (metadataOnly), and admin-triggered
    // AI re-runs (forceAI). Invite jobs carry none of these, so a pure invite batch
    // is dropped (auto-acked) here — demo never emails.
    //
    // A delivery probe (scripts/verify-instance.sh) writes no bill and only records
    // that it arrived, so it is handled on its own first, on a demo too: if it
    // were dropped by the freeze, it would read as a missing consumer. Taking it
    // out of the batch also means it cannot unfreeze the ordinary notifications
    // that happen to share its batch.
    const db = getDb(env.DB)
    const isProbe = (m: Message<QueueMessage>) => (m.body as { probe?: string }).probe !== undefined
    const probes = batch.messages.filter((m): m is Message<TenantQueueMessage> => isProbe(m))
    if (probes.length > 0) await processQueue(probes, env, db)
    const messages = batch.messages.filter(m => !isProbe(m))

    // A dated demo whose bills were frozen at its date (lib/demoFreeze.ts) takes
    // no delivery at all, a forced one included: its bills never change again.
    // Every other instance, and a dated demo still receiving its bills, goes on.
    if (await demoBillsFrozen(env, db)) return

    if (env.DEMO_MODE === 'true' && !messages.some(m => {
      const b = m.body as { forceMetadata?: boolean; metadataOnly?: boolean; forceAI?: boolean }
      return b.forceMetadata || b.metadataOnly || b.forceAI
    })) return

    const invites = messages.filter(isInvite)
    const bills = messages.filter((m): m is Message<TenantQueueMessage> => !isInvite(m))

    if (invites.length > 0) await processInviteEmails(invites, env, db)
    if (bills.length > 0) await processQueue(bills, env, db)
  },
}
