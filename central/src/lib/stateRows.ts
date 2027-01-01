import { desc, gte, isNotNull, isNull, sql } from 'drizzle-orm'
import { apiCallLog, bills, billCalendar, bodyEvents, cutovers, sessions, stateProviders, tenants } from '../db/schema'
import { DEFAULT_PROVIDER_ID, PROVIDERS, findProvider, type Provider } from '../providers'
import { isSnapshotProvider } from '../cron/sync-snapshots'
import { FIRST_INGEST_TRIES } from '../cron/sync'
import { providerCapabilities } from './capabilities'
import { monthStartDb } from './legiscanBudget'
import { providerConfigured } from './providerRouting'
import { loadStateSyncHealth } from './syncHealth'
import { DEFAULT_RAW_HOURS_ET, decideMode, defaultFullHours, getCurrentEtHour } from './sync-schedule'
import type { Db, Env } from '../types'
import { storedCoverage } from './coverage'

/**
 * The rows of central admin's States section (#402): one per state central
 * covers, assembled from state ownership, the provider registry, the session
 * schedule, the sync log, `bills.carried_from`, and `api_call_log`. Read only,
 * and nothing in a row is a secret: a key shows as set or missing.
 */

/** How much of a provider's outbound traffic `api_call_log` records. */
export type CallCoverage = 'full' | 'partial' | 'none'

/**
 * What each provider logs (`ProviderContext.logCall`). A provider that logs
 * only some of its calls, or none, shows its count as partial or not recorded,
 * never as a plain zero. Change an entry when a provider's logging changes: a
 * test holds an entry for every provider in the registry.
 */
export const CALL_LOGGING: Record<string, CallCoverage> = {
  legiscan: 'full',
  lims: 'full',
  lis: 'partial',
  mga: 'none',
  govinfo: 'none',
  palegis: 'none',
  leginfo: 'none',
  alison: 'none',
  mtleg: 'none',
  mileg: 'none',
  mnleg: 'none',
  waleg: 'none',
  cga: 'none',
  ndleg: 'none',
}

export interface StateRow {
  state: string
  /** Active tenants covering the state, wildcards included. */
  tenantCount: number
  provider: {
    id: string
    name: string
    /** When the owner took the state: the cutover or claim date. Null for a state with no ownership row. */
    since: string | null
    sinceKind: 'default' | 'claim' | 'cutover'
    /** The state's latest cutover is still undoable (`planUndo`'s conditions). */
    undoAvailable: boolean
    /** Other providers that hold sessions in the state, such as the one it was cut over from. */
    otherProviders: string[]
  }
  configured: {
    keyStatus: 'set' | 'missing' | 'not_required'
    /** `default` for LegiScan's own queue, `own` for a bound provider queue, `shared` for a provider using LegiScan's. */
    queue: 'default' | 'own' | 'shared'
    /** Set when the owner can't run here, so the state isn't syncing. */
    warning: string | null
  }
  schedule: {
    fullHours: number[]
    /** Null for a snapshot provider, which has no raw pass. */
    rawHours: number[] | null
    /** Some active session overrides the default hours. */
    override: boolean
    lastRead: string | null
    nextRead: string | null
    /** The sync health rule (lib/syncHealth.ts), the one the health endpoint warns on: only a state the sync runs can be stale. */
    stale: boolean
    /**
     * The last pass the sync log holds for the owner: when it ran, whether it finished or failed (with
     * the error's message), and its counts, which are zeros for a failed pass. Null when the owner has none logged.
     */
    lastPass: { at: string | null; status: 'ok' | 'failed'; error: string | null; billsChecked: number; billsChanged: number; billsQueued: number } | null
  }
  /**
   * Moved bills (`bills.carried_from`) still waiting for the new provider's
   * first ingest: all of them for a provider that full-ingests every bill,
   * and otherwise the ones an instance tracks, the only ones it queues.
   */
  waitingFirstIngest: number
  /** This month's calls of the owning provider, which `api_call_log` doesn't split by state. */
  calls: { provider: string; count: number; coverage: CallCoverage }
  capabilities: {
    bodyEvents: boolean
    deadlines: boolean
    calendarEvents: { bill: number; body: number }
  }
}

