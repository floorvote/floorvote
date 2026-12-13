// Weekly per-member votes from a provider's vote datasets.
//
// For LegiScan, getBill carries only each roll call's totals. Each
// legislator's vote is in getRollCall, one quota call per roll call, which the
// 10,000-call monthly budget can't afford. The weekly bulk dataset for a
// session holds every getRollCall record as vote/*.json, so a whole session's
// votes cost one download. Any provider with `listVoteDatasets` and
// `fetchVoteDataset` gets the same load. See
// docs/internal/legiscan-member-votes.md.
//
// The same datasets refresh bill subjects (#1201): LegiScan adds subjects to a
// bill without moving its change_hash, so the sync never fetches it again,
// but the dataset holds every bill's full record as bill/*.json.
//
// Two halves:
//   checkVoteDatasets (hourly cron, acts once a day) compares each covered
//     session's dataset hash with the ones last loaded for votes and for
//     subjects: one listVoteDatasets call per state with a session due. A
//     changed session is queued, once for both.
//   loadVoteDataset (ingestor queue) downloads that session's ZIP, inflates only
//     the entries it reads as the bytes arrive, writes the votes of roll calls
//     central has whose stored votes are missing or incomplete, and rewrites
//     the subjects of bills whose stored subjects differ.

import { and, eq, exists, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { Unzip, UnzipInflate, type UnzipDecoder } from 'fflate'
import { bills, rollCalls, sessions, tenants } from '../db/schema'
import { DEFAULT_PROVIDER_ID, getProvider, type MeasurePerson } from '../providers'
import { insertMissingPeople, personRow } from '../lib/people'
import { providerContext } from '../lib/providerContext'
import { ingestQueueFor } from '../lib/providerRouting'
import { loadStateOwners, ownerOf } from '../lib/stateProviders'
import { storedVoteCounts, writeMemberVotes, type RollCallMemberVotes } from '../lib/rollCallVotes'
import { loadTrackedStates } from './sync'
import { replaceBillSubjects, subjectsDiffer, type Subject } from '../lib/billSubjects'
import type { BillMessage, VoteDatasetMessage, Db, Env } from '../types'
import { errorText } from '../../../shared/errorText'

/**
 * ET hour of the daily check. No sync pass runs at 3 ET by default, so the
 * check, and the loads it queues, don't compete with bill ingests for the
 * queue consumer or a consumer invocation's query budget.
 */
export const VOTE_DATASET_CHECK_HOUR_ET = 3

/**
 * A session is due when its hash was last compared more than six days ago.
 * Checked daily at the same hour, that is once a week, and a check that failed
 * is simply retried the next day.
 */
const CHECK_INTERVAL = '-6 days'

/** Roll calls to write, held before one write. */
const FLUSH_ROLL_CALLS = 300

/** Bills whose subjects changed, held before one write (a few statements, lib/billSubjects). */
const FLUSH_BILLS = 500

/** Deliveries per sendBatch: a queue takes at most 100 messages in one. */
const SEND_BATCH = 100

/**
 * D1 statements one load may spend before it hands the rest to a fresh queue
 * message. A consumer invocation gets about 1,000 and runs at most one dataset
 * load (queue/processor defers the others), and its batch can also carry
 * bill messages. A continuation re-downloads the archive, one more call, but
 * since only roll calls central already has are written, a load rarely needs
 * one.
 */
const STATEMENT_BUDGET = 400

/** Delay before a deferred dataset load runs, and before a failed one retries. */
export const VOTE_DATASET_DEFER_SECONDS = 300
export const VOTE_DATASET_RETRY_SECONDS = 900

type EntryKind = 'bill' | 'vote' | 'person'
function entryKind(name: string): EntryKind | null {
  if (/(^|\/)vote\/[^/]+\.json$/.test(name)) return 'vote'
  if (/(^|\/)people\/[^/]+\.json$/.test(name)) return 'person'
  if (/(^|\/)bill\/[^/]+\.json$/.test(name)) return 'bill'
  return null
}

/**
 * Queue a dataset load for each covered session whose dataset changed since
 * it was last read, for its votes, its bills' subjects, or both, in one
 * message so the two share one download.
 *
 * Votes: a session of a state an active instance tracks, with sync enabled,
 * and with at least one roll call in central, since a load writes only roll
 * calls central has (a session skipped for having none isn't marked checked,
 * so it is due once it has one). A session that adjourned sine die is covered
 * too: the hourly sync stops polling it, but its member votes may never have
 * been loaded, or may have changed in its last week. An adjourned session's
 * dataset hash stops changing, so after one load it costs nothing beyond
 * sharing its state's list call.
 *
 * Subjects (#1201): every such session, roll calls or not. LegiScan adds
 * subjects to bills without moving their change_hash, pre-filed bills
 * especially, and a pre-filed session has no roll calls. Each kind keeps its
 * own hash and check time, so a session due for either is checked, and the
 * download, once made, serves both when both hashes are behind.
 *
 * Sessions with sync off, or outside the tracked states, are backfilled with
 * the bulk seeder. States another provider owns, and its sessions, are left
 * out like the sync leaves them out.
 */
export async function checkVoteDatasets(env: Env, db: Db): Promise<void> {
  // LegiScan's datasets, for the states LegiScan owns, as in the LegiScan sync.
  const provider = getProvider(DEFAULT_PROVIDER_ID)
  if (!provider.listVoteDatasets || !provider.fetchVoteDataset) return
  const ctx = providerContext(provider, env, db)

  const activeTenants = await db.select({ stateCoverage: tenants.stateCoverage })
    .from(tenants).where(eq(tenants.active, true)).all()
  if (activeTenants.length === 0) return
  const trackedStates = await loadTrackedStates(db, activeTenants)
  const owners = await loadStateOwners(db)
  for (const state of trackedStates) if (ownerOf(owners, state) !== provider.id) trackedStates.delete(state)
  if (trackedStates.size === 0) return

  // Only a session central has a roll call for gets votes: a load writes only
  // roll calls central has, so for any other it would write nothing. Such a
  // session's votes are left unchecked, so they are due the day it gains a
  // roll call, not a week later.
  const hasRollCall = exists(db.select({ one: sql`1` }).from(bills)
    .innerJoin(rollCalls, eq(rollCalls.billId, bills.billId))
    .where(eq(bills.sessionId, sessions.sessionId)))
  const votesDue = and(hasRollCall, or(isNull(sessions.votesCheckedAt), lt(sessions.votesCheckedAt, sql`datetime('now', ${CHECK_INTERVAL})`)))
  const subjectsDue = or(isNull(sessions.subjectsCheckedAt), lt(sessions.subjectsCheckedAt, sql`datetime('now', ${CHECK_INTERVAL})`))
  const due = await db.select({
    sessionId: sessions.sessionId,
    state: sessions.state,
    votesDatasetHash: sessions.votesDatasetHash,
    subjectsDatasetHash: sessions.subjectsDatasetHash,
    hasRollCall: sql<number>`CASE WHEN ${hasRollCall} THEN 1 ELSE 0 END`,
  })
    .from(sessions)
    .where(and(
      inArray(sessions.state, [...trackedStates]),
      eq(sessions.provider, provider.id),
      eq(sessions.syncEnabled, true),
      or(votesDue, subjectsDue),
    ))
    .all()

  const byState = new Map<string, typeof due>()
  for (const s of due) byState.set(s.state, [...(byState.get(s.state) ?? []), s])

  for (const [state, stateSessions] of byState) {
    try {
      const datasets = await provider.listVoteDatasets(state, ctx)
      for (const s of stateSessions) {
        const dataset = datasets.find(d => d.sessionId === s.sessionId)
        const votes = !!dataset && s.hasRollCall === 1 && dataset.hash !== s.votesDatasetHash
        const subjects = !!dataset && dataset.hash !== s.subjectsDatasetHash
        if (dataset && (votes || subjects)) {
          const msg: VoteDatasetMessage = {
            kind: 'vote-dataset',
            providerId: provider.id,
            sessionId: s.sessionId,
            key: dataset.key,
            hash: dataset.hash,
            ...(dataset.date ? { date: dataset.date } : {}),
            votes,
            subjects,
          }
          await ingestQueueFor(provider, env).send(msg)
          console.log(`[vote-datasets] ${state}/${s.sessionId}: dataset changed, load queued (${[votes && 'votes', subjects && 'subjects'].filter(Boolean).join(', ')})`)
        }
        // Checked either way. A queued load that fails leaves the old hash in
        // place, so the next weekly check queues it again.
        await db.update(sessions).set({
          subjectsCheckedAt: sql`datetime('now')`,
          ...(s.hasRollCall === 1 ? { votesCheckedAt: sql`datetime('now')` } : {}),
        }).where(eq(sessions.sessionId, s.sessionId))
      }
    } catch (err) {
      console.error(`[vote-datasets] dataset check failed for ${state}:`, errorText(err), err)
    }
  }
}

/**
 * Load what a session's bulk dataset is queued for: its per-member votes, its
 * bills' subjects, or both, from one download. Then record the dataset hash
 * as loaded for each.
 *
 * Votes. Only roll calls central already has are written, meaning roll calls
 * of bills the ingest has fetched (tracked bills, and seeded sessions). Votes
 * for the rest would be rows no page shows. A bill tracked later gets its
 * votes from the next changed dataset, about a week on at most. Roll calls are
 * static once recorded, so one whose stored vote count matches the file is
 * skipped. One with a different count (a partial write, or a LegiScan
 * correction that adds or drops a vote) is rewritten. Nothing is sent to
 * instances: bill pages read member votes from central when they open. Roll
 * call totals are left to the bill ingest. Writing them from here would hide a
 * new vote from the ingest's change detection, so tracked bills would never
 * get their "vote recorded" notification.
 *
 * Subjects (#1201). Each bill/ file's subjects are compared with the bill's
 * `bill_subjects` rows, and a bill whose subjects differ by more than order
 * gets the dataset's, with its `updated_at` moved and, when an instance has
 * it, a delivery queued (a skipFetch message naming no documents: no getBill,
 * no download, no change record). Only bills central has fully ingested from
 * this provider are compared, and only where the dataset can't be older than
 * that ingest: the bill's change_hash in the file must be the one central
 * stores, and a dataset with a date must be from after the day central last
 * fetched the bill. A bill the file disagrees with otherwise is left to the
 * sync, which fetches it when its hash moves.
 *
 * Writes go through central's shared helpers: lib/rollCallVotes for votes,
 * lib/billSubjects for subjects, and lib/people (whose row mapping the bill
 * ingest shares) for legislators the ingest never saw.
 *
 * A load that would pass the statement budget hands the rest to a fresh
 * message. That re-downloads the archive, but whatever is written already
 * compares equal, so the continuation picks up where this one stopped.
 */
export async function loadVoteDataset(
  msg: VoteDatasetMessage,
  env: Env,
  db: Db,
  limits: { flushRollCalls: number; statementBudget: number; flushBills?: number } = { flushRollCalls: FLUSH_ROLL_CALLS, statementBudget: STATEMENT_BUDGET },
  { retried = false }: { retried?: boolean } = {},
): Promise<void> {
  const provider = getProvider(msg.providerId)
  if (!provider.fetchVoteDataset) throw new Error(`provider ${provider.id} has no vote datasets`)
  // A message queued before subjects were read carries neither flag, and is a vote load.
  const wantVotes = msg.votes ?? true
  const wantSubjects = msg.subjects ?? false
  const flushBills = limits.flushBills ?? FLUSH_BILLS

  let statements = 0
  const stored = wantVotes ? await storedVoteCounts(db, msg.sessionId) : new Map<number, number>()
  if (wantVotes) statements++
  const billsHeld = wantSubjects ? await subjectsOfSession(db, msg.sessionId, provider.id, msg.date) : new Map<number, HeldBill>()
  if (wantSubjects) statements++
  const stream = await provider.fetchVoteDataset(
    { sessionId: msg.sessionId, hash: msg.hash, key: msg.key }, providerContext(provider, env, db))

  const pending: RollCallMemberVotes[] = []
  const pendingBills: { billId: number; subjects: Subject[] }[] = []
  // On a retry, bills an earlier attempt rewrote whose delivery may not have been sent.
  const pendingRedeliveries: number[] = []
  const persons = new Map<number, MeasurePerson>()
  let recognized = 0
  let malformedVotes = 0
  let malformedBills = 0
  let unzipError: Error | null = null

  const wanted = new Set<EntryKind>([
    ...(wantVotes ? ['vote', 'person'] as const : []),
    ...(wantSubjects ? ['bill'] as const : []),
  ])
  const unzip = datasetUnzip((kind, bytes) => {
    recognized++
    if (!wanted.has(kind)) return
    try {
      const json = JSON.parse(new TextDecoder().decode(bytes)) as unknown
      if (kind === 'bill') {
        const b = parseBill(json)
        if (!b) { malformedBills++; return }
        const held = billsHeld.get(b.billId)
        if (!held || held.changeHash !== b.changeHash) return
        if (subjectsDiffer(held.subjects, b.subjects)) pendingBills.push({ billId: b.billId, subjects: b.subjects })
        else if (retried && held.tracked && held.movedSinceCheck) pendingRedeliveries.push(b.billId)
        return
      }
      if (kind === 'person') {
        const p = parsePerson(json)
        if (p) persons.set(p.people_id, p)
        else malformedVotes++
        return
      }
      const rc = parseRollCall(json)
      if (!rc) { malformedVotes++; return }
      const have = stored.get(rc.rollCallId)
      if (have !== undefined && rc.votes.length > 0 && have !== rc.votes.length) pending.push(rc)
    } catch {
      if (kind === 'bill') malformedBills++
      else malformedVotes++
    }
  }, err => { unzipError ??= err }, wanted)

  let written = 0
  let billsWritten = 0
  let delivered = 0
  const flush = async () => {
    const batch = pending.splice(0)
    if (batch.length > 0) {
      // A roll call with no stored votes needs no delete first.
      statements += await writeMemberVotes(env.DB, batch.filter(rc => stored.get(rc.rollCallId) === 0), { replace: false })
      statements += await writeMemberVotes(env.DB, batch.filter(rc => stored.get(rc.rollCallId) !== 0), { replace: true })
      for (const rc of batch) stored.set(rc.rollCallId, rc.votes.length)
      written += batch.length
    }
    let changed = pendingBills.splice(0)
    if (changed.length > 0) {
      // An ingest that ran since the bills were read wrote newer subjects: leave those bills to it.
      const now = await currentGuards(env.DB, changed.map(b => b.billId))
      statements++
      changed = changed.filter(b => {
        const held = billsHeld.get(b.billId)!
        const cur = now.get(b.billId)
        return !!cur && cur.changeHash === held.changeHash && cur.textsFetchedAt === held.textsFetchedAt && cur.carriedFrom === null
      })
    }
    if (changed.length > 0) {
      statements += await replaceBillSubjects(env.DB, changed)
      for (const b of changed) billsHeld.get(b.billId)!.subjects = b.subjects
      written += changed.length
      billsWritten += changed.length
    }
    // Instances store a bill again when its updated_at moved: tell the ones that have it. Sent after the
    // write, so an instance never reads the old version for it. A send that fails fails the load, whose
    // retry finds these bills already equal and sends them again (pendingRedeliveries).
    const toDeliver = [
      ...changed.filter(b => billsHeld.get(b.billId)!.tracked).map(b => b.billId),
      ...pendingRedeliveries.splice(0),
    ]
    for (let i = 0; i < toDeliver.length; i += SEND_BATCH) {
      const deliveries: BillMessage[] = toDeliver.slice(i, i + SEND_BATCH).map(billId => ({ billId, skipFetch: true, docIds: [] }))
      await ingestQueueFor(provider, env).sendBatch(deliveries.map(body => ({ body })))
    }
    delivered += toDeliver.length
  }

  const reader = stream.getReader()
  // The first bytes, held until there are enough for the ZIP magic check.
  let head: Uint8Array | null = new Uint8Array(0)
  let complete = false
  for (;;) {
    const { done, value } = await reader.read()
    let chunk = value && value.length > 0 ? value : null
    if (head) {
      if (chunk) head = concat([head, chunk])
      if (head.length < 4 && !done) continue
      // Fail closed on anything that isn't a ZIP. Unzip alone would read an
      // HTML error page as an archive with no files.
      if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) {
        await reader.cancel()
        throw new Error(`dataset for session ${msg.sessionId} is not a ZIP archive`)
      }
      chunk = head
      head = null
    }
    if (chunk) unzip.push(chunk)
    if (done) unzip.push(new Uint8Array(0), true)
    if (unzipError) {
      await reader.cancel()
      throw unzipError
    }
    if (done || pending.length >= limits.flushRollCalls || pendingBills.length >= flushBills || pendingRedeliveries.length >= flushBills) await flush()
    if (done) { complete = true; break }
    // Over budget: stop here and let a fresh invocation finish. Only when this
    // pass wrote something, so a continuation always makes progress.
    if (statements >= limits.statementBudget && written > 0) {
      await reader.cancel()
      break
    }
  }
  // Fail closed on an archive laid out some other way: with no bill/, vote/,
  // or people/ entries, an empty result must not be recorded as loaded.
  if (complete && recognized === 0) {
    throw new Error(`dataset for session ${msg.sessionId} has no bill, vote, or people files`)
  }

  // Legislators the ingest never saw (they voted but never sponsored a bill)
  // would otherwise show without a name. Existing rows are left alone: the
  // dataset can be a week older than the getBill data that wrote them.
  if (wantVotes) statements += await insertMissingPeople(db, [...persons.values()].map(p => personRow(p, null)))

  const summary = [
    ...(wantVotes ? [`${written - billsWritten} roll calls written, ${persons.size} people read, ${malformedVotes} malformed vote or people files`] : []),
    ...(wantSubjects ? [`${billsWritten} bills' subjects rewritten (${delivered} delivered), ${malformedBills} malformed bill files`] : []),
    `${statements} statements`,
  ].join(', ')
  if (!complete) {
    await ingestQueueFor(provider, env).send(msg)
    console.log(`[vote-datasets] session ${msg.sessionId}: statement budget reached (${summary}), continuing in a new message`)
    return
  }
  // A kind with a malformed file keeps its old hash so next week's check
  // retries it. What did parse is already written, and a retry of the same
  // archive would fail the same way.
  const recordVotes = wantVotes && malformedVotes === 0
  const recordSubjects = wantSubjects && malformedBills === 0
  if (recordVotes || recordSubjects) {
    await db.update(sessions)
      .set({
        ...(recordVotes ? { votesDatasetHash: msg.hash, votesCheckedAt: sql`datetime('now')` } : {}),
        ...(recordSubjects ? { subjectsDatasetHash: msg.hash, subjectsCheckedAt: sql`datetime('now')` } : {}),
      })
      .where(eq(sessions.sessionId, msg.sessionId))
  }
  if (recordVotes === wantVotes && recordSubjects === wantSubjects) {
    console.log(`[vote-datasets] session ${msg.sessionId} loaded: ${summary}`)
  } else {
    console.error(`[vote-datasets] session ${msg.sessionId}: ${summary}; hash not recorded for ${[wantVotes && !recordVotes && 'votes', wantSubjects && !recordSubjects && 'subjects'].filter(Boolean).join(' or ')}`)
  }
}

