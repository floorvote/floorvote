import { deliverableLink } from '../lib/sessionCoverage'
import { eq, and, isNull, isNotNull, sql } from 'drizzle-orm'
import { DEFAULT_PROVIDER_ID, findProvider, getProvider, type CentralMeasure, type MeasureRef, type Provider } from '../providers'
import {
  bills, billHistory, billSponsors, billTexts, billSupplements, billAmendments,
  billSasts, billReferrals, billTenants,
  billChangeLog, rollCalls, people, tenants, sessions, providerRecords,
} from '../db/schema'
import { detectChanges, detectCompanionChanges, type BillSnapshot, type ChangeRecord, type CompanionChange } from '../lib/detect-changes'
import {
  calendarBlockEvents, carryCalendar, logCalendarChanges, planCalendarPull, planCalendarRecheck, readCalendarRows, writeCalendarRows,
  type CalendarChange, type CalendarPlan, type CalendarRow,
} from '../lib/billCalendar'
import { carriedPeopleIds, measureWithCarriedPeople } from '../lib/carriedIds'
import { clearProviderData, holdsForeignDocuments } from '../lib/cutover'
import { calendarCoverage } from '../lib/bodyEvents'
import type { Env, Db, IngestorMessage, BillMessage, MatchProvenance, NotificationMessage, CalendarBlock } from '../types'
import { insertMissingPeople, personRow } from '../lib/people'
import { startsWithPdfMagic } from '../lib/storedPdf'
import { deleteOtherRollCalls, knownRollCallIds } from '../lib/billRollCalls'
import { writeMemberVotes, type RollCallMemberVotes } from '../lib/rollCallVotes'
import { loadVoteDataset, VOTE_DATASET_DEFER_SECONDS, VOTE_DATASET_RETRY_SECONDS } from '../cron/vote-datasets'
import { nowDb } from '../lib/dbTime'
import { providerContext } from '../lib/providerContext'
import { ingestQueueForId } from '../lib/providerRouting'
import { deliverToTenant } from '../lib/tenantDelivery'
import { safeFetch } from '../lib/safeFetch'
import { toHandle } from '../lib/billHandle'
import { replaceBillExtras } from '../lib/billExtras'
import { upsertCommittees } from '../lib/committees'
import { replaceBillSubjects, storedSubjects, subjectsDiffer } from '../lib/billSubjects'
import { httpUrl } from '../../../shared/httpUrl'
import { errorText } from '../../../shared/errorText'

/**
 * How many ingests of a bill a cutover moved may come with no calendar at
 * all before its carry-over stops waiting for one (lib/cutover.ts).
 */
const MAX_CARRY_WAITS = 3

export async function processIngestorQueue(
  batch: MessageBatch<IngestorMessage>,
  env: Env,
  db: Db,
): Promise<void> {
  // At most one vote-dataset load per invocation: each can spend a large share
  // of the invocation's D1 query budget, so further loads in the batch are
  // re-sent with a delay rather than run here. Re-sending (not retry()) keeps
  // them from using up their retry budget.
  let datasetLoaded = false
  for (const message of batch.messages) {
    const body = message.body
    if (body.kind === 'vote-dataset') {
      try {
        if (datasetLoaded) {
          await ingestQueueForId(body.providerId, env).send(body, { delaySeconds: VOTE_DATASET_DEFER_SECONDS })
        } else {
          datasetLoaded = true
          // A retry may follow an attempt that wrote subjects but failed to send their deliveries.
          await loadVoteDataset(body, env, db, undefined, { retried: (message.attempts ?? 1) > 1 })
        }
        message.ack()
      } catch (err) {
        console.error('[processor-ls] vote dataset load failed for session', body.sessionId, errorText(err), err)
        // Each attempt re-downloads the archive, so give the provider time first.
        message.retry({ delaySeconds: VOTE_DATASET_RETRY_SECONDS })
      }
      continue
    }
    try {
      await processBill(body, env, db, (message.attempts ?? 1) <= 1)
      message.ack()
    } catch (err) {
      console.error('[processor-ls] failed for billId', body.billId, errorText(err), err)
      message.retry()
    }
  }
}

/** Fetches of a document's text for a changed hash that fail this many times in a row are left for a forced refetch. */
const HASH_REFETCH_ATTEMPTS = 3

/** The failed attempts recorded on a document's `fetch_error` for this hash, else 0. */
function hashRefetchAttempts(fetchError: string | null, hash: string): number {
  const m = /^hash-refetch (\S+) attempt (\d+):/.exec(fetchError ?? '')
  return m && m[1] === hash ? Number(m[2]) : 0
}

