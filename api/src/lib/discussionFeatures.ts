import { inArray } from 'drizzle-orm'
import { associationConfig } from '../db/schema'
import type { AppDb, Env } from '../types'
import {
  ALL_DISCUSSION_ON, DISCUSSION_FEATURES, DISCUSSION_FEATURE_KEYS, DISCUSSION_LOCK_OFF,
  type DiscussionFeature, type DiscussionFeatures,
} from '../../../shared/discussionFeatures'

type LockEnv = Pick<Env, 'DISCUSSION_FEATURES' | 'DEMO_MODE'>

/**
 * Whether the operator turned every discussion feature off for this instance (`DISCUSSION_FEATURES = "off"`). The
 * switches are then hidden and refused, whatever they saved. Never on a demo, which keeps every feature.
 */
export function discussionLocked(env: LockEnv): boolean {
  if (env.DEMO_MODE === 'true') return false
  return (env.DISCUSSION_FEATURES ?? '').trim().toLowerCase() === DISCUSSION_LOCK_OFF
}

/** What each switch saved, before the lock. A switch is on unless saved as false, so a value that can't be read counts as on. */
export async function readSavedDiscussionFeatures(db: AppDb): Promise<DiscussionFeatures> {
  const keys = DISCUSSION_FEATURES.map(f => DISCUSSION_FEATURE_KEYS[f])
  const rows = await db.select().from(associationConfig).where(inArray(associationConfig.key, keys)).all()
  const saved = new Map(rows.map(r => [r.key, r.value]))
  const out = { ...ALL_DISCUSSION_ON }
  for (const f of DISCUSSION_FEATURES) {
    const raw = saved.get(DISCUSSION_FEATURE_KEYS[f])
    if (raw === undefined) continue
    try { out[f] = JSON.parse(raw) !== false } catch { out[f] = true }
  }
  return out
}

/**
 * Whether each discussion feature is on for this instance: every one on a demo, none under the operator's lock, and
 * otherwise what the admins saved. Every read and write of a feature's data asks this first.
 */
export async function readDiscussionFeatures(env: LockEnv, db: AppDb): Promise<DiscussionFeatures> {
  if (env.DEMO_MODE === 'true') return { ...ALL_DISCUSSION_ON }
  if (discussionLocked(env)) return Object.fromEntries(DISCUSSION_FEATURES.map(f => [f, false])) as DiscussionFeatures
  return readSavedDiscussionFeatures(db)
}

/** One feature's state (`readDiscussionFeatures`). */
export async function discussionFeatureOn(env: LockEnv, db: AppDb, feature: DiscussionFeature): Promise<boolean> {
  return (await readDiscussionFeatures(env, db))[feature]
}

/** The error a route answers with while a feature is off. */
export const DISCUSSION_OFF_MESSAGES: Record<DiscussionFeature, string> = {
  notes: 'Private notes are turned off for this instance.',
}