/** A bill of the session the subject refresh may rewrite. */
type HeldBill = {
  changeHash: string
  textsFetchedAt: string | null
  subjects: Subject[]
  tracked: boolean
  /** Its updated_at moved since the session's subjects were last checked: maybe by an earlier attempt of this load. */
  movedSinceCheck: boolean
}

/**
 * The bills of a session whose subjects the dataset may refresh, each with
 * its change_hash, its stored subjects, and whether an instance has it: bills
 * central has fully ingested from this provider before the dataset's date,
 * and bulk-seeded bills (a detail hash that is still the bill's hash, and no
 * ingest since), whose detail came from a dataset no newer than this one.
 * Masterlist stubs and bills a cutover moved are left out (see
 * loadVoteDataset). One statement, whatever the session's size.
 */
async function subjectsOfSession(db: Db, sessionId: number, providerId: string, datasetDate: string | undefined): Promise<Map<number, HeldBill>> {
  const rows = await db.all<{ bill_id: number; change_hash: string; texts_fetched_at: string | null; tracked: number; moved: number; subjects: string }>(sql`
    SELECT b.bill_id, b.change_hash, b.texts_fetched_at,
           EXISTS (SELECT 1 FROM bill_tenants t WHERE t.bill_id = b.bill_id) AS tracked,
           COALESCE(b.updated_at >= (SELECT subjects_checked_at FROM sessions WHERE session_id = ${sessionId}), 1) AS moved,
           (SELECT json_group_array(json_array(s.subject_id, s.subject_name)) FROM bill_subjects s WHERE s.bill_id = b.bill_id) AS subjects
    FROM bills b
    WHERE b.session_id = ${sessionId} AND b.provider = ${providerId} AND b.carried_from IS NULL
      AND (
        (b.texts_fetched_at IS NOT NULL AND (${datasetDate ?? null} IS NULL OR date(b.texts_fetched_at) < ${datasetDate ?? null}))
        OR (b.texts_fetched_at IS NULL AND b.detail_hash IS NOT NULL AND b.detail_hash = b.change_hash)
      )`)
  const held = new Map<number, HeldBill>()
  for (const r of rows) {
    const pairs = JSON.parse(r.subjects) as [number, string][]
    held.set(r.bill_id, {
      changeHash: r.change_hash,
      textsFetchedAt: r.texts_fetched_at,
      tracked: r.tracked === 1,
      movedSinceCheck: r.moved === 1,
      subjects: pairs.map(([subjectId, subjectName]) => ({ subjectId, subjectName })),
    })
  }
  return held
}

