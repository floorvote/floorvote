import { Hono } from 'hono'
import { drizzle } from 'drizzle-orm/d1'
import { eq, and, desc, inArray, isNull, sql } from 'drizzle-orm'
import * as schema from '../db/schema'
import { secretsMatch } from '../lib/auth'
import { textCacheKey, getCachedText, putCachedText } from '../lib/billTextCache'
import { pdfStreamOrNull, startsWithPdfMagic } from '../lib/storedPdf'
import { decodeStoredHtml } from '../lib/decodeHtml'
import { resolveItemDate } from '../lib/itemDate'
import { HANDLE_FORM_HEADER, parseHandle, readsNeutralHandles, toTenantHandle } from '../lib/billHandle'
import { DEFAULT_PROVIDER_ID, findProvider, getProvider } from '../providers'
import { ownerOfState } from '../lib/stateProviders'
import { relationshipKind, statusFields, titleCompanionKey, vocabularyLabels, type StatusFields } from '../lib/vocabulary'
import { statusAsOf } from '../lib/statusAsOf'
import { billExtrasDetail } from '../lib/billExtras'
import { calendarKind } from '../lib/billCalendar'
import { calendarCoverage } from '../lib/bodyEvents'
import { providerCapabilities } from '../lib/capabilities'
import { billReferralDetails, pendingCommittee } from '../lib/committees'
import { refreshStaleStub } from '../lib/stubRefresh'
import { httpUrl } from '../../../shared/httpUrl'
import { parseBio, profileUrlOf } from '../lib/people'
import type { Env } from '../types'
import { errorText } from '../../../shared/errorText'

export const billsRoutes = new Hono<{ Bindings: Env }>()

/**
 * The newest text we hold a copy of: latest date, then highest doc id. Dates are
 * whole days, so same-day versions tie, and providers mint doc ids in issue
 * order. Every route that reads "the" text uses this, so the hash sent to
 * instances and the text AI reads are the same version.
 */
function newestStoredText<T extends { date: string; docId: number; r2Key: string | null }>(texts: T[]): T | undefined {
  return texts
    .filter(t => t.r2Key)
    .sort((a, b) => b.date.localeCompare(a.date) || b.docId - a.docId)[0]
}

billsRoutes.use('*', async (c, next) => {
  if (!(await secretsMatch(c.req.header('x-admin-secret'), c.env.ADMIN_SECRET))) {
    return c.json({ error: 'unauthorized' }, 401)
  }
  return next()
})

billsRoutes.get('/sessions', async (c) => {
  const state = c.req.query('state')?.toUpperCase()
  if (!state) return c.json({ error: 'state is required' }, 400)
  const db = drizzle(c.env.DB, { schema })
  const sessions = await db
    .select({
      sessionId:   schema.sessions.sessionId,
      sessionName: schema.sessions.sessionName,
      // Unique within the state (an index guarantees it), or null for a
      // session written since the last cron tick.
      slug:        schema.sessions.slug,
      state:       schema.sessions.state,
      yearStart:   schema.sessions.yearStart,
      yearEnd:     schema.sessions.yearEnd,
    })
    .from(schema.sessions)
    .where(eq(schema.sessions.state, state))
    .all()
  return c.json({ sessions })
})

// Labels for a state's statuses, bill types, and event types, and its
// display details, from the vocabulary of the provider that owns the state
// (state_providers). They carry no explainers. Registered
// before GET /:id.
billsRoutes.get('/labels', async (c) => {
  const state = c.req.query('state')?.toUpperCase()
  if (!state || !/^[A-Z]{2}$/.test(state)) return c.json({ error: 'state is required' }, 400)
  const db = drizzle(c.env.DB, { schema })
  const provider = findProvider(await ownerOfState(db, state)) ?? getProvider(DEFAULT_PROVIDER_ID)
  const capabilities = providerCapabilities(provider)
  return c.json({
    state,
    ...vocabularyLabels(provider),
    // Whether the state's provider publishes the legislature's own calendar
    // (body events: hearings without bills), and the state's other capabilities.
    hasEvents: capabilities.bodyEvents,
    capabilities,
  })
})

