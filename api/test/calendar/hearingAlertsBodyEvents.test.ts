import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { env } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill, seedCalendarEvent, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig, bills, bodyEventChanges, calendarEventBills, calendarEvents, users } from '../../src/db/schema'
import { runHearingAlerts } from '../../src/lib/hearingAlerts'
import { syncBodyEvents, type CentralBodyEvent } from '../../src/lib/bodyEvents'
import { hearingUid } from '../../src/lib/hearingUid'
import { mail, resetMail } from '../mail'
import type { PurposeMessage } from '../../../shared/emailSender'

// Short-notice alerts for posted meetings (#1076): a body event (the
// legislature's own calendar) alerts when its agenda names a bill the team's
// calendar shows and it starts within the window. The hourly body event sync
// writes a body_event_changes row for each new, moved, or cancelled event, and
// the hourly alert job reads those since its cursor.

vi.mock('../../src/lib/email', async (importOriginal) =>
  (await import('../mail')).withFakeSender(await importOriginal<typeof import('../../src/lib/email')>()))

// Tuesday, December 1, 2026, 3 p.m. in DC. Tomorrow is Wednesday the 2nd.
const NOW = new Date('2026-12-01T20:00:00Z')
const RECORDED = '2026-12-01 19:30:00'
const EARLIER = '2026-12-01 10:00:00'

const db = () => getDb(env.DB)
const run = (now = NOW) => runHearingAlerts(env as any, db(), { now })
const sent = (): PurposeMessage[] => mail.sent()
const sentTo = () => sent().flatMap(m => m.to).sort()
const first = () => { expect(sent().length).toBeGreaterThan(0); return sent()[0] }
const onlySubject = () => {
  const subjects = [...new Set(sent().map(m => m.subject))]
  expect(subjects).toHaveLength(1)
  return subjects[0]
}
const bothAlerted = ['also-on@example.test', 'on@example.test']
const count = (html: string, text: string) => html.split(text).length - 1

type When = { date: string; time: string | null }
const WEDNESDAY: When = { date: '2026-12-02', time: '09:00:00' }
const NEXT_WEEK: When = { date: '2026-12-09', time: '09:00:00' }

let n = 0
const bill = (billNumber = 'SB 12', priority: 'high' | 'medium' | 'low' | null = 'high') =>
  seedBill({ billNumber, state: 'DC', priority, externalId: `legiscan:${++n}`, session: '2026 Regular Session', sessionSlug: '2026' })

type Body = {
  uid?: string; when?: When; description?: string; location?: string | null; kind?: string; status?: 'confirmed' | 'cancelled'
  ruleMatch?: number | null; timezone?: string | null; bills?: string[]
}
/** A body event's calendar row with its agenda bills linked. Returns its uid. */
async function seedBody(o: Body = {}): Promise<string> {
  const uid = o.uid ?? `council-${++n}@lims.test`
  const id = crypto.randomUUID()
  const when = o.when ?? WEDNESDAY
  await db().insert(calendarEvents).values({
    id, uid, billId: null, source: 'body', kind: o.kind ?? 'hearing', status: o.status ?? 'confirmed',
    date: when.date, time: when.time, location: o.location === undefined ? 'Room 412' : o.location,
    description: o.description ?? 'Housing roundtable: Tenant protections', ruleMatch: o.ruleMatch === undefined ? null : o.ruleMatch,
    timezone: o.timezone === undefined ? 'America/New_York' : o.timezone,
  })
  for (const billId of o.bills ?? []) await db().insert(calendarEventBills).values({ eventId: id, billId })
  return uid
}
type Change = { type: 'added' | 'moved' | 'cancelled' | 'agenda'; when?: When; from?: When; recorded?: string; billIds?: string[] }
/** The change row the sync writes. A move names where it moved from. */
const record = (uid: string, c: Change) =>
  db().insert(bodyEventChanges).values({
    id: crypto.randomUUID(), eventUid: uid, type: c.type, date: (c.when ?? WEDNESDAY).date, time: (c.when ?? WEDNESDAY).time,
    prevDate: c.from?.date ?? null, prevTime: c.from?.time ?? null, billIds: c.billIds ? JSON.stringify(c.billIds) : null, createdAt: c.recorded ?? RECORDED,
  })
/** A new meeting on the agenda of a prioritized bill, tomorrow. Returns its uid. */
async function postedMeeting(o: Body = {}, c: Change = { type: 'added' }, billId?: string) {
  const uid = await seedBody({ bills: [billId ?? await bill()], ...o })
  await record(uid, c)
  return uid
}
const control = () => postedMeeting({ description: 'Control meeting' }, { type: 'added' }, undefined)

/** The capabilities the instance cached at an earlier sync: these states had body events then. */
const knowBodyEvents = (states: string[], ageMs = 0) =>
  db().insert(associationConfig).values({
    key: 'state_capabilities',
    value: JSON.stringify({ data: Object.fromEntries(states.map(st => [st, { bodyEvents: true, deadlines: true }])), cachedAt: new Date(Date.now() - ageMs).toISOString() }),
  })

beforeEach(async () => {
  await clearDb()
  resetMail()
  await seedSession(await seedUser({ email: 'on@example.test' }))
  await seedSession(await seedUser({ email: 'also-on@example.test' }))
  const off = await seedUser({ email: 'off@example.test' })
  await seedSession(off)
  await db().update(users).set({ emailWeekAheadEnabled: 0 }).where(eq(users.id, off))
})

