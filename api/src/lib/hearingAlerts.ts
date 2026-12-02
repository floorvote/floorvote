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
 * Short-notice hearing alerts (#1074, #1075). Each hour, a member with the week ahead
 * switch on gets one email listing every hearing on a bill the team's calendar
 * shows that was first recorded since the last run and starts before the end of
 * the second business day after it was recorded, every hearing moved earlier into
 * that window, and every such hearing cancelled.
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
/**
 * How far the read's upper bound, and so the cursor, trails the cron tick. A feed event's created_at is read before its
 * batch commits, so one stamped just before the tick can land after this run's read. Read only up to five minutes
 * back, it goes next hour instead of never.
 */
export const HEARING_ALERT_LAG_MS = 5 * 60_000
/** Delays before retrying a cursor save that failed, as the 11:00 UTC tick's digest and week ahead write the same table. */
const SAVE_RETRY_DELAYS_MS = [100, 400, 1000]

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

/**
 * Move the cursor and replace the pending members, together. A failed write (D1 answers SQLITE_BUSY when another job
 * writes association_config at the same moment) is retried a few times before it throws, since a cursor left behind
 * after the sends means every member gets the same email again next hour.
 */
async function saveState(db: AppDb, cursor: string, pending: Pending): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await db.batch([upsertConfig(db, HEARING_ALERT_CURSOR_KEY, cursor), upsertConfig(db, HEARING_ALERT_PENDING_KEY, JSON.stringify(pending))])
      return
    } catch (error) {
      if (attempt >= SAVE_RETRY_DELAYS_MS.length) throw error
      console.warn(`[hearing-alerts] cursor save failed (attempt ${attempt + 1}), retrying: ${error instanceof Error ? error.message : String(error)}`)
      await new Promise(resolve => setTimeout(resolve, SAVE_RETRY_DELAYS_MS[attempt]))
    }
  }
}

/** A hearing event's date and time, as the metadata holds them. */
function parseEventMeta(raw: string | null): { date: string | null; time: string | null; uid: string | null } {
  try {
    const v = JSON.parse(raw ?? '{}') as Record<string, unknown>
    const str = (k: string) => (typeof v[k] === 'string' ? (v[k] as string) : null)
    return { date: str('date'), time: str('time'), uid: str('uid') }
  } catch { return { date: null, time: null, uid: null } }
}

/**
 * Whether a hearing_changed moves its hearing into the window: its hearing wasn't alerted before (the hearing's
 * previous event, by uid, wasn't inside the window as recorded) and the new date or time is earlier than that
 * event's. A change of place or description alone moves nothing earlier. With no earlier event to compare (a hearing
 * whose first delivery wrote no news, or an event from before uids), it doesn't alert, since what it moved from is
 * unknown.
 */
async function movedIntoWindow(
  db: AppDb,
  e: { eventId: string; billId: string; recordedAt: string; eventRowid: number },
  said: { date: string | null; time: string | null; uid: string | null },
  zone: string,
): Promise<boolean> {
  if (!said.uid || !said.date) return false
  const prior = await db.select({ metadata: feedEvents.metadata, createdAt: feedEvents.createdAt }).from(feedEvents)
    .where(and(
      eq(feedEvents.billId, e.billId),
      inArray(feedEvents.type, ['hearing_added', 'hearing_changed']),
      sql`json_extract(${feedEvents.metadata}, '$.uid') = ${said.uid}`,
      sql`(datetime(${feedEvents.createdAt}) < datetime(${e.recordedAt})
        OR (datetime(${feedEvents.createdAt}) = datetime(${e.recordedAt}) AND ${feedEvents}.rowid < ${e.eventRowid}))`,
    ))
    .orderBy(sql`datetime(${feedEvents.createdAt}) DESC`, sql`${feedEvents}.rowid DESC`)
    .limit(1).get()
  if (!prior) return false
  const was = parseEventMeta(prior.metadata)
  if (!was.date) return false
  if (inAlertWindow({ recordedAt: fromDbTs(prior.createdAt), date: was.date, time: was.time, state: null }, zone)) return false
  const when = (d: string, t: string | null) => `${d} ${hearingClock(t) ?? '00:00:00'}`
  return when(said.date, said.time) < when(was.date, was.time)
}