// Bulk rich-data lookup for the tenant data export. Returns amendments,
// supplements, and roll-call votes for a batch of bill ids in a few indexed
// `WHERE bill_id IN (...)` queries — far cheaper than one /bills/:id full-detail
// call per bill. Registered before GET /:id (different method, no conflict).
billsRoutes.post('/rich-batch', async (c) => {
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>))
  const rawIds = Array.isArray((body as { ids?: unknown }).ids) ? (body as { ids: unknown[] }).ids : []
  const numericIds = [...new Set(
    rawIds
      .map(id => parseHandle(String(id)))
      .filter((n): n is number => n !== null),
  )]

  type Rich = {
    amendments: Array<Record<string, unknown>>
    supplements: Array<Record<string, unknown>>
    votes: Array<Record<string, unknown>>
  }
  const byId: Record<string, Rich> = {}
  for (const id of numericIds) byId[String(id)] = { amendments: [], supplements: [], votes: [] }

  if (numericIds.length > 0) {
    const db = drizzle(c.env.DB, { schema })
    // Session year range per bill, for inferring year-less embedded dates.
    const sessionByBill: Record<number, { yearStart: number | null; yearEnd: number | null }> = {}
    for (let i = 0; i < numericIds.length; i += 90) {
      const ids = numericIds.slice(i, i + 90)
      const rows = await db.select({
        billId:    schema.bills.billId,
        yearStart: schema.sessions.yearStart,
        yearEnd:   schema.sessions.yearEnd,
      })
        .from(schema.bills)
        .leftJoin(schema.sessions, eq(schema.bills.sessionId, schema.sessions.sessionId))
        .where(inArray(schema.bills.billId, ids))
        .all()
      for (const r of rows) sessionByBill[r.billId] = { yearStart: r.yearStart ?? null, yearEnd: r.yearEnd ?? null }
    }
    // Chunk to stay well under SQLite's bound-parameter limit on large pages.
    for (let i = 0; i < numericIds.length; i += 90) {
      const ids = numericIds.slice(i, i + 90)
      const [amendmentRows, supplementRows, rollCalls] = await Promise.all([
        db.select().from(schema.billAmendments).where(inArray(schema.billAmendments.billId, ids)).orderBy(schema.billAmendments.date).all(),
        db.select().from(schema.billSupplements).where(inArray(schema.billSupplements.billId, ids)).all(),
        db.select().from(schema.rollCalls).where(inArray(schema.rollCalls.billId, ids)).all(),
      ])
      for (const a of amendmentRows) {
        const yrs = sessionByBill[a.billId] ?? {}
        const { dateResolved, dateInferred } = resolveItemDate(a.date, a.description ?? a.title, yrs)
        byId[String(a.billId)]?.amendments.push({
          amendmentId: a.amendmentId, adopted: a.adopted === 1, chamber: a.chamber ?? null,
          date: a.date ?? null, dateResolved, dateInferred, title: a.title ?? null, description: a.description ?? null,
          mime: a.mime ?? null, url: a.url ?? null, stateLink: a.stateLink ?? null,
        })
      }
      for (const s of supplementRows) {
        const yrs = sessionByBill[s.billId] ?? {}
        const { dateResolved, dateInferred } = resolveItemDate(s.date, s.description ?? s.title, yrs)
        byId[String(s.billId)]?.supplements.push({
          supplementId: s.supplementId, typeId: s.typeId ?? 0, type: s.type ?? '',
          date: s.date ?? null, dateResolved, dateInferred, title: s.title ?? null, description: s.description ?? null,
          mime: s.mime ?? null, url: s.url ?? null, stateLink: s.stateLink ?? null,
        })
      }
      for (const rc of rollCalls) {
        byId[String(rc.billId)]?.votes.push({
          id: String(rc.rollCallId), motionText: rc.description, date: rc.date,
          result: rc.passed ? 'pass' : 'fail', chamber: rc.chamber,
          counts: [
            { option: 'yes', value: rc.yea },
            { option: 'no', value: rc.nay },
            { option: 'not voting', value: rc.nv },
            { option: 'absent', value: rc.absent },
          ],
        })
      }
    }
  }

  return c.json({ byId })
})

