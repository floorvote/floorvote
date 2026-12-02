import { describe, it, expect, beforeEach, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { env } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill, seedCalendarEvent } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig, bills, feedEvents, users } from '../../src/db/schema'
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

/** A hearing on a bill: its calendar row, and the feed event the delivery that brought it wrote. */
async function seedHearing(billId: string, h: Hearing = WEDNESDAY, opts: { kind?: string | null; recorded?: string; type?: 'hearing_added' | 'hearing_changed' } = {}) {
  await seedCalendarEvent(billId, { kind: opts.kind === undefined ? 'hearing' : opts.kind, date: h.date, time: h.time as string, location: h.location as string, description: h.description as string })
  await db().insert(feedEvents).values({
    id: crypto.randomUUID(), type: opts.type ?? 'hearing_added', billId, userId: 'system',
    metadata: JSON.stringify({ date: h.date, time: h.time, location: h.location, description: h.description }),
    createdAt: opts.recorded ?? RECORDED,
  })
}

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
    expect(await cursor()).toBe('2026-12-01 20:00:00')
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
    expect(m.subject).toBe('5 hearings soon on your priority bills')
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

  it('a hearing_changed event (a later ticket alerts those)', async () => {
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
    expect(await cursor()).toBe('2026-12-01 21:00:00')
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