describe('a posted meeting whose agenda names a priority bill', () => {
  it('alerts members with the switch on, naming the meeting, the bill, the time, and the place', async () => {
    await postedMeeting({ description: 'Housing roundtable: Tenant protections' })
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    const m = first()
    expect(m.subject).toBe('Hearing tomorrow: SB 12')
    expect(m.html).toContain('Housing roundtable: Tenant protections')
    expect(m.html).toContain('SB 12')
    expect(m.html).toContain('Wednesday, December 2')
    expect(m.html).toContain('9 a.m.')
    expect(m.html).toContain('Room 412')
    expect(m.html).toContain(`${env.APP_URL}/DC/2026/SB%2012`)
  })

  it('alerts a meeting on the agenda of a bill whose companion holds the priority', async () => {
    const holder = await bill('HB 30', 'medium')
    const companion = await bill('SB 31', null)
    await db().update(bills).set({ groupKey: 'g-1' }).where(eq(bills.id, holder))
    await db().update(bills).set({ groupKey: 'g-1' }).where(eq(bills.id, companion))
    await postedMeeting({}, { type: 'added' }, companion)
    await run()
    expect(first().subject).toBe('Hearing tomorrow: SB 31')
  })

  it('names only the prioritized bills of an agenda, and lists the meeting once', async () => {
    const a = await bill('SB 40')
    const b = await bill('HB 41')
    const tracked = await bill('HB 42', null)
    await postedMeeting({ bills: [a, b, tracked] }, { type: 'added' }, a)
    await run()
    const m = first()
    expect(m.subject).toBe('Hearing tomorrow: HB 41, SB 40')
    expect(count(m.html, 'Housing roundtable')).toBe(1)
    expect(m.html).not.toContain('HB 42')
  })

  it('judges the window in the meeting\'s own time zone', async () => {
    // Recorded Friday 01:00 in DC, Thursday 20:00 in Honolulu. Tuesday is the second business day after Friday, but Monday is after Thursday.
    const at = '2026-12-04 06:00:00'
    const tuesday: When = { date: '2026-12-08', time: '10:00:00' }
    await postedMeeting({ when: tuesday, timezone: 'Pacific/Honolulu' }, { type: 'added', when: tuesday, recorded: at })
    await run(new Date('2026-12-04T07:00:00Z'))
    expect(sent()).toEqual([])
    resetMail()
    await db().delete(associationConfig).where(eq(associationConfig.key, 'last_hearing_alert_at'))
    await postedMeeting({ when: tuesday, timezone: 'America/New_York' }, { type: 'added', when: tuesday, recorded: at })
    await run(new Date('2026-12-04T07:00:00Z'))
    expect(sentTo()).toEqual(bothAlerted)
  })

  it('counts a meeting with a date and no time from the start of its date', async () => {
    await postedMeeting({ when: { date: '2026-12-02', time: null } })
    await run()
    expect(first().subject).toBe('Hearing tomorrow: SB 12')
    expect(first().html).not.toContain('a.m.')
  })

  it('sends a member with the week ahead switch off nothing, and nothing with Email to members off', async () => {
    await postedMeeting()
    await db().insert(associationConfig).values({ key: 'notification_emails_enabled', value: 'false' })
    expect(await run()).toEqual({ skipped: 'off' })
    expect(sent()).toEqual([])
  })

  it('escapes a meeting\'s title and agenda', async () => {
    await postedMeeting({ description: '<script>alert(1)</script> & "Housing": <b>agenda</b>', location: '<img src=x onerror=1>' })
    await run()
    const m = first()
    expect(m.html).not.toContain('<script>alert(1)')
    expect(m.html).not.toContain('<img src=x')
    expect(m.html).not.toContain('<b>agenda</b>')
    expect(m.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('rides in one email with a bill hearing found the same hour', async () => {
    await postedMeeting()
    const other = await bill('HB 7')
    const uid = `hearing-${crypto.randomUUID()}@test`
    await seedCalendarEvent(other, { uid, kind: 'hearing', date: '2026-12-02', time: '14:00:00', description: 'Committee on Finance' })
    const { feedEvents } = await import('../../src/db/schema')
    await db().insert(feedEvents).values({
      id: crypto.randomUUID(), type: 'hearing_added', billId: other, userId: 'system',
      metadata: JSON.stringify({ date: '2026-12-02', time: '14:00:00', location: 'Room 35', description: 'Committee on Finance', uid }), createdAt: RECORDED,
    })
    await run()
    expect(onlySubject()).toBe('2 hearings soon on your prioritized bills')
    expect(first().html).toContain('Housing roundtable')
    expect(first().html).toContain('Committee on Finance')
  })
})

describe('what a posted meeting does not alert', () => {
  it('a meeting shown only through a committee event filter, whose agenda names no priority bill', async () => {
    const tracked = await bill('HB 50', null)
    await seedBody({ description: 'Filter-only meeting', bills: [tracked], ruleMatch: 1 })
    await seedBody({ description: 'Meeting with no bills', bills: [], ruleMatch: 1 })
    const uids = (await db().select({ uid: calendarEvents.uid }).from(calendarEvents).all()).map(r => r.uid)
    for (const uid of uids) await record(uid, { type: 'added' })
    await control()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 12')
    expect(first().html).toContain('Control meeting')
    expect(first().html).not.toContain('Filter-only meeting')
  })

  it('a meeting the instance\'s event rules hide', async () => {
    await postedMeeting({ description: 'Hidden meeting', ruleMatch: 0 })
    await control()
    await run()
    expect(first().html).not.toContain('Hidden meeting')
    expect(first().html).toContain('Control meeting')
  })

  it('a meeting outside the window, or one that has already started', async () => {
    await postedMeeting({ description: 'Friday meeting', when: { date: '2026-12-04', time: '09:00:00' } }, { type: 'added' })
    await postedMeeting({ description: 'Earlier today', when: { date: '2026-12-01', time: '09:00:00' } }, { type: 'added' })
    await control()
    await run()
    expect(first().html).not.toContain('Friday meeting')
    expect(first().html).not.toContain('Earlier today')
    expect(first().html).toContain('Control meeting')
  })

  it('a meeting recorded before the cursor, and one recorded since the last run is sent only once', async () => {
    await db().insert(associationConfig).values({ key: 'last_hearing_alert_at', value: '2026-12-01 19:40:00' })
    await postedMeeting({ description: 'Before the cursor' })
    await postedMeeting({ description: 'After the cursor' }, { type: 'added', recorded: '2026-12-01 19:50:00' })
    await run()
    expect(first().html).not.toContain('Before the cursor')
    expect(first().html).toContain('After the cursor')
    resetMail()
    await run()
    expect(sent()).toEqual([])
  })

  it('a meeting cancelled before the job ran', async () => {
    await postedMeeting({ description: 'Gone meeting', status: 'cancelled' }, { type: 'added' })
    await control()
    await run()
    expect(first().html).not.toContain('Gone meeting')
  })

  it('a meeting added and cancelled in one hour', async () => {
    const uid = await postedMeeting({ description: 'Blink meeting', status: 'cancelled' })
    await record(uid, { type: 'cancelled', recorded: '2026-12-01 19:40:00' })
    await control()
    await run()
    expect(first().html).not.toContain('Blink meeting')
  })

  it('a meeting on the agenda of no bill the instance holds', async () => {
    await postedMeeting({ description: 'Unknown agenda', bills: [] })
    await control()
    await run()
    expect(first().html).not.toContain('Unknown agenda')
  })
})

describe('a meeting that is also a bill\'s own hearing entry', () => {
  /** The bill's hearing entry as a delivery leaves it, with the hearing_added event that announced it. */
  async function hearingEntry(billId: string, coveredBy: string | null) {
    const uid = `hearing-${crypto.randomUUID()}@test`
    await seedCalendarEvent(billId, { uid, kind: 'hearing', date: '2026-12-02', time: '09:00:00', location: 'Room 412', description: 'Public Hearing on SB 12' })
    await db().update(calendarEvents).set({ coveredBy }).where(eq(calendarEvents.uid, uid))
    const { feedEvents } = await import('../../src/db/schema')
    await db().insert(feedEvents).values({
      id: crypto.randomUUID(), type: 'hearing_added', billId, userId: 'system',
      metadata: JSON.stringify({ date: '2026-12-02', time: '09:00:00', location: 'Room 412', description: 'Public Hearing on SB 12', uid }), createdAt: RECORDED,
    })
  }

  it('is listed once when the meeting covers the entry', async () => {
    const b = await bill()
    const uid = await seedBody({ bills: [b], description: 'Committee of the Whole hearing: SB 12' })
    await record(uid, { type: 'added' })
    await hearingEntry(b, uid)
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 12')
    expect(count(first().html, 'SB 12')).toBeGreaterThan(0)
    expect(count(first().html, 'Committee of the Whole hearing')).toBe(1)
    expect(first().html).not.toContain('Public Hearing on SB 12')
  })

  it('lists the entry itself when its cover is hidden by the event rules, and the hidden meeting not at all', async () => {
    const b = await bill()
    const uid = await seedBody({ bills: [b], description: 'Committee of the Whole hearing: SB 12', ruleMatch: 0 })
    await record(uid, { type: 'added' })
    await hearingEntry(b, uid)
    await run()
    expect(first().html).toContain('Public Hearing on SB 12')
    expect(first().html).not.toContain('Committee of the Whole hearing')
  })

  it('is listed once end to end, from the sync to the email', async () => {
    const handle = 'legiscan:9001'
    const b = await seedBill({ billNumber: 'SB 12', state: 'DC', priority: 'high', externalId: handle, session: '2026 Regular Session', sessionSlug: '2026' })
    const identity = 'hearing|2026-12-02|public hearing on sb 12'
    await db().insert(associationConfig).values({ key: 'state_coverage', value: '["DC"]' })
    await knowBodyEvents(['DC'])
    await hearingEntry(b, null)
    await db().update(calendarEvents).set({ uid: hearingUid(handle, identity, env.TENANT_ID) }).where(eq(calendarEvents.billId, b))
    const event: CentralBodyEvent = {
      uid: 'council-9@lims.test', state: 'DC', kind: 'hearing', type: 'Hearing', date: '2026-12-02', time: '09:00', timezone: 'America/New_York',
      committee: { committeeId: '1', name: 'Committee of the Whole' }, jointWith: null, location: 'Room 412', title: 'Committee of the Whole hearing',
      agenda: [{ topic: 'The SB 12 act', billNumber: 'SB 12' }], url: null, eventHash: 'h1', cancelled: false,
      bills: [handle], covers: [{ billId: handle, identityKey: identity }],
    }
    stubFetch(async () => new Response(JSON.stringify({ capabilities: { DC: { bodyEvents: true, deadlines: true } }, events: [event] }), { headers: { 'content-type': 'application/json' } }))
    await syncBodyEvents(env as any, db())
    await db().update(bodyEventChanges).set({ createdAt: RECORDED })
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 12')
    expect(count(first().html, 'Committee of the Whole hearing')).toBe(1)
    expect(first().html).not.toContain('Public Hearing on SB 12')
  })
})

describe('a posted meeting moved or cancelled', () => {
  it('alerts a meeting moved from next week to tomorrow, naming the new and the old time', async () => {
    await postedMeeting({}, { type: 'moved', when: WEDNESDAY, from: NEXT_WEEK })
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().subject).toBe('Hearing moved: SB 12')
    expect(first().html).toContain('Moved: SB 12 hearing, now Wednesday 9 a.m.')
    expect(first().html).toContain('Wednesday, December 9, 9 a.m.')
    expect(first().html).toContain('line-through')
  })

  it('alerts a meeting moved within the window', async () => {
    await postedMeeting({ when: { date: '2026-12-02', time: '14:00:00' } }, { type: 'moved', when: { date: '2026-12-02', time: '14:00:00' }, from: WEDNESDAY })
    await run()
    expect(first().html).toContain('Moved: SB 12 hearing, now Wednesday 2 p.m.')
  })

  it('alerts a meeting moved out of the window', async () => {
    await postedMeeting({ when: NEXT_WEEK }, { type: 'moved', when: NEXT_WEEK, from: WEDNESDAY })
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().subject).toBe('Hearing moved: SB 12')
    expect(first().html).toContain('December 9')
  })

  it('does not alert a meeting moved wholly outside the window', async () => {
    const later: When = { date: '2026-12-10', time: '09:00:00' }
    await postedMeeting({ description: 'Far meeting', when: later }, { type: 'moved', when: later, from: NEXT_WEEK })
    await control()
    await run()
    expect(first().html).not.toContain('Far meeting')
    expect(first().html).toContain('Control meeting')
  })

  it('tells members a meeting in the window was cancelled', async () => {
    await postedMeeting({ status: 'cancelled' }, { type: 'cancelled', recorded: RECORDED })
    // The meeting was announced earlier, so it is the cancellation that is news.
    await db().delete(bodyEventChanges).where(eq(bodyEventChanges.type, 'added'))
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().subject).toBe('Hearing cancelled: SB 12')
    expect(first().html).toContain('Cancelled: SB 12 hearing, Wednesday 9 a.m.')
    expect(first().html).toContain('Housing roundtable')
  })

  it('names a cancelled meeting by its kind', async () => {
    await postedMeeting({ status: 'cancelled', kind: 'meeting' }, { type: 'cancelled', recorded: RECORDED })
    await db().delete(bodyEventChanges).where(eq(bodyEventChanges.type, 'added'))
    await run()
    expect(first().html).toContain('Cancelled: SB 12 meeting, Wednesday 9 a.m.')
  })

  it('does not alert a cancellation outside the window', async () => {
    await postedMeeting({ description: 'Far meeting', status: 'cancelled', when: NEXT_WEEK }, { type: 'cancelled', when: NEXT_WEEK })
    await control()
    await run()
    expect(first().html).not.toContain('Far meeting')
  })

  it('does not alert a cancellation or move of a meeting shown only through a committee filter', async () => {
    const tracked = await bill('HB 50', null)
    const a = await seedBody({ description: 'Filter cancelled', bills: [tracked], ruleMatch: 1, status: 'cancelled' })
    const b = await seedBody({ description: 'Filter moved', bills: [tracked], ruleMatch: 1, when: WEDNESDAY })
    await record(a, { type: 'cancelled' })
    await record(b, { type: 'moved', from: NEXT_WEEK })
    await control()
    await run()
    expect(first().html).not.toContain('Filter')
  })

  it('reads a cancelled meeting\'s old time from the change, and skips one that has already started', async () => {
    const past: When = { date: '2026-12-01', time: '09:00:00' }
    await postedMeeting({ description: 'Started meeting', status: 'cancelled', when: { date: '2026-12-09', time: '09:00:00' } }, { type: 'cancelled', when: past })
    await control()
    await run()
    expect(first().html).not.toContain('Started meeting')
  })

  it('tells a member of a cancellation after a move in an earlier hour', async () => {
    const uid = await seedBody({ bills: [await bill()], status: 'cancelled', description: 'Twice changed' })
    await record(uid, { type: 'moved', recorded: EARLIER, from: NEXT_WEEK })
    await record(uid, { type: 'cancelled' })
    await run()
    expect(first().subject).toBe('Hearing cancelled: SB 12')
  })

  it('lists a meeting moved twice in one hour once, and a move and move back not at all', async () => {
    const afternoon: When = { date: '2026-12-02', time: '14:00:00' }
    const once = await seedBody({ bills: [await bill()], description: 'Twice moved', when: afternoon })
    await record(once, { type: 'moved', when: { date: '2026-12-02', time: '11:00:00' }, from: NEXT_WEEK, recorded: '2026-12-01 19:20:00' })
    await record(once, { type: 'moved', when: afternoon, from: { date: '2026-12-02', time: '11:00:00' }, recorded: '2026-12-01 19:40:00' })
    const back = await seedBody({ bills: [await bill('HB 8')], description: 'Back again', when: WEDNESDAY })
    await record(back, { type: 'moved', when: NEXT_WEEK, from: WEDNESDAY, recorded: '2026-12-01 19:20:00' })
    await record(back, { type: 'moved', when: WEDNESDAY, from: NEXT_WEEK, recorded: '2026-12-01 19:40:00' })
    await run()
    expect(first().subject).toBe('Hearing moved: SB 12')
    expect(count(first().html, 'Twice moved')).toBe(1)
    expect(first().html).not.toContain('Back again')
  })

  it('rides with a new meeting in one email', async () => {
    await postedMeeting({ description: 'New meeting' })
    await postedMeeting({ description: 'Moved meeting' }, { type: 'moved', from: NEXT_WEEK })
    await run()
    expect(onlySubject()).toBe('2 hearing updates on your prioritized bills')
  })
})

