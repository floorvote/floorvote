import { Hono } from 'hono'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from './db/schema'
import { LEGISCAN_SYNC_JOB, runSync } from './cron/sync'
import { assignSessionSlugs } from './lib/sessionSlugs'
import { isSnapshotProvider, runHourlySnapshotSync, snapshotJobName } from './cron/sync-snapshots'
import { bodyEventJobName, runBodyEventJob } from './cron/body-events'
import { queueMissingTexts } from './cron/missing-texts'
import { runPendingResends } from './cron/pending-resends'
import { PROVIDERS } from './providers'
import { checkVoteDatasets, VOTE_DATASET_CHECK_HOUR_ET } from './cron/vote-datasets'
import { getCurrentEtHour } from './lib/sync-schedule'
import { pullEngagementStats, ENGAGEMENT_PULL_CRON, fallbackPullDue } from './cron/engagement-pull'
import { processIngestorQueue } from './queue/processor'
import { processDeadLetterQueue } from './queue/deadLetters'
import { billsRoutes } from './routes/bills'
import { tenantsRoutes } from './routes/tenants'
import { adminRoutes } from './routes/admin'
import { healthRoutes } from './routes/health'
import { dashAuthRoutes } from './routes/dash-auth'
import { dashRoutes } from './routes/dash'
import { dashProfileRoutes } from './routes/dash-profile'
import { dashEngagementRoutes } from './routes/dash-engagement'
import { dashUnknownLoginsRoutes } from './routes/dash-unknown-logins'
import { runJob } from './lib/jobAlert'
import { runAnomalyWatch } from './lib/anomalyWatch'
import { pruneRevokedSuperadminJtis } from './lib/superadminRevocation'
import { pruneCallLogs } from './lib/pruneCallLogs'
import type { Env, IngestorMessage } from './types'
import { errorHandler } from './lib/errorHandler'
import { checkEmailSuppression, checkEmailSuppressions } from './lib/emailSuppression'
import { getEmailDeliveryStatus } from './lib/emailDelivery'
import { tenantStatsSince, type TenantStatsDay } from './lib/tenantStatsExport'
import { isTenantSurfaceAllowed } from './lib/tenantSurface'
import { CALLER_TENANT_HEADER } from './lib/callerTenant'
import { setSecurityHeaders } from '../../shared/securityHeaders'

export const app = new Hono<{ Bindings: Env }>()

// Safety net for uncaught errors: structured 500, no detail leak (HTTPExceptions
// pass through). Route-level error responses still win.
app.onError(errorHandler)

// Security response headers (CSP enforcing, X-Frame-Options, nosniff). Set
// BEFORE next() so they merge onto the final response, including immutable
// Workers-Assets responses. See shared/securityHeaders.ts.
app.use('*', async (c, next) => {
  setSecurityHeaders(c.res.headers)
  await next()
})

// Dashboard SPA API (cookie-authenticated, served to the browser).
app.route('/admin/dash/auth', dashAuthRoutes)
app.route('/admin/dash/engagement', dashEngagementRoutes)
app.route('/admin/dash/unknown-logins', dashUnknownLoginsRoutes)
app.route('/admin/dash/profile', dashProfileRoutes)
app.route('/admin/dash', dashRoutes)

// Machine API under /api/* — the canonical prefix. Kept off the bare paths so it
// no longer shadows the dashboard SPA's client routes (/tenants, /adoption, …),
// which made hard-refresh / deep-link to those pages return raw API JSON. All
// callers (tenant centralFetch, operator tooling) target /api/*; bare /tenants,
// /bills, /admin now fall through to the SPA catch-all below.
app.route('/api/tenants', tenantsRoutes)
app.route('/api/bills', billsRoutes)
app.route('/api/admin', adminRoutes)
app.route('/api/health', healthRoutes)

app.get('*', (c) => {
  const assets = c.env.ASSETS as Fetcher | undefined
  return assets ? assets.fetch(c.req.raw) : c.notFound()
})

/** The hour the hourly tick runs central's daily jobs. */
const DAILY_JOBS_UTC_HOUR = 6

