import { Hono } from 'hono'
import { eq, and, isNotNull, gte, lte, or, asc, inArray } from 'drizzle-orm'
import { requireAuth, requireAdmin } from '../middleware/auth'
import { getDb } from '../db/client'
import { calendarEvents, calendarEventBills, bills, associationConfig } from '../db/schema'
import { loadGroupPriorities, priorityWorn } from '../lib/teamFields'
import { compareBillNumbers } from '../lib/companionGroups'
import { buildVCalendar, tzidForState, type IcalEvent } from '../lib/ical'
import { visibleCalendarEvent, billEntryGroupKey } from '../lib/calendarVisibility'
import { hearingBody, customBody, customUrl, dateFieldBody } from '../lib/calendarIcsBody'
import { loadDateFieldEvents, type DateFieldEvent } from '../lib/dateFieldEvents'
import { billUrl } from '../../../shared/sessionSlug'
import { filedSlug } from '../lib/sessionSlug'
import { collectPriorityLegiscanIds, backfillCalendar } from '../lib/calendarBackfill'
import { nowDb } from '../lib/dbTime'
import { demoToday } from '../lib/demoClock'
import { loadEventRules, parseFacets } from '../lib/eventRules'
import { eventMatchesRules } from '../../../shared/eventRules'
import { PRODUCT_NAME } from '../../../shared/brand'
import { billDisplayTitle } from '../../../shared/billTitle'
import { importUid, importEventHash, type ImportRow } from '../lib/calendarImport'
import { canEditEventSource, type EventSource } from '../../../shared/eventSource'
import type { AppEnv } from '../types'

export const calendarRouter = new Hono<AppEnv>()

/** Custom events, body events, and a fork's 'council' rows link their bills through calendar_event_bills, not bill_id. */
const linksBills = (source: EventSource) => source === 'custom' || source === 'body' || source === 'council'

/** Event ids per IN list, under D1's 100 bound parameters a query. */
const LINK_CHUNK = 80


function sanitizeUrl(u: string | null | undefined): { ok: true; value: string | null } | { ok: false } {
  if (u == null) return { ok: true, value: null }
  const t = u.trim()
  if (t === '') return { ok: true, value: null }
  try {
    const parsed = new URL(t)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false }
    return { ok: true, value: t }
  } catch { return { ok: false } }
}

// Accept only a plausible IANA zone (e.g. "America/New_York", "Pacific/Honolulu",
// "UTC") so we never persist arbitrary client input. Returns null otherwise.
function sanitizeTimezone(tz: string | null | undefined): string | null {
  if (!tz) return null
  const t = tz.trim()
  return /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+$/.test(t) || t === 'UTC' ? t : null
}

async function getOrCreateSlug(db: ReturnType<typeof getDb>): Promise<string> {
  const row = await db.select().from(associationConfig).where(eq(associationConfig.key, 'calendar_feed_slug')).get()
  if (row?.value) return row.value
  const slug = Array.from(crypto.getRandomValues(new Uint8Array(26))).map(b => (b % 36).toString(36)).join('')
  await db.insert(associationConfig).values({ key: 'calendar_feed_slug', value: slug })
    .onConflictDoNothing()
  const after = await db.select().from(associationConfig).where(eq(associationConfig.key, 'calendar_feed_slug')).get()
  return after?.value ?? slug
}

calendarRouter.post('/backfill', requireAuth, requireAdmin, async (c) => {
  const db = getDb(c.env.DB)
  const ids = await collectPriorityLegiscanIds(db)
  c.executionCtx.waitUntil(backfillCalendar(c.env, ids))
  return c.json({ ok: true, queued: ids.length }, 202)
})

