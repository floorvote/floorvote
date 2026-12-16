import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../db/schema'
import type { Env } from '../types'
import { nowDb } from '../lib/dbTime'
import { getSetting } from '../lib/settings'
import { resolveTenantRpc, tenantRpcBindingName, type EngagementSnapshotData, type TenantRpc } from '../lib/tenantRpc'
import { sendOpsAlert, escHtml } from '../lib/jobAlert'
import { PRODUCT_NAME } from '../../../shared/brand'

type DB = ReturnType<typeof drizzle<typeof schema>>

const DEFAULT_LATENCY_THRESHOLD_MS = 3000

function latencyThresholdMs(env: Env): number {
  const n = Number(env.D_LATENCY_THRESHOLD_MS ?? DEFAULT_LATENCY_THRESHOLD_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_LATENCY_THRESHOLD_MS
}

const METRIC_KEYS = [
  'total_members', 'active_members_7d', 'active_members_30d',
  'votes_cast', 'comments_written', 'comment_reactions',
  'positions_set', 'notes_created', 'custom_field_values',
  'bills_with_engagement', 'roles_defined', 'custom_fields_defined',
  'bills_ai_processed', 'bills_ai_stalled', 'bills_ai_stalled_oldest_hours',
] as const
type MetricKey = (typeof METRIC_KEYS)[number]

type Snapshot = { metrics: Record<MetricKey, number>; excluded: Record<string, number> | null }

function todayUtcDate(): string {
  return new Date().toISOString().slice(0, 10)
}

/**
 * The excluded variant a tenant sent, or null. It is stored only as a flat object
 * of finite numbers under the known metric keys, which bounds a stored row by
 * construction: whatever else a tenant sends is dropped, not trimmed.
 */
function cleanExcluded(raw: unknown): Record<string, number> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const known: readonly string[] = METRIC_KEYS
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (!known.includes(k) || typeof v !== 'number' || !Number.isFinite(v)) return null
    out[k] = v
  }
  return out
}

function snapshotToMetrics(data: EngagementSnapshotData): Snapshot {
  const out = {} as Record<MetricKey, number>
  for (const k of METRIC_KEYS) {
    const v = data.metrics?.[k]
    out[k] = typeof v === 'number' && Number.isFinite(v) ? v : 0
  }
  return { metrics: out, excluded: cleanExcluded(data.excluded) }
}

/**
 * Central super-admin exclusion domain list (JSON array of domain strings), used
 * by the Adoption page's "exclude internal users" toggle. Empty when unset/invalid,
 * which makes tenants skip the excluded-variant computation entirely.
 */
async function getExcludeDomains(db: DB): Promise<string[]> {
  const raw = await getSetting(db, 'engagement_exclude_domains', '')
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : []
  } catch { return [] }
}

/**
 * An instance is asked over its service binding and nothing else: the address it
 * registered is its own claim, so nothing central holds is ever sent to it. An
 * instance with no binding is skipped, and the line says which binding to add.
 */
function noBindingMessage(tenantId: string): string {
  return `engagement pull: no service binding for instance ${tenantId}; add ${tenantRpcBindingName(tenantId)} to central's wrangler config and redeploy`
}

async function getTenantSnapshot(rpc: TenantRpc, excludeDomains: string[]): Promise<Snapshot> {
  return snapshotToMetrics(await rpc.engagementStats(excludeDomains))
}