describe('body event changes the sync records', () => {
  const HANDLE = 'legiscan:777'
  let current: CentralBodyEvent[]
  const event = (o: Partial<CentralBodyEvent> = {}): CentralBodyEvent => ({
    uid: 'council-100@lims.test', state: 'DC', kind: 'hearing', type: 'Roundtable', date: '2026-12-02', time: '09:00', timezone: 'America/New_York',
    committee: { committeeId: '1', name: 'Committee on Housing' }, jointWith: null, location: 'Room 412', title: 'Housing roundtable',
    agenda: [{ topic: 'Tenant protections', billNumber: null }], url: null, eventHash: 'h1', cancelled: false, bills: [], covers: [], ...o,
  })
  const sync = () => syncBodyEvents(env as any, db())
  const changes = async () => (await db().select().from(bodyEventChanges).orderBy(bodyEventChanges.createdAt).all())
    .map(({ id, createdAt, ...rest }) => rest)
  afterEach(() => vi.unstubAllGlobals())
  beforeEach(async () => {
    await db().insert(associationConfig).values({ key: 'state_coverage', value: '["DC"]' })
    await knowBodyEvents(['DC'])
    current = [event()]
    stubFetch(async () => new Response(JSON.stringify({ capabilities: { DC: { bodyEvents: true, deadlines: true } }, events: current }), { headers: { 'content-type': 'application/json' } }))
  })

  it('writes an added change for a new event, and none for one that is only resent', async () => {
    await sync()
    expect(await changes()).toEqual([{ eventUid: 'council-100@lims.test', type: 'added', date: '2026-12-02', time: '09:00', prevDate: null, prevTime: null, billIds: null }])
    await sync()
    expect(await changes()).toHaveLength(1)
  })

  it('writes a moved change with the date and time it moved from', async () => {
    await sync()
    current = [event({ date: '2026-12-03', time: '14:00', eventHash: 'h2' })]
    await sync()
    expect((await changes())[1]).toEqual({ eventUid: 'council-100@lims.test', type: 'moved', date: '2026-12-03', time: '14:00', prevDate: '2026-12-02', prevTime: '09:00', billIds: null })
  })

  it('writes no change for a change of place, title, or agenda alone', async () => {
    await sync()
    current = [event({ location: 'Room 1', title: 'Renamed', agenda: [{ topic: 'Other', billNumber: null }], eventHash: 'h2' })]
    await sync()
    expect(await changes()).toHaveLength(1)
  })

  it('writes a cancelled change with the date and time it had, and an added change when it comes back', async () => {
    await sync()
    current = [event({ cancelled: true, eventHash: 'h2' })]
    await sync()
    current = [event({ eventHash: 'h3' })]
    await sync()
    expect((await changes()).map(c => [c.type, c.date, c.time])).toEqual([['added', '2026-12-02', '09:00'], ['cancelled', '2026-12-02', '09:00'], ['added', '2026-12-02', '09:00']])
  })

  it('marks an event central stops sending cancelled and writes no change, since central never really cancels by leaving one out', async () => {
    current = [event(), event({ uid: 'council-101@lims.test', eventHash: 'x' })]
    await sync()
    current = [event()]
    await sync()
    expect(await db().select().from(calendarEvents).where(eq(calendarEvents.uid, 'council-101@lims.test')).get()).toMatchObject({ status: 'cancelled', sequence: 1 })
    expect((await changes()).filter(c => c.type === 'cancelled')).toEqual([])
  })

  it('writes nothing for an event cancelled before the instance ever had it', async () => {
    current = [event({ cancelled: true })]
    await sync()
    expect(await changes()).toEqual([])
  })

  it('deletes changes older than 30 days and keeps newer ones', async () => {
    await db().insert(bodyEventChanges).values([
      { id: 'old', eventUid: 'x', type: 'added', date: '2026-01-01', time: null, createdAt: '2020-01-01 00:00:00' },
      { id: 'recent', eventUid: 'y', type: 'added', date: '2026-01-01', time: null, createdAt: new Date(Date.now() - 5 * 86400_000).toISOString().replace('T', ' ').slice(0, 19) },
    ])
    await sync()
    expect((await db().select({ id: bodyEventChanges.id }).from(bodyEventChanges).all()).map(r => r.id).sort()).not.toContain('old')
    expect((await db().select({ id: bodyEventChanges.id }).from(bodyEventChanges).all()).map(r => r.id)).toContain('recent')
  })

  it('lets the alert job alert on the agenda bill, from a sync to an email', async () => {
    await seedBill({ billNumber: 'SB 5', state: 'DC', priority: 'high', externalId: HANDLE, session: '2026 Regular Session', sessionSlug: '2026' })
    current = [event({ bills: [HANDLE] })]
    await sync()
    await db().update(bodyEventChanges).set({ createdAt: RECORDED })
    await run()
    expect(first().subject).toBe('Hearing tomorrow: SB 5')
    expect(first().html).toContain('Housing roundtable')
  })
})

