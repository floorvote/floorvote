import { coversSession } from '../lib/sessionCoverage'
import { eq, and, inArray, isNotNull, sql } from 'drizzle-orm'
import { DEFAULT_PROVIDER_ID, findProvider, getProvider, type Provider, type SessionRef, type SyncEntry } from '../providers'
import { sessions, bills, billTenants, billSasts, tenants, keywordRegistry, sessionSyncLog } from '../db/schema'
import { relationshipKind } from '../lib/vocabulary'
import { matchesUnion, billMatchText } from '../lib/keywords'
import { decideMode, getCurrentEtHour } from '../lib/sync-schedule'
import { dbTimeAgo, nowDb } from '../lib/dbTime'
import { providerContext } from '../lib/providerContext'
import { toHandle } from '../lib/billHandle'
import type { Env, Db, BillMessage, IngestorMessage, MatchProvenance, NotificationMessage } from '../types'
import { deliverBatchToTenant } from '../lib/tenantDelivery'
import { assignSessionSlugs } from '../lib/sessionSlugs'
import { insertLinkWhileOwner, loadStateOwners, ownerOf, ownerOfState } from '../lib/stateProviders'
import { queueCalendarRechecks } from '../lib/billCalendar'
import { fetchRequestCutoff, refreshRequestedBills } from '../lib/fetchRequests'
import { errorMessage, finishPass, sendRecoveries, streakAlerts, throwAll, type Recovery, type SessionFailure } from './passAlerts'
import { errorText } from '../../../shared/errorText'
import { storedCoverage } from '../lib/coverage'

const BATCH = 80
const FLUSH_BATCH = 500
/** Runs of a bill's first full ingest under `ingestAll` that may fail before it is given up on (0048). */
export const FIRST_INGEST_TRIES = 3
/**
 * How long a queued first full ingest may wait for the ingestor to run it
 * before a pass takes its message for lost and queues it again (0049).
 */
const FIRST_INGEST_WAIT_MS = 24 * 60 * 60 * 1000

/**
 * The most first full ingests a provider that declares its own ingest queue
 * keeps waiting while that queue is unbound, so its backfill doesn't hold up
 * LegiScan's bills on the shared queue: DC's `perPass` (#836).
 */
export const SHARED_QUEUE_FIRST_INGESTS = 200

/**
 * The first full ingests a provider's run may queue under `ingestAll`: its
 * `perPass`, less the ones still waiting in the queue from earlier runs, so the
 * queue never holds more than `perPass` of them. A provider whose own queue
 * (`ingestQueue`) isn't bound, so whose ingests go on the shared one, gets at
 * most SHARED_QUEUE_FIRST_INGESTS. One budget for all the provider's
 * sessions, which applyMasterList takes down as it queues.
 */
export async function firstIngestBudget(db: Db, provider: Provider, env: Env): Promise<{ left: number } | undefined> {
  if (!provider.ingestAll) return undefined
  const shared = !!provider.ingestQueue && !env[provider.ingestQueue]
  const perPass = shared ? Math.min(provider.ingestAll.perPass, SHARED_QUEUE_FIRST_INGESTS) : provider.ingestAll.perPass
  const waiting = await db.select({ n: sql<number>`COUNT(*)` }).from(bills)
    .where(and(eq(bills.provider, provider.id), sql`${bills.firstIngestQueuedAt} > ${dbTimeAgo(FIRST_INGEST_WAIT_MS)}`))
    .get()
  return { left: Math.max(0, perPass - (waiting?.n ?? 0)) }
}

/**
 * The provider each listed bill came from, for the bills a cutover moved here whose first ingest
 * here hasn't finished. Other bills are left out.
 */
async function previousProviders(db: Db, provider: Provider, billIds: number[]): Promise<Map<number, Provider>> {
  const out = new Map<number, Provider>()
  const ids = [...new Set(billIds)]
  for (let i = 0; i < ids.length; i += BATCH) {
    for (const r of await db.select({ billId: bills.billId, carriedFrom: bills.carriedFrom })
      .from(bills).where(and(inArray(bills.billId, ids.slice(i, i + BATCH)), isNotNull(bills.carriedFrom))).all()) {
      const writer = findProvider(r.carriedFrom)
      if (writer && writer.id !== provider.id) out.set(r.billId, writer)
    }
  }
  return out
}

/**
 * For the listed bills, the instances that track an identical companion of each
 * (a bill the provider names as the same measure, linked to the instance with a
 * match type). An instance groups such companions (#374), and a companion it
 * didn't match is analyzed through the group, so its actions and hearings belong
 * in the group's card and calendar (#637): it gets full deliveries, not stubs.
 * Read from the links as they stood before the pass.
 *
 * A bill's relationship labels are its provider's. A bill a cutover moved here,
 * whose first ingest here hasn't finished (`carried_from`), may still hold the
 * provider it came from's labels, so its labels are read with both
 * vocabularies, and it is a companion if either says identical. Read with the
 * new provider's alone, LegiScan's "Same As" is plain related for GovInfo, so a
 * cutover's first pass found no companions (#1083). Once the ingest finishes
 * only the new provider's vocabulary reads them. The union is safe because no
 * label one provider calls identical is another's related or package in the
 * same state.
 */
