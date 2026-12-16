import { describe, it, expect, beforeEach, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { env } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill, seedCalendarEvent } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig, bills, calendarEvents, feedEvents, users } from '../../src/db/schema'
import { runHearingAlerts } from '../../src/lib/hearingAlerts'
import { mail, resetMail } from '../mail'
import type { BatchResult, PurposeMessage } from '../../../shared/emailSender'

// Short-notice hearing alerts (#1074): the hourly job reads the `hearing_added`
// feed events written since its cursor, keeps those on a bill the team's
// calendar shows whose hearing starts within the window, and sends each member
// with the week ahead switch on one email listing them all.

vi.mock('../../src/lib/email', async (importOriginal) =>
  (await import('../mail')).withFakeSender(await importOriginal<typeof import('../../src/lib/email')>()))

// Tuesday, December 1, 2026, 3 p.m. in DC. Tomorrow is Wednesday the 2nd.
const NOW = new Date('2026-12-01T20:00:00Z')
const LATER = new Date('2026-12-01T21:00:00Z')
const RECORDED = '2026-12-01 19:30:00'
const CURSOR_KEY = 'last_hearing_alert_at'

const db = () => getDb(env.DB)
const run = (now = NOW, e: object = env) => runHearingAlerts(e as any, db(), { now })
const save = (key: string, value: string) =>
  db().insert(associationConfig).values({ key, value }).onConflictDoUpdate({ target: associationConfig.key, set: { value } })
const cursor = async () => (await db().select().from(associationConfig).where(eq(associationConfig.key, CURSOR_KEY)).get())?.value
const sent = (): PurposeMessage[] => mail.sent()
const sentTo = () => sent().flatMap(m => m.to).sort()
/** The first email this run sent, which there must be. */
const first = () => { expect(sent().length).toBeGreaterThan(0); return sent()[0] }
/** The one subject every email this run carried. */
const onlySubject = () => {
  const subjects = [...new Set(sent().map(m => m.subject))]
  expect(subjects).toHaveLength(1)
  return subjects[0]
}
/** A hearing that does alert, so a test of what doesn't can't pass by sending nothing at all. */
const seedControl = async () => seedHearing(await prioritizedBill('SB 99'), { ...WEDNESDAY, description: 'Control' })

type Hearing = { date: string; time: string | null; location: string | null; description: string | null }
const WEDNESDAY: Hearing = { date: '2026-12-02', time: '09:00:00', location: 'Room 412', description: 'Committee on Housing' }

/**
 * A hearing on a bill: its calendar row, and the feed event the delivery that brought it wrote, which names the row's
 * uid as the processor writes it. `noUid` writes an event from before uids were stored. Returns the row's uid.
 */
async function seedHearing(billId: string, h: Hearing = WEDNESDAY, opts: { kind?: string | null; recorded?: string; type?: 'hearing_added' | 'hearing_changed'; noUid?: boolean } = {}) {
  const uid = `hearing-${crypto.randomUUID()}@test`
  await seedCalendarEvent(billId, { uid, kind: opts.kind === undefined ? 'hearing' : opts.kind, date: h.date, time: h.time as string, location: h.location as string, description: h.description as string })
  // The helper fills a null field with a default: store the hearing's own nulls.
  await db().update(calendarEvents).set({ time: h.time, location: h.location, description: h.description }).where(eq(calendarEvents.uid, uid))
  await db().insert(feedEvents).values({
    id: crypto.randomUUID(), type: opts.type ?? 'hearing_added', billId, userId: 'system',
    metadata: JSON.stringify({ date: h.date, time: h.time, location: h.location, description: h.description, ...(opts.noUid ? {} : { uid }) }),
    createdAt: opts.recorded ?? RECORDED,
  })
  return uid
}
/** A hearing moving: its row takes the new details, and the delivery writes a hearing_changed naming the uid. */
async function moveHearing(billId: string, uid: string, to: Hearing, recorded = RECORDED, from?: Hearing) {
  await db().update(calendarEvents).set(to).where(eq(calendarEvents.uid, uid))
  // `from` is what the processor records alongside the uid: the date and time the hearing moved from.
  await db().insert(feedEvents).values({
    id: crypto.randomUUID(), type: 'hearing_changed', billId, userId: 'system',
    metadata: JSON.stringify({ ...to, uid, ...(from ? { prevDate: from.date, prevTime: from.time } : {}) }), createdAt: recorded,
  })
}
/** A hearing cancelled: the row is cancelled, and the hearing_cancelled carries the details it had, as central sends them. */
async function cancelHearing(billId: string, uid: string, was: Hearing, recorded = RECORDED) {
  await db().update(calendarEvents).set({ status: 'cancelled' }).where(eq(calendarEvents.uid, uid))
  await db().insert(feedEvents).values({
    id: crypto.randomUUID(), type: 'hearing_cancelled', billId, userId: 'system',
    metadata: JSON.stringify({ ...was, uid }), createdAt: recorded,
  })
}
/** A hearing_changed event with no previous time and no row change, as a stale delivery writes it: the row stays as a newer delivery left it. */
const staleMoveEvent = (billId: string, uid: string, said: Hearing, recorded: string) =>
  db().insert(feedEvents).values({
    id: crypto.randomUUID(), type: 'hearing_changed', billId, userId: 'system', metadata: JSON.stringify({ ...said, uid }), createdAt: recorded,
  })