describe('a priority bill added to a meeting already posted', () => {
  it('alerts naming only the added bill, not one members were told of already', async () => {
    const told = await bill('SB 60')
    const added = await bill('HB 61')
    const uid = await seedBody({ bills: [told, added], description: 'Revised notice' })
    await record(uid, { type: 'added', recorded: EARLIER })
    await record(uid, { type: 'agenda', billIds: [added] })
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().subject).toBe('Hearing tomorrow: HB 61')
    expect(first().html).toContain('Revised notice')
    expect(first().html).not.toContain('SB 60')
  })

  it('alerts a meeting first posted with no priority bill, then given one', async () => {
    const tracked = await bill('HB 50', null)
    const added = await bill('SB 12')
    const uid = await seedBody({ bills: [tracked, added] })
    await record(uid, { type: 'added', recorded: EARLIER })
    await record(uid, { type: 'agenda', billIds: [added] })
    await run()
    expect(first().subject).toBe('Hearing tomorrow: SB 12')
    expect(first().html).not.toContain('HB 50')
  })

  it('does not alert a bill added to a meeting outside the window, or a bill the calendar does not show', async () => {
    const far = await bill('SB 70')
    const unprioritized = await bill('HB 71', null)
    const a = await seedBody({ bills: [far], description: 'Far meeting', when: NEXT_WEEK })
    await record(a, { type: 'agenda', when: NEXT_WEEK, billIds: [far] })
    const b = await seedBody({ bills: [unprioritized], description: 'Plain meeting' })
    await record(b, { type: 'agenda', billIds: [unprioritized] })
    await control()
    await run()
    expect(first().html).not.toContain('Far meeting')
    expect(first().html).not.toContain('Plain meeting')
    expect(first().html).toContain('Control meeting')
  })

  it('does not alert one the rules hide, or one cancelled since', async () => {
    const x = await bill('SB 80')
    const hidden = await seedBody({ bills: [x], description: 'Hidden meeting', ruleMatch: 0 })
    await record(hidden, { type: 'agenda', billIds: [x] })
    const y = await bill('SB 81')
    const gone = await seedBody({ bills: [y], description: 'Gone meeting', status: 'cancelled' })
    await record(gone, { type: 'agenda', billIds: [y] })
    await control()
    await run()
    expect(first().html).not.toContain('Hidden meeting')
    expect(first().html).not.toContain('Gone meeting')
  })

  it('lists the meeting once, with every bill, when it was also added in the same hour', async () => {
    const a = await bill('SB 90')
    const b = await bill('HB 91')
    const uid = await seedBody({ bills: [a, b] })
    await record(uid, { type: 'added', recorded: '2026-12-01 19:20:00' })
    await record(uid, { type: 'agenda', billIds: [b] })
    await run()
    expect(first().subject).toBe('Hearing tomorrow: HB 91, SB 90')
    expect(count(first().html, 'Housing roundtable')).toBe(1)
  })
})

