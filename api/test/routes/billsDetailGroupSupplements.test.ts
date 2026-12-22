import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, stubFetch, seedCalendarEvent } from '../helpers'
import { getDb } from '../../src/db/client'
import { bills } from '../../src/db/schema'
import { buildBillDetail } from '../../src/routes/billsApi/detail'

type Tagged = { billId: string; billNumber: string; [k: string]: unknown }
type Supp = { amendments: Tagged[]; calendar: Tagged[]; supplements: Tagged[]; votes: Tagged[] }

const admin = { id: 'u1', role: 'admin' }

// Central ids: a -> 101, b -> 102, c -> 103.
const CENTRAL_ID: Record<string, number> = { a: 101, b: 102, c: 103 }

async function seed(id: string, billNumber: string, opts: { groupKey?: string | null; externalId?: string | null } = {}) {
  const db = getDb(env.DB)
  await db.insert(bills).values({
    id,
    externalId: opts.externalId === undefined ? `bill:${CENTRAL_ID[id] ?? 900}` : opts.externalId,
    billNumber,
    title: 'Invented title',
    state: 'XX',
    status: '',
    session: '',
    groupKey: opts.groupKey ?? null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).run()
}

const idOfUrl = (url: string) => Number(/\/bills\/legiscan:(\d+)/.exec(url)?.[1])

const amendment = (n: number, date: string, extra: Record<string, unknown> = {}) => ({
  amendmentId: n, adopted: false, chamber: null, date, dateResolved: date, dateInferred: false,
  title: `Amendment ${n}`, description: null, mime: null, url: `https://example.test/am/${n}`, stateLink: null, ...extra,
})
const hearing = (hash: string, date: string, extra: Record<string, unknown> = {}) => ({
  eventHash: hash, typeId: 1, type: 'Hearing', kind: 'hearing', date, time: null, location: null, description: `Hearing ${hash}`, ...extra,
})
const doc = (n: number, date: string | null, extra: Record<string, unknown> = {}) => ({
  supplementId: n, typeId: 1, type: 'Fiscal Note', date, dateResolved: date, dateInferred: false,
  title: `Doc ${n}`, description: null, mime: null, url: `https://example.test/doc/${n}`, stateLink: null, ...extra,
})
const rollCall = (id: string, date: string, motion: string) => ({
  id, motionText: motion, date, result: 'pass', chamber: 'S',
  counts: [{ option: 'yes', value: 3 }, { option: 'no', value: 1 }],
})

/** What central says about each bill: a distinct amendment, hearing, document, and roll call per bill. */
function centralBody(n: number) {
  return {
    amendments: [amendment(n, '2026-03-0' + (n % 10))],
    calendar: [hearing(`h${n}`, '2026-04-0' + (n % 10))],
    supplements: [doc(n, '2026-05-0' + (n % 10))],
    votes: [rollCall(`v${n}`, '2026-06-0' + (n % 10), `Motion ${n}`)],
  }
}

const detailOf = (id: string, e: Record<string, unknown> = env) => buildBillDetail(getDb(env.DB), id, admin, e as typeof env)
const supp = (d: Record<string, unknown>) => d.groupSupplements as Supp

function stubCentral(overrides: Record<number, () => Response | Promise<Response>> = {}) {
  return stubFetch(url => {
    const n = idOfUrl(url)
    if (overrides[n]) return overrides[n]()
    return new Response(JSON.stringify(centralBody(n)), { status: 200 })
  })
}

describe('buildBillDetail — group-wide amendments, hearings, documents, and votes', () => {
  beforeEach(async () => { await clearDb() })
  afterEach(() => { vi.useRealTimers() })

  it('returns the companion’s rows tagged with its bill, from either page of a pair', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    stubCentral()
    const fromA = await detailOf('a')
    expect((fromA.amendments as Tagged[]).map(x => x.amendmentId)).toEqual([101])
    expect(supp(fromA).amendments.map(x => [x.billId, x.billNumber, x.amendmentId])).toEqual([['b', 'SB 2', 102]])
    expect(supp(fromA).calendar.map(x => [x.billId, x.billNumber, x.eventHash])).toEqual([['b', 'SB 2', 'h102']])
    expect(supp(fromA).supplements.map(x => [x.billId, x.billNumber, x.supplementId])).toEqual([['b', 'SB 2', 102]])
    const fromB = await detailOf('b')
    expect(supp(fromB).amendments.map(x => [x.billId, x.billNumber])).toEqual([['a', 'AB 1']])
    expect(supp(fromB).calendar.map(x => x.billNumber)).toEqual(['AB 1'])
  })

  it('tags the page bill’s own rows too, so the page can badge every row', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    stubCentral()
    const d = await detailOf('a')
    expect((d.groupSupplements as { pageBill: Tagged }).pageBill).toEqual({ billId: 'a', billNumber: 'AB 1' })
  })

  it('makes one central fetch per bill for a group of three and returns all companions’ rows', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    await seed('c', 'SB 3', { groupKey: 'a' })
    const spy = stubCentral()
    const d = await detailOf('a')
    expect(spy).toHaveBeenCalledTimes(3)
    const urls = spy.mock.calls.map(c => String(c[0])).sort()
    expect(new Set(urls).size).toBe(3)
    expect(supp(d).amendments.map(x => x.billNumber).sort()).toEqual(['SB 2', 'SB 3'])
    expect(supp(d).supplements.map(x => x.billNumber).sort()).toEqual(['SB 2', 'SB 3'])
  })

  it('tags each companion’s roll calls with its bill and shapes them as the page’s own', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    stubCentral()
    const d = await detailOf('a')
    const own = (d.voteSummary as Record<string, unknown>[])[0]
    const theirs = supp(d).votes[0]
    expect(theirs).toMatchObject({ billId: 'b', billNumber: 'SB 2', date: '2026-06-02', desc: 'Motion 102', yea: 3, nay: 1, passed: 1 })
    expect(Object.keys(theirs).filter(k => k !== 'billId' && k !== 'billNumber').sort()).toEqual(Object.keys(own).sort())
  })

  it('still succeeds when a companion’s fetch rejects', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    await seed('c', 'SB 3', { groupKey: 'a' })
    stubCentral({ 102: () => { throw new Error('network down') } })
    const d = await detailOf('a')
    expect(supp(d).amendments.map(x => x.billNumber)).toEqual(['SB 3'])
    expect((d.amendments as Tagged[]).length).toBe(1)
  })

  it('still succeeds when a companion’s fetch returns an error status', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    await seed('c', 'SB 3', { groupKey: 'a' })
    stubCentral({ 102: () => new Response('boom', { status: 500 }) })
    const d = await detailOf('a')
    expect(supp(d).amendments.map(x => x.billNumber)).toEqual(['SB 3'])
    expect(supp(d).votes.map(x => x.billNumber)).toEqual(['SB 3'])
  })

  it('still succeeds when a companion’s body is not JSON', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    stubCentral({ 102: () => new Response('<html>', { status: 200 }) })
    const d = await detailOf('a')
    expect(supp(d)).toMatchObject({ amendments: [], calendar: [], supplements: [], votes: [] })
  })

  it('drops a companion that hangs past the timeout and keeps the others', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    await seed('c', 'SB 3', { groupKey: 'a' })
    stubCentral({ 102: () => new Promise<Response>(() => {}) })
    const realSetTimeout = globalThis.setTimeout
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pending = detailOf('a')
    // The timeout starts only after the group's D1 read, which is real I/O. Under CI load one big advance
    // can finish before that timer exists, so keep stepping fake time, with a real tick between steps.
    let settled = false
    void pending.finally(() => { settled = true })
    while (!settled) {
      await vi.advanceTimersByTimeAsync(5_000)
      await new Promise(r => realSetTimeout(r, 1))
    }
    const d = await pending
    expect(supp(d).amendments.map(x => x.billNumber)).toEqual(['SB 3'])
  })

  it('makes no fetch for a companion with no central handle', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a', externalId: null })
    await seed('c', 'SB 3', { groupKey: 'a', externalId: 'ocd-bill/not-a-handle' })
    const spy = stubCentral()
    const d = await detailOf('a')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(supp(d)).toMatchObject({ amendments: [], calendar: [], supplements: [], votes: [] })
  })

  it('makes exactly one fetch and leaves the response unchanged for an ungrouped bill', async () => {
    await seed('a', 'AB 1')
    const spy = stubCentral()
    const d = await detailOf('a')
    expect(spy).toHaveBeenCalledTimes(1)
    expect('groupSupplements' in d).toBe(false)
    expect((d.amendments as Tagged[]).map(x => x.amendmentId)).toEqual([101])
    expect((d.amendments as Tagged[])[0]).not.toHaveProperty('billId')
  })

  it('treats a bill alone in its group as ungrouped', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    const spy = stubCentral()
    const d = await detailOf('a')
    expect(spy).toHaveBeenCalledTimes(1)
    expect('groupSupplements' in d).toBe(false)
  })

  it('sends the view flag on every fetch outside demo mode', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    await seed('c', 'SB 3', { groupKey: 'a' })
    const spy = stubCentral()
    await detailOf('a', { ...env, DEMO_MODE: 'false' })
    const urls = spy.mock.calls.map(c => String(c[0]))
    expect(urls).toHaveLength(3)
    for (const u of urls) expect(u).toMatch(/[?&]view=1/)
  })

  it('sends no view flag on any fetch in demo mode, and takes each bill’s hearings from the demo calendar', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    await seed('c', 'SB 3', { groupKey: 'a' })
    await seedCalendarEvent('a', { uid: 'u-a', eventHash: 'demo-a', description: 'Own demo hearing' })
    await seedCalendarEvent('b', { uid: 'u-b', eventHash: 'demo-b', description: 'Companion demo hearing' })
    await seedCalendarEvent('c', { uid: 'u-c', eventHash: 'demo-c-cancelled', status: 'cancelled' })
    const spy = stubCentral()
    const d = await detailOf('a', { ...env, DEMO_MODE: 'true' })
    const urls = spy.mock.calls.map(c => String(c[0]))
    expect(urls).toHaveLength(3)
    for (const u of urls) expect(u).not.toMatch(/view=/)
    expect((d.calendar as Tagged[]).map(x => x.eventHash)).toEqual(['demo-a'])
    expect(supp(d).calendar.map(x => [x.billNumber, x.eventHash])).toEqual([['SB 2', 'demo-b']])
    // Amendments and documents still come from central.
    expect(supp(d).amendments.map(x => x.billNumber).sort()).toEqual(['SB 2', 'SB 3'])
  })

  it('passes a companion’s hearing, deadline, and undated document through as central sent them', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    stubCentral({
      102: () => new Response(JSON.stringify({
        calendar: [hearing('d1', '2026-09-01', { kind: 'deadline', type: 'Deadline', time: '10:00', location: 'Room 4' })],
        supplements: [doc(7, null, { dateResolved: null })],
      }), { status: 200 }),
    })
    const d = await detailOf('a')
    expect(supp(d).calendar[0]).toMatchObject({ billNumber: 'SB 2', kind: 'deadline', time: '10:00', location: 'Room 4', date: '2026-09-01' })
    expect(supp(d).supplements[0]).toMatchObject({ billNumber: 'SB 2', date: null, dateResolved: null })
  })

  it('does not reach into the page bill’s own central data when the page bill has no handle', async () => {
    await seed('a', 'AB 1', { groupKey: 'a', externalId: null })
    await seed('b', 'SB 2', { groupKey: 'a' })
    const spy = stubCentral()
    const d = await detailOf('a')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(supp(d).amendments.map(x => x.billNumber)).toEqual(['SB 2'])
    expect(d.amendments).toEqual([])
  })

  it('drops only the companion whose roll call is malformed', async () => {
    await seed('a', 'AB 1', { groupKey: 'a' })
    await seed('b', 'SB 2', { groupKey: 'a' })
    await seed('c', 'SB 3', { groupKey: 'a' })
    stubCentral({
      102: () => new Response(JSON.stringify({ ...centralBody(102), votes: [{ id: 'bad', motionText: 'x', date: '2026-01-01', result: 'pass', chamber: 'S' }] }), { status: 200 }),
    })
    const d = await detailOf('a')
    expect(supp(d).amendments.map(x => x.billNumber).sort()).toEqual(['SB 2', 'SB 3'])
    expect(supp(d).votes.map(x => x.billNumber)).toEqual(['SB 3'])
  })
})