const EARLIER = '2026-12-01 10:00:00'  // an hour before the cursor's reach: an alert (if any) already went
const updateRow = (uid: string, set: Partial<Hearing>) => db().update(calendarEvents).set(set).where(eq(calendarEvents.uid, uid))

let n = 0
const prioritizedBill = (billNumber = 'SB 12', priority: 'high' | 'medium' | 'low' | null = 'high') =>
  seedBill({ billNumber, state: 'DC', priority, externalId: `legiscan:${++n}`, session: '2026 Regular Session', sessionSlug: '2026' })

beforeEach(async () => {
  await clearDb()
  resetMail()
  await seedSession(await seedUser({ email: 'on@example.test' }))
  await seedSession(await seedUser({ email: 'also-on@example.test' }))
  const off = await seedUser({ email: 'off@example.test' })
  await seedSession(off)
  await db().update(users).set({ emailWeekAheadEnabled: 0 }).where(eq(users.id, off))
})

describe('who gets a short-notice hearing alert', () => {
  it('emails each member with the week ahead switch on, once, and no one with it off', async () => {
    await seedHearing(await prioritizedBill())
    await run()
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
    expect(sent().every(m => m.purpose === 'bulk')).toBe(true)
  })

  it('emails no deactivated member, whatever session row they hold', async () => {
    const gone = await seedUser({ email: 'gone@example.test', deactivatedAt: '2026-11-01 00:00:00' })
    await seedSession(gone)
    await seedHearing(await prioritizedBill())
    await run()
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
  })

  it('names the bill, committee, date and time, and place, and links to the bill page', async () => {
    await seedHearing(await prioritizedBill())
    await run()
    const m = first()
    expect(m.subject).toBe('Hearing tomorrow: SB 12')
    expect(m.html).toContain('SB 12')
    expect(m.html).toContain('Committee on Housing')
    expect(m.html).toContain('Wednesday, December 2')
    expect(m.html).toContain('9 a.m.')
    expect(m.html).toContain('Room 412')
    expect(m.html).toContain(`${env.APP_URL}/DC/2026/SB%2012`)
    expect(m.headers?.['List-Unsubscribe']).toContain('/notifications#setting-week-ahead')
  })

  it('names the weekday when the hearing is neither today nor tomorrow', async () => {
    // Friday afternoon for Monday.
    await seedHearing(await prioritizedBill(), { ...WEDNESDAY, date: '2026-12-07' }, { recorded: '2026-12-04 19:30:00' })
    await run(new Date('2026-12-04T20:00:00Z'))
    expect(first().subject).toBe('Hearing Monday: SB 12')
  })

  it('says today for a hearing later the same day', async () => {
    await seedHearing(await prioritizedBill(), { ...WEDNESDAY, date: '2026-12-01', time: '17:00:00' })
    await run()
    expect(first().subject).toBe('Hearing today: SB 12')
  })

  it('alerts a hearing on a bill whose companion holds the priority', async () => {
    const holder = await prioritizedBill('HB 30', 'medium')
    const companion = await prioritizedBill('SB 31', null)
    await db().update(bills).set({ groupKey: 'g-1' }).where(eq(bills.id, holder))
    await db().update(bills).set({ groupKey: 'g-1' }).where(eq(bills.id, companion))
    await seedHearing(companion)
    await run()
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
    expect(first().subject).toBe('Hearing tomorrow: SB 31')
  })
})

