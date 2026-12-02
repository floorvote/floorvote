import { and, eq, exists, inArray, ne, sql } from 'drizzle-orm'
import { associationConfig, bills, calendarEvents, feedEvents, sessions, users } from '../db/schema'
import { prioritizedBillEntry, billEntryGroupKey } from './calendarVisibility'
import { notificationEmailsEnabled } from './notificationEmails'
import { resolveAssocName, senderFor, unsubscribeHeaders } from './email'
import { toDbTs } from './dbTime'
import { renderHearingAlertEmail, hearingAlertSubject, type AlertHearing } from './hearingAlertEmail'
import type { JobSkipped } from './jobAlert'
import { inAlertWindow, hasNotStarted, hearingClock, localParts, zoneFor } from './hearingAlertWindow'
import type { AppDb, Env } from '../types'
import { PRODUCT_NAME } from '../../../shared/brand'
import { billUrl } from '../../../shared/sessionSlug'

/**
 * Short-notice hearing alerts (#1074). Each hour, a member with the week ahead
 * switch on gets one email listing every hearing on a bill the team's calendar
 * shows that was first recorded since the last run and starts before the end of
 * the second business day after it was recorded.
 */

/** The last run's upper bound: feed events written after it are next run's. */
export const HEARING_ALERT_CURSOR_KEY = 'last_hearing_alert_at'
/**
 * Members whose last alert failed for now (a temporary send failure), each with
 * the cursor their window still starts from, so the next run retries them alone
 * and no one already sent hears twice. JSON `{ [userId]: dbTimestamp }`.
 */
export const HEARING_ALERT_PENDING_KEY = 'hearing_alert_pending'
/** A pending member's window reaches back no further than this, since a hearing on such short notice is long over. */
const PENDING_MAX_MS = 7 * 86400_000
const FIRST_RUN_REACH_MS = 3600_000

export { inAlertWindow, type AlertWindowInput } from './hearingAlertWindow'

/** Parse a stored space-format UTC timestamp. */
const fromDbTs = (ts: string) => new Date(`${ts.replace(' ', 'T')}Z`)

type Pending = Record<string, string>

async function readConfig(db: AppDb, key: string): Promise<string | undefined> {
  return (await db.select().from(associationConfig).where(eq(associationConfig.key, key)).get())?.value
}

function upsertConfig(db: AppDb, key: string, value: string) {
  return db.insert(associationConfig).values({ key, value })
    .onConflictDoUpdate({ target: associationConfig.key, set: { value } })
}

function parsePending(raw: string | undefined): Pending {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'))
  } catch { return {} }
}

/** Move the cursor and replace the pending members, together. */
async function saveState(db: AppDb, cursor: string, pending: Pending): Promise<void> {
  await db.batch([upsertConfig(db, HEARING_ALERT_CURSOR_KEY, cursor), upsertConfig(db, HEARING_ALERT_PENDING_KEY, JSON.stringify(pending))])
}

export type HearingAlertsResult = { recipients: number; sent: number; failed: number }

/**
 * The hourly job. Reads `hearing_added` feed events written after the cursor up
 * to `now`, keeps those whose hearing the team's calendar shows (a bill's own
 * hearing, markup, or meeting, never a deadline, by `prioritizedBillEntry`) and
 * that are short notice, and sends each member with the week ahead switch on one
 * email listing them, each hearing once.
 *
 * The cursor moves to `now` only after the sends. A send that throws leaves it
 * where it was, so the next run sends everything again. A member whose own send
 * fails for now is kept as pending with the cursor their window starts from, and
 * the next run sends them (alone) what they missed; members already sent aren't
 * sent again. A permanent failure (a bad or suppressed address) isn't retried.
 * With the admin's switch off, the cursor moves and nothing is sent, so turning
 * it back on sends nothing stale. Never runs on a demo.
 */
