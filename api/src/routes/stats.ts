import { Hono } from 'hono'
import type { Context } from 'hono'
import { requireAuth } from '../middleware/auth'
import { getDb } from '../db/client'
import { users, bills, associationConfig, calendarEvents } from '../db/schema'
import { count, eq, isNotNull, isNull, and, inArray, sql, gte, lte, or, not } from 'drizzle-orm'
import type { AppEnv } from '../types'
import { visibleCalendarEvent } from '../lib/calendarVisibility'
import { loadDateFieldEvents } from '../lib/dateFieldEvents'
import { filedSlug } from '../lib/sessionSlug'
import { sessionCurrentOf } from '../lib/legislativeSessions'
import { centralFetch } from '../lib/centralFetch'
import { chunkedForms, normalizeHandle, parseHandle, toHandle } from '../../../shared/billHandle'
import { loadUpcomingDemoHearings } from '../lib/demoCalendar'
import { demoToday } from '../lib/demoClock'
import { discussionOn, myGroupVote } from '../discussion'
import { billsAs } from './billsApi/query'
import { countGroups } from './billsApi/groupList'
import { getNewMatchMinRelevance, newMatchWhere } from '../lib/newMatch'
import { pendingInviteWhere } from '../lib/pendingInvite'
import { errorText } from '../../../shared/errorText'

const statsRouter = new Hono<AppEnv>()

statsRouter.use('*', requireAuth)

const CALENDAR_UPCOMING_DAYS = 30

statsRouter.get('/', async (c) => {
  const db = getDb(c.env.DB)
  const today = demoToday(c.env)
  const in30 = demoToday(c.env, CALENDAR_UPCOMING_DAYS)
  const [billCount, memberCount, calUpcoming, dateFieldUpcoming] = await Promise.all([
    // Counted as the bills page counts its unfiltered total, a companion group once, so the two numbers agree.
    countGroups(db, undefined),
    // Members = users who are not deactivated and not a pending invite, the same split the Members
    // admin page shows. Deliberately NOT keyed on a live `user_sessions` row: those are ephemeral (deleted
    // on logout, role/deactivation change, and expiry), which would undercount real members. Nor on a
    // used magic link alone: a superadmin who signs in through central never uses one.
    db.select({ count: count() }).from(users).where(and(
      isNull(users.deactivatedAt),
      not(pendingInviteWhere(db)),
    )).get(),
    db.select({ count: count() })
      .from(calendarEvents)
      .leftJoin(bills, eq(calendarEvents.billId, bills.id))
      .where(and(
        eq(calendarEvents.status, 'confirmed'),
        isNotNull(calendarEvents.date),
        gte(calendarEvents.date, today),
        lte(calendarEvents.date, in30),
        visibleCalendarEvent,
      ))
      .get(),
    // Date custom fields on prioritized bills are calendar events too, projected rather than stored.
    loadDateFieldEvents(db, { from: today, to: in30 }),
  ])

  // New keyword-match worklist size — admin/owner only (drives the sidebar "N new" chip).
  const user = c.get('user')
  let newMatchesCount = 0
  if (user.role === 'admin' || user.role === 'owner') {
    const threshold = await getNewMatchMinRelevance(db)
    // A companion group is one item on the worklist, so the count is of groups. The worklist is small and found from
    // its own index, so its bills are read once and counted by the group each names (a bill with no companions names itself).
    const [row] = await db.all(sql`SELECT COUNT(DISTINCT COALESCE(m.group_key, m.id)) AS n FROM bills m WHERE ${newMatchWhere(threshold, billsAs('m'))}`) as { n: number }[]
    newMatchesCount = Number(row.n)
  }

  return c.json({
    billCount,
    memberCount: memberCount?.count ?? 0,
    calendarUpcomingCount: (calUpcoming?.count ?? 0) + dateFieldUpcoming.length,
    calendarUpcomingDays: CALENDAR_UPCOMING_DAYS,
    newMatchesCount,
  })
})