calendarRouter.get('/info', requireAuth, async (c) => {
  const db = getDb(c.env.DB)
  const slug = await getOrCreateSlug(db)
  const host = new URL(c.req.url).host
  const path = `/api/calendar/feed/${slug}.ics`
  return c.json({
    slug,
    feedUrl: `https://${host}${path}`,
    webcalUrl: `webcal://${host}${path}`,
    googleUrl: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(`webcal://${host}${path}`)}`,
  })
})

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

async function setEventBills(db: ReturnType<typeof getDb>, eventId: string, billIds: string[]): Promise<string[]> {
  const unique = [...new Set(billIds.filter(Boolean))]
  // keep only ids that match real bills
  const valid = unique.length === 0 ? [] : (await db
    .select({ id: bills.id }).from(bills).where(inArray(bills.id, unique)).all()).map(b => b.id)
  await db.delete(calendarEventBills).where(eq(calendarEventBills.eventId, eventId))
  if (valid.length > 0) {
    await db.insert(calendarEventBills).values(valid.map(billId => ({ eventId, billId })))
  }
  return valid
}

function fieldEventResult(f: DateFieldEvent) {
  return {
    id: f.id, uid: f.id, source: 'field' as const, billId: f.bill.id, kind: null,
    eventHash: null, eventHashes: [] as string[],
    date: f.date, time: null, location: null,
    description: f.title, details: null, url: null,
    status: 'confirmed', fieldName: f.fieldName,
    committee: null, committeeId: null, jointWith: null, bodyState: null, shownByPriority: false,
    bills: [{ id: f.bill.id, billNumber: f.bill.billNumber, billTitle: f.bill.billTitle, state: f.bill.state, priority: f.bill.priority, isDraft: f.bill.isDraft }],
  }
}

calendarRouter.get('/events', requireAuth, async (c) => {
  const db = getDb(c.env.DB)
  const rawFrom = c.req.query('from')
  const rawTo = c.req.query('to')
  const from = rawFrom && DATE_RE.test(rawFrom) ? rawFrom : demoToday(c.env, -90)
  const to = rawTo && DATE_RE.test(rawTo) ? rawTo : demoToday(c.env, 365)
  const cancelCutoff = demoToday(c.env, -2)

  const rows = await db
    .select({
      id: calendarEvents.id, uid: calendarEvents.uid, source: calendarEvents.source,
      kind: calendarEvents.kind, ruleFacets: calendarEvents.ruleFacets,
      sequence: calendarEvents.sequence, billId: calendarEvents.billId,
      eventHash: calendarEvents.eventHash,
      date: calendarEvents.date, time: calendarEvents.time,
      location: calendarEvents.location, description: calendarEvents.description,
      details: calendarEvents.details, url: calendarEvents.url,
      status: calendarEvents.status,
      billNumber: bills.billNumber, billTitle: bills.title,
      billState: bills.state, priority: bills.priority, billGroupKey: bills.groupKey,
      billIsDraft: bills.isDraft,
    })
    .from(calendarEvents)
    .leftJoin(bills, eq(calendarEvents.billId, bills.id))
    .where(and(
      isNotNull(calendarEvents.date),
      gte(calendarEvents.date, from),
      lte(calendarEvents.date, to),
      visibleCalendarEvent,
      or(
        eq(calendarEvents.status, 'confirmed'),
        and(eq(calendarEvents.status, 'cancelled'), gte(calendarEvents.date, cancelCutoff)),
      ),
    ))
    .all()

  // isDraft drives the dashed BillBadge variant on the event chips. Reachable
  // through the custom-event path only: hearing events are synced from
  // LegiScan and a draft has no LegiScan id, but a custom event can link any
  // tenant bill, drafts included (see calendar_event_bills / setEventBills).
  // `priority` is the bill's group's, and `groupKey` the group it is in (null for none).
  type EventBill = { id: string; billNumber: string; billTitle: string; state: string | null; priority: string | null; isDraft: boolean; groupKey?: string | null }
  // Linked bills for custom and body events come from the join table.
  const linkedIds = rows.filter(r => linksBills(r.source)).map(r => r.id)
  const linkMap = new Map<string, EventBill[]>()
  // In chunks: a covered state's body events can number in the hundreds, past D1's bound-parameter limit.
  for (let i = 0; i < linkedIds.length; i += LINK_CHUNK) {
    const links = await db
      .select({
        eventId: calendarEventBills.eventId,
        id: bills.id, billNumber: bills.billNumber, billTitle: bills.title,
        state: bills.state, priority: bills.priority, isDraft: bills.isDraft, groupKey: bills.groupKey,
      })
      .from(calendarEventBills)
      .innerJoin(bills, eq(calendarEventBills.billId, bills.id))
      .where(inArray(calendarEventBills.eventId, linkedIds.slice(i, i + LINK_CHUNK)))
      .all()
    for (const l of links) {
      const list = linkMap.get(l.eventId) ?? []
      list.push({ id: l.id, billNumber: l.billNumber, billTitle: billDisplayTitle({ title: l.billTitle, isDraft: l.isDraft }), state: l.state, priority: l.priority, isDraft: l.isDraft, groupKey: l.groupKey })
      linkMap.set(l.eventId, list)
    }
  }

  type EventGroup = { key: string; bills: Array<{ id: string; billNumber: string; state: string | null; sessionSlug: string | null }> }
  interface EventResult {
    id: string; uid: string; source: EventSource; billId: string | null
    /** A bill calendar entry's kind, from central (null for custom and date-field events, or before central sent one). */
    kind: string | null
    /** A date-field event's field name; the popover says the date is set from it. */
    fieldName?: string
    eventHash: string | null
    /** All event_hashes merged into this entry; the sidebar deep-link focus matches any of them. */
    eventHashes: string[]
    date: string | null; time: string | null; location: string | null
    description: string | null; details: string | null; url: string | null
    status: string; bills: EventBill[]
    /** A body event's committee (null for none, and for every other event), the committee it is held jointly with, and the state whose legislature holds it, from its rule_facets. */
    committee: string | null; committeeId: string | null; jointWith: string | null; bodyState: string | null
    /** A body event the instance's rules hide that a prioritized bill brings back, so the calendar says why it shows. */
    shownByPriority: boolean
    /** The companion groups the entry's bills belong to, each with every bill in it, so the popover can link to them. Absent on a date-field event. */
    groups?: EventGroup[]
  }

  const entries: EventResult[] = rows.map(r => {
    const billsArr: EventBill[] = linksBills(r.source)
      ? (linkMap.get(r.id) ?? [])
      : (r.billNumber
          ? [{ id: r.billId!, billNumber: r.billNumber, billTitle: billDisplayTitle({ title: r.billTitle, isDraft: r.billIsDraft }), state: r.billState, priority: r.priority, isDraft: r.billIsDraft ?? false, groupKey: r.billGroupKey }]
          : [])
    const facets = r.source === 'body' ? parseFacets(r.ruleFacets) : null
    return {
      id: r.id, uid: r.uid, source: r.source, kind: r.kind, billId: r.billId,
      committee: facets?.committee ?? null, committeeId: facets?.committeeId ?? null, jointWith: facets?.jointWith ?? null, bodyState: facets?.state ?? null,
      shownByPriority: false,
      eventHash: r.eventHash, eventHashes: r.eventHash ? [r.eventHash] : [],
      date: r.date, time: r.time, location: r.location,
      description: r.description, details: r.details, url: r.url,
      status: r.status,
      bills: billsArr,
      groups: [],
    }
  })

  // A body event stands in for the bill entries it covers, so a deep link to
  // one of them (the sidebar widget links a bill entry's eventHash) finds it.
  const bodyUids = entries.filter(e => e.source === 'body').map(e => e.uid)
  const byUid = new Map(entries.map(e => [e.uid, e]))
  for (let i = 0; i < bodyUids.length; i += LINK_CHUNK) {
    const covered = await db.select({ coveredBy: calendarEvents.coveredBy, eventHash: calendarEvents.eventHash })
      .from(calendarEvents)
      .where(and(eq(calendarEvents.source, 'hearing'), inArray(calendarEvents.coveredBy, bodyUids.slice(i, i + LINK_CHUNK)), isNotNull(calendarEvents.eventHash)))
      .all()
    for (const c of covered) {
      const e = c.coveredBy ? byUid.get(c.coveredBy) : undefined
      if (e && c.eventHash && !e.eventHashes.includes(c.eventHash)) e.eventHashes.push(c.eventHash)
    }
  }

  // Custom events pass through individually (each is independently editable).
  // Hearing events that describe the same real hearing — same
  // date|time|description|location — are merged into one entry whose `bills`
  // holds every linked bill. This mirrors the sidebar "upcoming hearings"
  // grouping (see api/src/routes/stats.ts) so the calendar and the widget agree.
  const result: EventResult[] = []
  const hearingGroups = new Map<string, EventResult>()
  for (const e of entries) {
    if (e.source !== 'hearing') { result.push(e); continue }
    const key = billEntryGroupKey(e)
    const g = hearingGroups.get(key)
    if (!g) {
      hearingGroups.set(key, e)
      result.push(e)
      continue
    }
    for (const b of e.bills) {
      if (!g.bills.some(x => x.id === b.id)) g.bills.push(b)
    }
    for (const h of e.eventHashes) {
      if (!g.eventHashes.includes(h)) g.eventHashes.push(h)
    }
    // A merged hearing counts as confirmed if any of its bill rows is confirmed.
    if (e.status === 'confirmed') g.status = 'confirmed'
  }

  // Each entry's companion groups, with every bill in them: a group's members with no hearing of their own
  // are in it too, so the popover links to each. Hearings stay separate entries; only this is shared.
  const groupKeys = [...new Set(result.flatMap(e => e.bills.map(b => b.groupKey)).filter((k): k is string => k != null))]
  const membersOf = new Map<string, EventGroup['bills']>()
  for (let i = 0; i < groupKeys.length; i += LINK_CHUNK) {
    const members = await db.select({ id: bills.id, billNumber: bills.billNumber, state: bills.state, session: bills.session, sessionSlug: bills.sessionSlug, groupKey: bills.groupKey })
      .from(bills).where(inArray(bills.groupKey, groupKeys.slice(i, i + LINK_CHUNK))).all()
    for (const m of members) membersOf.set(m.groupKey!, [...(membersOf.get(m.groupKey!) ?? []), { id: m.id, billNumber: m.billNumber, state: m.state, sessionSlug: filedSlug(m) }])
  }
  // A group has one priority, so a bill's chip wears it whichever member it was set on.
  const groupPriorities = await loadGroupPriorities(db, groupKeys)
  for (const e of result) {
    const keys = [...new Set(e.bills.map(b => b.groupKey).filter((k): k is string => k != null))]
    e.groups = keys.map(key => ({ key, bills: [...(membersOf.get(key) ?? [])].sort(compareBillNumbers) }))
    for (const b of e.bills) {
      b.priority = priorityWorn({ priority: b.priority as 'high' | 'medium' | 'low' | null, groupKey: b.groupKey ?? null }, groupPriorities)
    }
  }

  // A body event the rules hide that a prioritized bill brings back says so, so its committee isn't read as one the instance chose.
  const bodyRows = new Map(rows.filter(r => r.source === 'body').map(r => [r.id, parseFacets(r.ruleFacets)]))
  if (bodyRows.size > 0) {
    const { rules, settled } = await loadEventRules(db, null)
    if (rules && settled) {
      for (const e of result) {
        const facets = bodyRows.get(e.id)
        if (facets && e.bills.some(b => b.priority) && !eventMatchesRules(facets, rules, { tracked: e.bills.length > 0, prioritized: false })) e.shownByPriority = true
      }
    }
  }

  // Date custom fields on prioritized bills: projected here, never stored, and never merged with anything.
  for (const f of await loadDateFieldEvents(db, { from, to })) result.push(fieldEventResult(f))

  return c.json(result)
})

calendarRouter.get('/bill-options', requireAuth, async (c) => {
  const db = getDb(c.env.DB)
  const rows = await db
    .select({ id: bills.id, billNumber: bills.billNumber, title: bills.title, state: bills.state, isDraft: bills.isDraft })
    .from(bills)
    .where(isNotNull(bills.matchType))
    .orderBy(asc(bills.billNumber))
    .all()
  return c.json(rows)
})

calendarRouter.post('/events', requireAuth, requireAdmin, async (c) => {
  const db = getDb(c.env.DB)
  const body = await c.req.json().catch(() => ({})) as {
    description?: string; date?: string; time?: string | null; location?: string | null; billIds?: string[]; timezone?: string | null
    details?: string | null; url?: string | null
  }
  const description = (body.description ?? '').trim()
  const date = (body.date ?? '').trim()
  if (!description || !DATE_RE.test(date)) {
    return c.json({ error: 'description and a valid date (YYYY-MM-DD) are required' }, 400)
  }
  const urlCheck = sanitizeUrl(body.url)
  if (!urlCheck.ok) return c.json({ error: 'url must be http(s)' }, 400)
  const details = (body.details ?? '').trim() || null
  const id = crypto.randomUUID()
  const uid = `custom-${id}@example.com`
  await db.insert(calendarEvents).values({
    id, uid, billId: null, source: 'custom', sequence: 0,
    date, time: body.time?.trim() || null, location: body.location?.trim() || null,
    description, details, url: urlCheck.value, status: 'confirmed', eventHash: null,
    timezone: sanitizeTimezone(body.timezone),
  })
  const billIds = await setEventBills(db, id, body.billIds ?? [])
  return c.json({
    id, uid, source: 'custom', billIds, date,
    time: body.time?.trim() || null,
    location: body.location?.trim() || null,
    description, details, url: urlCheck.value, status: 'confirmed', sequence: 0,
  }, 201)
})

calendarRouter.put('/events/:id', requireAuth, requireAdmin, async (c) => {
  const db = getDb(c.env.DB)
  const id = c.req.param('id')
  const existing = await db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).get()
  if (!existing || !canEditEventSource(existing.source)) return c.json({ error: 'Not found' }, 404)

  const body = await c.req.json().catch(() => ({})) as {
    description?: string; date?: string; time?: string | null; location?: string | null; billIds?: string[]
    details?: string | null; url?: string | null
  }
  const description = (body.description ?? '').trim()
  const date = (body.date ?? '').trim()
  if (!description || !DATE_RE.test(date)) {
    return c.json({ error: 'description and a valid date (YYYY-MM-DD) are required' }, 400)
  }
  const urlCheck = sanitizeUrl(body.url)
  if (!urlCheck.ok) return c.json({ error: 'url must be http(s)' }, 400)
  const details = (body.details ?? '').trim() || null
  const newSequence = existing.sequence + 1
  await db.update(calendarEvents).set({
    description, date, time: body.time?.trim() || null, location: body.location?.trim() || null,
    details, url: urlCheck.value,
    billId: null, sequence: newSequence, updatedAt: nowDb(),
  }).where(eq(calendarEvents.id, id))
  const billIds = await setEventBills(db, id, body.billIds ?? [])
  return c.json({
    id, uid: existing.uid, source: 'custom', billIds, date,
    time: body.time?.trim() || null,
    location: body.location?.trim() || null,
    description, details, url: urlCheck.value, status: existing.status, sequence: newSequence,
  })
})

calendarRouter.delete('/events/:id', requireAuth, requireAdmin, async (c) => {
  const db = getDb(c.env.DB)
  const id = c.req.param('id')
  const existing = await db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).get()
  if (!existing || !canEditEventSource(existing.source)) return c.json({ error: 'Not found' }, 404)
  await db.update(calendarEvents).set({
    status: 'cancelled', sequence: existing.sequence + 1,
    updatedAt: nowDb(),
  }).where(eq(calendarEvents.id, id))
  return c.json({ id, status: 'cancelled' })
})

calendarRouter.post('/events/:id/restore', requireAuth, requireAdmin, async (c) => {
  const db = getDb(c.env.DB)
  const id = c.req.param('id')
  const existing = await db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).get()
  if (!existing || !canEditEventSource(existing.source)) return c.json({ error: 'Not found' }, 404)
  await db.update(calendarEvents).set({
    status: 'confirmed', sequence: existing.sequence + 1,
    updatedAt: nowDb(),
  }).where(eq(calendarEvents.id, id))
  return c.json({ id, status: 'confirmed' })
})

calendarRouter.post('/import', requireAuth, requireAdmin, async (c) => {
  const db = getDb(c.env.DB)
  const body = await c.req.json().catch(() => ({})) as { rows?: ImportRow[] }
  const rows = Array.isArray(body.rows) ? body.rows : []
  if (rows.length > 1000) return c.json({ ok: false, error: 'Too many rows; maximum is 1000' }, 413)
  let created = 0, updated = 0, unchanged = 0, skipped = 0
  // uid case-folds the title for stable re-import lookup; the content hash is case-sensitive so genuine edits (incl. casing) bump the sequence.
  for (const raw of rows) {
    const title = (raw.title ?? '').toString().trim()
    const date = (raw.date ?? '').toString().trim()
    if (!title || !DATE_RE.test(date)) { skipped++; continue }
    const urlCheck = sanitizeUrl(raw.url != null ? String(raw.url) : null)
    const row: ImportRow = {
      title, date,
      details: (raw.details ?? '').toString().trim() || null,
      time: (raw.time ?? '').toString().trim() || null,
      location: (raw.location ?? '').toString().trim() || null,
      url: urlCheck.ok ? urlCheck.value : null,
      timezone: sanitizeTimezone(raw.timezone),
    }
    // An ICS row carries its source VEVENT UID, which survives a title or date edit in the
    // source calendar; a CSV row has none, so fall back to the date+title derivation.
    const suppliedUid = (raw.uid ?? '').toString().trim()
    const uid = suppliedUid || await importUid(row)
    const hash = await importEventHash(row)
    const existing = await db.select({ id: calendarEvents.id, sequence: calendarEvents.sequence, eventHash: calendarEvents.eventHash, source: calendarEvents.source })
      .from(calendarEvents).where(eq(calendarEvents.uid, uid)).get()
    // Only an event this importer created (source 'custom' with an import hash) is updated by UID. A row from
    // another source, or a custom event typed by hand (no import hash), is never touched by a file's UID.
    if (existing && (existing.source !== 'custom' || existing.eventHash === null)) { skipped++; continue }
    if (!existing) {
      await db.insert(calendarEvents).values({
        id: crypto.randomUUID(), uid, billId: null, source: 'custom', sequence: 0,
        date: row.date, time: row.time, location: row.location, description: row.title,
        details: row.details, url: row.url, status: 'confirmed', eventHash: hash,
        timezone: row.timezone ?? null,
      })
      created++
    } else if ((existing.eventHash ?? '') !== hash) {
      await db.update(calendarEvents).set({
        date: row.date, time: row.time, location: row.location, description: row.title,
        details: row.details, url: row.url, eventHash: hash,
        timezone: row.timezone ?? null,
        sequence: existing.sequence + 1, status: 'confirmed', updatedAt: nowDb(),
      }).where(eq(calendarEvents.id, existing.id))
      updated++
    } else {
      unchanged++
    }
  }
  return c.json({ created, updated, unchanged, skipped })
})

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let result = 0
  for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return result === 0
}

calendarRouter.post('/regenerate-slug', requireAuth, requireAdmin, async (c) => {
  const db = getDb(c.env.DB)
  const slug = Array.from(crypto.getRandomValues(new Uint8Array(26))).map(b => (b % 36).toString(36)).join('')
  await db.insert(associationConfig).values({ key: 'calendar_feed_slug', value: slug })
    .onConflictDoUpdate({ target: associationConfig.key, set: { value: slug } })
  const host = new URL(c.req.url).host
  const path = `/api/calendar/feed/${slug}.ics`
  return c.json({
    slug,
    feedUrl: `https://${host}${path}`,
    webcalUrl: `webcal://${host}${path}`,
    googleUrl: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(`webcal://${host}${path}`)}`,
  })
})

// Public (NO auth) — matched by slug.
calendarRouter.get('/feed/:slugIcs', async (c) => {
  const db = getDb(c.env.DB)
  const slug = c.req.param('slugIcs').replace(/\.ics$/, '')
  const stored = await db.select().from(associationConfig).where(eq(associationConfig.key, 'calendar_feed_slug')).get()
  if (!stored?.value || !constantTimeEqual(stored.value, slug)) return c.text('Not found', 404)

  const confirmedCutoff = demoToday(c.env, -7)   // confirmed: last 7 days + all future
  const cancelCutoff = demoToday(c.env, -2)      // cancelled: only within a 2-day grace, then drop
  const rows = await db
    .select({
      uid: calendarEvents.uid, sequence: calendarEvents.sequence, status: calendarEvents.status,
      date: calendarEvents.date, time: calendarEvents.time, location: calendarEvents.location,
      description: calendarEvents.description, source: calendarEvents.source,
      timezone: calendarEvents.timezone,
      details: calendarEvents.details, url: calendarEvents.url,
      billId: calendarEvents.billId,
      billNumber: bills.billNumber, billTitle: bills.title, priority: bills.priority, billGroupKey: bills.groupKey, state: bills.state,
      session: bills.session, sessionSlug: bills.sessionSlug, billIsDraft: bills.isDraft,
    })
    .from(calendarEvents)
    .leftJoin(bills, eq(calendarEvents.billId, bills.id))
    .where(and(
      visibleCalendarEvent,
      or(
        and(eq(calendarEvents.status, 'confirmed'), gte(calendarEvents.date, confirmedCutoff)),
        and(eq(calendarEvents.status, 'cancelled'), gte(calendarEvents.date, cancelCutoff)),
      ),
    ))
    .all()

  // A companion group has one priority, so a hearing's text wears it whichever member it was set on.
  const groupPriorities = await loadGroupPriorities(db, rows.map(r => r.billGroupKey))
  const nameRow = await db.select().from(associationConfig).where(eq(associationConfig.key, 'association_name')).get()
  // association_name is stored JSON-encoded (matches configApi); parse with a raw fallback.
  let assocName = PRODUCT_NAME
  if (nameRow?.value) {
    try { assocName = JSON.parse(nameRow.value) as string } catch { assocName = nameRow.value }
  }
  const calName = `${assocName} — Tracked Hearings`

  const linkedUids = rows.filter(r => linksBills(r.source)).map(r => r.uid)
  const numbersByUid = new Map<string, string[]>()
  const stateByUid = new Map<string, string>() // custom or body event → first linked bill's state
  const firstBillByUid = new Map<string, { id: string; state: string | null; session: string | null; sessionSlug: string | null; billNumber: string }>()
  for (let i = 0; i < linkedUids.length; i += LINK_CHUNK) {
    const links = await db
      .select({ uid: calendarEvents.uid, billId: bills.id, billNumber: bills.billNumber, state: bills.state, session: bills.session, sessionSlug: bills.sessionSlug })
      .from(calendarEvents)
      .innerJoin(calendarEventBills, eq(calendarEventBills.eventId, calendarEvents.id))
      .innerJoin(bills, eq(calendarEventBills.billId, bills.id))
      .where(inArray(calendarEvents.uid, linkedUids.slice(i, i + LINK_CHUNK)))
      .all()
    for (const l of links) {
      const list = numbersByUid.get(l.uid) ?? []
      list.push(l.billNumber)
      numbersByUid.set(l.uid, list)
      if (l.state && !stateByUid.has(l.uid)) stateByUid.set(l.uid, l.state)
      if (!firstBillByUid.has(l.uid)) firstBillByUid.set(l.uid, { id: l.billId, state: l.state, session: l.session, sessionSlug: l.sessionSlug, billNumber: l.billNumber })
    }
  }

  // Default zone for events whose state can't be resolved (see below).
  const fallbackTz = c.env.CALENDAR_DEFAULT_TZ || 'America/New_York'
  const host = new URL(c.req.url).host
  const calendarHref = `https://${host}/calendar`

  const events: IcalEvent[] = rows.map(r => {
    const customNumbers = numbersByUid.get(r.uid) ?? []
    let summary: string
    // Title first, then bill number(s): "<description> — <bills>".
    if (linksBills(r.source)) {
      const desc = (r.description ?? '').trim() || 'Event'
      const suffix = customNumbers.length > 0 ? ` — ${customNumbers.join(', ')}` : ''
      summary = `${desc}${suffix}`
    } else {
      const desc = (r.description ?? '').trim()
      summary = desc
        ? `${desc}${r.billNumber ? ` — ${r.billNumber}` : ''}`
        : (r.billNumber ?? 'Event')
    }
    // Anchor timed events to the event's state zone (hearing: the bill's state;
    // custom: first linked bill's state), falling back to the tenant's STATE.
    // When no state resolves (multi-state instance + custom event with no linked
    // bill), use the creator's captured browser zone, then the configured
    // default — never a floating time (which calendar clients misread as UTC).
    const state = (linksBills(r.source) ? stateByUid.get(r.uid) : r.state) || c.env.STATE || null

    let description: string | null = null
    let url: string | null = null
    if (linksBills(r.source)) {
      const fb = firstBillByUid.get(r.uid)
      const billHref = fb ? encodeURI(`https://${host}${billUrl({ id: fb.id, state: fb.state, session: fb.session, sessionSlug: fb.sessionSlug, billNumber: fb.billNumber })}`) : null
      description = customBody({ details: r.details, url: r.url, billNumbers: customNumbers, billHref, calendarHref, assoc: assocName })
      url = customUrl({ url: r.url, billHref, calendarHref })
    } else if (r.billNumber && r.billId) {
      const billHref = encodeURI(`https://${host}${billUrl({ id: r.billId, state: r.state, session: r.session, sessionSlug: r.sessionSlug, billNumber: r.billNumber })}`)
      description = hearingBody({ billNumber: r.billNumber, billTitle: billDisplayTitle({ title: r.billTitle, isDraft: r.billIsDraft }) || null, priority: priorityWorn({ priority: r.priority, groupKey: r.billGroupKey }, groupPriorities), billHref, assoc: assocName })
      url = billHref
    }

    return {
      uid: r.uid, sequence: r.sequence, status: r.status as 'confirmed' | 'cancelled',
      date: r.date, time: r.time, location: r.location,
      summary,
      description,
      url,
      // A body event carries the legislature's own zone, which no linked bill's state can contradict.
      tzid: (r.source === 'body' || r.source === 'council' ? r.timezone : null) ?? tzidForState(state) ?? r.timezone ?? fallbackTz,
    }
  })

  // Date custom fields on prioritized bills: all-day events, titled as on the
  // calendar. Their UID is the same on every fetch, and their sequence rises
  // with each edit, so a changed date moves the event in subscribers' calendars.
  const fieldEvents: IcalEvent[] = (await loadDateFieldEvents(db, { from: confirmedCutoff, to: '9999-12-31' })).map(f => {
    const billHref = encodeURI(`https://${host}${billUrl(f.bill)}`)
    return {
      uid: f.id, sequence: f.sequence, status: 'confirmed',
      date: f.date, time: null, location: null,
      summary: f.title,
      description: dateFieldBody({ fieldName: f.fieldName, billNumber: f.bill.billNumber, billHref, assoc: assocName }),
      url: billHref,
      tzid: fallbackTz,
    }
  })

  const ics = buildVCalendar([...events, ...fieldEvents], { calName, now: new Date().toISOString() }) // ts-write-ok: ICS DTSTAMP, display only, not a DB column
  return c.body(ics, 200, { 'content-type': 'text/calendar; charset=utf-8' })
})