describe('a bill joining the agenda of a meeting that also moves or is cancelled', () => {
  const setup = async (o: Body = {}) => {
    const told = await bill('SB 60')
    const added = await bill('HB 61')
    const uid = await seedBody({ bills: [told, added], description: 'Revised notice', ...o })
    return { uid, told, added }
  }

  it('lists one move naming both bills when it moves into the window and gains a bill in one sync', async () => {
    const { uid, added } = await setup()
    await record(uid, { type: 'added', recorded: EARLIER, when: NEXT_WEEK })
    await record(uid, { type: 'moved', when: WEDNESDAY, from: NEXT_WEEK })
    await record(uid, { type: 'agenda', billIds: [added] })
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(onlySubject()).toBe('Hearing moved: HB 61, SB 60')
    expect(first().html).toContain('Moved: HB 61, SB 60 hearing, now Wednesday 9 a.m.')
    expect(count(first().html, 'Revised notice')).toBe(1)
  })

  it('lists one move naming both bills when it moves within the window and gains a bill in one sync', async () => {
    const afternoon: When = { date: '2026-12-02', time: '14:00:00' }
    const { uid, added } = await setup({ when: afternoon })
    await record(uid, { type: 'added', recorded: EARLIER })
    await record(uid, { type: 'moved', when: afternoon, from: WEDNESDAY })
    await record(uid, { type: 'agenda', when: afternoon, billIds: [added] })
    await run()
    expect(onlySubject()).toBe('Hearing moved: HB 61, SB 60')
    expect(first().html).toContain('Moved: HB 61, SB 60 hearing, now Wednesday 2 p.m.')
  })

  it('lists the cancellation when a bill joined and then the meeting was cancelled in one window', async () => {
    const { uid, added } = await setup({ status: 'cancelled' })
    await record(uid, { type: 'added', recorded: EARLIER })
    await record(uid, { type: 'agenda', recorded: '2026-12-01 19:20:00', billIds: [added] })
    await record(uid, { type: 'cancelled', recorded: '2026-12-01 19:40:00' })
    await db().insert(associationConfig).values({ key: 'last_hearing_alert_at', value: '2026-12-01 19:00:00' })
    await run()
    expect(onlySubject()).toBe('Hearing cancelled: HB 61, SB 60')
    expect(first().html).toContain('Cancelled: HB 61, SB 60 hearing, Wednesday 9 a.m.')
  })

  it('still alerts a bill joining alone, naming only that bill', async () => {
    const { uid, added } = await setup()
    await record(uid, { type: 'added', recorded: EARLIER })
    await record(uid, { type: 'agenda', billIds: [added] })
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: HB 61')
    expect(first().html).not.toContain('SB 60')
  })

  it('lists a bill that joined after a move and a move back, which leave the hearing where it was', async () => {
    const { uid, added } = await setup()
    await record(uid, { type: 'added', recorded: EARLIER })
    await record(uid, { type: 'moved', when: NEXT_WEEK, from: WEDNESDAY, recorded: '2026-12-01 19:10:00' })
    await record(uid, { type: 'moved', when: WEDNESDAY, from: NEXT_WEEK, recorded: '2026-12-01 19:20:00' })
    await record(uid, { type: 'agenda', billIds: [added] })
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: HB 61')
  })
})