statsRouter.get('/sidebar', async (c) => {
  const db = getDb(c.env.DB)
  const userId = c.get('user').id

  const [
    priorityBillRows,
    unvotedRows,
    priorityBillList,
  ] = await Promise.all([
    // 1. Count priority bills
    db.select({ count: count() }).from(bills).where(isNotNull(bills.priority)).get(),
    // 2. Priority bills user hasn't voted on. A vote on a bill's companion
    // counts, since a member has one vote on a companion group. None while
    // member votes are off (#1172).
    discussionOn(c.env)
      ? db
          .select({ count: count() })
          .from(bills)
          .where(and(isNotNull(bills.priority), sql`${myGroupVote(c.env, bills.id, userId)} IS NULL`))
          .get()
      : Promise.resolve({ count: 0 }),
    // 3. Priority bills with user's vote, ordered high→medium→low
    db
      .select({
        id: bills.id,
        billNumber: bills.billNumber,
        session: bills.session,
        sessionSlug: bills.sessionSlug,
        state: bills.state,
        title: bills.title,
        summary: bills.tenantSummary,
        priority: bills.priority,
        isDraft: bills.isDraft,
        // For the priority warning (#1209): the session's years, beside whether it is current (below).
        yearStart: bills.yearStart,
        yearEnd: bills.yearEnd,
        myVote: myGroupVote(c.env, bills.id, userId),
      })
      .from(bills)
      .where(isNotNull(bills.priority))
      .orderBy(sql`CASE WHEN ${bills.priority}='high' THEN 0 WHEN ${bills.priority}='medium' THEN 1 ELSE 2 END`)
      .all(),
  ])

  const sessionCurrent = await sessionCurrentOf(db, sql`(SELECT id FROM bills WHERE priority IS NOT NULL)`)
  const priorityBillCount = priorityBillRows?.count ?? 0
  const unvotedPriorityCount = unvotedRows?.count ?? 0

  const { hearings: upcomingHearings, lookaheadDays: upcomingHearingsDays } = await fetchUpcomingHearings(c, db)

  return c.json({
    priorityBillCount,
    unvotedPriorityCount,
    upcomingHearings,
    upcomingHearingsDays,
    priorityBills: priorityBillList.map(({ sessionSlug, ...b }) => ({ ...b, sessionCurrent: sessionCurrent.get(b.id) ?? null, sessionSlug: filedSlug({ session: b.session, sessionSlug }) ?? '' })),
  })
})

interface HearingBill {
  id: string
  billNumber: string
  title: string
  summary: string | null
  priority: 'high' | 'medium' | 'low' | null
  state: string | null
  sessionSlug: string | null
  myVote: string | null
  /** Drives the dashed BillBadge variant on the sidebar hearing chips. Always
   *  false in practice today: hearings are matched to tenant rows by
   *  the bill handle in `externalId`, and a draft is created with a null
   *  externalId (see billsApi/draftRoutes.ts), so no draft can reach this list.
   *  Carried anyway so the shape is honest and a future draft-with-hearing
   *  path can't silently reintroduce the solid badge. */
  isDraft: boolean
}

interface HearingGroup {
  /** Stable id for keying — composite of date|time|description|location */
  hearingKey: string
  /** Canonical hearing identity, shared with the calendar event for deep-linking. */
  eventHash: string
  type: string | null
  date: string
  time: string | null
  location: string | null
  description: string | null
  bills: HearingBill[]
}