describe('the admin switch', () => {
  it('with Email to members off, sends nothing and still advances the cursor', async () => {
    await save('notification_emails_enabled', 'false')
    await seedHearing(await prioritizedBill())
    expect(await run()).toEqual({ skipped: 'off' })
    expect(sent()).toEqual([])
    expect(await cursor()).toBe('2026-12-01 19:55:00')  // five minutes behind the tick
  })

  it('turned back on, sends no stale alert, only what was recorded since', async () => {
    await save('notification_emails_enabled', 'false')
    await seedHearing(await prioritizedBill())
    await run()
    await save('notification_emails_enabled', 'true')
    await seedHearing(await prioritizedBill('SB 99'), { ...WEDNESDAY, description: 'Control' }, { recorded: '2026-12-01 20:30:00' })
    await run(LATER)
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })
})

describe('several hearings in one hour', () => {
  it('sends each member one email listing all five', async () => {
    const numbers = ['SB 1', 'SB 2', 'SB 3', 'HB 4', 'HB 5']
    for (const [i, num] of numbers.entries()) {
      await seedHearing(await prioritizedBill(num), { ...WEDNESDAY, time: `1${i}:00:00`, description: `Committee ${i}` })
    }
    await run()
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
    const m = first()
    expect(m.subject).toBe('5 hearings soon on your prioritized bills')
    for (const num of numbers) expect(m.html).toContain(num)
    for (let i = 0; i < 5; i++) expect(m.html).toContain(`Committee ${i}`)
  })

  it('lists one meeting on two prioritized bills once, with both bills', async () => {
    await seedHearing(await prioritizedBill('SB 40'))
    await seedHearing(await prioritizedBill('HB 41'))
    await run()
    const m = first()
    expect(m.html.split('Committee on Housing').length - 1).toBe(1)
    expect(m.html).toContain('SB 40')
    expect(m.html).toContain('HB 41')
    expect(m.subject).toBe('Hearing tomorrow: HB 41, SB 40')  // bills in number order
  })

  it('lists a hearing announced twice once', async () => {
    const bill = await prioritizedBill()
    await seedHearing(bill)
    await db().insert(feedEvents).values({
      id: crypto.randomUUID(), type: 'hearing_added', billId: bill, userId: 'system',
      metadata: JSON.stringify(WEDNESDAY), createdAt: '2026-12-01 19:45:00',
    })
    await run()
    expect(first().subject).toBe('Hearing tomorrow: SB 12')
    expect(first().html.split('Committee on Housing').length - 1).toBe(1)
  })
})