describe('a state gaining or losing body events', () => {
  const US_HANDLE = 'legiscan:4001'
  let current: CentralBodyEvent[]
  let states: string[]
  const event = (o: Partial<CentralBodyEvent> = {}): CentralBodyEvent => ({
    uid: 'congress-1@govinfo.test', state: 'US', kind: 'hearing', type: 'Hearing', date: '2026-12-02', time: '09:00', timezone: 'America/New_York',
    committee: { committeeId: 'HSAP', name: 'Committee on Appropriations' }, jointWith: null, location: 'Room 2359', title: 'Appropriations hearing',
    agenda: [{ topic: 'A bill', billNumber: 'H.R. 1' }], url: null, eventHash: 'u1', cancelled: false, bills: [US_HANDLE], covers: [], ...o,
  })
  const dcEvent = (o: Partial<CentralBodyEvent> = {}) => event({ uid: 'council-1@lims.test', state: 'DC', bills: ['legiscan:4002'], title: 'DC roundtable', eventHash: 'd1', ...o })
  // The sync stamps its change rows with the clock, so it runs at the moment the job's NOW is a few minutes after.
  const sync = async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T19:30:00Z'))
    try { return await syncBodyEvents(env as any, db()) } finally { vi.useRealTimers() }
  }
  const changes = async () => (await db().select().from(bodyEventChanges).all()).map(c => `${c.eventUid}:${c.type}`).sort()
  const stored = (uid: string) => db().select().from(calendarEvents).where(eq(calendarEvents.uid, uid)).get()
  afterEach(() => vi.unstubAllGlobals())
  beforeEach(async () => {
    states = ['DC', 'US']
    current = []
    await db().insert(associationConfig).values({ key: 'state_coverage', value: '["DC","US"]' })
    await seedBill({ billNumber: 'H.R. 1', state: 'US', priority: 'high', externalId: US_HANDLE, session: '119th Congress', sessionSlug: '119' })
    await seedBill({ billNumber: 'B26-1', state: 'DC', priority: 'high', externalId: 'legiscan:4002', session: '2026 Regular Session', sessionSlug: '2026' })
    stubFetch(async () => new Response(JSON.stringify({
      capabilities: Object.fromEntries(states.map(st => [st, { bodyEvents: true, deadlines: true }])), events: current,
    }), { headers: { 'content-type': 'application/json' } }))
  })

  it('records the first events of a gained state without a change, while a new event of a state it already had still writes one', async () => {
    await knowBodyEvents(['DC'])
    current = [event(), dcEvent()]
    await sync()
    expect(await changes()).toEqual(['council-1@lims.test:added'])
    expect(await stored('congress-1@govinfo.test')).toMatchObject({ source: 'body', status: 'confirmed' })
    expect((await db().select().from(calendarEventBills).all()).length).toBe(2)
    await db().update(bodyEventChanges).set({ createdAt: RECORDED })
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: B26-1')
  })

  it('records a new instance\'s first sync without any change, and sends no email', async () => {
    current = [event(), dcEvent()]
    await sync()
    await run()
    expect(sent()).toEqual([])
    expect(await changes()).toEqual([])
    expect(await db().select().from(calendarEvents).all()).toHaveLength(2)
  })

  it('writes changes from the sync after the gain: a new meeting, a move, and a bill joining', async () => {
    await knowBodyEvents(['DC'])
    current = [event()]
    await sync()
    expect(await changes()).toEqual([])
    const other = await seedBill({ billNumber: 'H.R. 2', state: 'US', priority: 'high', externalId: 'legiscan:4003', session: '119th Congress', sessionSlug: '119' })
    current = [event({ date: '2026-12-03', eventHash: 'u2', bills: [US_HANDLE, 'legiscan:4003'] }), event({ uid: 'congress-2@govinfo.test', eventHash: 'v1' })]
    await sync()
    expect(await changes()).toEqual(['congress-1@govinfo.test:agenda', 'congress-1@govinfo.test:moved', 'congress-2@govinfo.test:added'])
    expect(other).toBeTruthy()
  })

  it('records a state that was removed and added back without a change', async () => {
    await knowBodyEvents(['DC', 'US'])
    current = [event(), dcEvent()]
    await sync()
    expect(await changes()).toEqual(['congress-1@govinfo.test:added', 'council-1@lims.test:added'])
    await db().delete(bodyEventChanges)
    states = ['DC']
    current = [dcEvent()]
    await sync()
    expect(await stored('congress-1@govinfo.test')).toMatchObject({ status: 'cancelled' })
    states = ['DC', 'US']
    current = [event({ eventHash: 'u2' }), dcEvent()]
    await sync()
    expect(await stored('congress-1@govinfo.test')).toMatchObject({ status: 'confirmed' })
    await run()
    expect(sent()).toEqual([])
    expect(await changes()).toEqual([])
  })

  it('records the return of the only body-event state, whose events were deleted, without a change', async () => {
    await knowBodyEvents(['US'])
    states = ['US']
    current = [event()]
    await sync()
    await db().delete(bodyEventChanges)
    states = []
    current = []
    await db().delete(associationConfig).where(eq(associationConfig.key, 'state_capabilities'))
    await knowBodyEvents(['US'])
    await sync()
    expect(await stored('congress-1@govinfo.test')).toBeUndefined()
    // The cache now says no state has body events, and is old enough that the next sync asks.
    await db().update(associationConfig).set({ value: JSON.stringify({ data: {}, cachedAt: '2020-01-01T00:00:00.000Z' }) }).where(eq(associationConfig.key, 'state_capabilities'))
    states = ['US']
    current = [event()]
    await sync()
    expect(await stored('congress-1@govinfo.test')).toMatchObject({ status: 'confirmed' })
    expect(await changes()).toEqual([])
  })

  it('sends no email when a state leaves coverage while another keeps body events, and still sends a real cancellation', async () => {
    await knowBodyEvents(['DC', 'US'])
    current = [event(), dcEvent()]
    await sync()
    await db().delete(bodyEventChanges)
    states = ['DC']
    current = [dcEvent()]
    await sync()
    expect(await stored('congress-1@govinfo.test')).toMatchObject({ status: 'cancelled' })
    await run()
    expect(sent()).toEqual([])
    // A cancellation central sends as a status still alerts.
    current = [dcEvent({ cancelled: true, eventHash: 'd2' })]
    await sync()
    await db().update(bodyEventChanges).set({ createdAt: RECORDED })
    await db().delete(associationConfig).where(eq(associationConfig.key, 'last_hearing_alert_at'))
    await run()
    expect(onlySubject()).toBe('Hearing cancelled: B26-1')
  })
})