async function processBill(msg: BillMessage, env: Env, db: Db, firstAttempt = true): Promise<void> {
  const forceMetadata = msg.forceMetadata ?? false
  const forceAI = msg.forceAI ?? false
  const interactive = msg.interactive ?? false
  // The provider that wrote the bill, by its row's `provider` column, and its
  // session, in one read. A bill central has no row for is the default's.
  const known = await db.select({
    provider: bills.provider, sessionId: bills.sessionId, carriedFrom: bills.carriedFrom, carriedWaits: bills.carriedWaits,
    textsFetchedAt: bills.textsFetchedAt, detailHash: bills.detailHash, changeHash: bills.changeHash,
  }).from(bills).where(eq(bills.billId, msg.billId)).get()
  const provider = getProvider(known?.provider ?? DEFAULT_PROVIDER_ID)

  // A moved bill's message from a provider it has since moved off, or an
  // untracked bill's first ingest that has already happened (types.ts).
  const queuedBy = msg.firstIngestFor ?? msg.queuedBy
  if (queuedBy && known?.provider !== queuedBy) {
    console.log(`[processor-ls] bill ${msg.billId} now syncs from ${known?.provider ?? 'nowhere'}; skipping its ${queuedBy} ingest`)
    return
  }
  if (msg.firstIngestFor && !known?.carriedFrom) {
    console.log(`[processor-ls] bill ${msg.billId} already had its first ${msg.firstIngestFor} ingest; skipped`)
    return
  }
  // A snapshot sync's re-queue of a changed bill, one of the copies each pass
  // adds while the bill waits: the bill already holds the hash it was queued
  // for, so an earlier copy's ingest (or another) brought it there. Only on
  // the first delivery: a retry follows an ingest that may have failed after
  // writing the bill row, and must finish it (BillMessage.forChangeHash).
  if (msg.forChangeHash !== undefined && firstAttempt && known?.changeHash === msg.forChangeHash) {
    console.log(`[processor-ls] bill ${msg.billId} is already at the change it was queued for; skipped`)
    return
  }

  // An ingestAll first full ingest (cron/sync.ts): a copy whose bill has had
  // one since is skipped, and frees the bill's slot in the provider's budget.
  // Otherwise the run counts a try and frees the bill for later passes, once
  // per queued message, whatever its retries. A bill a cutover moved here
  // hasn't had its first until that clears carried_from, whatever detail the
  // previous provider left it. A run that ends waiting for the bill's calendar
  // hands its try back (ingestMeasure), so only failures use them up.
  let triedFirst = false
  if (msg.firstFullIngest && known) {
    if (known.carriedFrom === null && (known.textsFetchedAt !== null || known.detailHash !== null)) {
      console.log(`[processor-ls] bill ${msg.billId} already had its first full ingest; skipped`)
      await db.update(bills).set({ firstIngestQueuedAt: null })
        .where(and(eq(bills.billId, msg.billId), isNotNull(bills.firstIngestQueuedAt)))
      return
    }
    const counted = await db.update(bills).set({
      firstIngestTries: sql`COALESCE(${bills.firstIngestTries}, 0) + 1`,
      firstIngestQueuedAt: null,
    }).where(and(eq(bills.billId, msg.billId), isNotNull(bills.firstIngestQueuedAt))).returning({ billId: bills.billId })
    triedFirst = counted.length > 0
  }

  if (msg.calendarRecheck !== undefined) {
    await recheckCalendar(msg.billId, msg.calendarRecheck, provider, env, db)
    return
  }

  // A bill a cutover moved here holds the previous provider's texts until its first ingest replaces them
  // (lib/cutover.ts): their links and ids mean nothing to this provider. So a skipFetch message for one, which
  // also delivers the bill to an instance (seed-session, fetch-bills, fetch-missing-texts), becomes that
  // first ingest, which downloads this provider's own texts and notifies the same way.
  const awaitsFirstIngest = !!known && holdsForeignDocuments(known)
  if (msg.skipFetch && awaitsFirstIngest) {
    console.log(`[processor-ls] bill ${msg.billId} has not had its first ${provider.id} ingest since its cutover from ${known?.carriedFrom}; its skipFetch message becomes that ingest`)
  }
  if (msg.skipFetch && !awaitsFirstIngest) {
    // Data already in DB from bulk seed — skip the provider's API, just download text and notify.
    // A message that names its documents (the missing-texts sweep) downloads only
    // those; one that doesn't downloads every text of the bill with no r2_key.
    const billWide = await db.select({
      docId: billTexts.docId,
      stateLink: billTexts.stateLink,
      mime: billTexts.mime,
      textSize: billTexts.textSize,
      textHash: billTexts.textHash,
    })
      .from(billTexts)
      .where(and(
        eq(billTexts.billId, msg.billId),
        msg.forceTextRefetch ? undefined : isNull(billTexts.r2Key),
      ))
      .all()
    // Filtered here, not in the query: D1 binds at most 100 parameters, and a bill can have more texts.
    const named = msg.docIds && new Set(msg.docIds)
    const textsToDownload = named ? billWide.filter(t => named.has(t.docId)) : billWide

    let retyped = false
    for (const t of textsToDownload) {
      if (t.stateLink) {
        const stored = await downloadTextToR2(msg.billId, t.docId, t.stateLink, t.mime ?? 'text/html', provider, env, db, t.textSize, t.textHash)
        if (stored && stored.retyped) retyped = true
      }
    }
    // A text that changed type is a change instances must fetch the bill for, which they do when updated_at moves.
    if (retyped) await db.update(bills).set({ updatedAt: nowDb() }).where(eq(bills.billId, msg.billId))

    await notifyTenants(msg.billId, env, db, nowDb(), forceMetadata, forceAI, [], undefined, interactive, msg.matchProvenance, msg.requester)
    return
  }

  const measure = await fetchMeasure(msg.billId, known?.sessionId ?? null, provider, env, db)
  await ingestMeasure(measure, provider, env, db, {
    forceMetadata, forceAI, interactive,
    forceTextRefetch: msg.forceTextRefetch ?? false,
    matchProvenance: msg.matchProvenance,
    requester: msg.requester,
    firstFullIngest: msg.firstFullIngest,
    triedFirst,
  })
}

/**
 * Fetch one bill's full record from its provider. A snapshot provider gets the
 * record core stored for the bill, the bill's session, and the texts core
 * already stores for it. When the provider
 * also fetched a details response, store it beside the record, and when, for
 * its details refresh.
 */
async function fetchMeasure(billId: number, sessionId: number | null, provider: Provider, env: Env, db: Db): Promise<CentralMeasure> {
  let ref: MeasureRef
  if (provider.snapshot) {
    const row = await db.select().from(providerRecords)
      .where(and(eq(providerRecords.billId, billId), eq(providerRecords.provider, provider.id))).get()
    if (!row) throw new Error(`bill ${billId} has no stored ${provider.id} record; the ${provider.id} sync has not seen it`)
    const s = await db.select().from(sessions).where(eq(sessions.sessionId, row.sessionId)).get()
    const texts = await db.select({ docId: billTexts.docId, stateLink: billTexts.stateLink })
      .from(billTexts).where(eq(billTexts.billId, billId)).all()
    ref = {
      billId,
      sessionId: row.sessionId,
      nativeKey: row.nativeKey,
      record: { raw: JSON.parse(row.rawJson), hash: row.rawHash },
      session: s ? {
        sessionId: s.sessionId, state: s.state, sessionTag: s.sessionTag,
        yearStart: s.yearStart, yearEnd: s.yearEnd, sessionName: s.sessionName, prior: s.prior,
      } : undefined,
      texts,
    }
  } else {
    ref = { billId, sessionId }
  }

  const fetched = await provider.fetchMeasure(ref, providerContext(provider, env, db))
  if (!('measure' in fetched)) return fetched
  // The whole response, so a field the mapping ignores today can be read later
  // without fetching it again. raw_hash is left alone: it is the listed
  // record's, which the snapshot sync compares.
  await db.update(providerRecords).set({
    detailsJson: fetched.details == null ? null : JSON.stringify(fetched.details),
    detailsFetchedAt: nowDb(),
  }).where(eq(providerRecords.billId, billId))
  return fetched.measure
}

export type IngestOptions = {
  forceMetadata: boolean
  forceAI: boolean
  interactive: boolean
  /** Re-download every text even when R2 already has it (admin refetch-fragment-texts). */
  forceTextRefetch?: boolean
  /** The new keyword matches the ingest brings instances (BillMessage.matchProvenance). */
  matchProvenance?: Record<string, MatchProvenance>
  /** The instance the force and priority are for (BillMessage.requester). */
  requester?: string
  /** BillMessage.firstFullIngest: quiet while the bill has had no full ingest. */
  firstFullIngest?: boolean
  /** This run counted one of the bill's first-ingest tries, which a carry wait hands back. */
  triedFirst?: boolean
}

/**
 * Write one measure into central: change detection, the bill row and its child
 * tables, text downloads to R2, and the tenant notifications. Provider-neutral:
 * the caller fetches the measure from its provider and hands it here, and new
 * rows record that provider.
 */