async function upsertRow(
  db: DB,
  tenantId: string,
  statDate: string,
  metrics: Record<MetricKey, number>,
  probe: { latencyMs: number; ok: boolean },
  excluded: Record<string, number> | null,
): Promise<typeof schema.tenantStats.$inferSelect> {
  const values = {
    tenantId,
    statDate,
    probeLatencyMs:      probe.latencyMs,
    probeOk:             probe.ok ? 1 : 0,
    totalMembers:        metrics.total_members,
    activeMembers7d:     metrics.active_members_7d,
    activeMembers30d:    metrics.active_members_30d,
    votesCast:           metrics.votes_cast,
    commentsWritten:     metrics.comments_written,
    commentReactions:    metrics.comment_reactions,
    positionsSet:        metrics.positions_set,
    notesCreated:        metrics.notes_created,
    customFieldValues:   metrics.custom_field_values,
    billsWithEngagement: metrics.bills_with_engagement,
    rolesDefined:        metrics.roles_defined,
    customFieldsDefined: metrics.custom_fields_defined,
    billsAiProcessed:    metrics.bills_ai_processed,
    billsAiStalled:      metrics.bills_ai_stalled,
    billsAiStalledOldestHours: metrics.bills_ai_stalled_oldest_hours,
    excludedJson:        excluded ? JSON.stringify(excluded) : null,
    pulledAt:            nowDb(),
  }
  await db.insert(schema.tenantStats).values(values)
    .onConflictDoUpdate({
      target: [schema.tenantStats.tenantId, schema.tenantStats.statDate],
      set: values,
    })
  const row = await db.select().from(schema.tenantStats)
    .where(and(eq(schema.tenantStats.tenantId, tenantId), eq(schema.tenantStats.statDate, statDate)))
    .get()
  return row!
}

export async function pullEngagementStatsForTenant(
  env: Env,
  db: DB,
  tenantId: string,
): Promise<typeof schema.tenantStats.$inferSelect> {
  const tenant = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, tenantId)).get()
  if (!tenant) throw new Error(`tenant ${tenantId} not found`)
  const rpc = resolveTenantRpc(env, tenantId)
  if (!rpc) throw new Error(noBindingMessage(tenantId))
  const excludeDomains = await getExcludeDomains(db)
  const t0 = Date.now()
  const { metrics, excluded } = await getTenantSnapshot(rpc, excludeDomains)
  const latencyMs = Date.now() - t0
  const row = await upsertRow(db, tenantId, todayUtcDate(), metrics, { latencyMs, ok: true }, excluded)
  await db.update(schema.tenants)
    .set({ lastSeenAt: nowDb() })
    .where(eq(schema.tenants.tenantId, tenantId))
  return row
}

type ProbeResult = {
  tenant: typeof schema.tenants.$inferSelect
  latencyMs: number
  ok: boolean
  error?: string
} & ({ ok: true; metrics: Record<MetricKey, number>; excluded: Record<string, number> | null } | { ok: false })

export async function pullEngagementStats(env: Env, db: DB): Promise<void> {
  // Inactive tenants are decommissioned (teardown sets active = 0 but keeps the
  // row). Their host may redirect or be gone, so probing one only raises a
  // daily false alert about a tenant the operator already retired.
  const tenants = await db.select().from(schema.tenants).where(eq(schema.tenants.active, true)).all()
  const date = todayUtcDate()
  const excludeDomains = await getExcludeDomains(db)

  // Fetch every tenant's snapshot in parallel, timing each round trip. Network
  // is the slow part (each call can take up to 30s); done sequentially this
  // scales O(tenants) in wall-clock and blows the cron budget well before ~50
  // tenants. A failed call still yields a ProbeResult (ok=false) so we can
  // record probe_ok=0 and alert.
  const results = await Promise.all(tenants.map(async (t): Promise<ProbeResult | null> => {
    const rpc = resolveTenantRpc(env, t.tenantId)
    if (!rpc) {
      console.warn(noBindingMessage(t.tenantId))
      return null
    }
    const t0 = Date.now()
    try {
      const { metrics, excluded } = await getTenantSnapshot(rpc, excludeDomains)
      return { tenant: t, latencyMs: Date.now() - t0, ok: true, metrics, excluded }
    } catch (err: any) {
      const error = err?.message ?? String(err)
      console.error('engagement pull failed', { tenantId: t.tenantId, error })
      return { tenant: t, latencyMs: Date.now() - t0, ok: false, error }
    }
  }))

  // Apply DB writes sequentially in deterministic tenant order.
  for (const r of results) {
    if (!r) continue
    if (r.ok) {
      await upsertRow(db, r.tenant.tenantId, date, r.metrics, { latencyMs: r.latencyMs, ok: true }, r.excluded)
      await db.update(schema.tenants)
        .set({ lastSeenAt: nowDb() })
        .where(eq(schema.tenants.tenantId, r.tenant.tenantId))
    } else {
      // Record the failed probe on the tenant's EXISTING daily row only —
      // update probe_latency_ms + probe_ok=0, preserving the engagement metrics
      // (and last_seen_at) the last successful pull wrote. We deliberately do NOT
      // INSERT a row when none exists for today: a fresh row would carry the
      // schema's NOT NULL DEFAULT 0 metric columns, which the dashboard time
      // series renders as a real engagement drop-to-zero — a false data point
      // landing exactly during a tenant failure. No row → leave a gap instead.
      // A drizzle .update() matching no rows is a safe no-op, giving us the
      // "skip when no row exists today" behavior for free. The end-of-loop
      // sendOpsAlert still fires off the in-memory `flagged` results, so the
      // failure is surfaced regardless of whether a row was written.
      await db.update(schema.tenantStats)
        .set({ probeLatencyMs: r.latencyMs, probeOk: 0 })
        .where(and(
          eq(schema.tenantStats.tenantId, r.tenant.tenantId),
          eq(schema.tenantStats.statDate, date),
        ))
    }
  }

  // After the loop, alert on any tenant that failed OR was slow. One summary
  // email covers them all — early warning of a degrading tenant.
  const threshold = latencyThresholdMs(env)
  const flagged = results.filter((r): r is ProbeResult =>
    r != null && (!r.ok || r.latencyMs > threshold))
  if (flagged.length > 0) {
    await sendSlowTenantAlert(env, flagged, threshold)
  }
}