type SessionRow = typeof sessions.$inferSelect

/** A stored timestamp ('YYYY-MM-DD HH:MM:SS' UTC, or ISO) as ISO. */
function iso(stored: string | null | undefined): string | null {
  if (!stored) return null
  const d = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stored) ? `${stored.replace(' ', 'T')}Z` : stored)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function parseHours(json: string | null, fallback: readonly number[]): readonly number[] {
  if (!json) return fallback
  try {
    const arr = JSON.parse(json)
    if (Array.isArray(arr) && arr.every(n => Number.isInteger(n) && n >= 0 && n < 24)) return arr
  } catch { /* falls back to the defaults, as decideMode does */ }
  return fallback
}

function sortedUnion(lists: (readonly number[])[]): number[] {
  return [...new Set(lists.flat())].sort((a, b) => a - b)
}

/** The next top of an hour, within two days, at which one of `rows` would be read. */
function nextRead(rows: SessionRow[], provider: Provider | undefined, snapshot: boolean, now: Date): string | null {
  const first = Math.floor(now.getTime() / 3_600_000) + 1
  for (let h = first; h < first + 48; h++) {
    const at = new Date(h * 3_600_000)
    const etHour = getCurrentEtHour(at)
    if (rows.some(r => snapshot ? decideMode(r, etHour, provider) === 'full' : decideMode(r, etHour, provider) !== 'skip')) return at.toISOString()
  }
  return null
}

const coveredStates = storedCoverage

const bucket = <T>(items: T[], key: (item: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item)
    out.set(k, [...(out.get(k) ?? []), item])
  }
  return out
}