export async function ingestMeasure(
  measure: CentralMeasure,
  provider: Provider,
  env: Env,
  db: Db,
  opts: IngestOptions,
): Promise<void> {
  const { forceMetadata, forceAI, interactive, forceTextRefetch, matchProvenance, requester } = opts
  const now = nowDb()

  // --- Change detection ---
  // Read existing bill to check change_hash and build before-snapshot
  const existingBillRow = await db
    .select({
      changeHash: bills.changeHash, status: bills.status, title: bills.title, description: bills.description,
      provider: bills.provider, carriedFrom: bills.carriedFrom, carriedWaits: bills.carriedWaits,
      textsFetchedAt: bills.textsFetchedAt, detailHash: bills.detailHash, historyForm: bills.historyForm,
    })
    .from(bills)
    .where(eq(bills.billId, measure.bill_id))
    .get()
  // The first full ingest an ingestAll pass queued, of a bill that still has
  // had none (BillMessage.firstFullIngest). Its data is all new to instances,
  // as a new bill's is, so nothing is reported as a change.
  const quietFirst = !!opts.firstFullIngest && !!existingBillRow
    && existingBillRow.textsFetchedAt === null && existingBillRow.detailHash === null
  // The history's form changes (CentralMeasure.historyForm): its lines may be
  // reworded or filled in, so below its action_added is dropped unless its newest
  // line is dated later than the stored history's newest. The form is stored with
  // the history, so this holds until an ingest finishes, and a retry decides as
  // its attempt did.
  const historyForm = measure.historyForm ?? null
  const historyFormChanged = !!existingBillRow && historyForm !== (existingBillRow.historyForm ?? null)

  // A cutover moved the bill to another provider while this ingest ran: the
  // bill's new provider writes it now, so this one writes nothing.
  if (existingBillRow && existingBillRow.provider !== provider.id) {
    console.warn(`[processor-ls] bill ${measure.bill_id} now syncs from ${existingBillRow.provider}; dropping its ${provider.id} ingest`)
    return
  }
  // A legislator a cutover matched keeps their person id (lib/carriedIds.ts).
  // Only a snapshot provider can be cut over to.
  const bill = provider.snapshot ? measureWithCarriedPeople(measure, await carriedPeopleIds(db, provider.id)) : measure

  // The first ingest of a bill a cutover moved here (lib/cutover.ts). Its rows
  // still hold the previous provider's data, so this ingest replaces them
  // without telling instances about any change, and carries the bill's
  // calendar entries over under the identities instances know.
  const carriedFrom = existingBillRow?.carriedFrom
    ? findProvider(existingBillRow.carriedFrom) ?? provider
    : null
  // A measure with no calendar at all is no evidence about the bill's
  // entries, so the carry-over waits for one that has a calendar, up to
  // MAX_CARRY_WAITS ingests, and then carries the entries over to nothing.
  const carryWaits = !!carriedFrom && bill.calendar === undefined && (existingBillRow?.carriedWaits ?? 0) < MAX_CARRY_WAITS - 1
  if (carriedFrom) {
    console.log(`[processor-ls] first ${provider.id} ingest of bill ${bill.bill_id} since its cutover from ${carriedFrom.id}: no changes sent`)
    if (bill.calendar === undefined && !carryWaits) {
      console.warn(`[processor-ls] bill ${bill.bill_id} came from ${provider.id} with no calendar ${MAX_CARRY_WAITS} times since its cutover; ` +
        `cancelling its ${carriedFrom.id} calendar entries`)
    }
    await clearProviderData(env.DB, [bill.bill_id])
  }

  let detectedChanges: ChangeRecord[] = []
  // Logged, but not sent to instances (lib/detect-changes.ts).
  let companionChanges: CompanionChange[] = []
  let textHashChanged = false
  // Documents fetched again for a changed hash, and those whose old hash stays because that failed.
  const refetchedDocs = new Set<number>()
  let retypedTexts = false
  const keptHashes = new Map<number, string>()
  // A refetch that failed with attempts left: the bill's stored change hash is cleared, so the next sync pass queues it again.
  let holdBackChangeHash = false
  let calendarChanges: CalendarChange[] = []
  let priorCalendar: CalendarRow[] = []
  // Subjects the provider changed without a change a member is told about (#1201): LegiScan adds them
  // under the same change_hash. Instances store a bill again only when `updated_at` moved, so this moves it.
  let subjectsChanged = false
  const incomingSubjects = (bill.subjects ?? []).map(s => ({ subjectId: s.subject_id, subjectName: s.subject_name }))

  if (existingBillRow && !carriedFrom) {
    // Read before-snapshot from child tables
    const [historyRows, textRows, supplementRows, amendmentRows, voteRows, sponsorRows, priorCalRows, priorSasts, priorSubjects] = await Promise.all([
      db.select({ seq: billHistory.seq, date: billHistory.date }).from(billHistory).where(eq(billHistory.billId, bill.bill_id)).all(),
      db.select({ docId: billTexts.docId, textHash: billTexts.textHash, r2Key: billTexts.r2Key, fetchError: billTexts.fetchError }).from(billTexts).where(eq(billTexts.billId, bill.bill_id)).all(),
      db.select({ supplementId: billSupplements.supplementId }).from(billSupplements).where(eq(billSupplements.billId, bill.bill_id)).all(),
      db.select({ amendmentId: billAmendments.amendmentId }).from(billAmendments).where(eq(billAmendments.billId, bill.bill_id)).all(),
      db.select({
        rollCallId: rollCalls.rollCallId, date: rollCalls.date, description: rollCalls.description,
        yea: rollCalls.yea, nay: rollCalls.nay, chamber: rollCalls.chamber,
      }).from(rollCalls).where(eq(rollCalls.billId, bill.bill_id)).all(),
      db.select({ peopleId: billSponsors.peopleId, name: people.name, party: people.party })
        .from(billSponsors)
        .leftJoin(people, eq(billSponsors.peopleId, people.peopleId))
        .where(eq(billSponsors.billId, bill.bill_id))
        .all(),
      readCalendarRows(db, bill.bill_id),
      db.select({ sastBillId: billSasts.sastBillId, sastBillNumber: billSasts.sastBillNumber, type: billSasts.type })
        .from(billSasts).where(eq(billSasts.billId, bill.bill_id)).all(),
      storedSubjects(db, bill.bill_id),
    ])
    priorCalendar = priorCalRows
    subjectsChanged = subjectsDiffer(priorSubjects, incomingSubjects)

    const sponsorKeys = new Set<string>()
    const sponsorDetailByKey = new Map<string, string>()
    for (const s of sponsorRows) {
      const key = s.peopleId ? `p${s.peopleId}` : `n${s.name ?? ''}`
      sponsorKeys.add(key)
      if (s.name) sponsorDetailByKey.set(key, s.party ? `${s.name} (${s.party})` : s.name)
    }

    const snapshot: BillSnapshot = {
      status: existingBillRow.status,
      title: existingBillRow.title ?? '',
      description: existingBillRow.description,
      latestHistoryCount: historyRows.length,
      textDocIds: new Set(textRows.map(t => t.docId)),
      supplementIds: new Set(supplementRows.map(s => s.supplementId)),
      amendmentIds: new Set(amendmentRows.map(a => a.amendmentId)),
      // A provider that replaces the bill's roll calls (below) has re-keyed, so
      // a vote it only re-keyed isn't new.
      voteIds: provider.replacesRollCalls ? knownRollCallIds(voteRows, bill.votes ?? []) : new Set(voteRows.map(v => v.rollCallId)),
      sponsorKeys,
      sponsorDetailByKey,
    }

    detectedChanges = detectChanges(snapshot, bill, provider)
    if (historyFormChanged) {
      // When the form changes, the line counts don't compare: a line the new form only rewords or
      // fills in is dated no later than the stored newest, and a real new action may land in a
      // history that got shorter. So an action is added exactly when the newest line is dated later.
      const history = bill.history ?? []
      const storedNewest = historyRows.reduce<string>((m, h) => h.date && h.date > m ? h.date : m, '')
      const latest = history.reduce<typeof history[number] | null>((m, h) => h.date && h.date >= (m?.date ?? '') ? h : m, null)
      detectedChanges = detectedChanges.filter(c => c.changeType !== 'action_added')
      if (latest && latest.date > storedNewest) {
        detectedChanges.push({
          changeType: 'action_added', oldValue: null, newValue: latest.action, detail: latest.date,
          ...(latest.chamber ? { chamber: latest.chamber } : {}),
        })
      }
    }
    // A document whose provider hash changed under the same doc id is no change a
    // member reads, so it has no record. But instances compare it with their
    // claim sources' pins (#603) and fetch a bill only when `updated_at` moved,
    // so it moves that. An empty hash on either side is no signal.
    //
    // The hash must describe the bytes served, so a stored copy is fetched again
    // before anything moves. When that fails the old hash stays with the old
    // bytes, `updated_at` does not move for it, and the next ingest tries again.
    const storedByDoc = new Map(textRows.map(t => [t.docId, t]))
    for (const t of bill.texts ?? []) {
      const was = storedByDoc.get(t.doc_id)
      if (!was?.textHash || !t.text_hash || was.textHash === t.text_hash) continue
      if (!was.r2Key) {
        // Nothing stored to disagree with: the download below takes the new hash.
        textHashChanged = true
        continue
      }
      const before = hashRefetchAttempts(was.fetchError, t.text_hash)
      if (!forceTextRefetch && before >= HASH_REFETCH_ATTEMPTS) {
        // Gave up on this hash: the old pair stays, for a forced refetch.
        keptHashes.set(t.doc_id, was.textHash)
        continue
      }
      // The copy is stored under a key of its own, and the row takes the key and
      // the hash in one statement, so no reader sees one without the other and
      // the text cache (keyed on the r2 key) never serves the old body for it.
      if (t.state_link && await downloadTextToR2(bill.bill_id, t.doc_id, t.state_link, t.mime, provider, env, db, t.text_size ?? null, t.text_hash, t.text_hash)) {
        textHashChanged = true
        refetchedDocs.add(t.doc_id)
        const fresh = await db.select({ r2Key: billTexts.r2Key }).from(billTexts).where(eq(billTexts.docId, t.doc_id)).get()
        if (fresh?.r2Key && fresh.r2Key !== was.r2Key) await env.BILLS_BUCKET.delete(was.r2Key).catch(() => {})
        continue
      }
      keptHashes.set(t.doc_id, was.textHash)
      const row = await db.select({ fetchError: billTexts.fetchError }).from(billTexts).where(eq(billTexts.docId, t.doc_id)).get()
      const attempt = before + 1
      await db.update(billTexts)
        .set({ fetchError: `hash-refetch ${t.text_hash} attempt ${attempt}: ${row?.fetchError ?? 'no state_link'}` })
        .where(eq(billTexts.docId, t.doc_id))
      if (attempt >= HASH_REFETCH_ATTEMPTS) {
        console.warn(`[processor-ls] giving up refetching doc ${t.doc_id} of bill ${bill.bill_id} for its new text hash after ${attempt} attempts; a newer hash or POST /admin/refetch-bill-text/:billId lifts the cap`)
      } else {
        holdBackChangeHash = true
      }
    }
    companionChanges = detectCompanionChanges(priorSasts, bill, provider)
  }
  if (quietFirst) {
    detectedChanges = []
    companionChanges = []
  }

  // This pull's effect on the bill's calendar. A new bill's entries are all
  // new, and like its other data they aren't reported as changes. Nor is a
  // cutover's carry-over. While a carry-over waits, instances' calendars are
  // left as they are.
  let calendarPlan: CalendarPlan | null
  if (carriedFrom && !carryWaits) {
    const incoming = bill.calendar ?? []
    const carry = carryCalendar(carriedFrom, provider, await readCalendarRows(db, bill.bill_id), incoming, now)
    const pulled = planCalendarPull(provider, bill.bill_id, carry.rows, incoming, bill.change_hash, now)
    const writes = new Map([...carry.writes, ...pulled.writes].map(r => [r.id, r]))
    calendarPlan = { ...pulled, writes: [...writes.values()], changes: [] }
  } else if (carryWaits) {
    calendarPlan = null
  } else {
    calendarPlan = planCalendarPull(provider, bill.bill_id, priorCalendar, bill.calendar, bill.change_hash, now)
    if (existingBillRow && !quietFirst) calendarChanges = calendarPlan.changes
  }
  // --- End change detection ---

  // Upsert core bill row. It writes only while the row is still this
  // provider's: a cutover (or its undo) that landed before this point gave
  // the bill to another provider, and this ingest then writes nothing. One
  // that lands after it leaves the rest of this ingest writing, which the
  // other provider's quiet first ingest clears up (see the carried_from
  // update below).
  const written = await db.insert(bills).values({
    billId:             bill.bill_id,
    changeHash:         bill.change_hash,
    sessionId:          bill.session_id,
    state:              bill.state,
    provider:           provider.id,
    stateId:            bill.state_id,
    billNumber:         bill.bill_number,
    billType:           bill.bill_type,
    billTypeId:         bill.bill_type_id,
    body:               bill.body,
    bodyId:             bill.body_id,
    currentBody:        bill.current_body,
    currentBodyId:      bill.current_body_id,
    title:              bill.title,
    description:        bill.description || null,
    status:             bill.status,
    statusDate:         bill.status_date || null,
    completed:          (bill as any).completed ?? 0,
    pendingCommitteeId: bill.pending_committee_id || null,
    url:                bill.url || null,
    stateLink:          bill.state_link || null,
    progressJson:       bill.progress ? JSON.stringify(bill.progress) : null,
    updatedAt:          now,
    createdAt:          now,
    textsFetchedAt:     now,
    // The change the detail is fetched at (0041): the stub refresh reads the detail as stale once the sync moves past it.
    detailHash:         bill.change_hash,
  }).onConflictDoUpdate({
    target: bills.billId,
    set: {
      // change_hash is written last, after the tenants are told (below): an
      // ingest that fails partway, and runs out of retries, leaves the bill
      // behind its listed hash, so the next sync pass queues it again, and a
      // copy already waiting (BillMessage.forChangeHash) still runs.
      // A bill first inserted from a masterlist (which carries no type) keeps the
      // column default 'B' until this runs, so write the type on every ingest.
      billType:           bill.bill_type,
      billTypeId:         bill.bill_type_id,
      title:              bill.title,
      description:        bill.description || null,
      status:             bill.status,
      statusDate:         bill.status_date || null,
      completed:          (bill as any).completed ?? 0,
      pendingCommitteeId: bill.pending_committee_id || null,
      url:                bill.url || null,
      stateLink:          bill.state_link || null,
      progressJson:       bill.progress ? JSON.stringify(bill.progress) : null,
      currentBody:        bill.current_body,
      currentBodyId:      bill.current_body_id,
      // A cutover's first ingest changes the bill's data without reporting a
      // change, so instances still see it moved and fetch it again.
      // So is a quiet first full ingest, and a change to the bill's subjects alone.
      updatedAt:          detectedChanges.length > 0 || textHashChanged || subjectsChanged || carriedFrom || quietFirst || historyFormChanged ? now : sql`updated_at`,
      // A quiet first full ingest stamps both only once everything below is
      // written (after the roll calls), so one that fails partway is retried
      // as quiet as it began.
      textsFetchedAt:     quietFirst ? null : now,
      detailHash:         quietFirst ? null : holdBackChangeHash ? '' : bill.change_hash,
    },
    setWhere: eq(bills.provider, provider.id),
  }).returning({ billId: bills.billId })
  if (written.length === 0) {
    console.warn(`[processor-ls] bill ${bill.bill_id} changed provider during its ${provider.id} ingest; nothing written`)
    return
  }

  for (const change of [...detectedChanges, ...companionChanges]) {
    await db.insert(billChangeLog).values({
      id:         crypto.randomUUID(),
      billId:     bill.bill_id,
      changeType: change.changeType,
      oldValue:   change.oldValue ?? null,
      newValue:   change.newValue ?? null,
      detail:     change.detail ?? null,
      detectedAt: now,
    })
  }
  await logCalendarChanges(db, bill.bill_id, calendarChanges, now)

  // Replace child rows. The history and its form in one batch (a transaction), so an ingest that
  // fails while writing them leaves both as they were, and its retry compares against those.
  await db.batch([
    db.update(bills).set({ historyForm }).where(and(eq(bills.billId, bill.bill_id), eq(bills.provider, provider.id))),
    db.delete(billHistory).where(eq(billHistory.billId, bill.bill_id)),
    ...(bill.history ?? []).map((h, i) => db.insert(billHistory).values({
      id: crypto.randomUUID(), billId: bill.bill_id,
      date: h.date, action: h.action,
      chamber: h.chamber || null, chamberId: h.chamber_id,
      importance: h.importance, seq: i,
      videoUrl: httpUrl(h.video_url),
    })),
  ])

  await db.delete(billSponsors).where(eq(billSponsors.billId, bill.bill_id))
  for (const s of bill.sponsors ?? []) {
    // Persist the person record embedded on the sponsor. routes/bills resolves
    // sponsor display names by joining bill_sponsors -> people; without this,
    // any state that arrives via keyword sync (rather than a bulk dataset seed)
    // has no people rows and falls back to showing the numeric people_id.
    // Update the display fields on conflict but preserve bio_json, which only
    // the richer bulk/getSessionPeople sources populate (see personRow).
    if (s.people_id) {
      const personValues = personRow(s, bill.state_id ?? null)
      const { peopleId: _omit, ...personUpdate } = personValues
      // A person keeps the provider that first wrote them: set on insert only.
      await db.insert(people).values({ ...personValues, provider: provider.id }).onConflictDoUpdate({
        target: people.peopleId,
        set: personUpdate,
      })
    }
    await db.insert(billSponsors).values({
      id: crypto.randomUUID(), billId: bill.bill_id,
      peopleId: s.people_id || null,
      sponsorTypeId: s.sponsor_type_id,
      sponsorOrder: s.sponsor_order,
      committeeSponsor: (s as any).committee_sponsor ?? 0,
      committeeId: (s as any).committee_id || null,
    })
  }

  // People the measure names besides its sponsors (the members who voted, say): added where central
  // has no row for them, and never written over a row it has, whose fields a sponsor record filled.
  if (bill.people && bill.people.length > 0) {
    await insertMissingPeople(db, bill.people.map(p => ({ ...personRow(p, bill.state_id ?? null), provider: provider.id })))
  }

  await db.delete(billSasts).where(eq(billSasts.billId, bill.bill_id))
  for (const s of bill.sasts ?? []) {
    await db.insert(billSasts).values({
      id: crypto.randomUUID(), billId: bill.bill_id,
      typeId: s.type_id, type: s.type,
      sastBillNumber: s.sast_bill_number, sastBillId: s.sast_bill_id,
    })
  }

  // Through the one writer of bill_subjects, so the stored list is what the next comparison reads.
  await replaceBillSubjects(env.DB, [{ billId: bill.bill_id, subjects: incomingSubjects }], { touch: false })

  // The committees the bill names, before the referrals that point at them.
  await upsertCommittees(db, bill, provider)
  await db.delete(billReferrals).where(eq(billReferrals.billId, bill.bill_id))
  for (const r of bill.referrals ?? []) {
    await db.insert(billReferrals).values({
      id: crypto.randomUUID(), billId: bill.bill_id,
      date: r.date, committeeId: r.committee_id || null,
      chamber: r.chamber || null, chamberId: r.chamber_id || null,
      name: r.name || null,
    })
  }

  // Calendar rows are updated in place, never deleted (lib/billCalendar.ts).
  if (calendarPlan) await writeCalendarRows(db, calendarPlan.writes)

  // The provider's extras. Display only: change detection above never sees
  // them, so an extra changing alone notifies no one.
  await replaceBillExtras(db, bill, provider)

  // Upsert texts — preserve existing r2_key
  for (const t of bill.texts ?? []) {
    // A provider with a preferred copy lists the original's type, and what is stored may be that copy's: the row keeps
    // the type of what is stored, so the next sync doesn't call stored HTML a PDF.
    const stored0 = provider.fetchPreferredText
      ? await db.select({ r2Key: billTexts.r2Key, mime: billTexts.mime }).from(billTexts).where(eq(billTexts.docId, t.doc_id)).get()
      : undefined
    const keepMime = stored0?.r2Key && stored0.mime ? stored0.mime : t.mime
    await db.insert(billTexts).values({
      docId: t.doc_id, billId: bill.bill_id,
      date: t.date, type: t.type, typeId: t.type_id,
      mime: t.mime, mimeId: t.mime_id,
      url: t.url || null, stateLink: t.state_link || null,
      textSize: t.text_size || null, textHash: keptHashes.get(t.doc_id) ?? (t.text_hash || null),
      altBillText: t.alt_bill_text ?? 0,
      altMime: t.alt_mime || null, altMimeId: t.alt_mime_id || null,
      altStateLink: t.alt_state_link || null,
      altTextSize: t.alt_text_size || null, altTextHash: t.alt_text_hash || null,
    }).onConflictDoUpdate({
      target: billTexts.docId,
      set: {
        date: t.date, type: t.type,
        mime: keepMime, stateLink: t.state_link || null,
        textSize: t.text_size || null, textHash: keptHashes.get(t.doc_id) ?? (t.text_hash || null),
        altBillText: t.alt_bill_text ?? 0,
        altStateLink: t.alt_state_link || null,
      },
    })

    // Download text if not already in R2
    const stored = await db.select({ r2Key: billTexts.r2Key })
      .from(billTexts).where(eq(billTexts.docId, t.doc_id)).get()
    if ((forceTextRefetch || !stored?.r2Key) && t.state_link && !refetchedDocs.has(t.doc_id) && !keptHashes.has(t.doc_id)) {
      const got = await downloadTextToR2(bill.bill_id, t.doc_id, t.state_link, t.mime, provider, env, db, t.text_size ?? null, t.text_hash ?? null)
      if (got && got.retyped) retypedTexts = true
    }
  }
  // The bill row is written before its texts, so a text that changed type moves updated_at now (see downloadTextToR2).
  if (retypedTexts) await db.update(bills).set({ updatedAt: now }).where(eq(bills.billId, bill.bill_id))

  // Upsert supplements
  for (const s of bill.supplements ?? []) {
    await db.insert(billSupplements).values({
      supplementId:   s.supplement_id,
      billId:         bill.bill_id,
      date:           s.date || null,
      typeId:         s.type_id,
      type:           s.type || null,
      title:          s.title || null,
      description:    s.description || null,
      mime:           s.mime || null,
      url:            s.url || null,
      stateLink:      s.state_link || null,
      supplementSize: s.supplement_size || null,
      supplementHash: s.supplement_hash || null,
    }).onConflictDoUpdate({
      target: billSupplements.supplementId,
      set: {
        date:           s.date || null,
        typeId:         s.type_id,
        type:           s.type || null,
        title:          s.title || null,
        description:    s.description || null,
        mime:           s.mime || null,
        url:            s.url || null,
        stateLink:      s.state_link || null,
        supplementSize: s.supplement_size || null,
        supplementHash: s.supplement_hash || null,
      },
    })
  }

  // Upsert amendments
  for (const a of bill.amendments ?? []) {
    await db.insert(billAmendments).values({
      amendmentId:   a.amendment_id,
      billId:        bill.bill_id,
      adopted:       a.adopted ?? 0,
      chamber:       a.chamber || null,
      date:          a.date || null,
      title:         a.title || null,
      description:   a.description || null,
      mime:          a.mime || null,
      url:           a.url || null,
      stateLink:     a.state_link || null,
      amendmentSize: a.amendment_size || null,
      amendmentHash: a.amendment_hash || null,
    }).onConflictDoUpdate({
      target: billAmendments.amendmentId,
      set: {
        adopted:       a.adopted ?? 0,
        chamber:       a.chamber || null,
        date:          a.date || null,
        title:         a.title || null,
        description:   a.description || null,
        mime:          a.mime || null,
        url:           a.url || null,
        stateLink:     a.state_link || null,
        amendmentSize: a.amendment_size || null,
        amendmentHash: a.amendment_hash || null,
      },
    })
  }

  // Upsert roll calls (vote summaries from getBill). Per-legislator vote rows
  // (roll_call_votes) would cost a getRollCall call each, so for LegiScan they
  // come from the weekly vote-dataset load instead (cron/vote-datasets.ts).
  // Providers whose records carry them inline, such as DC LIMS, set member_votes.
  const memberVotes: RollCallMemberVotes[] = []
  for (const v of bill.votes ?? []) {
    await db.insert(rollCalls).values({
      rollCallId:  v.roll_call_id,
      billId:      bill.bill_id,
      date:        v.date,
      description: v.desc || null,
      yea:         v.yea ?? 0,
      nay:         v.nay ?? 0,
      nv:          v.nv ?? 0,
      absent:      v.absent ?? 0,
      total:       v.total ?? 0,
      passed:      v.passed ?? 0,
      chamber:     v.chamber || null,
      chamberId:   v.chamber_id ?? null,
      url:         v.url || null,
      stateLink:   v.state_link || null,
    }).onConflictDoUpdate({
      target: rollCalls.rollCallId,
      set: {
        date:        v.date,
        description: v.desc || null,
        yea:         v.yea ?? 0,
        nay:         v.nay ?? 0,
        nv:          v.nv ?? 0,
        absent:      v.absent ?? 0,
        total:       v.total ?? 0,
        passed:      v.passed ?? 0,
        chamber:     v.chamber || null,
        chamberId:   v.chamber_id ?? null,
        url:         v.url || null,
        stateLink:   v.state_link || null,
      },
    })

    if (v.member_votes) {
      memberVotes.push({
        rollCallId: v.roll_call_id,
        // A vote whose member the provider couldn't resolve has no person to
        // show it under (the bill API skips those), so it isn't stored.
        votes: v.member_votes.filter(mv => mv.people_id != null)
          .map(mv => ({ peopleId: mv.people_id!, voteId: mv.vote_id, voteText: mv.vote_text })),
      })
    }
  }
  // A provider that says its measure carries every roll call (`replacesRollCalls`):
  // roll calls it no longer names (a re-keyed id, a vote it now leaves out)
  // don't stay beside the new.
  if (provider.replacesRollCalls && bill.votes) await deleteOtherRollCalls(env.DB, bill.bill_id, provider.id, bill.votes.map(v => v.roll_call_id))
  // One write for every member vote of the bill: a Virginia budget bill has
  // thousands, and one query each would pass D1's per-invocation query limit.
  if (memberVotes.length > 0) await writeMemberVotes(env.DB, memberVotes, { replace: true })

  if (quietFirst) {
    await db.update(bills)
      .set({ textsFetchedAt: now, detailHash: holdBackChangeHash ? '' : bill.change_hash })
      .where(and(eq(bills.billId, bill.bill_id), eq(bills.provider, provider.id)))
  }

  // Only once everything above is written does a cutover's first ingest stop
  // being one, so an ingest that fails partway is retried as quiet as it began.
  // An undo that landed after this ingest's upsert gave the bill back to its
  // previous provider while this one kept writing: the bill now holds this
  // provider's data, so it is carried from this provider, and the previous
  // one's next ingest is the quiet one that replaces it.
  if (carriedFrom) {
    const stillOurs = sql`${bills.provider} = ${provider.id}`
    await db.update(bills)
      .set(carryWaits
        ? {
            carriedFrom: sql`CASE WHEN ${stillOurs} THEN ${bills.carriedFrom} ELSE ${provider.id} END`,
            carriedWaits: sql`CASE WHEN ${stillOurs} THEN COALESCE(${bills.carriedWaits}, 0) + 1 ELSE NULL END`,
            // A wait for the calendar is no failure: the try this run counted goes back, so the
            // bill is picked again in its turn and only failed runs can give it up (#836).
            ...(opts.triedFirst ? {
              firstIngestTries: sql`CASE WHEN ${stillOurs} THEN MAX(COALESCE(${bills.firstIngestTries}, 0) - 1, 0) ELSE ${bills.firstIngestTries} END`,
            } : {}),
          }
        : { carriedFrom: sql`CASE WHEN ${stillOurs} THEN NULL ELSE ${provider.id} END`, carriedWaits: null })
      .where(and(eq(bills.billId, bill.bill_id), eq(bills.carriedFrom, existingBillRow!.carriedFrom!)))
  }

  const calendarBlock: CalendarBlock | undefined = calendarPlan ? {
    events: calendarBlockEvents(provider, calendarPlan.live, await calendarCoverage(db, provider, bill.bill_id, calendarPlan.live)),
    changes: calendarChanges,
  } : undefined
  await notifyTenants(bill.bill_id, env, db, now, forceMetadata, forceAI, detectedChanges, calendarBlock, interactive, matchProvenance, requester)

  // Only now is the bill at this change (see the upsert above).
  await db.update(bills).set({ changeHash: holdBackChangeHash ? '' : bill.change_hash })
    .where(and(eq(bills.billId, bill.bill_id), eq(bills.provider, provider.id)))
}