async function trackedCompanionTenants(
  db: Db,
  provider: Provider,
  state: string,
  billIds: number[],
): Promise<Map<number, Set<string>>> {
  const out = new Map<number, Set<string>>()
  for (let i = 0; i < billIds.length; i += BATCH) {
    const chunk = billIds.slice(i, i + BATCH)
    const pairs: Array<[number, number]> = []
    const forward = await db.select({ billId: billSasts.billId, other: billSasts.sastBillId, type: billSasts.type })
      .from(billSasts).where(inArray(billSasts.billId, chunk)).all()
    const backward = await db.select({ billId: billSasts.billId, other: billSasts.sastBillId, type: billSasts.type })
      .from(billSasts).where(inArray(billSasts.sastBillId, chunk)).all()
    const previous = await previousProviders(db, provider, [...forward, ...backward].map(r => r.billId))
    const identical = (r: { billId: number; type: string }) =>
      relationshipKind(provider, state, r.type) === 'identical'
      || (previous.has(r.billId) && relationshipKind(previous.get(r.billId)!, state, r.type) === 'identical')
    for (const r of forward) if (identical(r)) pairs.push([r.billId, r.other])
    for (const r of backward) if (identical(r)) pairs.push([r.other, r.billId])
    if (pairs.length === 0) continue
    const others = [...new Set(pairs.map(p => p[1]))]
    const tracked = new Map<number, string[]>()
    for (let j = 0; j < others.length; j += BATCH) {
      for (const l of await db.select({ billId: billTenants.billId, tenantId: billTenants.tenantId })
        .from(billTenants).where(and(inArray(billTenants.billId, others.slice(j, j + BATCH)), isNotNull(billTenants.matchType))).all()) {
        tracked.set(l.billId, [...(tracked.get(l.billId) ?? []), l.tenantId])
      }
    }
    for (const [bill, other] of pairs) {
      for (const t of tracked.get(other) ?? []) out.set(bill, (out.get(bill) ?? new Set()).add(t))
    }
  }
  return out
}

/** The states active instances cover, which are the states central keeps in sync. */
export async function loadTrackedStates(
  db: Db,
  activeTenants: { stateCoverage: string }[],
): Promise<Set<string>> {
  const trackedStates = new Set<string>()
  const hasWildcard = activeTenants.some(t => storedCoverage(t.stateCoverage).includes('*'))

  if (hasWildcard) {
    // Wildcard: trackedStates = exactly the states that have sessions in central DB.
    // Seeding a new state is sufficient — no manual stateCoverage update needed.
    const knownStates = await db.selectDistinct({ state: sessions.state }).from(sessions).all()
    for (const { state } of knownStates) trackedStates.add(state)
  } else {
    for (const t of activeTenants) {
      for (const s of storedCoverage(t.stateCoverage)) trackedStates.add(s)
    }
  }
  return trackedStates
}

/** The name the hourly cron runs the LegiScan sync under (index.ts), which its alert emails carry. */
export const LEGISCAN_SYNC_JOB = 'ls-sync'

/**
 * The hourly LegiScan sync. A session whose pass fails doesn't stop the others:
 * its failed pass is logged, and the run throws (and so alerts, in one email for
 * every session) only for a session whose failed passes have lasted
 * ALERT_INTERVAL_HOURS, and again every that many hours (passAlerts.ts). A session that alerted gets one email
 * when it syncs again. An empty answer, a session with no bills yet, is a pass
 * that finished.
 */
export async function runSync(env: Env, db: Db): Promise<void> {
  const activeTenants = await db.select().from(tenants).where(eq(tenants.active, true)).all()
  if (activeTenants.length === 0) return

  const trackedStates = await loadTrackedStates(db, activeTenants)

  // This sync runs LegiScan, for the states it owns: every state with no
  // ownership row, and any whose row names it. A state another provider owns
  // is synced by that provider (cron/sync-snapshots.ts).
  const provider = getProvider(DEFAULT_PROVIDER_ID)
  const owners = await loadStateOwners(db)
  for (const state of trackedStates) if (ownerOf(owners, state) !== provider.id) trackedStates.delete(state)

  if (trackedStates.size === 0) return

  const etHour = getCurrentEtHour()
  console.log(`[sync-ls] tick at ET hour ${etHour}`)

  // Discover new sessions once per day, at the first default full-pass hour (5 ET).
  // LegiScan sessions appear at most a few times per state per year; hourly refresh
  // would cost ~24 getSessionList calls/state/day for no benefit.
  if (etHour === 5) {
    for (const state of trackedStates) {
      try {
        await refreshSessions(state, provider, env, db)
      } catch (err) {
        console.error(`[sync-ls] failed to refresh sessions for ${state}:`, errorText(err), err)
      }
    }
  }

  // The provider's own sessions, by each row's `provider` column. Other
  // providers' sessions share this table: they are synced by their own
  // provider, and this one has never heard of their ids.
  const sessionRows = await db.select({
    sessionId: sessions.sessionId,
    state: sessions.state,
    provider: sessions.provider,
    sessionName: sessions.sessionName,
    sessionTag: sessions.sessionTag,
    yearStart: sessions.yearStart,
    yearEnd: sessions.yearEnd,
    sineDie: sessions.sineDie,
    syncEnabled: sessions.syncEnabled,
    fullSyncHoursEt: sessions.fullSyncHoursEt,
    rawSyncHoursEt: sessions.rawSyncHoursEt,
    lastSyncedAt: sessions.lastSyncedAt,
  })
    .from(sessions)
    .where(and(inArray(sessions.state, [...trackedStates]), eq(sessions.provider, provider.id)))
    .all()

  const tenantsByState = new Map<string, typeof activeTenants>()
  for (const state of trackedStates) {
    const covering = activeTenants.filter(t => {
      const coverage = storedCoverage(t.stateCoverage)
      return coverage.includes('*') || coverage.includes(state)
    })
    tenantsByState.set(state, covering)
  }

  // Decide mode for each session up-front, then process in parallel so I/O waits
  // (D1 reads, queue sends, LegiScan calls) interleave across sessions instead
  // of stacking serially. Promise.allSettled ensures one session's failure
  // doesn't reject the whole batch.
  const sessionsToProcess = sessionRows
    .map(session => ({ session, mode: decideMode(session, etHour, provider) }))
    // A provider with no cheap hash list has no raw pass: its sessions sync in
    // full-pass hours only.
    .filter(({ mode }) => mode === 'full' || (mode === 'raw' && !!provider.listChangeHashes))

  const failures: SessionFailure[] = []
  const recoveries: Recovery[] = []
  const tasks = sessionsToProcess.map(async ({ session, mode }) => {
    const coveringTenants = tenantsByState.get(session.state)?.filter(t => coversSession(t.coverageStartYear, session)) ?? []
    if (coveringTenants.length === 0) {
      console.log(`[sync-ls] skip ${session.state}/${session.sessionId}: no covering tenants`)
      return
    }

    console.log(`[sync-ls] ${mode} pass: ${session.state}/${session.sessionId}`)
    try {
      if (mode === 'full') {
        await runFullPass(session, coveringTenants, provider, env, db)
      } else {
        await runRawPass(session, coveringTenants, provider, env, db)
      }
      const recovered = await finishPass(db, session)
      if (recovered) recoveries.push(recovered)
    } catch (err) {
      console.error(`[sync-ls] failed for session ${session.sessionId}:`, errorText(err), err)
      const logged = await logSyncPass(db, {
        syncedAt: nowDb(),
        state: session.state,
        sessionId: session.sessionId,
        sessionName: session.sessionName,
        billsChecked: 0,
        billsChanged: 0,
        billsQueued: 0,
        status: 'failed',
        error: errorMessage(err),
      }, { tolerate: true, label: `${session.state} ${session.sessionName} (failed)` })
      failures.push({ session, error: err instanceof Error ? err : new Error(String(err)), logged })
    }
  })

  await Promise.allSettled(tasks)
  await sendRecoveries(env, db, { job: LEGISCAN_SYNC_JOB, providerId: provider.id, name: provider.displayName }, recoveries)
  throwAll('sync-ls', await streakAlerts(db, 'sync-ls', failures))
}