export default {
  fetch: app.fetch,

  async queue(batch: MessageBatch, env: Env): Promise<void> {
    // Central consumes two queues: its own ingestor, and the tenants' shared
    // dead-letter queue. Dispatch on the queue name rather than assuming, so a
    // dead letter is never handed to the ingestor as if it were a bill to fetch.
    if (env.DEAD_LETTER_QUEUE && batch.queue === env.DEAD_LETTER_QUEUE) {
      processDeadLetterQueue(batch)
      return
    }

    const db = drizzle(env.DB, { schema })
    await processIngestorQueue(
      batch as MessageBatch<IngestorMessage>,
      env,
      db,
    )
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const db = drizzle(env.DB, { schema })
    if (event.cron === ENGAGEMENT_PULL_CRON) {
      ctx.waitUntil(runJob(env, 'engagement-pull', () => pullEngagementStats(env, db)))
      return
    }
    // Slugs for sessions written without one: every existing session on the
    // first tick after migration 0031, and any a seed script wrote since. The
    // plain slug goes to the owning provider's session, which it reads from
    // state_providers itself.
    ctx.waitUntil(runJob(env, 'session-slugs', () => assignSessionSlugs(db)))
    // Each sync job alerts for a session once its failed passes have lasted
    // ALERT_INTERVAL_HOURS, then every that many hours (cron/passAlerts.ts), not
    // for one dropped connection.
    ctx.waitUntil(runJob(env, LEGISCAN_SYNC_JOB, () => runSync(env, db)))
    // One job per snapshot provider, so one failing never stops another, run
    // one after another: a pass holds a session's whole snapshot in memory
    // (Virginia's largest session needs a 40 MB heap), and two at
    // once could pass a Worker's 128 MB. See "Memory" in docs/internal/sync-pipeline.md.
    ctx.waitUntil((async () => {
      for (const provider of PROVIDERS.filter(isSnapshotProvider)) {
        await runJob(env, snapshotJobName(provider), () => runHourlySnapshotSync(provider, env, db))
      }
    })())
    // The legislature's own calendar, for providers that publish one, as its own job.
    for (const provider of PROVIDERS.filter(p => p.listBodyEvents)) {
      ctx.waitUntil(runJob(env, bodyEventJobName(provider), () => runBodyEventJob(provider, env, db)))
    }
    // Texts an ingest wrote but died before downloading (cron/missing-texts.ts).
    ctx.waitUntil(runJob(env, 'missing-texts', () => queueMissingTexts(env, db)))
    // Bills a repair of central's child rows recorded (migration 0053): tenants re-read them (cron/pending-resends.ts).
    ctx.waitUntil(runJob(env, 'pending-resends', () => runPendingResends(env, db)))
    if (getCurrentEtHour() === VOTE_DATASET_CHECK_HOUR_ET) {
      ctx.waitUntil(runJob(env, 'vote-datasets', () => checkVoteDatasets(env, db)))
    }
    // The engagement pull runs on its own cron (ENGAGEMENT_PULL_CRON). This
    // pulls at 07:00 only for a config that doesn't schedule it.
    const now = new Date()
    ctx.waitUntil(runJob(env, 'engagement-pull', async () => {
      if (await fallbackPullDue(db, now)) await pullEngagementStats(env, db)
    }))
    if (now.getUTCHours() === DAILY_JOBS_UTC_HOUR) {
      ctx.waitUntil(runJob(env, 'd1-anomaly-watch', () => runAnomalyWatch(env)))
      ctx.waitUntil(runJob(env, 'prune-revoked-jtis', () => pruneRevokedSuperadminJtis(db)))
      // Its own job, so a failure here never stops the others. See CALL_LOG_RETENTION_DAYS.
      ctx.waitUntil(runJob(env, 'prune-call-logs', () => pruneCallLogs(db)))
    }
  },
}