/**
 * A sync pass listed the bill with `pullHash`, the change hash of the pull its
 * missing calendar entries were missing from: count one more pull, cancel what
 * that makes two, and tell instances. Calls no provider.
 */
async function recheckCalendar(billId: number, pullHash: string, provider: Provider, env: Env, db: Db): Promise<void> {
  const bill = await db.select({ changeHash: bills.changeHash }).from(bills).where(eq(bills.billId, billId)).get()
  // The bill has moved on since the pass listed it, and its ingest pulls it fresh.
  if (bill?.changeHash !== pullHash) return
  const now = nowDb()
  const prior = await readCalendarRows(db, billId)
  // Nothing was missing from the pull with this hash.
  if (!prior.some(r => r.missedHash === pullHash)) return
  const plan = planCalendarRecheck(provider, prior, pullHash, now)
  if (plan.writes.length > 0) {
    await writeCalendarRows(db, plan.writes)
    await logCalendarChanges(db, billId, plan.changes, now)
  }
  // Sent even when there is nothing new to write: a retried recheck whose
  // first try wrote its rows and then failed to reach instances must still
  // reach them, and instances reconcile the same block idempotently.
  await notifyTenants(billId, env, db, now, false, false, [], {
    events: calendarBlockEvents(provider, plan.live, await calendarCoverage(db, provider, billId, plan.live)),
    changes: plan.changes,
  })
}

