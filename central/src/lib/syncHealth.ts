import { and, desc, eq } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import * as schema from '../db/schema'

type Db = DrizzleD1Database<typeof schema>

/** A live state with no successful sync pass for longer than this is stale. */
export const STATE_SYNC_STALE_MS = 48 * 60 * 60 * 1000
/** This many failed passes in a row, newest first, make a state's sync unhealthy. */
export const STATE_SYNC_FAILED_RUN = 3

export interface StateSyncHealth {
  state: string
  /** Last successful pass, or the newest session stamp when later; null when neither exists. */
  lastOkAt: string | null
  /** The last STATE_SYNC_FAILED_RUN passes all failed. */
  failedRun: boolean
  /** No successful pass inside the window. */
  noRecentPass: boolean
  /** Either of the above. */
  unhealthy: boolean
}

/** The sync log writes 'YYYY-MM-DD HH:MM:SS' UTC; session stamps are ISO. */
function ms(t: string): number {
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : t.replace(' ', 'T') + 'Z')
}

/**
 * Sync health per state that has a live session: not sine die, and syncing. A state without one has
 * nothing to sync, so how old its last pass is says nothing. Keyed by state code.
 *
 * A pass that failed is not a sync, so only 'ok' passes (and the session's own last-synced stamp,
 * which pre-dates the log) count as a read.
 */
export async function loadStateSyncHealth(db: Db, now: number = Date.now()): Promise<Map<string, StateSyncHealth>> {
  const live = await db.select().from(schema.sessions)
    .where(and(eq(schema.sessions.sineDie, 0), eq(schema.sessions.syncEnabled, true))).all()
  const stampByState = new Map<string, string | null>()
  for (const s of live) {
    const prev = stampByState.get(s.state) ?? null
    stampByState.set(s.state, !prev || (s.lastSyncedAt && ms(s.lastSyncedAt) > ms(prev)) ? s.lastSyncedAt : prev)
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
    const lastOkAt = candidates.sort((a, b) => ms(a) - ms(b)).at(-1) ?? null
    const noRecentPass = lastOkAt === null || now - ms(lastOkAt) > STATE_SYNC_STALE_MS
    const failedRun = recent.length === STATE_SYNC_FAILED_RUN && recent.every(r => r.status === 'failed')
    out.set(state, { state, lastOkAt, failedRun, noRecentPass, unhealthy: noRecentPass || failedRun })
  }
  return out
}