async function fetchUpcomingHearings(
  c: Context<AppEnv>,
  db: ReturnType<typeof getDb>,
): Promise<{ hearings: HearingGroup[]; lookaheadDays: number }> {
  // Every tenant currently resolves to a 30-day window. `lookaheadDays` is
  // honored from the module settings when present and plumbed back to the
  // client so the value can be shown (and made UI-configurable) later.
  const DEFAULT_LOOKAHEAD_DAYS = 30

  // Load modules config
  const modulesRow = await db
    .select({ value: associationConfig.value })
    .from(associationConfig)
    .where(eq(associationConfig.key, 'modules'))
    .get()
  let modules: Record<string, unknown> = {}
  if (modulesRow) {
    try {
      const parsed = JSON.parse(modulesRow.value) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        modules = parsed as Record<string, unknown>
      }
    } catch { /* ignore */ }
  }
  const m = modules['upcoming-hearings']
  const enabled = m === true || (typeof m === 'object' && m !== null && (m as { enabled?: unknown }).enabled === true)

  // Honor settings.lookaheadDays when set (clamped); otherwise default. Not
  // user-editable in the UI yet — the value is plumbed through for display.
  const rawLookahead = (typeof m === 'object' && m !== null)
    ? (m as { settings?: { lookaheadDays?: unknown } }).settings?.lookaheadDays
    : undefined
  const lookaheadDays = Number.isFinite(Number(rawLookahead))
    ? Math.max(1, Math.min(365, Math.floor(Number(rawLookahead))))
    : DEFAULT_LOOKAHEAD_DAYS

  if (!enabled) return { hearings: [], lookaheadDays }

  const tenantId = c.env.TENANT_ID
  const userId = c.get('user').id
  let centralResults: Array<{
    eventHash: string
    type: string | null
    /** The entry's kind, from central (shared/calendarKinds.ts). Missing from an older central. */
    kind?: string
    date: string
    time: string | null
    location: string | null
    description: string | null
    billId: number
    billNumber: string
    billTitle: string
    state: string | null
    sessionName: string | null
  }> = []

  if ((c.env as { DEMO_MODE?: string }).DEMO_MODE === 'true') {
    // Demo instances have a frozen bill set; serve synthetic, now-relative hearings
    // seeded into the tenant calendar_events table so the widget always has fresh data
    // and matches the Calendar section and bill detail page. No central call.
    centralResults = await loadUpcomingDemoHearings(db, lookaheadDays, demoToday(c.env))
  } else {
    // Scope to the tenant's prioritized bills only (the widget shows hearings
    // for prioritized bills). Send their LegiScan ids so central filters
    // server-side rather than scanning hearings for every linked bill — the
    // fix for the central-bills-ls rows-read incident. No prioritized bills →
    // no central call at all.
    const priorityRows = await db
      .select({ externalId: bills.externalId })
      .from(bills)
      .where(isNotNull(bills.priority))
      .all()
    const priorityBillIds = priorityRows
      .map(r => parseHandle(r.externalId))
      .filter((n): n is number => n !== null)
    if (priorityBillIds.length === 0) return { hearings: [], lookaheadDays }

    try {
      const res = await centralFetch(
        c.env,
        `/tenants/${encodeURIComponent(tenantId)}/upcoming-hearings?days=${lookaheadDays}&billIds=${priorityBillIds.join(',')}`,
      )
      if (!res.ok) {
        console.warn(`[hearings] central returned ${res.status}`)
        return { hearings: [], lookaheadDays }
      }
      centralResults = await res.json()
    } catch (err) {
      console.error('[hearings] central call failed', errorText(err), err)
      return { hearings: [], lookaheadDays }
    }
  }

  if (centralResults.length === 0) return { hearings: [], lookaheadDays }

  // Tenant bills store the central bill's handle as externalId.
  // Look up tenant rows, including summary/priority for the chip tooltip.
  // A row may be stored under either spelling of the handle (#305), so look both up and key by the normalized one.
  const billExternalIds = [...new Set(centralResults.map(h => toHandle(h.billId)))]

  // Scope is fixed to prioritized bills only.
  const billRows = []
  for (const part of chunkedForms(billExternalIds)) {
    billRows.push(...await db
      .select({
        id: bills.id,
        externalId: bills.externalId,
        billNumber: bills.billNumber,
        title: bills.title,
        summary: bills.tenantSummary,
        priority: bills.priority,
        state: bills.state,
        session: bills.session,
        sessionSlug: bills.sessionSlug,
        isDraft: bills.isDraft,
        // The member's vote on the bill's companion group.
        myVote: myGroupVote(c.env, bills.id, userId),
      })
      .from(bills)
      .where(and(inArray(bills.externalId, part), isNotNull(bills.priority)))
      .all())
  }

  if (billRows.length === 0) return { hearings: [], lookaheadDays }

  const billByExternal = new Map<string, HearingBill>()
  for (const row of billRows) {
    if (!row.externalId) continue
    billByExternal.set(normalizeHandle(row.externalId), {
      id: row.id,
      billNumber: row.billNumber,
      title: row.title,
      summary: row.summary,
      priority: row.priority as HearingBill['priority'],
      state: row.state,
      sessionSlug: filedSlug(row),
      myVote: row.myVote ?? null,
      isDraft: row.isDraft,
    })
  }

  // Group by composite hearing key
  const groups = new Map<string, HearingGroup>()
  for (const h of centralResults) {
    // A deadline isn't a hearing. The calendar shows it, and this widget doesn't.
    if (h.kind === 'deadline') continue
    const bill = billByExternal.get(normalizeHandle(toHandle(h.billId)))
    if (!bill) continue
    // Composite key: same date+time+description+location = same hearing
    const hearingKey = `${h.date}|${h.time ?? ''}|${(h.description ?? '').trim()}|${(h.location ?? '').trim()}`
    let g = groups.get(hearingKey)
    if (!g) {
      g = {
        hearingKey,
        eventHash: h.eventHash,
        type: h.type,
        date: h.date,
        time: h.time,
        location: h.location,
        description: h.description,
        bills: [],
      }
      groups.set(hearingKey, g)
    }
    // De-dup bills within a group (a single hearing could have duplicate event rows for the same bill)
    if (!g.bills.some(b => b.id === bill.id)) {
      g.bills.push(bill)
    }
  }

  // Order: by date asc, time asc nulls-last
  const sorted = [...groups.values()].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1
    const at = a.time ?? '99:99:99'
    const bt = b.time ?? '99:99:99'
    return at < bt ? -1 : at > bt ? 1 : 0
  })
  return { hearings: sorted, lookaheadDays }
}

export { statsRouter }