/**
 * Named entrypoint reachable ONLY via same-account service bindings (never the
 * public internet). Tenant workers bind to this with `entrypoint = "TenantApi"`.
 * Arrival here IS the authentication: we inject the shared admin secret
 * server-side and forward to the Hono app, so tenants no longer carry the secret.
 *
 * Because service bindings carry no caller identity, every route reachable here
 * is reachable by every tenant. So this entrypoint is DENY-BY-DEFAULT: only the
 * explicit `(method, path)` operations on the tenant allowlist
 * (`./lib/tenantSurface`) are forwarded; anything else returns 403 BEFORE the
 * admin secret is injected. Operator-only routes (reingest-tenant, anomaly-watch,
 * the cross-tenant operator fan-out, superadmin mint, …) are intentionally NOT
 * on the allowlist — they remain reachable only over central's public HTTP
 * `/api/*` gated by `x-admin-secret` (operator CLI/dashboard).
 *
 * OBJECT-LEVEL AUTHZ: the allowlist bounds WHICH operations, not WHICH tenant's
 * objects — the allowlisted routes take `:tenantId`/`body.tenantId`. We identify
 * the CALLING tenant from `ctx.props.tenantId` — a per-binding prop set at deploy
 * time that Cloudflare guarantees is authentic/unforgeable — and surface it as
 * the `x-caller-tenant` header so the route guards (`./lib/callerTenant`) can
 * reject cross-tenant access. Any client-supplied `x-caller-tenant` is stripped
 * first so a tenant cannot assert another's identity; a tenant without the prop
 * yet (rollout window) simply carries no header and is treated leniently.
 */
export class TenantApi extends WorkerEntrypoint<Env, { tenantId?: string }> {
  fetch(req: Request): Response | Promise<Response> {
    const { pathname } = new URL(req.url)
    if (!isTenantSurfaceAllowed(req.method, pathname)) {
      return new Response(JSON.stringify({ error: 'forbidden' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      })
    }
    const headers = new Headers(req.headers)
    // Strip any client-supplied caller id (anti-spoof), then set it from the
    // unforgeable per-binding prop. A tenant not yet redeployed with the prop
    // carries no header → the route guards treat it leniently (see callerTenant).
    headers.delete(CALLER_TENANT_HEADER)
    const callerTenant = this.ctx.props?.tenantId
    if (callerTenant) headers.set(CALLER_TENANT_HEADER, callerTenant)
    headers.set('x-admin-secret', this.env.ADMIN_SECRET)
    return app.fetch(new Request(req, { headers }), this.env, this.ctx)
  }

  async emailSuppression(email: string): Promise<{ suppressed: boolean | null; reason?: string; createdAt?: string }> {
    return checkEmailSuppression(this.env, email)
  }

  /** Many addresses, one fetch of the suppression list; keyed by lowercased, trimmed address. */
  async emailSuppressionMany(emails: string[]): Promise<Record<string, { suppressed: boolean | null; reason?: string; createdAt?: string }>> {
    return checkEmailSuppressions(this.env, emails)
  }

  async emailDeliveryStatus(messageIds: string[], since: string): Promise<Record<string, { status: string; isSpam: boolean; errorCause?: string; datetime?: string }>> {
    return getEmailDeliveryStatus(this.env, { messageIds, since })
  }
}

/**
 * Named entrypoint for a consumer Worker on the same Cloudflare account that
 * reads engagement stats (a reporting dashboard, say). It binds with
 * `entrypoint = "StatsApi"`; the binding is the authorization, as for
 * TenantApi. It is deliberately separate from TenantApi: every tenant binds to
 * TenantApi, and this returns EVERY tenant's stats, so it must never be
 * reachable from a tenant's binding. It has no HTTP handler and no route on
 * central's public app.
 */
export class StatsApi extends WorkerEntrypoint<Env> {
  /**
   * Every tenant's daily tenant_stats rows on or after `since` ("YYYY-MM-DD",
   * UTC), ordered by tenant then day, with the staff-excluded values parsed
   * into `excluded`. Values are current totals, as stored.
   */
  async tenantStatsSince(since: string): Promise<TenantStatsDay[]> {
    return await tenantStatsSince(drizzle(this.env.DB, { schema }), since)
  }
}
