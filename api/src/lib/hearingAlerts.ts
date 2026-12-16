import { and, eq, exists, inArray, ne, sql } from 'drizzle-orm'
import { activeUser } from './accountDeletion'
import { associationConfig, bills, bodyEventChanges, calendarEventBills, calendarEvents, feedEvents, userSessions, users } from '../db/schema'
import { prioritizedBillEntry, billEntryGroupKey } from './calendarVisibility'
import { groupHasPriority } from './teamFields'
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
 * Short-notice hearing alerts (#1074, #1075, #1076). Each hour, a member with the week ahead
 * switch on gets one email listing every hearing on a bill the team's calendar
 * shows that was first recorded since the last run and starts before the end of
 * the second business day after it was recorded, every hearing moved into, within, or
 * out of that window, and every hearing cancelled inside it.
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

type Start = { date: string | null; time: string | null }
type EventMeta = Start & { uid: string | null; from: Start | null }

/** A hearing event's date and time, its uid, and for a hearing_changed the date and time it recorded moving from. */
function parseEventMeta(raw: string | null): EventMeta {
  try {
    const v = JSON.parse(raw ?? '{}') as Record<string, unknown>
    const str = (k: string) => (typeof v[k] === 'string' ? (v[k] as string) : null)
    return { date: str('date'), time: str('time'), uid: str('uid'), from: 'prevDate' in v ? { date: str('prevDate'), time: str('prevTime') } : null }
  } catch { return { date: null, time: null, uid: null, from: null } }
}

/**
 * What a hearing_changed moved from: the date and time its own event records, else (an event from before they were
 * recorded, or a stale delivery's) the date and time of the hearing's latest earlier event, by uid. Null when neither
 * exists, as for a hearing whose first delivery wrote no news; what it moved from is then unknown and it doesn't alert.
 */
async function movedFrom(db: AppDb, e: { eventId: string; billId: string; recordedAt: string; eventRowid: number }, said: EventMeta): Promise<Start | null> {
  if (said.from) return said.from
  if (!said.uid) return null
  const prior = await db.select({ metadata: feedEvents.metadata }).from(feedEvents)
    .where(and(
      eq(feedEvents.billId, e.billId),
      inArray(feedEvents.type, ['hearing_added', 'hearing_changed']),
      sql`json_extract(${feedEvents.metadata}, '$.uid') = ${said.uid}`,
      sql`(datetime(${feedEvents.createdAt}) < datetime(${e.recordedAt})
        OR (datetime(${feedEvents.createdAt}) = datetime(${e.recordedAt}) AND ${feedEvents}.rowid < ${e.eventRowid}))`,
    ))
    .orderBy(sql`datetime(${feedEvents.createdAt}) DESC`, sql`${feedEvents}.rowid DESC`)
    .limit(1).get()
  if (!prior) return null
  const was = parseEventMeta(prior.metadata)
  return was.date ? { date: was.date, time: was.time } : null
}

/** The bill ids of an agenda change, or none for a value that isn't a JSON list of strings. */
function parseIds(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}

/** A time zone name the runtime knows, else null. */
function validZone(zone: string | null): string | null {
  if (!zone) return null
  try { new Intl.DateTimeFormat('en-CA', { timeZone: zone }); return zone } catch { return null }
}

/** A hearing's start as a sortable string; a date with no time starts at midnight. */
const startKey = (s: { date: string; time: string | null }) => `${s.date} ${hearingClock(s.time) ?? '00:00:00'}`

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
 * A `hearing_changed` alerts when its date or time changed and the hearing started inside the window, as judged at the
 * time the change was recorded, before or after it: moved into the window, within it, or out of it. A change of place or
 * description alone, or a move wholly outside the window, never alerts. The event records the date and time the hearing
 * moved from (`prevDate`, `prevTime`); an event without them is judged from the hearing's latest earlier event by uid,
 * and with neither it doesn't alert. A hearing added in the same window is listed as new with its details as they are
 * now, and one moved several times is listed once, from where it was to where it is. A `hearing_cancelled` alerts when
 * the hearing, by the date and time the event carries (the row is cancelled now), was inside the window as of the
 * cancellation, to the members whose own window holds no first alert for that hearing: a hearing added and cancelled in
 * one hour, or whose alert to a member is still being retried, sends them no cancellation. Whether a member's switch was
 * on when the original went out isn't stored, so the switch now decides.
 *
 * The cursor moves to that bound only after the sends. A send that throws leaves it
 * where it was, so the next run sends everything again. A member whose own send
 * fails for now is kept as pending with the cursor their window starts from, and
 * the next run sends them (alone) what they missed; members already sent aren't
 * sent again. A permanent failure (a bad or suppressed address) isn't retried.
 * With the admin's switch off, the cursor moves and nothing is sent, so turning
 * it back on sends nothing stale. Never runs on a demo.
 *
 * A posted meeting (a body event) follows the same rules, read from the `body_event_changes` rows the body event sync
 * writes, in the meeting's own time zone, when its agenda names a bill the calendar shows (see below). Bills that
 * join the agenda of a meeting already posted alert on their own, naming only those bills.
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
      activeUser,
      exists(db.select({ id: userSessions.id }).from(userSessions).where(eq(userSessions.userId, users.id))),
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
  type BillRef = AlertHearing['bills'][number]
  type Entry = {
    /** When the change was recorded, and its order among changes recorded at the same time. */
    recordedAt: string; rowid: number
    zone: string; uid: string; date: string; time: string | null
    kind: 'added' | 'moved' | 'cancelled'
    /** Shown while its hearing stands and hasn't started (a cancellation is shown by its own event). */
    listed: boolean
    /** Bills joined the agenda of a meeting already posted: news of those bills only, not of the meeting itself. */
    joined?: boolean
    /** This event was the hearing's first alert, which a later cancellation in the same window is judged against. */
    alertable: boolean
    /** For a move: the date and time it moved from. */
    from?: { date: string; time: string | null }
    /** What the entry shows, and the bills it names: one for a bill's hearing, the agenda's prioritized bills for a posted meeting. */
    show: { kind: string | null; description: string | null; location: string | null }
    bills: BillRef[]
    /** Entries with the same group are the same real meeting: a bill's hearings by the calendar's grouping, a posted meeting by its uid. */
    group: string
  }
  const billRef = (r: { billId: string; billNumber: string; state: string | null; session: string | null; sessionSlug: string | null }): BillRef => ({
    id: r.billId, billNumber: r.billNumber, state: r.state,
    href: `${env.APP_URL}${encodeURI(billUrl({ id: r.billId, state: r.state, session: r.session, sessionSlug: r.sessionSlug, billNumber: r.billNumber }))}`,
  })
  /**
   * What one recorded change of a hearing or posted meeting comes to, or null when it alerts no one. `row` is the
   * calendar row as it is now, `said` the date and time the change recorded, and `moved` (a move's) where it moved from.
   */
  const classify = (c: { type: 'added' | 'moved' | 'cancelled'; recordedAt: string; zone: string; row: { uid: string; status: string; date: string | null; time: string | null }; said: Start; moved: Start | null }):
    Pick<Entry, 'kind' | 'date' | 'time' | 'listed' | 'alertable' | 'from'> | null => {
    const { row, said, moved, zone } = c
    const recordedAt = fromDbTs(c.recordedAt)
    const inWindow = (s: Start) => inAlertWindow({ recordedAt, date: s.date, time: s.time, state: null }, zone)
    const notStarted = (s: { date: string; time: string | null }) => hasNotStarted(s.date, hearingClock(s.time), localParts(nowDate, zone))
    if (c.type === 'cancelled') {
      // The row is cancelled now, so the date and time it had are the event's own.
      if (row.status !== 'cancelled' || !said.date || !inWindow(said) || !notStarted({ date: said.date, time: said.time })) return null
      return { kind: 'cancelled', listed: true, alertable: false, date: said.date, time: hearingClock(said.time) }
    }
    if (c.type === 'moved') {
      // A move alerts when its date or time changed and the hearing started inside the window before or after it: into
      // the window, within it, or out of it. A change of place or description alone, or a move wholly outside, doesn't.
      if (!said.date || !moved?.date || startKey({ date: said.date, time: said.time }) === startKey({ date: moved.date, time: moved.time })) return null
      const was = inWindow(moved)
      const now = inWindow(said)
      if (!was && !now) return null
      // Listed where the row is now, as an added entry is: an older delivery's event can name a time the hearing has left.
      return {
        kind: 'moved', date: row.date!, time: hearingClock(row.time), from: { date: moved.date, time: hearingClock(moved.time) },
        listed: row.status !== 'cancelled' && notStarted({ date: row.date!, time: row.time }),
        // The first the member hears of the hearing, if it was outside the window before.
        alertable: now && !was,
      }
    }
    // Judged by the row as it is now. A hearing cancelled since still counts as alerted, which a cancellation in the same window is judged against.
    const alertable = inWindow(row)
    return { kind: 'added', date: row.date!, time: hearingClock(row.time), alertable, listed: alertable && row.status !== 'cancelled' && notStarted({ date: row.date!, time: row.time }) }
  }
  const entries: Entry[] = []
  for (const row of rows) {
    const zone = zoneFor(row.state || env.STATE || null, fallbackZone)
    const said = parseEventMeta(row.metadata)
    const type = row.type === 'hearing_cancelled' ? 'cancelled' : row.type === 'hearing_changed' ? 'moved' : 'added'
    const e = classify({ type, recordedAt: row.recordedAt, zone, row, said, moved: type === 'moved' ? await movedFrom(db, row, said) : null })
    if (!e) continue
    entries.push({
      ...e, recordedAt: row.recordedAt, rowid: row.eventRowid, zone, uid: row.uid,
      show: { kind: row.kind, description: row.description, location: row.location }, bills: [billRef(row)],
      group: billEntryGroupKey({ kind: row.kind, date: e.date, time: e.time, description: row.description, location: row.location }),
    })
  }

  // Posted meetings (#1076): a body event writes no feed event, so the sync's body_event_changes rows stand in for
  // them. A meeting alerts when its agenda names a bill whose entry the calendar shows (a bill with a priority, or in a
  // group with one), and the instance's event rules haven't hidden it: a meeting shown only through an admin's
  // committee filter never does. Its bills are those prioritized ones. A bill's own hearing that the meeting covers is
  // no entry here (prioritizedBillEntry), so the meeting is listed once.
  const bodyRows = recipients.length === 0 ? [] : await db
    .select({
      rowid: sql<number>`${bodyEventChanges}.rowid`, type: bodyEventChanges.type, recordedAt: bodyEventChanges.createdAt,
      billIds: bodyEventChanges.billIds, changeDate: bodyEventChanges.date, changeTime: bodyEventChanges.time, prevDate: bodyEventChanges.prevDate, prevTime: bodyEventChanges.prevTime,
      eventId: calendarEvents.id, uid: calendarEvents.uid, status: calendarEvents.status, date: calendarEvents.date, time: calendarEvents.time,
      location: calendarEvents.location, description: calendarEvents.description, kind: calendarEvents.kind, timezone: calendarEvents.timezone,
    })
    .from(bodyEventChanges)
    .innerJoin(calendarEvents, and(eq(calendarEvents.uid, bodyEventChanges.eventUid), eq(calendarEvents.source, 'body')))
    .where(and(
      sql`datetime(${bodyEventChanges.createdAt}) > datetime(${earliest})`,
      sql`datetime(${bodyEventChanges.createdAt}) <= datetime(${bound})`,
      sql`${calendarEvents.ruleMatch} IS NOT 0`,
    ))
    .orderBy(calendarEvents.date, calendarEvents.time, calendarEvents.uid)
    .all()
  const agenda = new Map<string, BillRef[]>()
  const eventIds = [...new Set(bodyRows.map(r => r.eventId))]
  for (let i = 0; i < eventIds.length; i += 80) {
    for (const r of await db
      .select({ eventId: calendarEventBills.eventId, billId: bills.id, billNumber: bills.billNumber, state: bills.state, session: bills.session, sessionSlug: bills.sessionSlug })
      .from(calendarEventBills)
      .innerJoin(bills, eq(bills.id, calendarEventBills.billId))
      .where(and(inArray(calendarEventBills.eventId, eventIds.slice(i, i + 80)), groupHasPriority(bills)))
      .orderBy(bills.billNumber).all()) {
      agenda.set(r.eventId, [...(agenda.get(r.eventId) ?? []), billRef(r)])
    }
  }
  for (const r of bodyRows) {
    // An agenda change names the bills that joined an event already posted: the others were told of when it was.
    const joined = r.type === 'agenda' ? new Set<string>(parseIds(r.billIds)) : null
    const named = agenda.get(r.eventId)?.filter(b => !joined || joined.has(b.id))
    if (!named?.length) continue
    const zone = validZone(r.timezone) ?? zoneFor(env.STATE || null, fallbackZone)
    const e = classify({
      type: r.type === 'agenda' ? 'added' : r.type, recordedAt: r.recordedAt, zone, row: r, said: { date: r.changeDate, time: r.changeTime },
      moved: r.prevDate ? { date: r.prevDate, time: r.prevTime } : null,
    })
    if (!e) continue
    entries.push({ ...e, ...(joined ? { joined: true } : {}), recordedAt: r.recordedAt, rowid: r.rowid, zone, uid: r.uid, show: { kind: r.kind, description: r.description, location: r.location }, bills: named, group: `meeting|${r.uid}` })
  }

  // Each recipient's hearings: those recorded in their window, one entry per real
  // meeting (the same meeting on several bills carries every bill, as the calendar shows it).
  // - A cancellation is left out when its hearing's first alert is among the same window's events, since
  //   that member was never told of the hearing (it was added and cancelled in one hour, or their
  //   alert failed for now and is being retried).
  // - A hearing added in the window is listed as new, with its details as they are now, so a move in the same window adds nothing.
  // - A hearing moved more than once in the window is listed once, from where it was when the window began to where it is now, and not at all if that is the same place.
  const hearingsFor = (from: string): AlertHearing[] => {
    const mine = entries.filter(e => fromDbTs(e.recordedAt) > fromDbTs(from))
    // Bills joining an agenda are no first alert for the meeting, and no new listing of it that a move would fold into.
    const unsent = new Set(mine.filter(e => e.kind !== 'cancelled' && e.alertable && !e.joined).map(e => e.uid))
    const addedHere = new Set(mine.filter(e => e.kind === 'added' && e.listed && !e.joined).map(e => e.uid))
    const latestMove = new Map<string, Entry>()
    const firstMove = new Map<string, Entry>()
    for (const e of [...mine].filter(e => e.kind === 'moved').sort((a, b) =>
      a.recordedAt.localeCompare(b.recordedAt) || a.rowid - b.rowid)) {
      latestMove.set(e.uid, e)
      if (!firstMove.has(e.uid)) firstMove.set(e.uid, e)
    }
    const byMeeting = new Map<string, AlertHearing>()
    // A move or cancellation of a meeting names all its bills, the joined ones too, so a joined entry for it adds nothing.
    const told = new Set<string>()
    // Joined entries go last, once the listed moves and cancellations are known.
    for (const e of [...mine.filter(e => !e.joined), ...mine.filter(e => e.joined)]) {
      if (!e.listed) continue
      if (e.joined && told.has(e.uid)) continue
      if (e.kind === 'cancelled' && unsent.has(e.uid)) continue
      if (e.kind === 'moved' && (addedHere.has(e.uid) || latestMove.get(e.uid) !== e)) continue
      const origin = e.kind === 'moved' ? firstMove.get(e.uid)!.from! : undefined
      // Moved and moved back, or an older event after a newer one: the hearing is where the member was told it was.
      if (origin && startKey(origin) === startKey({ date: e.date, time: e.time })) continue
      const key = `${e.kind}|${origin ? startKey(origin) : ''}|${e.group}`
      let h = byMeeting.get(key)
      if (!h) {
        h = { date: e.date, time: e.time, location: e.show.location, description: e.show.description, kind: e.show.kind, zone: e.zone, bills: [],
          ...(e.kind === 'cancelled' ? { cancelled: true } : {}), ...(origin ? { movedFrom: origin } : {}) }
        byMeeting.set(key, h)
      }
      if (e.kind !== 'added') told.add(e.uid)
      for (const b of e.bills) if (!h.bills.some(x => x.id === b.id)) h.bills.push(b)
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