async function refreshSessions(state: string, provider: Provider, env: Env, db: Db): Promise<void> {
  const providerSessions = await provider.listSessions(state, providerContext(provider, env, db))
  for (const s of providerSessions) {
    await db.insert(sessions).values({
      sessionId:    s.session_id,
      state,
      stateId:      s.state_id ?? 0,
      yearStart:    s.year_start,
      yearEnd:      s.year_end,
      prefile:      s.prefile ?? 0,
      sineDie:      s.sine_die ?? 0,
      prior:        s.prior ?? 0,
      special:      s.special ?? 0,
      sequence:     s.sequence ?? 0,
      sessionTag:   s.session_tag ?? '',
      sessionTitle: s.session_name,
      sessionName:  s.session_name,
      provider:     provider.id,
    }).onConflictDoUpdate({
      target: sessions.sessionId,
      set: {
        sessionTitle: s.session_name,
        sessionName:  s.session_name,
        sineDie:      s.sine_die ?? 0,
        prior:        s.prior ?? 0,
        sequence:     s.sequence ?? 0,
      },
    })
  }
  await assignSessionSlugs(db)
}

async function runFullPass(
  session: SessionRef & { sessionName: string; provider: string },
  coveringTenants: { tenantId: string; stateCoverage: string; queueId: string | null }[],
  provider: Provider,
  env: Env,
  db: Db,
): Promise<void> {
  // runSync runs the default provider, which lists measures rather than snapshots.
  const list = await provider.listMeasures!(session, providerContext(provider, env, db))
  await applyMasterList(session, list, coveringTenants, env, db)
}

/**
 * Write one pass's row to session_sync_log. With `tolerate`, a write that fails
 * is noted and the pass carries on (a snapshot pass's log is a record of it, never
 * part of it); without, the error throws, as a LegiScan pass's always has.
 */
export async function logSyncPass(
  db: Db, values: typeof sessionSyncLog.$inferInsert, opts: { tolerate: boolean; label: string },
): Promise<boolean> {
  try {
    await db.insert(sessionSyncLog).values(values)
    return true
  } catch (err) {
    if (!opts.tolerate) throw err
    console.error(`[sync] couldn't log the pass of ${opts.label}:`, errorText(err), err)
    return false
  }
}

/**
 * Reconcile one session's master list against central: upsert bill rows,
 * update each covering tenant's keyword links, queue matched-and-changed bills
 * to the ingestor, and send monitor stubs for the rest. Provider-neutral: any
 * provider that can list a session's measures as `SyncEntry` rows, with a
 * `change_hash` that moves when the measure does, can drive the full pass.
 * Returns the bill ids it queued for the ingestor.
 */