describe('what does not alert', () => {
  it('a hearing on a bill with no priority and no prioritized group member', async () => {
    const bill = await prioritizedBill('HB 50', null)
    const other = await prioritizedBill('HB 51', null)
    await db().update(bills).set({ groupKey: 'g-2' }).where(eq(bills.id, bill))
    await db().update(bills).set({ groupKey: 'g-2' }).where(eq(bills.id, other))
    await seedHearing(bill)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('a hearing outside the window', async () => {
    // Tuesday for Friday.
    await seedHearing(await prioritizedBill(), { ...WEDNESDAY, date: '2026-12-04' })
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('a deadline', async () => {
    await seedHearing(await prioritizedBill(), { ...WEDNESDAY, description: 'Report due' }, { kind: 'deadline' })
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('a hearing cancelled before the job ran', async () => {
    const bill = await prioritizedBill()
    await seedHearing(bill)
    await db().run(sql`UPDATE calendar_events SET status = 'cancelled'`)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('a hearing recorded before the cursor', async () => {
    await save(CURSOR_KEY, '2026-12-01 19:40:00')
    await seedHearing(await prioritizedBill())
    await seedHearing(await prioritizedBill('SB 99'), { ...WEDNESDAY, description: 'Control' }, { recorded: '2026-12-01 19:50:00' })
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('a hearing_changed with no earlier event to say what it moved from', async () => {
    await seedHearing(await prioritizedBill(), WEDNESDAY, { type: 'hearing_changed' })
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })
})

describe('the cursor', () => {
  it('a second run over the same events sends nothing', async () => {
    await seedHearing(await prioritizedBill())
    await run()
    expect(sent()).toHaveLength(2)
    resetMail()
    await run(LATER)
    expect(sent()).toEqual([])
    expect(await cursor()).toBe('2026-12-01 20:55:00')
  })

  it('does not move when the send fails outright, so the next run sends', async () => {
    await save(CURSOR_KEY, '2026-12-01 19:00:00')
    await seedHearing(await prioritizedBill())
    mail.sendBatch.mockRejectedValueOnce(new Error('provider down'))
    await expect(run()).rejects.toThrow('provider down')
    expect(await cursor()).toBe('2026-12-01 19:00:00')
    resetMail()
    await run(LATER)
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
  })

  it('resends next hour only to a member whose send failed for now, not to one already sent', async () => {
    await seedHearing(await prioritizedBill())
    mail.sendBatch.mockImplementationOnce(async (messages: PurposeMessage[]): Promise<BatchResult> => ({
      sent: 1, failed: 1, skipped: 0,
      results: messages.map(m => m.to.includes('on@example.test')
        ? { ok: false as const, provider: 'resend' as const, error: 'outage', permanent: false, attempts: [] }
        : { ok: true as const, provider: 'resend' as const, attempts: [] }),
    }))
    await run()
    resetMail()
    await run(LATER)
    expect(sentTo()).toEqual(['on@example.test'])
    expect(first().subject).toBe('Hearing tomorrow: SB 12')
    resetMail()
    await run(new Date('2026-12-01T22:00:00Z'))
    expect(sent()).toEqual([])
  })

  it('does not retry a member whose address failed for good', async () => {
    await seedHearing(await prioritizedBill())
    mail.sendBatch.mockImplementationOnce(async (messages: PurposeMessage[]): Promise<BatchResult> => ({
      sent: 1, failed: 1, skipped: 0,
      results: messages.map(m => m.to.includes('on@example.test')
        ? { ok: false as const, provider: 'resend' as const, error: 'suppressed', permanent: true, attempts: [] }
        : { ok: true as const, provider: 'resend' as const, attempts: [] }),
    }))
    await run()
    resetMail()
    await seedHearing(await prioritizedBill('SB 99'), { ...WEDNESDAY, description: 'Control' }, { recorded: '2026-12-01 20:30:00' })
    await run(LATER)
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('first run reaches back an hour', async () => {
    await seedHearing(await prioritizedBill(), WEDNESDAY, { recorded: '2026-12-01 18:30:00' })
    await seedHearing(await prioritizedBill('SB 99'), { ...WEDNESDAY, description: 'Control' }, { recorded: '2026-12-01 19:10:00' })
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })
})

describe('on a demo instance', () => {
  it('sends nothing', async () => {
    await seedHearing(await prioritizedBill())
    expect(await run(NOW, { ...env, DEMO_MODE: 'true' })).toEqual({ skipped: 'off' })
    expect(mail.sendBatch).not.toHaveBeenCalled()
    expect(sent()).toEqual([])
  })
})

// A hearing's details can change between its hearing_added and the run (a room filled in, a field flipped from null to
// empty, or a stale delivery's older copy). The event finds its hearing by uid and the email reads the row as it is now.
describe('finding the hearing an event announced', () => {
  it('still alerts a hearing whose room changed before the run, with the new room', async () => {
    const uid = await seedHearing(await prioritizedBill())
    await updateRow(uid, { location: 'Room 9' })
    await run()
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
    expect(first().html).toContain('Room 9')
    expect(first().html).not.toContain('Room 412')
  })

  it('still alerts a hearing whose description changed before the run, with the new description', async () => {
    const uid = await seedHearing(await prioritizedBill())
    await updateRow(uid, { description: 'Committee on Housing and Land Use' })
    await run()
    expect(first().html).toContain('Committee on Housing and Land Use')
  })

  it('still alerts when a field flipped from null to empty', async () => {
    const uid = await seedHearing(await prioritizedBill(), { ...WEDNESDAY, location: null })
    await updateRow(uid, { location: '' })
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 12')
  })

  it('alerts a stale delivery\'s event, whose copy is older than the row', async () => {
    // The older message's hearing_added is written after a newer delivery reconciled the row.
    const uid = await seedHearing(await prioritizedBill(), { ...WEDNESDAY, location: 'Room 1' }, { recorded: '2026-12-01 19:45:00' })
    await updateRow(uid, { location: 'Room 2' })
    await run()
    expect(first().html).toContain('Room 2')
  })

  it('matches an event from before uids by its four fields', async () => {
    await seedHearing(await prioritizedBill(), WEDNESDAY, { noUid: true })
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 12')
  })

  it('judges the window by the row as it is now', async () => {
    const uid = await seedHearing(await prioritizedBill())
    await updateRow(uid, { date: '2026-12-09' })
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('lists two same-field hearings on one bill once', async () => {
    const bill = await prioritizedBill()
    const same = { ...WEDNESDAY, location: null, description: null }
    await seedHearing(bill, same, { noUid: true })
    await seedHearing(bill, same, { kind: 'markup', noUid: true })
    await run()
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
    expect(onlySubject()).toBe('Hearing tomorrow: SB 12')
  })
})

describe('the cursor boundary', () => {
  it('leaves an event stamped in the last five minutes to the next hour, not to never', async () => {
    await seedHearing(await prioritizedBill(), WEDNESDAY, { recorded: '2026-12-01 19:57:00' })
    await run()
    expect(sent()).toEqual([])
    await run(LATER)
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
  })
})

describe('saving the cursor', () => {
  it('retries a save that fails (a busy database) instead of resending next hour', async () => {
    await seedHearing(await prioritizedBill())
    const d = db()
    vi.spyOn(d, 'batch').mockRejectedValueOnce(new Error('D1_ERROR: database is locked: SQLITE_BUSY'))
    await runHearingAlerts(env as any, d, { now: NOW })
    expect(sent()).toHaveLength(2)
    expect(await cursor()).toBe('2026-12-01 19:55:00')
    resetMail()
    await run(LATER)
    expect(sent()).toEqual([])
  })

  it('throws after a few failed saves, leaving the cursor where it was', async () => {
    await save(CURSOR_KEY, '2026-12-01 19:00:00')
    await seedHearing(await prioritizedBill())
    const d = db()
    const batch = vi.spyOn(d, 'batch').mockRejectedValue(new Error('D1_ERROR: database is locked: SQLITE_BUSY'))
    await expect(runHearingAlerts(env as any, d, { now: NOW })).rejects.toThrow('SQLITE_BUSY')
    expect(batch.mock.calls.length).toBeGreaterThan(1)
    expect(await cursor()).toBe('2026-12-01 19:00:00')
  })
})

// A hearing_changed alerts when its date or time changed and the hearing, before or after, started inside the window as
// recorded: moved into the window, within it, or out of it. A change of place or description alone, or a move entirely
// outside the window, never does. The entry reads "Moved: SB 12 hearing, now Wednesday 2 p.m." with the old time struck through.
describe('a hearing moved', () => {
  const NEXT_WEEK: Hearing = { ...WEDNESDAY, date: '2026-12-09' }
  const bothAlerted = ['also-on@example.test', 'on@example.test']

  it('alerts a hearing moved from next week to tomorrow, naming the new and the old time', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, NEXT_WEEK, { recorded: EARLIER })
    await moveHearing(bill, uid, WEDNESDAY, RECORDED, NEXT_WEEK)
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().subject).toBe('Hearing moved: SB 12')
    expect(first().html).toContain('Moved: SB 12 hearing, now Wednesday 9 a.m.')
    expect(first().html).toContain('Wednesday, December 9, 9 a.m.')  // the old time, struck through
    expect(first().html).toContain('line-through')
  })

  it('alerts a hearing moved within the window, from 9 a.m. to 2 p.m.', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await moveHearing(bill, uid, { ...WEDNESDAY, time: '14:00:00' }, RECORDED, WEDNESDAY)
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().html).toContain('Moved: SB 12 hearing, now Wednesday 2 p.m.')
  })

  it('alerts a hearing moved from tomorrow to next week, which members were told of', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await moveHearing(bill, uid, NEXT_WEEK, RECORDED, WEDNESDAY)
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().subject).toBe('Hearing moved: SB 12')
    expect(first().html).toContain('Moved: SB 12 hearing, now Wednesday 9 a.m.')
    expect(first().html).toContain('December 9')
  })

  it('does not alert a hearing moved entirely outside the window', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, NEXT_WEEK, { recorded: EARLIER })
    await moveHearing(bill, uid, { ...NEXT_WEEK, date: '2026-12-10' }, RECORDED, NEXT_WEEK)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('does not alert a change of room alone, even on a hearing inside the window', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await moveHearing(bill, uid, { ...WEDNESDAY, location: 'Room 9' }, RECORDED, WEDNESDAY)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('does not alert a change of description alone', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await moveHearing(bill, uid, { ...WEDNESDAY, description: 'Committee on Housing and Land Use' }, RECORDED, WEDNESDAY)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('judges a move from the previous date and time the event records, with no earlier event at all', async () => {
    // A bill whose hearing arrived with its first delivery wrote no news: only the move's own event exists.
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, NEXT_WEEK, { recorded: '2026-11-20 10:00:00', type: 'hearing_changed' })
    await db().delete(feedEvents)
    await moveHearing(bill, uid, WEDNESDAY, RECORDED, NEXT_WEEK)
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().html).toContain('Moved: SB 12 hearing, now Wednesday 9 a.m.')
  })

  it('alerts a hearing posted before uids were stored, from the previous date and time of its move', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, NEXT_WEEK, { recorded: EARLIER, noUid: true })
    await moveHearing(bill, uid, WEDNESDAY, RECORDED, NEXT_WEEK)
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().subject).toBe('Hearing moved: SB 12')
  })

  it('a room change in between leaves a later move judged as it would be without it', async () => {
    // Added Monday for Thursday (outside the window then), the room changed Tuesday morning, moved Tuesday evening to 6 p.m.: still told.
    const bill = await prioritizedBill()
    const friday = { ...WEDNESDAY, date: '2026-12-03' }
    const uid = await seedHearing(bill, friday, { recorded: '2026-11-30 15:00:00' })
    await moveHearing(bill, uid, { ...friday, location: 'Room 9' }, '2026-12-01 10:00:00', friday)
    await moveHearing(bill, uid, { ...friday, location: 'Room 9', time: '18:00:00' }, RECORDED, { ...friday, location: 'Room 9' })
    await run()
    expect(first().html).toContain('Moved: SB 12 hearing, now Thursday 6 p.m.')
  })

  it('falls back to the hearing\'s earlier event when the move records no previous time', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, NEXT_WEEK, { recorded: EARLIER })
    await moveHearing(bill, uid, WEDNESDAY)
    await run()
    expect(first().html).toContain('Moved: SB 12 hearing, now Wednesday 9 a.m.')
    expect(first().html).toContain('Wednesday, December 9, 9 a.m.')
  })

  it('does not alert a move with neither a previous time nor an earlier event', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { type: 'hearing_changed' })
    await db().update(calendarEvents).set({ location: 'Room 9' }).where(eq(calendarEvents.uid, uid))
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('does not alert a move on a bill with no priority', async () => {
    const bill = await prioritizedBill('HB 50', null)
    const uid = await seedHearing(bill, NEXT_WEEK, { recorded: EARLIER })
    await moveHearing(bill, uid, WEDNESDAY, RECORDED, NEXT_WEEK)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('lists a hearing added and then moved in the same hour once, as a new hearing', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, NEXT_WEEK, { recorded: '2026-12-01 19:20:00' })
    await moveHearing(bill, uid, WEDNESDAY, '2026-12-01 19:40:00', NEXT_WEEK)
    await run()
    expect(first().subject).toBe('Hearing tomorrow: SB 12')
    expect(first().html.split('Committee on Housing').length - 1).toBe(1)
    expect(first().html).not.toContain('Moved:')
  })

  it('lists a hearing moved twice in the hour once, from where the member last heard it was', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await moveHearing(bill, uid, { ...WEDNESDAY, time: '11:00:00' }, '2026-12-01 19:10:00', WEDNESDAY)
    await moveHearing(bill, uid, { ...WEDNESDAY, time: '14:00:00' }, '2026-12-01 19:40:00', { ...WEDNESDAY, time: '11:00:00' })
    await run()
    expect(first().subject).toBe('Hearing moved: SB 12')
    expect(first().html.split('Moved:').length - 1).toBe(1)
    expect(first().html).toContain('now Wednesday 2 p.m.')
    expect(first().html).toContain('Wednesday, December 2, 9 a.m.')
  })

  // Sync 1 moved A to B and sync 2 moved B to C. Sync 2's delivery landed first (the row is at C), and sync 1's, found
  // stale, wrote its event saying B afterward, with no previous time.
  describe('when an older delivery lands after a newer one', () => {
    const A = NEXT_WEEK
    const B = { ...WEDNESDAY, time: '11:00:00' }
    const C = { ...WEDNESDAY, time: '14:00:00' }

    it('lists the hearing where it is now, from where the member last heard it was', async () => {
      const bill = await prioritizedBill()
      const uid = await seedHearing(bill, A, { recorded: EARLIER })
      await moveHearing(bill, uid, C, '2026-12-01 19:10:00', A)
      await staleMoveEvent(bill, uid, B, '2026-12-01 19:40:00')
      await run()
      expect(sentTo()).toEqual(bothAlerted)
      expect(first().subject).toBe('Hearing moved: SB 12')
      expect(first().html).toContain('Moved: SB 12 hearing, now Wednesday 2 p.m.')
      expect(first().html).not.toContain('now Wednesday 11 a.m.')
      expect(first().html).toContain('Wednesday, December 9, 9 a.m.')
    })

    it('sends nothing for the older event alone in a later hour, since the hearing is where the member was told', async () => {
      const bill = await prioritizedBill()
      const uid = await seedHearing(bill, A, { recorded: EARLIER })
      await moveHearing(bill, uid, C, '2026-12-01 19:10:00', A)
      await run()
      resetMail()
      await staleMoveEvent(bill, uid, B, '2026-12-01 20:30:00')
      await seedHearing(await prioritizedBill('SB 99'), { ...WEDNESDAY, description: 'Control' }, { recorded: '2026-12-01 20:35:00' })
      await run(LATER)
      expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
    })
  })

  it('sends nothing for a hearing moved and then moved back in the same hour', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await moveHearing(bill, uid, { ...WEDNESDAY, time: '14:00:00' }, '2026-12-01 19:10:00', WEDNESDAY)
    await moveHearing(bill, uid, WEDNESDAY, '2026-12-01 19:40:00', { ...WEDNESDAY, time: '14:00:00' })
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('tells a member of a cancellation after a move, and lists no move for the cancelled hearing', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await moveHearing(bill, uid, { ...WEDNESDAY, time: '14:00:00' }, '2026-12-01 19:10:00', WEDNESDAY)
    await cancelHearing(bill, uid, { ...WEDNESDAY, time: '14:00:00' }, '2026-12-01 19:40:00')
    await run()
    expect(first().subject).toBe('Hearing cancelled: SB 12')
    expect(first().html).not.toContain('Moved:')
  })

  it('rides with a new hearing in one email', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await moveHearing(bill, uid, { ...WEDNESDAY, time: '14:00:00' }, RECORDED, WEDNESDAY)
    await seedControl()
    await run()
    expect(sentTo()).toEqual(bothAlerted)
    expect(first().subject).toBe('2 hearing updates on your prioritized bills')
  })

  it('shows markup in a moved description as text', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, NEXT_WEEK, { recorded: EARLIER })
    await moveHearing(bill, uid, { ...WEDNESDAY, description: 'Panel <b>one</b>' }, RECORDED, NEXT_WEEK)
    await run()
    expect(first().html).toContain('Panel &lt;b&gt;one&lt;/b&gt;')
    expect(first().html).not.toContain('Panel <b>')
  })
})