/**
 * A browser-like User-Agent for state-site document fetches.
 *
 * Several legislature sites content-negotiate on User-Agent and answer
 * non-browser clients with their JavaScript app shell — HTTP 200, and
 * `content-type: text/html` even for a URL ending in `.pdf`. Indiana's
 * iga.in.gov does exactly this: a bare fetch of a bill PDF returns 691 bytes of
 * "You need to enable JavaScript to run this app", while the same URL with a
 * plausible browser UA returns the real 180KB PDF. The UA has to look real —
 * a truncated `Mozilla/5.0 Chrome/140.0` still gets the shell.
 */
const TEXT_FETCH_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

/**
 * Decide whether a fetched payload is plausibly the document we asked for.
 * Returns null when it looks fine, or a short human-readable reason when it
 * does not.
 *
 * This exists because "HTTP 200" is not evidence of success. The bot-wall case
 * above returned 200 with a tiny HTML body under a `.pdf` URL, we stored it, and
 * the tenant then handed it to Gemini as a PDF — which failed with "The document
 * has no pages" for every Indiana bill. Storing an r2_key for that payload is
 * worse than storing nothing, because the download path only retries texts
 * `WHERE r2_key IS NULL`, so the bad object is sticky.
 */
export function validateTextPayload(
  body: ArrayBuffer,
  mime: string,
  declaredSize: number | null,
): string | null {
  const bytes = new Uint8Array(body)
  if (bytes.byteLength === 0) return 'empty response body'

  if (mime.includes('pdf') && !startsWithPdfMagic(bytes)) {
    const peek = new TextDecoder('latin1').decode(bytes.slice(0, 60)).replace(/\s+/g, ' ')
    return `expected a PDF, got ${JSON.stringify(peek)}`
  }

  // A body far smaller than LegiScan's declared size is the generic shape of an
  // error/interstitial page standing in for the document. Only applied when the
  // declared size is big enough for the ratio to mean something.
  if (declaredSize && declaredSize > 4096 && bytes.byteLength * 4 < declaredSize) {
    return `body far smaller than declared size (${bytes.byteLength} vs ${declaredSize} bytes)`
  }

  // Illinois serves a ~64KB page in place of any bill above a size threshold,
  // a plausible size for a bill that the ratio above cannot catch. HTML only,
  // and only for bodies small enough to be that page, so a multi-megabyte bill
  // is never decoded just to look for the phrase.
  if (!mime.includes('pdf') && bytes.byteLength <= INTERSTITIAL_SCAN_LIMIT_BYTES) {
    const text = new TextDecoder('latin1').decode(bytes)
    if (ILLINOIS_TOO_LARGE_MARKER.test(text)) {
      return `a "too large to display" interstitial page instead of the document (${bytes.byteLength} bytes)`
    }
  }

  return null
}