async function sendSlowTenantAlert(env: Env, flagged: ProbeResult[], threshold: number): Promise<void> {
  const lines = flagged.map((r) => {
    const status = r.ok ? `slow (${r.latencyMs}ms)` : `FAILED${r.error ? ` — ${r.error}` : ''}`
    return `${r.tenant.tenantId} (${r.tenant.name ?? '?'}): ${status}, latency ${r.latencyMs}ms, ok=${r.ok ? 1 : 0}`
  })
  const subject = `[${PRODUCT_NAME}] engagement pull: ${flagged.length} tenant(s) slow or failing`
  const text =
    `The daily engagement pull flagged ${flagged.length} tenant(s) ` +
    `(threshold ${threshold}ms):\n\n` +
    lines.map((l) => `• ${l}`).join('\n') + '\n'
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a;">
      <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.6; color: #334155;">
        The daily engagement pull flagged <strong>${flagged.length}</strong> tenant(s)
        (latency threshold ${threshold}ms):
      </p>
      <ul style="margin: 0; padding-left: 20px; font-size: 14px; line-height: 1.7; color: #0f172a;">
        ${lines.map((l) => `<li>${escHtml(l)}</li>`).join('')}
      </ul>
    </div>
  `
  await sendOpsAlert(env, { subject, text, html })
}

/**
 * The pull's own cron, in its own invocation. The pull times each tenant's
 * round trip, and on the hourly tick it shared Workers' per-invocation limit on
 * outbound calls with the sync, which held its RPCs back for up to a minute.
 * Quarter past six clears the hourly sync, which finishes within about six
 * minutes of the hour.
 */
export const ENGAGEMENT_PULL_CRON = '15 6 * * *'

/** The hourly tick that pulls instead, for a config without ENGAGEMENT_PULL_CRON. */
const FALLBACK_PULL_UTC_HOUR = 7

/**
 * Whether the hourly tick at `now` should run the pull: at FALLBACK_PULL_UTC_HOUR,
 * when no tenant has a row for the day. A config that schedules
 * ENGAGEMENT_PULL_CRON has pulled by then, so this costs it one read.
 */
export async function fallbackPullDue(db: DB, now: Date): Promise<boolean> {
  if (now.getUTCHours() !== FALLBACK_PULL_UTC_HOUR) return false
  const row = await db.select({ tenantId: schema.tenantStats.tenantId }).from(schema.tenantStats)
    .where(eq(schema.tenantStats.statDate, now.toISOString().slice(0, 10)))
    .get()
  return !row
}