export async function loadStateRows(db: Db, env: Env, now: Date = new Date()): Promise<StateRow[]> {
  const [activeTenants, ownership, allSessions, allCutovers] = await Promise.all([
    db.select({ coverage: tenants.stateCoverage }).from(tenants).where(sql`${tenants.active} = 1`).all(),
    db.select().from(stateProviders).all(),
    db.select().from(sessions).all(),
    db.select().from(cutovers).where(isNull(cutovers.undoneAt)).orderBy(desc(cutovers.createdAt), desc(sql`rowid`)).all(),
  ])

  let wildcardTenants = 0
  const tenantsByState = new Map<string, number>()
  for (const t of activeTenants) {
    const covered = coveredStates(t.coverage)
    if (covered.includes('*')) wildcardTenants++
    for (const state of new Set(covered)) if (state !== '*') tenantsByState.set(state, (tenantsByState.get(state) ?? 0) + 1)
  }
  const states = [...new Set([...tenantsByState.keys(), ...ownership.map(o => o.state), ...allSessions.map(s => s.state)])].sort()
  if (states.length === 0) return []

  const ownerRows = new Map(ownership.map(o => [o.state, o]))
  const sessionsByState = bucket(allSessions, s => s.state)
  // The latest cutover not undone, per state: what planUndo undoes.
  const latestCutover = new Map<string, typeof allCutovers[number]>()
  for (const c of allCutovers) if (!latestCutover.has(c.state)) latestCutover.set(c.state, c)

  // Stale comes from the one health rule, so this page and the health endpoint never disagree.
  const syncHealth = await loadStateSyncHealth(db, now.getTime())

  // Moved bills, and how many of them an instance tracks: an owner that
  // full-ingests every bill (`ingestAll`) queues each one's first ingest in
  // its turn, and any other (LegiScan, after an undo) only a tracked one's
  // (cron/sync.ts), so an untracked one, sent its stub, waits for nothing
  // until an instance tracks it. Nor does an untracked one whose first ingest
  // the owner gave up on after FIRST_INGEST_TRIES failures, so the count can
  // reach zero.
  const trackedSql = sql`EXISTS (SELECT 1 FROM bill_tenants bt WHERE bt.bill_id = bills.bill_id AND bt.match_type IS NOT NULL)`
  const waiting = new Map((await db.select({
    state: bills.state,
    n: sql<number>`SUM(CASE WHEN ${trackedSql} OR COALESCE(${bills.firstIngestTries}, 0) <= ${FIRST_INGEST_TRIES} THEN 1 ELSE 0 END)`,
    tracked: sql<number>`SUM(CASE WHEN ${trackedSql} THEN 1 ELSE 0 END)`,
  }).from(bills)
    .where(isNotNull(bills.carriedFrom)).groupBy(bills.state).all()).map(r => [r.state, { all: Number(r.n), tracked: Number(r.tracked ?? 0) }]))
  const billEvents = new Map((await db.select({ state: bills.state, n: sql<number>`COUNT(*)` }).from(billCalendar)
    .innerJoin(bills, sql`${bills.billId} = ${billCalendar.billId}`).where(isNull(billCalendar.cancelledAt))
    .groupBy(bills.state).all()).map(r => [r.state, Number(r.n)]))
  const bodyCounts = new Map((await db.select({ state: bodyEvents.state, n: sql<number>`COUNT(*)` }).from(bodyEvents)
    .where(isNull(bodyEvents.cancelledAt)).groupBy(bodyEvents.state).all()).map(r => [r.state, Number(r.n)]))

  // This month's calls by provider, from the call type's prefix: 'lims:Members' is LIMS's, and a type with no colon is LegiScan's.
  const callsByProvider = new Map<string, number>()
  for (const r of await db.select({ callType: apiCallLog.callType, n: sql<number>`COUNT(*)` }).from(apiCallLog)
    .where(gte(apiCallLog.loggedAt, monthStartDb(now))).groupBy(apiCallLog.callType).all()) {
    const colon = r.callType.indexOf(':')
    const id = colon === -1 ? DEFAULT_PROVIDER_ID : r.callType.slice(0, colon)
    callsByProvider.set(id, (callsByProvider.get(id) ?? 0) + Number(r.n))
  }

  // Each state's latest logged pass among its owner's sessions. Each owned session's newest
  // pass is one lookup in idx_session_sync_log_session_synced, so this reads a row per session
  // rather than the whole log; the newest of those per state is picked here.
  type Pass = { id: number; state: string; synced_at: string; bills_checked: number; bills_changed: number; bills_queued: number; status: 'ok' | 'failed'; error: string | null; ok_at: string | null }
  const passes = new Map<string, Pass>()
  // The newest pass that finished, per state: a failed pass is the last pass but not a read.
  const lastOk = new Map<string, string>()
  for (const r of await db.all<Pass>(sql`
    SELECT l.id, l.state, l.synced_at, l.bills_checked, l.bills_changed, l.bills_queued, l.status, l.error,
      (SELECT MAX(l3.synced_at) FROM session_sync_log l3 WHERE l3.session_id = s.session_id AND l3.status = 'ok') AS ok_at
    FROM sessions s
    JOIN session_sync_log l ON l.id = (
      SELECT l2.id FROM session_sync_log l2 WHERE l2.session_id = s.session_id
      ORDER BY l2.synced_at DESC, l2.id DESC LIMIT 1)
    WHERE s.provider = COALESCE((SELECT provider FROM state_providers WHERE state = s.state), ${DEFAULT_PROVIDER_ID})`)) {
    if (r.ok_at && r.ok_at > (lastOk.get(r.state) ?? '')) lastOk.set(r.state, r.ok_at)
    const best = passes.get(r.state)
    if (!best || r.synced_at > best.synced_at || (r.synced_at === best.synced_at && r.id > best.id)) passes.set(r.state, r)
  }

  return states.map((state): StateRow => {
    const row = ownerRows.get(state)
    const ownerId = row?.provider ?? DEFAULT_PROVIDER_ID
    const provider: Provider | undefined = findProvider(ownerId)
    const stateSessions = sessionsByState.get(state) ?? []
    const owned = stateSessions.filter(s => s.provider === ownerId)
    const active = owned.filter(s => s.sineDie !== 1 && s.syncEnabled)
    const snapshot = isSnapshotProvider(provider)

    // Provider and since.
    const cutover = latestCutover.get(state)
    const cutoverApplies = !!cutover && cutover.toProvider === ownerId
    const from = cutover ? findProvider(cutover.fromProvider) : undefined
    const undoAvailable = cutoverApplies && !!from && !!provider && providerConfigured(from, env)
    const sinceKind = cutoverApplies ? 'cutover' : row ? 'claim' : 'default'
    const since = iso(cutoverApplies ? cutover!.createdAt : row?.claimedAt)

    // Configured.
    const configured = provider ? providerConfigured(provider, env) : false
    const queue = ownerId === DEFAULT_PROVIDER_ID ? 'default'
      : provider?.ingestQueue && env[provider.ingestQueue] ? 'own' : 'shared'
    const name = provider?.displayName ?? ownerId
    const warning = !provider ? `${ownerId} owns this state but isn't a provider this central knows, so the state isn't syncing`
      : !configured ? `${name} owns this state but isn't configured, so the state isn't syncing`
      : null

    // Schedule.
    const lastReads = [...owned.map(s => iso(s.lastSyncedAt)), iso(lastOk.get(state))].filter((d): d is string => !!d).sort()
    const lastRead = lastReads.at(-1) ?? null
    const pass = passes.get(state)
    const hoursOf = (pick: (s: SessionRow) => string | null, fallback: readonly number[]) =>
      active.length === 0 ? [...fallback] : sortedUnion(active.map(s => parseHours(pick(s), fallback)))

    return {
      state,
      tenantCount: (tenantsByState.get(state) ?? 0) + wildcardTenants,
      provider: {
        id: ownerId, name, since, sinceKind, undoAvailable,
        otherProviders: [...new Set(stateSessions.map(s => s.provider).filter(p => p !== ownerId))].sort(),
      },
      configured: {
        keyStatus: provider?.configured ? (configured ? 'set' : 'missing') : 'not_required',
        queue, warning,
      },
      schedule: {
        fullHours: hoursOf(s => s.fullSyncHoursEt, defaultFullHours(provider)),
        rawHours: snapshot ? null : hoursOf(s => s.rawSyncHoursEt, DEFAULT_RAW_HOURS_ET),
        override: active.some(s => s.fullSyncHoursEt !== null || s.rawSyncHoursEt !== null),
        lastRead,
        nextRead: nextRead(active, provider, snapshot, now),
        stale: syncHealth.get(state)?.unhealthy ?? false,
        lastPass: pass ? { at: iso(pass.synced_at), status: pass.status, error: pass.error, billsChecked: pass.bills_checked, billsChanged: pass.bills_changed, billsQueued: pass.bills_queued } : null,
      },
      waitingFirstIngest: (provider?.ingestAll ? waiting.get(state)?.all : waiting.get(state)?.tracked) ?? 0,
      calls: { provider: ownerId, count: callsByProvider.get(ownerId) ?? 0, coverage: CALL_LOGGING[ownerId] ?? 'none' },
      capabilities: {
        ...(provider ? { bodyEvents: providerCapabilities(provider).bodyEvents, deadlines: providerCapabilities(provider).deadlines } : { bodyEvents: false, deadlines: false }),
        calendarEvents: { bill: billEvents.get(state) ?? 0, body: bodyCounts.get(state) ?? 0 },
      },
    }
  })
}