export type HearingAlertsResult = { recipients: number; sent: number; failed: number }

/**
 * The hourly job. Reads `hearing_added`, `hearing_changed`, and `hearing_cancelled` feed events written after the cursor up
 * to five minutes before `now` (HEARING_ALERT_LAG_MS), keeps those whose hearing
 * the team's calendar shows (a bill's own hearing, markup, or meeting, never a
 * deadline, by `prioritizedBillEntry`) and that are short notice, and sends each
 * member with the week ahead switch on one email listing them, each hearing once.
 * An event finds its hearing by the uid in its metadata (or, for an event from
 * before uids were stored, by its four fields), and the window and the email read
 * the hearing as it is now.
 *
 * A `hearing_changed` alerts when its hearing's previous event (by uid) wasn't inside the window as recorded and the
 * new date or time is earlier. A `hearing_cancelled` alerts when the hearing, by the date and time the event
 * carries (the row is cancelled now), was inside the window, to the members whose own window holds no alert for that
 * hearing: a hearing added and cancelled in one hour, or whose alert to a member is still being retried, sends them
 * no cancellation. Whether a member's switch was on when the original went out isn't stored, so the switch now decides.
 *
 * The cursor moves to that bound only after the sends. A send that throws leaves it
 * where it was, so the next run sends everything again. A member whose own send
 * fails for now is kept as pending with the cursor their window starts from, and
 * the next run sends them (alone) what they missed; members already sent aren't
 * sent again. A permanent failure (a bad or suppressed address) isn't retried.
 * With the admin's switch off, the cursor moves and nothing is sent, so turning
 * it back on sends nothing stale. Never runs on a demo.
 *
 * Nothing claims the window before sending: two runs at once (a duplicated cron
 * fire) would both send. That errs toward a duplicate over a lost alert, as does
 * a crash between the sends and the save.
 */
