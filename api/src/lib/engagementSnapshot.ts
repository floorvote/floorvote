import { inArray } from 'drizzle-orm'
import { associationConfig } from '../db/schema'
import { computeEngagementStats, computeExcludedEngagementStats, type ExcludedEngagementStats } from './engagementStats'
import type { AppDb, Env } from '../types'
import { readDiscussionFeatures } from './discussionFeatures'

type LockEnv = Pick<Env, 'DISCUSSION_FEATURES' | 'DEMO_MODE'>

export type EngagementSnapshot = {
  computedAt: string
  metrics: Awaited<ReturnType<typeof computeEngagementStats>>
  excluded?: ExcludedEngagementStats
  resend: { monthlyUsed: number; dailyUsed: number; usedAt: string; last429At: string }
}

export async function computeEngagementSnapshot(env: LockEnv, db: AppDb, excludeDomains?: string[]): Promise<EngagementSnapshot> {
  const [metrics, excluded, discussion] = await Promise.all([
    computeEngagementStats(db),
    computeExcludedEngagementStats(db, excludeDomains),
    readDiscussionFeatures(env, db),
  ])
  // A feature an admin turned off is counted as nothing, so central never learns how much hidden data is stored (#1172).
  if (!discussion.notes) metrics.notes_created = 0
  const cfgRows = await db.select().from(associationConfig)
    .where(inArray(associationConfig.key, ['resend_monthly_used', 'resend_daily_used', 'resend_used_at', 'resend_last_429_at']))
    .all()
  const cfg = new Map(cfgRows.map(r => [r.key, r.value]))
  const numOr0 = (v: string | undefined) => (v && Number.isFinite(Number(v)) ? Number(v) : 0)
  const resend = {
    monthlyUsed: numOr0(cfg.get('resend_monthly_used')),
    dailyUsed: numOr0(cfg.get('resend_daily_used')),
    usedAt: cfg.get('resend_used_at') ?? '',
    last429At: cfg.get('resend_last_429_at') ?? '',
  }
  const now = new Date().toISOString() // ts-write-ok: response payload computedAt, never a DB column
  return { computedAt: now, metrics, ...(excluded ? { excluded } : {}), resend }
}