export async function runHearingAlerts(env: Env, db: AppDb, opts: { now?: Date } = {}): Promise<HearingAlertsResult | JobSkipped> {
  if (env.DEMO_MODE === 'true') return { skipped: 'off' }
  const nowDate = opts.now ?? new Date()
  const now = toDbTs(nowDate)

  if (!(await notificationEmailsEnabled(db))) {
    await saveState(db, now, {})
    return { skipped: 'off' }
  }

  const cursor = (await readConfig(db, HEARING_ALERT_CURSOR_KEY)) ?? toDbTs(new Date(nowDate.getTime() - FIRST_RUN_REACH_MS))
  const oldestPending = toDbTs(new Date(nowDate.getTime() - PENDING_MAX_MS))

  const recipients = await db.select({ id: users.id, email: users.email }).from(users)
    .where(and(
      eq(users.emailWeekAheadEnabled, 1),
      exists(db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, users.id))),
    )).all()

  // Each recipient's window starts at the cursor, or earlier for one still pending.
  const pending = parsePending(await readConfig(db, HEARING_ALERT_PENDING_KEY))
  const since = new Map(recipients.map(r => {
    const p = pending[r.id]
    return [r.id, p && p < cursor && p >= oldestPending ? p : cursor]
  }))
  const earliest = [...since.values()].reduce((a, b) => (b < a ? b : a), cursor)

  // A feed event matches its hearing's calendar row by what it announced. The
  // row must still be confirmed: a hearing cancelled before the run is no news.
  const meta = (field: string) => sql`json_extract(${feedEvents.metadata}, ${`$.${field}`})`
  const rows = recipients.length === 0 ? [] : await db
    .select({
      recordedAt: feedEvents.createdAt,
      billId: bills.id, billNumber: bills.billNumber, state: bills.state, session: bills.session, sessionSlug: bills.sessionSlug,
      date: calendarEvents.date, time: calendarEvents.time, location: calendarEvents.location,
      description: calendarEvents.description, kind: calendarEvents.kind,
    })
    .from(feedEvents)
    .innerJoin(bills, eq(bills.id, feedEvents.billId))
    .innerJoin(calendarEvents, and(
      eq(calendarEvents.billId, feedEvents.billId),
      sql`${calendarEvents.date} IS ${meta('date')}`,
      sql`${calendarEvents.time} IS ${meta('time')}`,
      sql`${calendarEvents.location} IS ${meta('location')}`,
      sql`${calendarEvents.description} IS ${meta('description')}`,
    ))
    .where(and(
      inArray(feedEvents.type, ['hearing_added']),
      eq(feedEvents.suppressed, false),
      sql`datetime(${feedEvents.createdAt}) > datetime(${earliest})`,
      sql`datetime(${feedEvents.createdAt}) <= datetime(${now})`,
      prioritizedBillEntry,
      sql`${calendarEvents.kind} IS NOT 'deadline'`,
      ne(calendarEvents.status, 'cancelled'),
    ))
    .orderBy(calendarEvents.date, calendarEvents.time, bills.billNumber)
    .all()

  const fallbackZone = env.CALENDAR_DEFAULT_TZ || 'America/New_York'
  const qualifying = rows.filter(r => {
    const state = r.state || env.STATE || null
    const zone = zoneFor(state, fallbackZone)
    return inAlertWindow({ recordedAt: fromDbTs(r.recordedAt), date: r.date, time: r.time, state }, fallbackZone)
      // A retried member's window can reach back past a hearing that has since started.
      && hasNotStarted(r.date!, hearingClock(r.time), localParts(nowDate, zone))
  })

  // Each recipient's hearings: those recorded in their window, one entry per real
  // meeting (the same meeting on several bills carries every bill, as the calendar shows it).
  const hearingsFor = (from: string): AlertHearing[] => {
    const byMeeting = new Map<string, AlertHearing>()
    for (const r of qualifying) {
      if (fromDbTs(r.recordedAt) <= fromDbTs(from)) continue
      const key = billEntryGroupKey(r)
      let h = byMeeting.get(key)
      if (!h) {
        h = { date: r.date!, time: hearingClock(r.time), location: r.location, description: r.description, zone: zoneFor(r.state || env.STATE || null, fallbackZone), bills: [] }
        byMeeting.set(key, h)
      }
      if (!h.bills.some(b => b.id === r.billId)) {
        h.bills.push({ id: r.billId, billNumber: r.billNumber, state: r.state, href: `${env.APP_URL}${encodeURI(billUrl({ id: r.billId, state: r.state, session: r.session, sessionSlug: r.sessionSlug, billNumber: r.billNumber }))}` })
      }
    }
    return [...byMeeting.values()]
  }

  const assocName = (await resolveAssocName(env, db)) ?? PRODUCT_NAME
  const headers = unsubscribeHeaders(env.APP_URL, 'setting-week-ahead')
  const rendered = new Map<string, { subject: string; html: string }>()
  const messages: { userId: string; since: string; to: string[]; subject: string; html: string }[] = []
  for (const r of recipients) {
    const from = since.get(r.id)!
    const hearings = hearingsFor(from)
    if (hearings.length === 0) continue
    if (!rendered.has(from)) {
      rendered.set(from, {
        subject: hearingAlertSubject(hearings, nowDate),
        html: renderHearingAlertEmail({ hearings, assocName, appUrl: env.APP_URL }),
      })
    }
    messages.push({ userId: r.id, since: from, to: [r.email], ...rendered.get(from)! })
  }

  if (messages.length === 0) {
    await saveState(db, now, {})
    return { recipients: 0, sent: 0, failed: 0 }
  }

  // A throw here leaves the cursor and the pending members as they were.
  const batch = await senderFor(env, db).sendBatch(
    messages.map(m => ({ purpose: 'bulk' as const, to: m.to, subject: m.subject, html: m.html, headers })),
  )
  const nextPending: Pending = {}
  messages.forEach((m, i) => {
    const r = batch.results[i]
    if (r && !r.ok && !r.permanent) nextPending[m.userId] = m.since
  })
  console.log(`[hearing-alerts] sent ${batch.sent}, failed ${batch.failed}, retrying ${Object.keys(nextPending).length} next hour`)
  await saveState(db, now, nextPending)
  return { recipients: messages.length, sent: batch.sent, failed: batch.failed }
}