export async function runHearingAlerts(env: Env, db: AppDb, opts: { now?: Date } = {}): Promise<HearingAlertsResult | JobSkipped> {
  if (env.DEMO_MODE === 'true') return { skipped: 'off' }
  const nowDate = opts.now ?? new Date()
  const bound = toDbTs(new Date(nowDate.getTime() - HEARING_ALERT_LAG_MS))

  if (!(await notificationEmailsEnabled(db))) {
    await saveState(db, bound, {})
    return { skipped: 'off' }
  }

  const cursor = (await readConfig(db, HEARING_ALERT_CURSOR_KEY)) ?? toDbTs(new Date(fromDbTs(bound).getTime() - FIRST_RUN_REACH_MS))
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

  // A feed event finds its hearing's calendar row by the uid it names, or, for an
  // event from before uids were stored, by its four fields. A hearing_added or
  // hearing_changed needs the row still standing (a hearing cancelled before the run is
  // no news); a hearing_cancelled needs it cancelled.
  const meta = (field: string) => sql`json_extract(${feedEvents.metadata}, ${`$.${field}`})`
  const rows = recipients.length === 0 ? [] : await db
    .select({
      eventId: feedEvents.id, type: feedEvents.type, metadata: feedEvents.metadata, eventRowid: sql<number>`${feedEvents}.rowid`,
      recordedAt: feedEvents.createdAt, uid: calendarEvents.uid, status: calendarEvents.status,
      billId: bills.id, billNumber: bills.billNumber, state: bills.state, session: bills.session, sessionSlug: bills.sessionSlug,
      date: calendarEvents.date, time: calendarEvents.time, location: calendarEvents.location,
      description: calendarEvents.description, kind: calendarEvents.kind,
    })
    .from(feedEvents)
    .innerJoin(bills, eq(bills.id, feedEvents.billId))
    .innerJoin(calendarEvents, and(
      eq(calendarEvents.billId, feedEvents.billId),
      sql`(${calendarEvents.uid} = ${meta('uid')} OR (${meta('uid')} IS NULL
        AND ${calendarEvents.date} IS ${meta('date')} AND ${calendarEvents.time} IS ${meta('time')}
        AND ${calendarEvents.location} IS ${meta('location')} AND ${calendarEvents.description} IS ${meta('description')}))`,
    ))
    .where(and(
      inArray(feedEvents.type, ['hearing_added', 'hearing_changed', 'hearing_cancelled']),
      eq(feedEvents.suppressed, false),
      sql`datetime(${feedEvents.createdAt}) > datetime(${earliest})`,
      sql`datetime(${feedEvents.createdAt}) <= datetime(${bound})`,
      prioritizedBillEntry,
      sql`${calendarEvents.kind} IS NOT 'deadline'`,
    ))
    .orderBy(calendarEvents.date, calendarEvents.time, bills.billNumber)
    .all()

  const fallbackZone = env.CALENDAR_DEFAULT_TZ || 'America/New_York'
  type Entry = { row: (typeof rows)[number]; zone: string; cancelled: boolean; listed: boolean; date: string; time: string | null; uid: string; alertable: boolean }
  const entries: Entry[] = []
  for (const row of rows) {
    const zone = zoneFor(row.state || env.STATE || null, fallbackZone)
    const recordedAt = fromDbTs(row.recordedAt)
    const said = parseEventMeta(row.metadata)
    if (row.type === 'hearing_cancelled') {
      // The row is cancelled now, so the date and time it had are the event's own.
      if (row.status !== 'cancelled' || !said.date) continue
      if (!inAlertWindow({ recordedAt, date: said.date, time: said.time, state: null }, zone)) continue
      if (!hasNotStarted(said.date, hearingClock(said.time), localParts(nowDate, zone))) continue
      entries.push({ row, zone, cancelled: true, listed: true, date: said.date, time: hearingClock(said.time), uid: row.uid, alertable: false })
      continue
    }
    // Would this event have alerted: its hearing inside the window as recorded, and for a move, newly so? A hearing
    // cancelled since still counts as alerted, which a cancellation in the same window is judged against.
    let alertable = inAlertWindow({ recordedAt, date: row.date, time: row.time, state: null }, zone)
    if (alertable && row.type === 'hearing_changed') alertable = await movedIntoWindow(db, row, said, zone)
    // Listed only while the hearing stands, and (for a retried member's window, which can reach back) hasn't started.
    const listed = alertable && row.status !== 'cancelled' && hasNotStarted(row.date!, hearingClock(row.time), localParts(nowDate, zone))
    entries.push({ row, zone, cancelled: false, listed, date: row.date!, time: hearingClock(row.time), uid: row.uid, alertable })
  }

  // Each recipient's hearings: those recorded in their window, one entry per real
  // meeting (the same meeting on several bills carries every bill, as the calendar shows it).
  // A cancellation is left out when its hearing's alert is among the same window's events, since
  // that member was never told of the hearing (it was added and cancelled in one hour, or their
  // alert failed for now and is being retried).
  const hearingsFor = (from: string): AlertHearing[] => {
    const inWindow = (e: Entry) => fromDbTs(e.row.recordedAt) > fromDbTs(from)
    const unsent = new Set(entries.filter(e => !e.cancelled && e.alertable && inWindow(e)).map(e => e.uid))
    const byMeeting = new Map<string, AlertHearing>()
    for (const e of entries) {
      const { row: r } = e
      if (!e.listed || !inWindow(e)) continue
      if (e.cancelled && unsent.has(e.uid)) continue
      const key = `${e.cancelled ? 'cancelled' : 'on'}|${billEntryGroupKey({ kind: r.kind, date: e.date, time: e.time, description: r.description, location: r.location })}`
      let h = byMeeting.get(key)
      if (!h) {
        h = { date: e.date, time: e.time, location: r.location, description: r.description, kind: r.kind, zone: e.zone, bills: [], ...(e.cancelled ? { cancelled: true } : {}) }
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
    await saveState(db, bound, {})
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
  await saveState(db, bound, nextPending)
  return { recipients: messages.length, sent: batch.sent, failed: batch.failed }
}
