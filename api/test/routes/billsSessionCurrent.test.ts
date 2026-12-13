import { describe, it, expect, beforeEach } from 'vitest'
import { env, SELF } from 'cloudflare:test'
import { inArray } from 'drizzle-orm'
import { clearDb, stubFetch, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { bills, feedEvents, legislativeSessions } from '../../src/db/schema'

// The flag the priority warning reads (#1209): whether a bill's session is current, from the instance's copy of
// central's session order (#1207), on every payload the web app draws a priority control from. `sessionCurrent` is
// true or false when the copy says, and null when it does not (no copy yet, or a session it does not list), and the
// web warns only on false. Invented fixtures: RI with an ended 2026 session and a pre-filed 2027 one.

const db = () => getDb(env.DB)

async function copy(sessions: Array<{ id: string; start: number; current: boolean }> = [
  { id: 'ri27', start: 2027, current: true },
  { id: 'ri26', start: 2026, current: false },
]) {
  await db().insert(legislativeSessions).values(sessions.map((s, position) => ({
    state: 'RI', sessionId: s.id, name: `${s.start} Session`, yearStart: s.start, yearEnd: s.start,
    special: false, sequence: 0, sineDie: false, current: s.current, position,
  })))
}

let adminToken: string
beforeEach(async () => {
  await clearDb()
  stubFetch()
  adminToken = await seedSession(await seedUser({ role: 'admin' }))
})

async function get<T>(path: string): Promise<T> {
  const res = await SELF.fetch(`http://localhost/api${path}`, { headers: { Cookie: `session=${adminToken}` } })
  expect(res.status).toBe(200)
  return await res.json() as T
}

const bill = (o: Parameters<typeof seedBill>[0]) => seedBill({ state: 'RI', yearStart: 2026, yearEnd: 2026, ...o })

describe('GET /bills (list rows and grouped cards)', () => {
  type Row = { billNumber: string; sessionCurrent: boolean | null }
  const rows = async () => Object.fromEntries((await get<{ bills: Row[] }>('/bills')).bills.map(b => [b.billNumber, b.sessionCurrent]))

  it('is false for a bill from a session that is not current, true for a current one, and true for a draft', async () => {
    await copy()
    await bill({ billNumber: 'OLD', sessionId: 'ri26' })
    await bill({ billNumber: 'NEW', sessionId: 'ri27' })
    await bill({ billNumber: 'DRAFT', sessionId: 'ri26', isDraft: true })
    expect(await rows()).toEqual({ OLD: false, NEW: true, DRAFT: true })
  })

  it('is true for an adjourned session that is still its state\'s newest', async () => {
    await copy([{ id: 'ri26', start: 2026, current: true }])
    await bill({ billNumber: 'ADJ', sessionId: 'ri26' })
    expect(await rows()).toEqual({ ADJ: true })
  })

  it('is null before the instance has a copy, and for a session the copy does not list', async () => {
    await bill({ billNumber: 'NOCOPY', sessionId: 'ri26' })
    expect(await rows()).toEqual({ NOCOPY: null })
    await copy()
    await bill({ billNumber: 'UNLISTED', sessionId: 'ri99' })
    expect((await rows()).UNLISTED).toBeNull()
  })

  it('is the lead bill\'s, for a companion group\'s card', async () => {
    await copy()
    const a = await bill({ billNumber: 'HB 1', sessionId: 'ri26' })
    const b = await bill({ billNumber: 'SB 1', sessionId: 'ri26' })
    await db().update(bills).set({ groupKey: [a, b].sort()[0] }).where(inArray(bills.id, [a, b]))
    const list = (await get<{ bills: Row[] }>('/bills')).bills
    expect(list).toHaveLength(1)
    expect(list[0].sessionCurrent).toBe(false)
  })
})

describe('GET /bills/:id', () => {
  it('carries the flag', async () => {
    await copy()
    const old = await bill({ billNumber: 'OLD', sessionId: 'ri26' })
    const cur = await bill({ billNumber: 'NEW', sessionId: 'ri27' })
    expect((await get<{ sessionCurrent: boolean | null }>(`/bills/${old}`)).sessionCurrent).toBe(false)
    expect((await get<{ sessionCurrent: boolean | null }>(`/bills/${cur}`)).sessionCurrent).toBe(true)
  })

  it('is null with no copy', async () => {
    const id = await bill({ billNumber: 'OLD', sessionId: 'ri26' })
    expect((await get<{ sessionCurrent: boolean | null }>(`/bills/${id}`)).sessionCurrent).toBeNull()
  })
})

describe('GET /stats/sidebar', () => {
  it('carries the flag and the years the warning names, on each priority bill', async () => {
    await copy()
    await bill({ billNumber: 'OLD', sessionId: 'ri26', priority: 'high' })
    await bill({ billNumber: 'NEW', sessionId: 'ri27', priority: 'low', yearStart: 2027, yearEnd: 2027 })
    const { priorityBills } = await get<{ priorityBills: Array<{ billNumber: string; sessionCurrent: boolean | null; yearStart: number | null; yearEnd: number | null }> }>('/stats/sidebar')
    expect(priorityBills.map(b => [b.billNumber, b.sessionCurrent, b.yearStart, b.yearEnd])).toEqual([['OLD', false, 2026, 2026], ['NEW', true, 2027, 2027]])
  })
})

describe('the feed\'s entry lists', () => {
  it('carries the flag and years on the lead of a no-priority row entry', async () => {
    await copy()
    const id = await bill({ billNumber: 'OLD', sessionId: 'ri26', matchType: 'keyword', relevanceScore: 8 })
    await db().insert(feedEvents).values({ id: 'row-1', type: 'no_priority_updates' as never, billId: null, userId: 'system', metadata: '{}', createdAt: '2026-03-04 06:00:00' })
    await db().insert(feedEvents).values({
      id: 'e1', type: 'bill_updated' as never, billId: id, userId: 'system', createdAt: '2026-03-04 09:00:00',
      metadata: JSON.stringify({ changes: [{ changeType: 'action_added', oldValue: null, newValue: 'Referred', detail: null }] }),
    })
    const body = await get<{ entries: Array<{ bills: Array<{ billNumber: string; sessionCurrent: boolean | null; yearStart: number | null; yearEnd: number | null }> }> }>('/feed/events/row-1/bills')
    expect(body.entries[0].bills[0]).toMatchObject({ billNumber: 'OLD', sessionCurrent: false, yearStart: 2026, yearEnd: 2026 })
  })
})

describe('GET /feed', () => {
  it('carries the flag and years on each event\'s bill, and on a companion group card\'s lead', async () => {
    await copy()
    const old = await bill({ billNumber: 'OLD', sessionId: 'ri26', priority: 'high' })
    const cur = await bill({ billNumber: 'NEW', sessionId: 'ri27', priority: 'low', yearStart: 2027, yearEnd: 2027 })
    const none = await bill({ billNumber: 'NOCOPY', sessionId: 'ri99', priority: 'low' })
    for (const [i, id] of [old, cur, none].entries()) {
      await db().insert(feedEvents).values({ id: `c${i}`, type: 'comment_added' as never, billId: id, userId: 'system', metadata: JSON.stringify({ preview: 'hi' }), createdAt: '2026-03-04 09:00:00' })
    }
    type E = { billNumber: string; billSessionCurrent: boolean | null; billYearStart: number | null; billYearEnd: number | null; groupLead?: { sessionCurrent: boolean | null; yearStart: number | null } }
    const events = (await get<{ events: E[] }>('/feed')).events
    const by = Object.fromEntries(events.map(e => [e.billNumber, e]))
    expect([by.OLD.billSessionCurrent, by.OLD.billYearStart, by.OLD.billYearEnd]).toEqual([false, 2026, 2026])
    expect(by.NEW.billSessionCurrent).toBe(true)
    expect(by.NOCOPY.billSessionCurrent).toBeNull()

    await db().update(bills).set({ groupKey: [old, cur].sort()[0] }).where(inArray(bills.id, [old, cur]))
    const grouped = (await get<{ events: E[] }>('/feed')).events.find(e => e.billNumber === 'OLD')!
    expect(grouped.groupLead).toMatchObject({ sessionCurrent: expect.any(Boolean), yearStart: expect.any(Number) })
  })
})

describe('GET /bills/bulk-values', () => {
  it('counts the bills whose session is not current, by ids and by filter, never counting drafts or unknowns', async () => {
    await copy()
    const old1 = await bill({ billNumber: 'O1', sessionId: 'ri26', priority: 'low' })
    const old2 = await bill({ billNumber: 'O2', sessionId: 'ri26' })
    const cur = await bill({ billNumber: 'C1', sessionId: 'ri27' })
    const draft = await bill({ billNumber: 'D1', sessionId: 'ri26', isDraft: true })
    const unlisted = await bill({ billNumber: 'U1', sessionId: 'ri99' })
    const ids = [old1, old2, cur, draft, unlisted].map(i => `ids=${i}`).join('&')
    const byIds = await get<{ count: number; endedSessionCount: number }>(`/bills/bulk-values?${ids}`)
    expect(byIds).toMatchObject({ count: 5, endedSessionCount: 2 })
    const all = await get<{ endedSessionCount: number }>('/bills/bulk-values')
    expect(all.endedSessionCount).toBe(2)
  })

  it('is 0 when no bill is named', async () => {
    await copy()
    expect((await get<{ endedSessionCount: number }>('/bills/bulk-values?ids=nope')).endedSessionCount).toBe(0)
  })
})