export async function applyMasterList(
  /** `provider`, the session row's provider, is written to new bill rows. */
  session: { sessionId: number; state: string; sessionName: string; provider: string },
  list: SyncEntry[],
  coveringTenants: { tenantId: string; stateCoverage: string; queueId: string | null }[],
  env: Env,
  db: Db,
  ingestorQueue: Queue = env.INGESTOR_QUEUE,
  opts: {
    /**
     * Leave the bills row of a changed bill that is being queued for the
     * ingestor to update, instead of writing the masterlist's status and title
     * first. The ingestor diffs against the stored row, so a status written
     * here is a status_change it can no longer see. The snapshot sync sets this,
     * because every one of its passes is a full pass.
     */
    deferQueuedUpdates?: boolean
    /**
     * Declare every new keyword match this pass makes bulk, whatever the list
     * holds. An operator import sets this: the bills it brings in are picks,
     * not bills the regular sync found (BillMessage.matchProvenance).
     */
    bulk?: boolean
    /**
     * Carry on when the pass's log row can't be written, noting it instead:
     * the pass has queued and sent everything by then, and a failed log
     * write must not fail it. The snapshot sync sets this.
     */
    tolerateLogFailure?: boolean
    /**
     * For a provider that declares Provider.ingestAll: queue every changed
     * bill for a full ingest, tracked or not, in place of a monitor stub, and
     * up to `left` bills that have never had one from this provider, taking
     * them off `left`. An untracked bill a cutover moved here is one of those
     * (#836). The snapshot sync passes its provider's firstIngestBudget,
     * shared by the provider's sessions.
     *
     * Without it (LegiScan, whose getBill per untracked bill would spend its
     * monthly budget), only a moved bill an instance tracks, or one whose
     * identical companion it tracks, is queued for its first ingest. Every
     * other moved bill gets a stub with the new provider's status and keeps
     * carried_from, so it isn't queued again until an instance tracks it, and
     * its first ingest then is the quiet one.
     */
    ingestAll?: { left: number }
  } = {},
): Promise<number[]> {
  const logPass = (values: typeof sessionSyncLog.$inferInsert) =>
    logSyncPass(db, values, { tolerate: !!opts.tolerateLogFailure, label: session.sessionName })

  if (list.length === 0) {
    await logPass({
      syncedAt: nowDb(),
      state: session.state,
      sessionId: session.sessionId,
      sessionName: session.sessionName,
      billsChecked: 0,
      billsChanged: 0,
      billsQueued: 0,
    })
    return []
  }

  // Per-tenant keyword sets
  const tenantIds = coveringTenants.map(t => t.tenantId)
  const kwRows = tenantIds.length > 0
    ? await db.select({ tenantId: keywordRegistry.tenantId, keyword: keywordRegistry.keyword })
        .from(keywordRegistry).where(inArray(keywordRegistry.tenantId, tenantIds)).all()
    : []
  const keywordsByTenant = new Map<string, string[]>()
  for (const r of kwRows) {
    const arr = keywordsByTenant.get(r.tenantId) ?? []
    arr.push(r.keyword.toLowerCase())
    keywordsByTenant.set(r.tenantId, arr)
  }

  // Load existing bills + bill_tenants links in chunks
  const billIds = list.map(b => b.bill_id)
  const existing = new Map<number, {
    changeHash: string; carriedFrom: string | null; ingested: boolean; firstIngestTries: number; firstIngestQueuedAt: string | null
  }>()
  const existingLinks = new Map<string, string | null>()
  /**
   * Covering instances that already follow the session's state: they held a
   * link to a bill of this list, or to any other bill of the state (an earlier
   * session's), before this pass. A new keyword match can be routine only for
   * them. A state an instance never followed is seeded by its first pass.
   */
  const seeded = new Set<string>()
  /** Live fetch-bills requests (lib/fetchRequests.ts), as `${billId}:${tenantId}`. */
  const requested = new Set<string>()
  const requestCutoff = fetchRequestCutoff()
  for (let i = 0; i < billIds.length; i += BATCH) {
    const chunk = billIds.slice(i, i + BATCH)
    const rows = await db.select({
      billId: bills.billId, changeHash: bills.changeHash, carriedFrom: bills.carriedFrom,
      textsFetchedAt: bills.textsFetchedAt, detailHash: bills.detailHash, firstIngestTries: bills.firstIngestTries,
      firstIngestQueuedAt: bills.firstIngestQueuedAt,
    }).from(bills).where(inArray(bills.billId, chunk)).all()
    for (const r of rows) {
      existing.set(r.billId, {
        changeHash: r.changeHash, carriedFrom: r.carriedFrom,
        // Every ingest stamps both (queue/processor.ts); a bill only a sync pass wrote has neither.
        ingested: r.textsFetchedAt !== null || r.detailHash !== null,
        firstIngestTries: r.firstIngestTries ?? 0,
        firstIngestQueuedAt: r.firstIngestQueuedAt,
      })
    }

    const links = await db.select({
      billId: billTenants.billId,
      tenantId: billTenants.tenantId,
      matchType: billTenants.matchType,
      fetchRequestedAt: billTenants.fetchRequestedAt,
    }).from(billTenants).where(inArray(billTenants.billId, chunk)).all()
    for (const r of links) {
      existingLinks.set(`${r.billId}:${r.tenantId}`, r.matchType ?? null)
      seeded.add(r.tenantId)
      if (r.fetchRequestedAt && r.fetchRequestedAt > requestCutoff) requested.add(`${r.billId}:${r.tenantId}`)
    }
  }
  // An instance with no link in this list may still follow the state through
  // a link to any bill of the state made before this pass, which makes a new
  // session's first (prefiling) pass routine for it. One indexed EXISTS per
  // such instance, read before this pass writes any link. The in-list check
  // above is a shortcut the EXISTS subsumes: it would find those links too.
  for (const tenantId of tenantIds) {
    if (seeded.has(tenantId)) continue
    const held = await db.select({ billId: billTenants.billId }).from(billTenants)
      .innerJoin(bills, eq(bills.billId, billTenants.billId))
      .where(and(eq(billTenants.tenantId, tenantId), eq(bills.state, session.state)))
      .limit(1).get()
    if (held) seeded.add(tenantId)
  }

  // Only a changed bill an instance doesn't hold by hand can need a full ingest for its companion's sake: it
  // doesn't match there now, or this pass's keywords drop its match (a title that changed). The reverse lookup has
  // no index on the companion's side, so it is kept to those bills: most passes list none.
  const companionCandidates = list
    .filter(e => existing.get(e.bill_id)?.changeHash !== e.change_hash
      && coveringTenants.some(t => existingLinks.get(`${e.bill_id}:${t.tenantId}`) !== 'manual'))
    .map(e => e.bill_id)
  const companionTracked = await trackedCompanionTenants(db, getProvider(session.provider), session.state, companionCandidates)

  const now = nowDb()
  const firstIngestCutoff = dbTimeAgo(FIRST_INGEST_WAIT_MS)
  const billStmts: any[] = []
  const billTenantStmts: any[] = []
  const toQueue = new Set<number>()
  /** Changed bills an instance asked for and doesn't track, fetched within the untracked-bill budget (lib/fetchRequests.ts). */
  const toRefresh = new Set<number>()
  /** The new keyword matches each queued bill brings, by tenant (BillMessage.matchProvenance). */
  const provenanceByBill = new Map<number, Record<string, MatchProvenance>>()
  /** Bills a cutover moved here that are still waiting for their first ingest. */
  const carried = new Set<number>()
  /** Bills queued only for `ingestAll`, which go after the ones instances track. */
  const ingestAllOnly = new Set<number>()
  /** Of those, the never-ingested ones, whose first full ingest is quiet (BillMessage.firstFullIngest). */
  const firstFull = new Set<number>()
  /**
   * Never-ingested bills `ingestAll` may queue, chosen after the loop, each
   * with the instances due its stub if it isn't queued: `stubFor` as usual,
   * and `untracked` (every instance it has no match in) once it is given up on.
   */
  const firstCandidates: { billId: number; tries: number; stubFor: string[]; untracked: string[] }[] = []
  const stubMessagesByTenant = new Map<string, NotificationMessage[]>()
  const pushStub = (tenantId: string, billId: number) => {
    const msgs = stubMessagesByTenant.get(tenantId) ?? []
    msgs.push({ tenantId, billId: toHandle(billId), stubOnly: true })
    stubMessagesByTenant.set(tenantId, msgs)
  }
  const queueIdByTenant = new Map(coveringTenants.map(t => [t.tenantId, t.queueId]))
  /** Bills listed with the change hash central holds, by that hash, for calendar rechecks. */
  const unchanged = new Map<number, string>()
  /** Queued changed bills whose change_hash write this pass deferred, with the hash listed. */
  const deferredHash = new Map<number, string>()
  /**
   * Bills this pass linked to an instance for the first time. A queued one's
   * stub is held back for its ingest to send, and an earlier copy's ingest may
   * have read the links before this pass wrote the new one, so its message is
   * never skipped (BillMessage.forChangeHash).
   */
  const newlyLinked = new Set<number>()
  let changedCount = 0

  for (const entry of list) {
    const stored = existing.get(entry.bill_id)
    const isNew = !stored
    const billChanged = !stored || stored.changeHash !== entry.change_hash
    if (isNew || billChanged) changedCount++
    else unchanged.set(entry.bill_id, entry.change_hash)

    if (isNew) {
      billStmts.push(
        db.insert(bills).values({
          billId: entry.bill_id,
          changeHash: entry.change_hash,
          sessionId: session.sessionId,
          state: session.state,
          provider: session.provider,
          stateId: 0,
          billNumber: entry.number,
          title: entry.title ?? entry.number,
          description: entry.description ?? null,
          status: entry.status ?? 1,
          statusDate: entry.status_date ?? null,
          lastAction: entry.last_action ?? null,
          lastActionDate: entry.last_action_date ?? null,
          url: entry.url ?? null,
          stateLink: entry.state_link ?? null,
          ...(entry.bill_type ? { billType: entry.bill_type } : {}),
          createdAt: now,
          updatedAt: now,
        }).onConflictDoNothing()
      )
    }
    const changedUpdate = !isNew && billChanged
      ? db.update(bills).set({
          changeHash: entry.change_hash,
          title: entry.title ?? entry.number,
          description: entry.description ?? null,
          status: entry.status ?? 1,
          statusDate: entry.status_date ?? null,
          lastAction: entry.last_action ?? null,
          lastActionDate: entry.last_action_date ?? null,
          url: entry.url ?? null,
          ...(entry.state_link !== undefined ? { stateLink: entry.state_link } : {}),
          ...(entry.bill_type ? { billType: entry.bill_type } : {}),
          updatedAt: now,
        }).where(eq(bills.billId, entry.bill_id))
      : null

    // If the masterlist has no title for this bill, queue it for a getBill() call so we
    // can populate real metadata (title, description, sponsor, history, etc.) on first ingest.
    // Only fires when billChanged, so after the ingestor runs and updates the stored changeHash
    // this won't re-trigger on subsequent passes.
    if (billChanged && !entry.title) {
      toQueue.add(entry.bill_id)
    }

    const haystack = billMatchText({ title: entry.title, description: entry.description, billNumber: entry.number })
    /** Instances due a monitor stub for this bill, sent unless the bill is queued for a full ingest that sends it (`ingestAll`), or for a moved bill's first one (`carried_from`). */
    const stubFor: string[] = []
    const untracked: string[] = []
    for (const t of coveringTenants) {
      const kws = keywordsByTenant.get(t.tenantId) ?? []
      const matched = kws.length > 0 ? matchesUnion(haystack, kws).matched : false
      const linkKey = `${entry.bill_id}:${t.tenantId}`
      const linkExists = existingLinks.has(linkKey)
      const prevMatchType = linkExists ? existingLinks.get(linkKey) : undefined
      const newMatchType: 'keyword' | 'manual' | null =
        prevMatchType === 'manual' ? 'manual' : (matched ? 'keyword' : null)

      if (!linkExists) {
        newlyLinked.add(entry.bill_id)
        billTenantStmts.push(insertLinkWhileOwner(db,
          { billId: entry.bill_id, tenantId: t.tenantId, matchType: newMatchType }, session.state, session.provider))
      } else if ((prevMatchType ?? null) !== newMatchType) {
        billTenantStmts.push(
          db.update(billTenants).set({ matchType: newMatchType })
            .where(and(eq(billTenants.billId, entry.bill_id), eq(billTenants.tenantId, t.tenantId)))
        )
      }

      const justMatched = newMatchType !== null && (prevMatchType ?? null) !== newMatchType
      const alreadyMatchedAndChanged = newMatchType !== null && billChanged
      // A tracked bill a cutover (or an undo) moved here gets its first ingest
      // from this provider whatever its change hash says, which replaces the
      // documents the move kept (lib/cutover.ts). That covers a bill whose
      // keyword match the new title loses, and a bill an undo moved back
      // before the other provider ingested it, whose change hash is still this
      // provider's. It's queued each pass until that ingest clears carried_from.
      const carriedAndTracked = ((prevMatchType ?? null) !== null || newMatchType !== null) && !!stored?.carriedFrom
      // A bill the instance didn't match, whose identical companion it tracks, is in a companion group
      // there: its changes go as a full ingest (with the changes and calendar), which instances apply to
      // group members as they do to tracked bills (#637). A stub carries neither.
      const trackedCompanion = newMatchType === null && billChanged && !!companionTracked.get(entry.bill_id)?.has(t.tenantId)
      if (justMatched || alreadyMatchedAndChanged || carriedAndTracked || trackedCompanion) {
        toQueue.add(entry.bill_id)
      }
      // A bill the instance asked for through fetch-bills without tracking it gets its new texts too
      // (lib/fetchRequests.ts). A LegiScan fetch spends the untracked-bill budget, after this loop;
      // another provider's is unmetered, so it is queued as a companion's is.
      if (newMatchType === null && billChanged && requested.has(linkKey)) {
        if (session.provider === DEFAULT_PROVIDER_ID) toRefresh.add(entry.bill_id)
        else toQueue.add(entry.bill_id)
      }

      // A new keyword match is routine only when this pass links a bill
      // central is seeing for the first time (or has only from a raw pass,
      // which stores new bills with an empty change hash) to an instance
      // that already follows the state (`seeded`: a link to any bill of the
      // state made before this pass), so a new session's prefiled bills
      // count. A bill central already had is one a seed or an earlier pass
      // passed over, and an instance that never followed the state is being
      // seeded by this pass, so both are bulk. As is an existing link that
      // starts to match, a cutover's first pass and an operator import (both
      // below the loop). Missing is bulk too, so a case this misses stays
      // quiet rather than flooding instances (#363).
      if (justMatched && newMatchType === 'keyword') {
        const newToCentral = !stored || stored.changeHash === ''
        const routine = !linkExists && newToCentral && seeded.has(t.tenantId)
        const byTenant = provenanceByBill.get(entry.bill_id) ?? {}
        byTenant[t.tenantId] = routine ? 'routine' : 'bulk'
        provenanceByBill.set(entry.bill_id, byTenant)
      }

      // Monitor-all: deliver a stubOnly metadata update for a null-linked bill when the
      // link is newly CREATED (a new non-match bill, or a tenant seeing this bill for the
      // first time) OR when an existing null-linked bill changed. Bypasses the ingestor
      // (no LegiScan call) — the tenant fetches metadata from central /bills/:id.
      const shouldStub = newMatchType === null && (!linkExists || billChanged)
      if (shouldStub) stubFor.push(t.tenantId)
      if (newMatchType === null) untracked.push(t.tenantId)
    }
    const tracked = untracked.length < coveringTenants.length

    // With `ingestAll`, a changed bill that has had a full ingest from this
    // provider is queued for another. One that never has is a candidate for a
    // first full ingest, changed or not, until that ingest has run
    // FIRST_INGEST_TRIES times without landing (the ingestor counts them);
    // after the loop, up to the budget's `left` are chosen. One whose first
    // full ingest is still waiting in the queue is left alone: it isn't queued
    // again, and its ingest will send it. The ingest notifies every linked
    // instance with its own match type (queue/processor.ts), so a queued
    // bill's stubs are left out. A bill a cutover moved here has had no full
    // ingest from this provider until its first one clears carried_from, even
    // when it holds the previous provider's, so it takes its turn from the
    // same budget rather than all at once (#836).
    const ingestAllFree = !!opts.ingestAll && !toQueue.has(entry.bill_id)
    const needsFirst = !stored?.ingested || !!stored?.carriedFrom
    if (ingestAllFree && !needsFirst && billChanged) {
      toQueue.add(entry.bill_id)
      ingestAllOnly.add(entry.bill_id)
    }
    const tries = stored?.firstIngestTries ?? 0
    const waiting = !!stored?.firstIngestQueuedAt && stored.firstIngestQueuedAt > firstIngestCutoff
    // A bill any instance tracks gets its first ingest from the match path,
    // which reports its changes, never a quiet one from here.
    const firstCandidate = ingestAllFree && needsFirst && !tracked && tries <= FIRST_INGEST_TRIES
    if (firstCandidate && waiting) {
      // Its queued ingest sends it.
    } else if (firstCandidate) {
      firstCandidates.push({ billId: entry.bill_id, tries, stubFor, untracked })
    } else if (!(toQueue.has(entry.bill_id) && (opts.ingestAll || stored?.carriedFrom))) {
      // A moved bill that is queued for its first ingest here (a tracked bill's companion) is sent
      // none: its row's status is still the previous provider's or the cutover's, so a stub's
      // movement would be the cutover's, not the bill's (#1083). Its ingest sends it quietly.
      for (const tenantId of stubFor) pushStub(tenantId, entry.bill_id)
    }

    if (stored?.carriedFrom) carried.add(entry.bill_id)

    if (changedUpdate && opts.deferQueuedUpdates && toQueue.has(entry.bill_id)) {
      // Still record the latest action: the ingestor's getBill-shaped record has
      // none, and detectChanges does not diff it. change_hash stays behind so a
      // failed ingest is re-queued on the next pass. Its message carries the
      // listed hash, so a copy that waits behind one whose ingest already
      // wrote it is skipped (BillMessage.forChangeHash).
      deferredHash.set(entry.bill_id, entry.change_hash)
      billStmts.push(db.update(bills).set({
        lastAction: entry.last_action ?? null,
        lastActionDate: entry.last_action_date ?? null,
      }).where(eq(bills.billId, entry.bill_id)))
    } else if (changedUpdate) {
      billStmts.push(changedUpdate)
    }
  }

  // A pass that queues a bill a cutover moved here for its first ingest from
  // this provider through a match (lib/cutover.ts) is a cutover's pass: the
  // new provider's first, or the one where a moved bill starts to match. The
  // bills it lists that the old provider lacked are existing legislation new
  // only to central, so none of its matches is routine. An untracked moved
  // bill a pass doesn't queue (LegiScan's, after an undo) keeps carried_from
  // for good, and one `ingestAll`'s budget queues below may wait days for its
  // turn, so neither counts: a bill filed meanwhile is still a routine match.
  // An operator import (`bulk`) is bulk throughout.
  const cutoverPass = [...carried].some(billId => toQueue.has(billId))

  // `ingestAll`'s first full ingests: untried bills first, then in list order,
  // up to the budget left. Each is stamped as queued, and the ingestor counts
  // a try when it runs the message, so a bill whose ingest keeps failing goes
  // behind untried ones and, after FIRST_INGEST_TRIES, is given up on: it gets
  // a stub then, showing its current status, and its tries go one past the
  // limit, so it stubs as usual after. These bills' rows took the list's
  // status and change hash above (nothing deferred them), since a first full
  // ingest reports no changes to diff. For a moved bill, that also makes its
  // stubs show the new provider's status, and lets the previous provider's
  // full pass after an undo see the bill changed.
  if (opts.ingestAll) {
    const picks = new Set(firstCandidates.filter(c => c.tries < FIRST_INGEST_TRIES)
      .sort((a, b) => a.tries - b.tries)
      .slice(0, opts.ingestAll.left)
      .map(c => c.billId))
    opts.ingestAll.left -= picks.size
    for (const c of firstCandidates) {
      if (picks.has(c.billId)) {
        toQueue.add(c.billId)
        ingestAllOnly.add(c.billId)
        firstFull.add(c.billId)
        unchanged.delete(c.billId)
      } else if (c.tries === FIRST_INGEST_TRIES) {
        for (const tenantId of c.untracked) pushStub(tenantId, c.billId)
        billStmts.push(db.update(bills).set({ firstIngestTries: FIRST_INGEST_TRIES + 1 }).where(eq(bills.billId, c.billId)))
      } else {
        for (const tenantId of c.stubFor) pushStub(tenantId, c.billId)
      }
    }
  }

  if (opts.bulk || cutoverPass) {
    for (const byTenant of provenanceByBill.values()) {
      for (const tenantId of Object.keys(byTenant)) byTenant[tenantId] = 'bulk'
    }
  }

  for (let i = 0; i < billStmts.length; i += FLUSH_BATCH) {
    const chunk = billStmts.slice(i, i + FLUSH_BATCH) as [any, ...any[]]
    if (chunk.length > 0) await db.batch(chunk)
  }
  for (let i = 0; i < billTenantStmts.length; i += FLUSH_BATCH) {
    const chunk = billTenantStmts.slice(i, i + FLUSH_BATCH) as [any, ...any[]]
    if (chunk.length > 0) await db.batch(chunk)
  }

  // A claim that landed during this pass kept the new links above from being
  // written (insertLinkWhileOwner). Queue and notify nothing for a state this
  // provider no longer owns, or instances would get its bills without links.
  if (await ownerOfState(db, session.state) !== session.provider) {
    console.warn(`[sync] ${session.state} changed provider during the ${session.provider} pass of ` +
      `${session.sessionName}; nothing queued or sent`)
    return []
  }

  // `ingestAll`'s ingests go last, so the bills instances track don't wait
  // behind them. A moved bill's message, and an `ingestAll` one, names this
  // provider, so one left over after an undo is skipped without a provider
  // call (queue/processor.ts), and the provider the bill has then queues its
  // own. A first full ingest's is also skipped once the bill has had it, so a
  // copy queued while an earlier one waits costs nothing.
  // Stamped as waiting only now the provider still owns the state, just
  // before the send, so the one failure left is a stamp with no message,
  // which a day's wait heals.
  const stamps = [...firstFull].map(billId => db.update(bills).set({ firstIngestQueuedAt: now }).where(eq(bills.billId, billId)))
  for (let i = 0; i < stamps.length; i += FLUSH_BATCH) {
    await db.batch(stamps.slice(i, i + FLUSH_BATCH) as [any, ...any[]])
  }
  const queueIds = [...toQueue].sort((a, b) => Number(ingestAllOnly.has(a)) - Number(ingestAllOnly.has(b)))
  for (let i = 0; i < queueIds.length; i += 100) {
    await ingestorQueue.sendBatch(
      queueIds.slice(i, i + 100)
        .map<BillMessage>(billId => (firstFull.has(billId) ? { billId, queuedBy: session.provider, firstFullIngest: true }
          : carried.has(billId) || ingestAllOnly.has(billId) ? { billId, queuedBy: session.provider } : { billId }))
        .map(body => {
          const matchProvenance = provenanceByBill.get(body.billId)
          if (matchProvenance) return { body: { ...body, matchProvenance } }
          // A new keyword match must reach its instances even when the bill
          // is current, and a moved bill's first ingest must run whatever its
          // hash, so only a plain re-queue is marked as skippable, and not one
          // whose new link's stub this pass left to the ingest.
          const forChangeHash = carried.has(body.billId) || firstFull.has(body.billId) || newlyLinked.has(body.billId)
            ? undefined : deferredHash.get(body.billId)
          return { body: forChangeHash === undefined ? body : { ...body, forChangeHash } }
        })
    )
  }
  // After the bill rows took the list's change hash, so each reads as behind its detail.
  const refreshed = await refreshRequestedBills(db, ingestorQueue, [...toRefresh].filter(billId => !toQueue.has(billId)))
  queueIds.push(...refreshed)
  // An unchanged bill is a second pull of its calendar (lib/billCalendar.ts).
  await queueCalendarRechecks(db, ingestorQueue, unchanged)

  // Flush stub messages to each tenant's queue. Binding-first, HTTP fallback by queueId —
  // so tenants WITHOUT a static TENANT_QUEUE_<ID> binding (dynamically onboarded) still
  // receive monitor stubs. deliverBatchToTenant chunks at 100 internally.
  for (const [tenantId, msgs] of stubMessagesByTenant) {
    const queueId = queueIdByTenant.get(tenantId) ?? null
    const outcome = await deliverBatchToTenant(env, tenantId, queueId, msgs)
    if (outcome === 'dropped') {
      console.warn(`[sync-ls] no delivery path for tenant ${tenantId} — dropped ${msgs.length} stub messages`)
    }
  }

  await logPass({
    syncedAt: nowDb(),
    state: session.state,
    sessionId: session.sessionId,
    sessionName: session.sessionName,
    billsChecked: list.length,
    billsChanged: changedCount,
    billsQueued: queueIds.length,
  })

  console.log(
    `[sync-ls] FULL ${session.state}/${session.sessionId}: ${list.length} bills, ${queueIds.length} queued`
  )
  return queueIds
}