/** ILGA's wording, specific enough that a bill discussing "too large" cannot match. */
const ILLINOIS_TOO_LARGE_MARKER = /full text of the file you requested is too large for display/i

/** The Illinois interstitial is ~64KB; anything past this is a real document. */
const INTERSTITIAL_SCAN_LIMIT_BYTES = 256 * 1024

/**
 * Can this URL name a specific document version?
 *
 * A fragment is never transmitted to the server, so a link that selects a
 * version with one cannot fetch that version — the server answers with
 * whatever is current. California's leginfo does exactly this
 * (`...billTextClient.xhtml?bill_id=...#99INT`), which is why every stored CA
 * document held whatever was current on the day we fetched it, and why two
 * different doc_ids for the same bill came back byte-identical.
 *
 * This keys on the URL, not the state. A state that adopts the same pattern is
 * handled without a code change.
 */
export function isVersionAddressable(stateLink: string): boolean {
  return !stateLink.includes('#')
}

async function downloadTextToR2(
  billId: number,
  docId: number,
  stateLink: string,
  declaredMime: string,
  provider: Provider,
  env: Env,
  db: Db,
  declaredSize: number | null = null,
  declaredHash: string | null = null,
  /** A refetch for a changed hash: the copy goes under a key naming it, and the row takes the hash with the key. */
  newVersion: string | null = null,
): Promise<false | { retyped: boolean }> {
  let mime = declaredMime
  const attemptedAt = nowDb()

  // Attempt 0: the provider's preferred copy of the text, when it has one (GovInfo's XML, rendered). The stored row
  // may already say that copy's type, so the link's own extension names the original's.
  let body: ArrayBuffer | null = null
  let failure: string | null = null
  if (provider.fetchPreferredText) {
    if (/\.pdf(?:[?#]|$)/i.test(stateLink)) mime = 'application/pdf'
    try {
      const doc = await provider.fetchPreferredText({ docId, stateLink }, providerContext(provider, env, db))
      const invalid = doc ? validateTextPayload(doc.bytes, doc.mime || 'text/html', null) : null
      if (doc && !invalid) {
        body = doc.bytes
        mime = doc.mime || 'text/html'
      } else if (invalid) {
        console.warn(`[processor-ls] doc ${docId}: the ${provider.id} preferred copy was refused (${invalid}); using state_link`)
      }
    } catch (err) {
      console.warn(`[processor-ls] doc ${docId}: the ${provider.id} preferred copy threw (${errorText(err)}); using state_link`)
    }
  }
  const preferred = body !== null

  const ext = mime.includes('pdf') ? 'pdf' : 'html'
  const r2Key = newVersion
    ? `bills/legiscan-${billId}/texts/${docId}-${newVersion.replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}.${ext}`
    : `bills/legiscan-${billId}/texts/${docId}.${ext}`

  // Attempt 1: the state's own link, with a browser UA.
  let contentType = ext === 'pdf' ? 'application/pdf' : preferred ? 'text/html; charset=utf-8' : 'text/html'

  if (preferred) {
    // Already in hand.
  } else if (!isVersionAddressable(stateLink)) {
    failure = 'state_link selects its version with a fragment, which the server never sees'
  } else try {
    const res = await safeFetch(stateLink, { headers: { 'user-agent': TEXT_FETCH_UA } })
    if (!res.ok) {
      failure = `state_link HTTP ${res.status}`
    } else {
      const candidate = await res.arrayBuffer()
      const invalid = validateTextPayload(candidate, mime, declaredSize)
      if (invalid) {
        failure = `state_link returned ${invalid}`
      } else {
        body = candidate
        contentType = res.headers.get('content-type') ?? contentType
      }
    }
  } catch (err) {
    failure = `state_link fetch threw: ${err instanceof Error ? err.message : String(err)}`
  }

  // Attempt 2: the provider's own copy, when it keeps one (LegiScan's
  // getBillText). That can cost an API call per document, so it only runs when
  // the direct fetch produced nothing usable. The provider is the bill's own,
  // so it is only ever asked for documents it issued.
  if (!body && provider.fetchDocument) {
    console.warn(`[processor-ls] doc ${docId}: ${failure} — falling back to the ${provider.id} copy`)
    try {
      const doc = await provider.fetchDocument(docId, providerContext(provider, env, db))
      const invalid = validateTextPayload(doc.bytes, doc.mime || mime, doc.size ?? declaredSize)
      if (invalid) {
        failure = `${failure}; ${provider.id} copy also returned ${invalid}`
      } else if (declaredHash && await md5Hex(doc.bytes) !== declaredHash) {
        // The provider's copy is byte-exact what it catalogued, so a mismatch
        // means we did not get the document we asked for. Deliberately NOT
        // applied to the state_link path: a live page never reproduces this
        // hash, even when it is the correct version.
        failure = `${failure}; ${provider.id} copy hash mismatch against text_hash`
      } else {
        body = doc.bytes
        contentType = doc.mime || contentType
        failure = null
      }
    } catch (err) {
      failure = `${failure}; ${provider.id} copy threw: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  if (!body) {
    // Record the failure instead of leaving the row indistinguishable from
    // "not downloaded yet" — that ambiguity is what let 40 unreadable Indiana
    // bills look like they had simply never been processed.
    console.error(`[processor-ls] giving up on doc ${docId}: ${failure}`)
    await db.update(billTexts)
      .set({ fetchError: failure, fetchAttemptedAt: attemptedAt })
      .where(eq(billTexts.docId, docId))
    return false
  }
  const before = await db.select({ r2Key: billTexts.r2Key }).from(billTexts).where(eq(billTexts.docId, docId)).get()

  // Server often omits charset; sniff from HTML meta tag so browsers decode correctly
  if (ext === 'html' && !contentType.includes('charset')) {
    const peek = new TextDecoder('latin1').decode(body.slice(0, 2048))
    const m = peek.match(/charset=["']?([^"'\s;>]+)/i)
    if (m) contentType = `text/html; charset=${m[1]}`
  }
  await env.BILLS_BUCKET.put(r2Key, body, {
    httpMetadata: { contentType },
  })
  await db.update(billTexts)
    .set({
      r2Key, fetchError: null, fetchAttemptedAt: attemptedAt, ...(newVersion ? { textHash: newVersion } : {}),
      // What is stored is the copy's type, whichever copy it is.
      ...(provider.fetchPreferredText ? (ext === 'pdf' ? { mime: 'application/pdf', mimeId: 2 } : { mime: 'text/html', mimeId: 1 }) : {}),
    })
    .where(eq(billTexts.docId, docId))
  // A copy of another type than the one stored (HTML for a PDF, or the reverse) lives under another key: the old
  // object is orphaned once the row points at the new one, and instances, which read the type from the row, must
  // fetch the bill again to hear of it.
  const extOf = (key: string) => /\.pdf$/.test(key) ? 'pdf' : 'html'
  const retyped = !!before?.r2Key && extOf(before.r2Key) !== ext
  if (before?.r2Key && before.r2Key !== r2Key) await env.BILLS_BUCKET.delete(before.r2Key).catch(() => {})
  return { retyped }
}

/**
 * MD5 of a byte buffer, hex-encoded.
 *
 * `crypto.subtle.digest('MD5', …)` is a Cloudflare extension — it is not in the
 * documented algorithm table but works in workerd and typechecks. Verified:
 * md5("abc") === "900150983cd24fb0d6963f7d28e17f72".
 */
async function md5Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('MD5', bytes)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

async function notifyTenants(
  billId: number,
  env: Env,
  db: Db,
  now: string,
  forceMetadata = false,
  forceAI = false,
  changes: ChangeRecord[] = [],
  calendar?: CalendarBlock,
  interactive = false,
  matchProvenance?: Record<string, MatchProvenance>,
  requester?: string,
): Promise<void> {
  const matchingTenants = await db
    .select({ tenantId: billTenants.tenantId, matchType: billTenants.matchType, queueId: tenants.queueId })
    .from(billTenants)
    .leftJoin(tenants, eq(tenants.tenantId, billTenants.tenantId))
    .where(and(eq(billTenants.billId, billId), deliverableLink(tenants.coverageStartYear)))
    .all()

  for (const t of matchingTenants) {
    const body: NotificationMessage = {
      tenantId: t.tenantId,
      billId: toHandle(billId),
      forceMetadata,
      // A force is asked on behalf of an instance the bill matches (a promotion, a bulk seed), and every
      // linked instance gets this delivery. On one the bill didn't match, the force would run the model
      // on a bill nobody there tracks, or, while the bill has no text yet, record an attempt that its AI
      // heal retries to the cap and then reports as stalled for good. An instance retries its own pulled
      // companions itself (the heal, with `groupAnalysis`), so nothing here needs to force them.
      forceAI: forceAI && t.matchType != null && (requester === undefined || t.tenantId === requester),
      matchType: (t.matchType ?? null) as 'keyword' | 'manual' | null,
      // Each instance gets only its own declaration, and none when the
      // message brings it no new match.
      ...(matchProvenance?.[t.tenantId] ? { matchProvenance: matchProvenance[t.tenantId] } : {}),
      // The priority tier is the requester's too: it costs the instance that gets it.
      ...(interactive && (requester === undefined || t.tenantId === requester) ? { interactive: true as const } : {}),
      ...(changes.length > 0 ? {
        changes: changes.map(c => ({ ...c, detectedAt: now })),
      } : {}),
      ...(calendar && (calendar.events.length > 0 || calendar.changes.length > 0) ? { calendar } : {}),
    }
    // Binding-first (existing tenants unchanged); HTTP fallback by queue_id for
    // tenants onboarded without a static binding.
    const outcome = await deliverToTenant(env, t.tenantId, t.queueId ?? null, body)
    if (outcome === 'dropped') {
      console.error(
        `[processor-ls] dropped bill ${billId} for tenant ${t.tenantId}: ` +
        `no queue binding and no queue_id (add a binding or re-register the tenant)`,
      )
    }
  }

  if (matchingTenants.length > 0) {
    await db.update(billTenants)
      .set({ notifiedAt: now })
      .where(eq(billTenants.billId, billId))
  }
}