/** A stored record's JSON, or null when it isn't JSON. */
function parseRecord(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

/** The most bills one `status-as-of` call reads, so each call is one bounded query. */
const STATUS_AS_OF_MAX = 100

// Where each of a batch of bills stood on a calendar day: whether it had been
// introduced by then (its earliest action is on or before the day), and the
// status it held, in the words the bill route sends (label, stage, rank), or
// null when that can't be read from what central stores (lib/statusAsOf.ts).
// It sends no date after the day: a later introduction is a yes or no. Read
// only. A dated demo instance calls it once, when it is built, to set its
// stored bills to its date. Registered before GET /:id (different method).
billsRoutes.post('/status-as-of', async (c) => {
  const body = await c.req.json().catch(() => ({})) as { ids?: unknown; date?: unknown }
  const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : null
  if (!date) return c.json({ error: 'date must be YYYY-MM-DD' }, 400)
  const rawIds = Array.isArray(body.ids) ? body.ids : []
  if (rawIds.length > STATUS_AS_OF_MAX) return c.json({ error: `at most ${STATUS_AS_OF_MAX} ids` }, 400)
  const numericIds = [...new Set(rawIds.map(id => parseHandle(String(id))).filter((n): n is number => n !== null))]

  type AsOf = {
    /** Whether the bill's earliest action is after the day. Null: it has no dated action. */
    introducedAfter: boolean | null
    status: (StatusFields & { statusDate: string }) | null
    /** For a stub placed from its stored record (#1150): the newest action on or before the day, or null for none. Absent otherwise. */
    lastAction?: { date: string; text: string } | null
  }
  const byId: Record<string, AsOf> = {}
  if (numericIds.length > 0) {
    const db = drizzle(c.env.DB, { schema })
    const [rows, firsts] = await Promise.all([
      db.select({
        billId: schema.bills.billId, provider: schema.bills.provider, status: schema.bills.status,
        statusDate: schema.bills.statusDate, progressJson: schema.bills.progressJson,
      }).from(schema.bills).where(inArray(schema.bills.billId, numericIds)).all(),
      db.select({ billId: schema.billHistory.billId, first: sql<string | null>`min(substr(${schema.billHistory.date}, 1, 10))` })
        .from(schema.billHistory)
        .where(and(inArray(schema.billHistory.billId, numericIds), sql`${schema.billHistory.date} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'`))
        .groupBy(schema.billHistory.billId).all(),
    ])
    const firstAction = new Map(firsts.map(f => [f.billId, f.first]))
    // A stub with no history is placed from the compact record its provider stores for it, for a provider that reads one.
    // A bill with history reads the record too, for its status alone and only when nothing else gives it (below).
    const readable = rows.filter(r => findProvider(r.provider)?.asOfRecord).map(r => r.billId)
    const records = new Map((readable.length === 0 ? [] : await db.select({ billId: schema.providerRecords.billId, provider: schema.providerRecords.provider, rawJson: schema.providerRecords.rawJson })
      .from(schema.providerRecords).where(inArray(schema.providerRecords.billId, readable)).all()).map(r => [r.billId, r]))
    for (const row of rows) {
      const provider = findProvider(row.provider) ?? getProvider(DEFAULT_PROVIDER_ID)
      // Only the record the bill's own provider wrote.
      const stored = records.get(row.billId)
      const fromRecord = stored && stored.provider === row.provider ? provider.asOfRecord?.(parseRecord(stored.rawJson), date) : null
      if (fromRecord && !firstAction.has(row.billId)) {
        byId[String(row.billId)] = {
          introducedAfter: fromRecord.introducedAfter,
          status: fromRecord.status ? { ...statusFields(provider, fromRecord.status.status), statusDate: fromRecord.status.statusDate } : null,
          ...(fromRecord.lastAction !== undefined ? { lastAction: fromRecord.lastAction } : {}),
        }
        continue
      }
      const first = firstAction.get(row.billId) ?? null
      // A stub whose detail was fetched keeps its record, and central keeps no dated progress for it: when its
      // status moved after the day, the record's dated progress is the only reading. Never for a bill whose
      // history starts after the day.
      const held = statusAsOf(provider, row, date) ?? (first !== null && first <= date ? fromRecord?.status ?? null : null)
      byId[String(row.billId)] = {
        introducedAfter: first === null ? null : first > date,
        status: held ? { ...statusFields(provider, held.status), statusDate: held.statusDate } : null,
      }
    }
  }
  return c.json({ date, byId })
})

billsRoutes.get('/:id', async (c) => {
  const rawId = c.req.param('id')
  const numeric = parseHandle(rawId)
  if (numeric === null) return c.json({ error: 'invalid bill id' }, 400)

  const db = drizzle(c.env.DB, { schema })

  const bill = await db.select().from(schema.bills).where(eq(schema.bills.billId, numeric)).get()
  if (!bill) return c.json({ error: 'not found' }, 404)
  // An instance's bill page sends `view`. A stale stub's detail is refreshed in
  // the background (lib/stubRefresh.ts), and this answer doesn't wait for it.
  // Other reads, such as an instance storing a delivery, never refresh.
  if (c.req.query('view') !== undefined) {
    c.executionCtx.waitUntil(refreshStaleStub(db, c.env.INGESTOR_QUEUE, bill)
      .catch(err => console.error(`[stub-refresh] failed for bill ${bill.billId}`, errorText(err), err)))
  }
  // The provider that wrote the bill, for its vocabulary.
  const provider = findProvider(bill.provider) ?? getProvider(DEFAULT_PROVIDER_ID)

  const session = bill.sessionId
    ? await db.select({
        sessionName: schema.sessions.sessionName,
        slug:        schema.sessions.slug,
        yearStart:   schema.sessions.yearStart,
        yearEnd:     schema.sessions.yearEnd,
      })
        .from(schema.sessions).where(eq(schema.sessions.sessionId, bill.sessionId)).get()
    : null

  const [history, sponsorRows, texts, sasts, rollCalls, calendarEntries, supplementRows, subjectRows, amendmentRows, memberVoteRows, extras, committee, referrals] = await Promise.all([
    db.select().from(schema.billHistory).where(eq(schema.billHistory.billId, numeric)).all(),
    db.select({
      id: schema.billSponsors.id,
      peopleId: schema.billSponsors.peopleId,
      sponsorTypeId: schema.billSponsors.sponsorTypeId,
      sponsorOrder: schema.billSponsors.sponsorOrder,
      name: schema.people.name,
      party: schema.people.party,
      role: schema.people.role,
      bioJson: schema.people.bioJson,
      ballotpedia: schema.people.ballotpedia,
      personProvider: schema.people.provider,
    })
      .from(schema.billSponsors)
      .leftJoin(schema.people, eq(schema.billSponsors.peopleId, schema.people.peopleId))
      .where(eq(schema.billSponsors.billId, numeric))
      .all(),
    db.select().from(schema.billTexts).where(eq(schema.billTexts.billId, numeric)).all(),
    db.select().from(schema.billSasts).where(eq(schema.billSasts.billId, numeric)).all(),
    db.select().from(schema.rollCalls).where(eq(schema.rollCalls.billId, numeric)).all(),
    // Cancelled entries keep their rows, but aren't on the bill's calendar.
    db.select().from(schema.billCalendar)
      .where(and(eq(schema.billCalendar.billId, numeric), isNull(schema.billCalendar.cancelledAt))).all(),
    db.select().from(schema.billSupplements).where(eq(schema.billSupplements.billId, numeric)).all(),
    db.select().from(schema.billSubjects).where(eq(schema.billSubjects.billId, numeric)).all(),
    db.select().from(schema.billAmendments).where(eq(schema.billAmendments.billId, numeric)).orderBy(schema.billAmendments.date).all(),
    // Each legislator's vote on this bill's roll calls, in one query joined
    // through roll_calls by bill id (no roll call id list, so no chunking).
    db.select({
      rollCallId: schema.rollCallVotes.rollCallId,
      peopleId: schema.rollCallVotes.peopleId,
      name: schema.people.name,
      vote: schema.rollCallVotes.voteText,
      party: schema.people.party,
      bioJson: schema.people.bioJson,
      ballotpedia: schema.people.ballotpedia,
      personProvider: schema.people.provider,
    })
      .from(schema.rollCallVotes)
      .innerJoin(schema.rollCalls, eq(schema.rollCalls.rollCallId, schema.rollCallVotes.rollCallId))
      .leftJoin(schema.people, eq(schema.people.peopleId, schema.rollCallVotes.peopleId))
      .where(eq(schema.rollCalls.billId, numeric))
      .all(),
    // Fields only the bill's provider publishes, labeled from its vocabulary.
    billExtrasDetail(db, numeric, provider),
    pendingCommittee(db, bill.pendingCommitteeId),
    billReferralDetails(db, numeric),
  ])
  const coverage = await calendarCoverage(db, provider, numeric, calendarEntries)
  const legislatorVotesByRc = new Map<number, { personId: string; name: string; vote: string; url: string | null; party: string | null }[]>()
  for (const r of memberVoteRows) {
    if (r.peopleId == null || !r.vote) continue
    const list = legislatorVotesByRc.get(r.rollCallId) ?? []
    // Same fallback as sponsors: a person with no people row still counts. A voter links only to the provider's profile page, never to its last-resort sponsor page.
    list.push({ personId: String(r.peopleId), name: r.name ?? String(r.peopleId), vote: r.vote, url: profileUrlOf(r), party: r.party ?? null })
    legislatorVotesByRc.set(r.rollCallId, list)
  }
  for (const list of legislatorVotesByRc.values()) list.sort((a, b) => a.name.localeCompare(b.name))

  const textWithR2 = newestStoredText(texts)

  // 'fetch_failed' means we tried to download every text we know about and none
  // of them yielded a usable document (see bill_texts.fetch_error). It ranks
  // below 'in_r2' but must outrank 'available', which otherwise implies "we just
  // haven't fetched it yet" and hides a real, persistent failure.
  type TextStatus = 'not_checked' | 'no_texts' | 'available' | 'in_r2' | 'fetch_failed'
  const allTextsFailed = texts.length > 0 && texts.every(t => t.fetchError)
  const textStatus: TextStatus =
    textWithR2 ? 'in_r2' :
    allTextsFailed ? 'fetch_failed' :
    texts.length > 0 ? 'available' :
    bill.textsFetchedAt ? 'no_texts' :
    'not_checked'

  const actions = history
    .sort((a, b) => a.seq - b.seq)
    .map(h => ({
      description: h.action,
      date: h.date,
      chamber: h.chamber,
      classification: [] as string[],
      order: h.seq,
      // A recording of the meeting, when the provider publishes one.
      videoUrl: h.videoUrl ?? null,
    }))

  const sponsors = sponsorRows
    .sort((a, b) => a.sponsorOrder - b.sponsorOrder)
    .map(s => {
      const name = s.name ?? String(s.peopleId ?? 'Unknown')
      // The provider's profile page, else the stored bio page, else the provider's last-resort page.
      let url = profileUrlOf(s) ?? httpUrl(parseBio(s.bioJson)?.social?.biography)
      if (!url && s.peopleId) url = httpUrl(findProvider(s.personProvider ?? DEFAULT_PROVIDER_ID)?.personUrl?.({ state: bill.state, name, peopleId: s.peopleId }))
      return {
        name,
        party: s.party ?? null,
        role: s.role ?? null,
        primary: s.sponsorTypeId === 1,
        personId: s.peopleId ? String(s.peopleId) : null,
        url,
      }
    })

  const normalizedTexts = texts.map(t => ({
    docId: String(t.docId),
    note: t.type,
    date: t.date,
    // This document's own hash, the value `GET /:id/text` serves when it is the
    // one read. Instances compare it with a claim source's pin (#603). Null when
    // central has none.
    textHash: t.textHash ?? null,
    links: [
      ...(t.stateLink ? [{ url: t.stateLink, mediaType: t.mime }] : []),
      ...(t.altStateLink ? [{ url: t.altStateLink, mediaType: t.altMime ?? 'application/pdf' }] : []),
    ],
  }))

  return c.json({
    // In the form the instance reads: neutral only when its request says so (#305).
    billId: toTenantHandle(bill.billId, readsNeutralHandles(c.req.header(HANDLE_FORM_HEADER))),
    sessionId:   String(bill.sessionId),
    sessionName: session?.sessionName ?? null,
    // The SESSION in the bill's /STATE/SESSION/BILL URL. Tenants store it and
    // resolve the URL by it, so it must never change once sent.
    sessionSlug: session?.slug        ?? null,
    yearStart:   session?.yearStart   ?? null,
    yearEnd:     session?.yearEnd     ?? null,
    state: bill.state,
    number: bill.billNumber,
    title: bill.title,
    abstract: bill.description ?? null,
    // The status label, stage, and rank, from the provider's vocabulary.
    ...statusFields(provider, bill.status),
    statusDate: bill.statusDate ?? null,
    lastAction: bill.lastAction ?? null,
    lastActionDate: bill.lastActionDate ?? null,
    billType: bill.billType ?? null,
    body: bill.body ?? null,
    // What instances match companion suggestions by (#521), or null where no
    // suggestion can come from the bill. From the vocabulary, on every read.
    titleKey: titleCompanionKey(provider, { state: bill.state, billType: bill.billType ?? null, body: bill.body ?? null, title: bill.title }),
    updatedAt: bill.updatedAt,
    stateUrl: bill.stateLink ?? null,
    legiscanUrl: bill.url ?? null,
    textHash: textWithR2?.textHash ?? null,
    textR2Key: textWithR2?.r2Key ?? null,
    texts: normalizedTexts,
    textStatus,
    actions,
    sponsors,
    votes: rollCalls.map(rc => ({
      id: String(rc.rollCallId),
      // Each legislator's vote, where central has it: the LegiScan dataset load, or a provider whose feed carries them.
      legislatorVotes: legislatorVotesByRc.get(rc.rollCallId) ?? [],
      motionText: rc.description,
      date: rc.date,
      result: rc.passed ? 'pass' : 'fail',
      chamber: rc.chamber,
      counts: [
        { option: 'yes', value: rc.yea },
        { option: 'no', value: rc.nay },
        { option: 'not voting', value: rc.nv },
        { option: 'absent', value: rc.absent },
      ],
    })),
    relatedBills: sasts.map(s => ({
      identifier: s.sastBillNumber,
      sastBillId: s.sastBillId,
      session: String(bill.sessionId),
      // The raw label's slug, as it has always been sent.
      relationType: s.type.toLowerCase().replace(/\s+/g, '-'),
      // What the provider's vocabulary makes of the label: identical, package, or related.
      kind: relationshipKind(provider, bill.state, s.type),
    })),
    calendar: calendarEntries.map(e => ({
      eventHash: e.eventHash ?? '',
      typeId: e.typeId ?? 0,
      type: e.type ?? '',
      kind: calendarKind(provider, e.typeId),
      date: e.date ?? '',
      time: e.time ?? null,
      location: e.location ?? null,
      description: e.description ?? null,
      // The body event the entry is shown as (lib/bodyEvents.ts), by its UID, from a provider with a calendar of its own.
      ...(provider.listBodyEvents ? { coveredBy: coverage.get(e.id) ?? null } : {}),
    })),
    supplements: supplementRows.map(s => {
      const { dateResolved, dateInferred } = resolveItemDate(s.date, s.description ?? s.title, { yearStart: session?.yearStart, yearEnd: session?.yearEnd })
      return {
        supplementId: s.supplementId,
        typeId: s.typeId ?? 0,
        type: s.type ?? '',
        date: s.date ?? null,
        dateResolved,
        dateInferred,
        title: s.title ?? null,
        description: s.description ?? null,
        mime: s.mime ?? null,
        url: s.url ?? null,
        stateLink: s.stateLink ?? null,
      }
    }),
    amendments: amendmentRows.map(a => {
      const { dateResolved, dateInferred } = resolveItemDate(a.date, a.description ?? a.title, { yearStart: session?.yearStart, yearEnd: session?.yearEnd })
      return {
        amendmentId:   a.amendmentId,
        adopted:       a.adopted === 1,
        chamber:       a.chamber ?? null,
        date:          a.date ?? null,
        dateResolved,
        dateInferred,
        title:         a.title ?? null,
        description:   a.description ?? null,
        mime:          a.mime ?? null,
        url:           a.url ?? null,
        stateLink:     a.stateLink ?? null,
      }
    }),
    subjects: subjectRows.map(s => s.subjectName),
    // The committee the bill is pending in, and the committees it was referred
    // to, each named by its committees row so a name reads the same on every bill.
    committee,
    referrals,
    // Display only, for the bill page's panel: null when the bill has none.
    extras,
  })
})

billsRoutes.get('/:id/changes', async (c) => {
  const rawId = c.req.param('id')
  const numericId = parseHandle(rawId)
  if (numericId === null) return c.json({ error: 'invalid bill id' }, 400)

  const db = drizzle(c.env.DB, { schema })
  const changes = await db
    .select()
    .from(schema.billChangeLog)
    .where(eq(schema.billChangeLog.billId, numericId))
    .orderBy(desc(schema.billChangeLog.detectedAt))
    .limit(50)
    .all()

  return c.json({ changes })
})

billsRoutes.get('/:id/text/:docId', async (c) => {
  const rawId = c.req.param('id')
  const numeric = parseHandle(rawId)
  if (numeric === null) return c.json({ error: 'invalid bill id' }, 400)
  const docId = parseInt(c.req.param('docId'), 10)
  if (isNaN(docId)) return c.json({ error: 'invalid doc id' }, 400)

  const db = drizzle(c.env.DB, { schema })

  const text = await db.select({ r2Key: schema.billTexts.r2Key })
    .from(schema.billTexts)
    .where(and(eq(schema.billTexts.billId, numeric), eq(schema.billTexts.docId, docId)))
    .get()

  if (!text?.r2Key) return c.json({ error: 'no text available' }, 404)

  const cacheKey = textCacheKey('inline', text.r2Key)
  const cached = await getCachedText(c.env, cacheKey)
  if (cached) return cached

  const obj = await c.env.BILLS_BUCKET.get(text.r2Key)
  if (!obj) return c.json({ error: 'text not found in storage' }, 404)

  const isPdf = text.r2Key.endsWith('.pdf')
  // PDFs stream through as bytes, served as application/pdf whatever type the
  // object was stored with, and only if the bytes are a PDF: anything else under
  // a `.pdf` key (a provider's error page, say) is refused rather than rendered
  // in the app's origin. HTML is decoded by its declared charset and re-served as
  // UTF-8, so the panel (and anything else reading this endpoint) never has to
  // guess what a state's server meant.
  let res: Response
  if (isPdf) {
    const pdf = await pdfStreamOrNull(obj.body)
    if (!pdf) return c.json({ error: 'stored document is not a valid PDF' }, 502)
    res = new Response(pdf, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline',
      },
    })
  } else {
    res = new Response(decodeStoredHtml(await obj.arrayBuffer(), obj.httpMetadata?.contentType), {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': 'inline',
      },
    })
  }
  c.executionCtx.waitUntil(putCachedText(c.env, cacheKey, res.clone()))
  return res
})