async function runRawPass(
  session: SessionRef & { sessionName: string; provider: string },
  coveringTenants: { tenantId: string; stateCoverage: string }[],
  provider: Provider,
  env: Env,
  db: Db,
): Promise<void> {
  void coveringTenants
  // runSync schedules a raw pass only for a provider that has listChangeHashes.
  const rawList = await provider.listChangeHashes!(session, providerContext(provider, env, db))
  if (rawList.length === 0) {
    await db.insert(sessionSyncLog).values({
      syncedAt: nowDb(),
      state: session.state,
      sessionId: session.sessionId,
      sessionName: session.sessionName,
      billsChecked: 0,
      billsChanged: 0,
      billsQueued: 0,
    })
    return
  }

  const billIds = rawList.map(e => e.bill_id)
  const existingHashes = new Map<number, string>()
  const matchedBillIds = new Set<number>()
  for (let i = 0; i < billIds.length; i += BATCH) {
    const chunk = billIds.slice(i, i + BATCH)
    const rows = await db.select({ billId: bills.billId, changeHash: bills.changeHash })
      .from(bills).where(inArray(bills.billId, chunk)).all()
    for (const r of rows) existingHashes.set(r.billId, r.changeHash)

    const matched = await db.selectDistinct({ billId: billTenants.billId })
      .from(billTenants)
      .where(and(inArray(billTenants.billId, chunk), isNotNull(billTenants.matchType)))
      .all()
    for (const m of matched) matchedBillIds.add(m.billId)
  }

  const now = nowDb()
  const billStmts: any[] = []
  const toQueue = new Set<number>()
  const unchanged = new Map<number, string>()
  let changedCount = 0

  for (const entry of rawList) {
    const storedHash = existingHashes.get(entry.bill_id)
    const isNew = storedHash === undefined
    const changed = storedHash !== entry.change_hash
    if (isNew || changed) changedCount++
    else unchanged.set(entry.bill_id, entry.change_hash)

    if (isNew) {
      billStmts.push(
        db.insert(bills).values({
          billId: entry.bill_id,
          changeHash: '',  // sentinel: forces full update when ingestor/full-pass next sees this bill
          sessionId: session.sessionId,
          state: session.state,
          provider: session.provider,
          stateId: 0,
          billNumber: entry.number,
          title: entry.number,
          createdAt: now,
          updatedAt: now,
        }).onConflictDoNothing()
      )
    } else if (changed && matchedBillIds.has(entry.bill_id)) {
      // Only matched bills advance their change_hash on the raw pass. They get queued to the
      // ingestor, which re-pulls full data (incl. last_action) via getBill and re-writes the
      // hash itself, so the advance here is harmless.
      //
      // Unmatched (match_type=null) stubs are deliberately left with their stale hash. The raw
      // masterlist carries no last_action/status and the raw pass never notifies stub tenants,
      // so if we advanced the hash here the change would be hidden from the next full pass —
      // the only pass that refreshes stub last_action and sends stubOnly. Bumping the hash on
      // an unmatched bill therefore silently swallows the change. Leaving it stale lets the
      // full pass detect and propagate it (≤8h latency, as documented).
      billStmts.push(
        db.update(bills).set({ changeHash: entry.change_hash, updatedAt: now })
          .where(eq(bills.billId, entry.bill_id))
      )
      toQueue.add(entry.bill_id)
    }
  }

  for (let i = 0; i < billStmts.length; i += FLUSH_BATCH) {
    const chunk = billStmts.slice(i, i + FLUSH_BATCH) as [any, ...any[]]
    if (chunk.length > 0) await db.batch(chunk)
  }

  const queueIds = Array.from(toQueue)
  for (let i = 0; i < queueIds.length; i += 100) {
    await env.INGESTOR_QUEUE.sendBatch(
      queueIds.slice(i, i + 100).map<IngestorMessage>(billId => ({ billId }))
        .map(body => ({ body }))
    )
  }
  await queueCalendarRechecks(db, env.INGESTOR_QUEUE, unchanged)

  await db.insert(sessionSyncLog).values({
    syncedAt: nowDb(),
    state: session.state,
    sessionId: session.sessionId,
    sessionName: session.sessionName,
    billsChecked: rawList.length,
    billsChanged: changedCount,
    billsQueued: queueIds.length,
  })

  console.log(
    `[sync-ls] RAW ${session.state}/${session.sessionId}: ${rawList.length} bills checked, ${queueIds.length} matched+changed queued`
  )
}