describe('a hearing cancelled', () => {
  const NEXT_WEEK: Hearing = { ...WEDNESDAY, date: '2026-12-09' }

  it('tells members with the switch on, and no one with it off', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await cancelHearing(bill, uid, WEDNESDAY)
    await run()
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
    expect(first().subject).toBe('Hearing cancelled: SB 12')
    expect(first().html).toContain('Cancelled: SB 12 hearing, Wednesday 9 a.m.')
    expect(sent().every(m => m.purpose === 'bulk')).toBe(true)
  })

  it('names a markup or meeting by its kind, and a date-only one without a time', async () => {
    const markup = await prioritizedBill('SB 12')
    const meeting = await prioritizedBill('HB 7')
    const a = await seedHearing(markup, WEDNESDAY, { recorded: EARLIER, kind: 'markup' })
    const b = await seedHearing(meeting, { ...WEDNESDAY, time: null }, { recorded: EARLIER, kind: 'meeting' })
    await cancelHearing(markup, a, WEDNESDAY)
    await cancelHearing(meeting, b, { ...WEDNESDAY, time: null })
    await run()
    expect(first().html).toContain('Cancelled: SB 12 markup, Wednesday 9 a.m.')
    expect(first().html).toContain('Cancelled: HB 7 meeting, Wednesday')
    expect(first().html).not.toContain('Cancelled: HB 7 meeting, Wednesday 0')
  })

  it('reads the old date and time from the event, since the row is cancelled now', async () => {
    // The row's own date was changed by nothing; the event holds the details it was cancelled with.
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await cancelHearing(bill, uid, { ...WEDNESDAY, time: '13:30:00' })
    await run()
    expect(first().html).toContain('Cancelled: SB 12 hearing, Wednesday 1:30 p.m.')
  })

  it('shows markup in a cancelled description as text, and no second line when it has none', async () => {
    const a = await prioritizedBill('SB 12')
    const b = await prioritizedBill('HB 7')
    const ua = await seedHearing(a, { ...WEDNESDAY, description: 'Panel <b>one</b>' }, { recorded: EARLIER })
    const ub = await seedHearing(b, { ...WEDNESDAY, description: null, time: '14:00:00' }, { recorded: EARLIER })
    await cancelHearing(a, ua, { ...WEDNESDAY, description: 'Panel <b>one</b>' })
    await cancelHearing(b, ub, { ...WEDNESDAY, description: null, time: '14:00:00' })
    await run()
    expect(first().html).toContain('Panel &lt;b&gt;one&lt;/b&gt;')
    expect(first().html).not.toContain('Panel <b>')
    expect(first().html).not.toMatch(/>Hearing<\/div>/)
  })

  it('sends nothing for a hearing that was set for next week', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, NEXT_WEEK, { recorded: EARLIER })
    await cancelHearing(bill, uid, NEXT_WEEK)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('sends nothing for a hearing on a bill with no priority', async () => {
    const bill = await prioritizedBill('HB 50', null)
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await cancelHearing(bill, uid, WEDNESDAY)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('sends nothing for a deadline', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER, kind: 'deadline' })
    await cancelHearing(bill, uid, WEDNESDAY)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('sends nothing for a hearing that has already started', async () => {
    const bill = await prioritizedBill()
    const today = { ...WEDNESDAY, date: '2026-12-01', time: '10:00:00' }
    const uid = await seedHearing(bill, today, { recorded: '2026-12-01 12:00:00' })
    await cancelHearing(bill, uid, today)
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('does not send the same cancellation twice', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await cancelHearing(bill, uid, WEDNESDAY)
    await run()
    resetMail()
    await run(LATER)
    expect(sent()).toEqual([])
  })

  it('rides with a new hearing in one email, listing both', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await cancelHearing(bill, uid, WEDNESDAY)
    await seedHearing(await prioritizedBill('HB 7'), { ...WEDNESDAY, description: 'Committee on Finance', time: '14:00:00' })
    await run()
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
    const m = first()
    expect(m.subject).toBe('2 hearing updates on your prioritized bills')
    expect(m.html).toContain('Cancelled: SB 12 hearing, Wednesday 9 a.m.')
    expect(m.html).toContain('Committee on Finance')
    expect(m.html).toContain('HB 7')
  })

  it('sends nothing for a hearing added and cancelled in the same hour', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: '2026-12-01 19:10:00' })
    await cancelHearing(bill, uid, WEDNESDAY, '2026-12-01 19:40:00')
    await seedControl()
    await run()
    expect(onlySubject()).toBe('Hearing tomorrow: SB 99')
  })

  it('sends no cancellation to a member whose alert for the hearing failed for now and is retried', async () => {
    // Hour 1: the hearing is added and the send to one member fails for now. Hour 2: it is cancelled. That member
    // never heard of it, so is told of neither.
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: '2026-12-01 19:30:00' })
    mail.sendBatch.mockImplementationOnce(async (messages: PurposeMessage[]): Promise<BatchResult> => ({
      sent: 1, failed: 1, skipped: 0,
      results: messages.map(m => m.to.includes('on@example.test')
        ? { ok: false as const, provider: 'resend' as const, error: 'outage', permanent: false, attempts: [] }
        : { ok: true as const, provider: 'resend' as const, attempts: [] }),
    }))
    await run()
    resetMail()
    await cancelHearing(bill, uid, WEDNESDAY, '2026-12-01 20:30:00')
    await run(new Date('2026-12-01T21:00:00Z'))
    // The member whose alert went out is told of the cancellation. The other, whose didn't, isn't.
    expect(sentTo()).toEqual(['also-on@example.test'])
    expect(first().subject).toBe('Hearing cancelled: SB 12')
  })

  it('tells a member of a cancellation when the original went out in an earlier hour', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: '2026-12-01 19:30:00' })
    await run()
    resetMail()
    await cancelHearing(bill, uid, WEDNESDAY, '2026-12-01 20:30:00')
    await run(new Date('2026-12-01T21:00:00Z'))
    expect(sentTo()).toEqual(['also-on@example.test', 'on@example.test'])
    expect(first().subject).toBe('Hearing cancelled: SB 12')
  })

  it('sends nothing with Email to members off, and does not send the cancellation when turned back on', async () => {
    await save('notification_emails_enabled', 'false')
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await cancelHearing(bill, uid, WEDNESDAY)
    await run()
    await save('notification_emails_enabled', 'true')
    await run(LATER)
    expect(sent()).toEqual([])
  })

  it('on a demo instance sends nothing', async () => {
    const bill = await prioritizedBill()
    const uid = await seedHearing(bill, WEDNESDAY, { recorded: EARLIER })
    await cancelHearing(bill, uid, WEDNESDAY)
    await run(NOW, { ...env, DEMO_MODE: 'true' })
    expect(sent()).toEqual([])
  })
})