/** What `subjectsOfSession` guarded on, as it stands now, for the given bills. One statement. */
async function currentGuards(d1: D1Database, billIds: number[]): Promise<Map<number, { changeHash: string; textsFetchedAt: string | null; carriedFrom: string | null }>> {
  const { results } = await d1.prepare(`
    SELECT bill_id, change_hash, texts_fetched_at, carried_from FROM bills
    WHERE bill_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(billIds))
    .all<{ bill_id: number; change_hash: string; texts_fetched_at: string | null; carried_from: string | null }>()
  return new Map(results.map(r => [r.bill_id, { changeHash: r.change_hash, textsFetchedAt: r.texts_fetched_at, carriedFrom: r.carried_from }]))
}

/**
 * The streaming unzip for a dataset. `onEntry` gets each bill/, vote/, and
 * people/ entry as it completes, with the bytes of the `wanted` kinds (vote/
 * and people/ unless told otherwise) and none for the rest.
 *
 * fflate's Unzip holds on to the compressed bytes of every entry that is never
 * start()ed, which for a dataset is nearly the whole archive, since bill/
 * entries are most of it. So every entry is started, and the deflate decoder
 * registered here inflates only the wanted entries and drops the others'
 * bytes as they pass.
 */
export function datasetUnzip(
  onEntry: (kind: EntryKind, bytes: Uint8Array) => void,
  onError: (err: Error) => void,
  wanted: ReadonlySet<EntryKind> = new Set<EntryKind>(['vote', 'person']),
): Unzip {
  const isWanted = (name: string) => {
    const kind = entryKind(name)
    return kind !== null && wanted.has(kind)
  }
  const unzip = new Unzip(file => {
    const kind = entryKind(file.name)
    const keep = isWanted(file.name)
    const parts: Uint8Array[] = []
    file.ondata = (err, chunk, final) => {
      if (err) return onError(err)
      if (keep) parts.push(chunk)
      if (final && kind) onEntry(kind, keep ? concat(parts) : new Uint8Array(0))
    }
    file.start()
  })
  unzip.register(inflateOnly(isWanted))
  return unzip
}

/** A deflate decoder that inflates the entries `isWanted` names and discards the rest unread. */
function inflateOnly(isWanted: (name: string) => boolean) {
  return class InflateWanted implements UnzipDecoder {
    static compression = 8
    ondata: UnzipDecoder['ondata'] = () => {}
    private inner: UnzipInflate | null = null

    constructor(name: string) {
      if (isWanted(name)) {
        this.inner = new UnzipInflate()
        this.inner.ondata = (err, data, final) => this.ondata(err, data, final)
      }
    }

    push(chunk: Uint8Array, final: boolean): void {
      if (this.inner) this.inner.push(chunk, final)
      else if (final) this.ondata(null, new Uint8Array(0), true)
    }
  }
}

/** A bill/*.json file: `{ bill: { bill_id, change_hash, subjects: [{ subject_id, subject_name }] } }`, getBill's shape. */
function parseBill(json: unknown): { billId: number; changeHash: string; subjects: Subject[] } | null {
  const b = (json as { bill?: { bill_id?: unknown; change_hash?: unknown; subjects?: unknown } } | null)?.bill
  if (!b || !Number.isInteger(b.bill_id) || typeof b.change_hash !== 'string' || !Array.isArray(b.subjects)) return null
  const subjects: Subject[] = []
  for (const s of b.subjects as { subject_id?: unknown; subject_name?: unknown }[]) {
    if (!Number.isInteger(s?.subject_id) || typeof s.subject_name !== 'string') return null
    subjects.push({ subjectId: s.subject_id as number, subjectName: s.subject_name })
  }
  return { billId: b.bill_id as number, changeHash: b.change_hash, subjects }
}

/** A vote/*.json file: `{ roll_call: { roll_call_id, votes: [{ people_id, vote_id, vote_text }] } }`. */
function parseRollCall(json: unknown): RollCallMemberVotes | null {
  const rc = (json as { roll_call?: { roll_call_id?: unknown; votes?: unknown } } | null)?.roll_call
  if (!rc || !Number.isInteger(rc.roll_call_id) || !Array.isArray(rc.votes)) return null
  const votes: RollCallMemberVotes['votes'] = []
  for (const v of rc.votes as { people_id?: unknown; vote_id?: unknown; vote_text?: unknown }[]) {
    if (!Number.isInteger(v?.people_id)) return null
    votes.push({
      peopleId: v.people_id as number,
      voteId: Number.isInteger(v.vote_id) ? v.vote_id as number : null,
      voteText: typeof v.vote_text === 'string' ? v.vote_text : null,
    })
  }
  return { rollCallId: rc.roll_call_id as number, votes }
}

/** A people/*.json file: `{ person: { people_id, name, ... } }`, getPerson's shape. */
function parsePerson(json: unknown): MeasurePerson | null {
  const p = (json as { person?: Partial<MeasurePerson> } | null)?.person
  if (!p || !Number.isInteger(p.people_id) || typeof p.name !== 'string') return null
  return p as MeasurePerson
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) { out.set(p, offset); offset += p.length }
  return out
}
