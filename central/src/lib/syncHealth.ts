import { and, desc, eq } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import * as schema from '../db/schema'
import { loadTrackedStates } from '../cron/sync'
import { DEFAULT_PROVIDER_ID } from '../providers'
import { dbToMs } from './dbTime'

type Db = DrizzleD1Database<typeof schema>

/** A live state with no successful sync pass for longer than this is stale. */
export const STATE_SYNC_STALE_MS = 48 * 60 * 60 * 1000
/** This many failed passes in a row, newest first, make a state's sync unhealthy. */
export const STATE_SYNC_FAILED_RUN = 3

export interface StateSyncHealth {
  state: string
  /** Last successful pass, or the newest session stamp when later; null when neither exists (never synced). */
  lastOkAt: string | null
  /** The last STATE_SYNC_FAILED_RUN passes all failed. */
  failedRun: boolean
  /** No successful pass inside the window. */
  noRecentPass: boolean
  /** Either of the above. */
  unhealthy: boolean
}

/**
 * Sync health per state the sync runs: an active tenant covers it (as cron/sync.ts's loadTrackedStates
 * has it), and it has a live session (not sine die, syncing) of the provider that owns the state
 * (state_providers, LegiScan by default). A state without one has nothing to sync, so how old its last
 * pass is says nothing. Keyed by state code.
 *
 * A pass that failed is not a sync, so only 'ok' passes (and the session's own last-synced stamp,
 * which pre-dates the log) count as a read.
 */
export async function loadStateSyncHealth(db: Db, now: number = Date.now()): Promise<Map<string, StateSyncHealth>> {
  const activeTenants = await db.select().from(schema.tenants).where(eq(schema.tenants.active, true)).all()
  if (activeTenants.length === 0) return new Map()
  const tracked = await loadTrackedStates(db, activeTenants)
  const owners = new Map((await db.select().from(schema.stateProviders).all()).map(r => [r.state, r.provider]))
  const live = (await db.select().from(schema.sessions)
    .where(and(eq(schema.sessions.sineDie, 0), eq(schema.sessions.syncEnabled, true))).all())
    .filter(s => tracked.has(s.state) && s.provider === (owners.get(s.state) ?? DEFAULT_PROVIDER_ID))
  const stampByState = new Map<string, string | null>()
  for (const s of live) {
    const prev = stampByState.get(s.state) ?? null
    stampByState.set(s.state, !prev || (s.lastSyncedAt && dbToMs(s.lastSyncedAt) > dbToMs(prev)) ? s.lastSyncedAt : prev)
  }

  const out = new Map<string, StateSyncHealth>()
  for (const [state, stamp] of stampByState) {
    const lastOk = await db.select({ at: schema.sessionSyncLog.syncedAt }).from(schema.sessionSyncLog)
      .where(and(eq(schema.sessionSyncLog.state, state), eq(schema.sessionSyncLog.status, 'ok')))
      .orderBy(desc(schema.sessionSyncLog.syncedAt)).limit(1).get()
    const recent = await db.select({ status: schema.sessionSyncLog.status }).from(schema.sessionSyncLog)
      .where(eq(schema.sessionSyncLog.state, state))
      .orderBy(desc(schema.sessionSyncLog.syncedAt), desc(schema.sessionSyncLog.id)).limit(STATE_SYNC_FAILED_RUN).all()

    const candidates = [lastOk?.at, stamp].filter((t): t is string => !!t)
    const lastOkAt = candidates.sort((a, b) => dbToMs(a) - dbToMs(b)).at(-1) ?? null
    const noRecentPass = lastOkAt === null || now - dbToMs(lastOkAt) > STATE_SYNC_STALE_MS
    const failedRun = recent.length === STATE_SYNC_FAILED_RUN && recent.every(r => r.status === 'failed')
    out.set(state, { state, lastOkAt, failedRun, noRecentPass, unhealthy: noRecentPass || failedRun })
  }
  return out
}