billsRoutes.get('/:id/text', async (c) => {
  const rawId = c.req.param('id')
  const numeric = parseHandle(rawId)
  if (numeric === null) return c.json({ error: 'invalid bill id' }, 400)

  const db = drizzle(c.env.DB, { schema })

  const texts = await db.select({
    r2Key: schema.billTexts.r2Key, docId: schema.billTexts.docId, date: schema.billTexts.date, textHash: schema.billTexts.textHash,
  })
    .from(schema.billTexts)
    .where(eq(schema.billTexts.billId, numeric))
    .all()

  const withKey = newestStoredText(texts)

  if (!withKey?.r2Key) return c.json({ error: 'no text available' }, 404)

  // Names the document served, so an instance can pin what its model read to
  // it (claim sources, #568). The doc id is a string, as in the bill route's
  // `texts`. It is the same document whose hash the bill route sends.
  const served = { docId: String(withKey.docId), textHash: withKey.textHash ?? null }

  const cacheKey = textCacheKey('json', withKey.r2Key)
  const cached = await getCachedText(c.env, cacheKey)
  if (cached) return cached

  const obj = await c.env.BILLS_BUCKET.get(withKey.r2Key)
  if (!obj) return c.json({ error: 'text not found in storage' }, 404)

  const isPdf = withKey.r2Key.endsWith('.pdf')
  let res: Response
  if (isPdf) {
    // Use Buffer.from for base64 (~250-350x faster than a char-by-char btoa
    // loop on multi-MB PDFs, and avoids ~200 MB of transient heap allocation).
    // Requires nodejs_compat — set in wrangler.toml.
    // Only bytes that are a PDF: a provider's error page under a `.pdf` key would
    // otherwise reach a client that decodes `content` as a PDF. The refusal isn't cached.
    const buf = await obj.arrayBuffer()
    if (!startsWithPdfMagic(new Uint8Array(buf))) return c.json({ error: 'stored document is not a valid PDF' }, 502)
    res = c.json({ type: 'pdf', content: Buffer.from(buf).toString('base64'), ...served })
  } else {
    res = c.json({ type: 'html', content: decodeStoredHtml(await obj.arrayBuffer(), obj.httpMetadata?.contentType), ...served })
  }
  c.executionCtx.waitUntil(putCachedText(c.env, cacheKey, res.clone()))
  return res
})