describe('writing a body event and its change together', () => {
  const HANDLE = 'legiscan:555'
  const OTHER = 'legiscan:556'
  let current: CentralBodyEvent[]
  const event = (o: Partial<CentralBodyEvent> = {}): CentralBodyEvent => ({
    uid: 'council-200@lims.test', state: 'DC', kind: 'hearing', type: 'Roundtable', date: '2026-12-02', time: '09:00', timezone: 'America/New_York',
    committee: { committeeId: '1', name: 'Committee on Housing' }, jointWith: null, location: 'Room 412', title: 'Housing roundtable',
    agenda: [{ topic: 'Tenant protections', billNumber: null }], url: null, eventHash: 'h1', cancelled: false, bills: [], covers: [], ...o,
  })
  const sync = () => syncBodyEvents(env as any, db())
  const row = () => db().select().from(calendarEvents).where(eq(calendarEvents.uid, 'council-200@lims.test')).get()
  const changes = async () => (await db().select().from(bodyEventChanges).all()).map(c => c.type)
  const failChanges = (type: string) => env.DB.exec(`CREATE TRIGGER fail_change BEFORE INSERT ON body_event_changes WHEN NEW.type = '${type}' BEGIN SELECT RAISE(ABORT, 'change failed'); END`)
  const heal = () => env.DB.exec('DROP TRIGGER IF EXISTS fail_change')
  afterEach(async () => { vi.unstubAllGlobals(); await heal() })
  beforeEach(async () => {
    await db().insert(associationConfig).values({ key: 'state_coverage', value: '["DC"]' })
    await knowBodyEvents(['DC'])
    current = [event()]
    stubFetch(async () => new Response(JSON.stringify({ capabilities: { DC: { bodyEvents: true, deadlines: true } }, events: current }), { headers: { 'content-type': 'application/json' } }))
  })

  it('leaves a new event unwritten when its change fails, and the next sync writes both and the alert goes out', async () => {
    await seedBill({ billNumber: 'SB 5', state: 'DC', priority: 'high', externalId: HANDLE, session: '2026 Regular Session', sessionSlug: '2026' })
    current = [event({ bills: [HANDLE] })]
    await failChanges('added')
    await expect(sync()).rejects.toThrow()
    expect(await row()).toBeUndefined()
    await heal()
    await sync()
    expect(await changes()).toEqual(['added'])
    await db().update(bodyEventChanges).set({ createdAt: RECORDED })
    await run()
    expect(first().subject).toBe('Hearing tomorrow: SB 5')
  })

  it('leaves a moved event where it was when its change fails, so the next sync records the move', async () => {
    await sync()
    current = [event({ date: '2026-12-03', eventHash: 'h2' })]
    await failChanges('moved')
    await expect(sync()).rejects.toThrow()
    expect(await row()).toMatchObject({ date: '2026-12-02' })
    await heal()
    await sync()
    expect(await row()).toMatchObject({ date: '2026-12-03' })
    expect(await changes()).toEqual(['added', 'moved'])
  })

  it('leaves a cancelled event confirmed when its change fails', async () => {
    current = [event(), event({ uid: 'council-201@lims.test', eventHash: 'x' })]
    await sync()
    current = [event({ cancelled: true, eventHash: 'h2' }), event({ uid: 'council-201@lims.test', eventHash: 'x' })]
    await failChanges('cancelled')
    await expect(sync()).rejects.toThrow()
    expect(await row()).toMatchObject({ status: 'confirmed' })
    await heal()
    await sync()
    expect(await row()).toMatchObject({ status: 'cancelled' })
    expect(await changes()).toEqual(['added', 'added', 'cancelled'])
  })

  it('records the bills that joined an agenda, only those, and nothing for a bill taken off', async () => {
    const a = await seedBill({ billNumber: 'SB 5', state: 'DC', priority: 'high', externalId: HANDLE, session: '2026 Regular Session', sessionSlug: '2026' })
    const b = await seedBill({ billNumber: 'HB 6', state: 'DC', priority: 'high', externalId: OTHER, session: '2026 Regular Session', sessionSlug: '2026' })
    current = [event({ bills: [HANDLE] })]
    await sync()
    expect(await changes()).toEqual(['added'])  // a new event's bills are in its added change
    current = [event({ bills: [HANDLE, OTHER], eventHash: 'h2' })]
    await sync()
    const agenda = (await db().select().from(bodyEventChanges).all()).filter(c => c.type === 'agenda')
    expect(agenda.map(c => JSON.parse(c.billIds!))).toEqual([[b]])
    expect(agenda[0]).toMatchObject({ date: '2026-12-02', time: '09:00' })
    current = [event({ bills: [OTHER], eventHash: 'h3' })]
    await sync()
    expect((await changes()).filter(t => t === 'agenda')).toHaveLength(1)
    expect(a).toBeTruthy()
  })

  it('leaves the agenda unlinked when its change fails, so the next sync records it', async () => {
    await seedBill({ billNumber: 'SB 5', state: 'DC', priority: 'high', externalId: HANDLE, session: '2026 Regular Session', sessionSlug: '2026' })
    await sync()
    current = [event({ bills: [HANDLE], eventHash: 'h2' })]
    await failChanges('agenda')
    await expect(sync()).rejects.toThrow()
    expect(await db().select().from(calendarEventBills).all()).toEqual([])
    await heal()
    await sync()
    expect((await changes()).filter(t => t === 'agenda')).toHaveLength(1)
  })

  it('writes an agenda change for a returning event\'s new bills only through its added change', async () => {
    await seedBill({ billNumber: 'SB 5', state: 'DC', priority: 'high', externalId: HANDLE, session: '2026 Regular Session', sessionSlug: '2026' })
    await sync()
    current = [event({ cancelled: true, eventHash: 'h2' })]
    await sync()
    current = [event({ bills: [HANDLE], eventHash: 'h3' })]
    await sync()
    expect(await changes()).toEqual(['added', 'cancelled', 'added'])
  })
})
