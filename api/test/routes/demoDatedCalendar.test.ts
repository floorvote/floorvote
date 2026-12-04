// What "today" and "upcoming" mean on a demo running a seed that declares a date (#1132, #1135):
// the calendar's default window, the upcoming counts, the sidebar's hearings, the subscribed feed,
// and the event-rules preview all count from the demo date, at both ends of each window. Every
// other instance, a demo on an undated seed included, counts from the real clock as it always has.
//
// Each case seeds the same rows in every mode. Rows are dated from the demo date (`demoDay`) or
// from the real UTC day (`realDay`), and no window counted from one reaches the other's rows:
// that holds from mid-2026 on, which `beforeAll` asserts rather than assumes.
//
// Nothing in the harness undoes a test's writes, so every test starts from clearDb().
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, appFetch, stubFetch, seedUser, seedSession, seedBill, seedCalendarEvent } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig, billCustomFieldValues, calendarEvents, customFieldDefinitions } from '../../src/db/schema'

const DEMO_DATE = '2026-03-06'
const DAY = 86400_000
const demoDay = (n: number) => new Date(Date.parse(DEMO_DATE) + n * DAY).toISOString().slice(0, 10)
const realDay = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10)

const DATED = { name: 'a demo on a dated seed', bindings: { ...env, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' } }
const NORMAL = [
  { name: 'a demo on an undated seed', bindings: { ...env, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' } },
  { name: 'an instance that is not a demo', bindings: { ...env } },
]

let cookie: string
let userId: string
let prio: string

const get = (path: string, bindings: object, auth = true) =>
  appFetch(`http://localhost/api${path}`, auth ? { headers: { Cookie: cookie } } : {}, bindings)

const hearing = (uid: string, date: string, extra: Partial<{ status: 'confirmed' | 'cancelled' }> = {}) =>
  seedCalendarEvent(prio, { uid, date, eventHash: uid, ...extra })

beforeAll(() => {
  // The real day is far enough past the demo date that no window from one reaches the other's rows.
  expect(realDay(-90) > demoDay(121)).toBe(true)
})

beforeEach(async () => {
  stubFetch()
  await clearDb()
  userId = await seedUser({ role: 'admin', name: 'Admin' })
  cookie = `session=${await seedSession(userId)}`
  prio = await seedBill({ externalId: 'legiscan:2099974', billNumber: 'HB 5308', state: 'MI', session: '2025-2026', priority: 'high' })
})

describe('GET /api/stats: the upcoming calendar count', () => {
  const seed = async () => {
    await hearing('demo-yesterday', demoDay(-1))
    await hearing('demo-plus-5', demoDay(5))
    await hearing('demo-plus-60', demoDay(60)) // after the demo's 30 days, long before the real today
    await hearing('real-plus-5', realDay(5))
    await hearing('real-plus-6', realDay(6))
    await hearing('real-plus-7', realDay(7))
    await hearing('real-plus-40', realDay(40))
    const db = getDb(env.DB)
    await db.insert(customFieldDefinitions).values({ id: 'f-date', name: 'Comment deadline', type: 'date', displayOrder: 0 })
    const other = await seedBill({ billNumber: 'SB 771', state: 'MI', session: '2025-2026', priority: 'low' })
    await db.insert(billCustomFieldValues).values([
      { billId: prio, fieldId: 'f-date', value: demoDay(7), setBy: userId },
      { billId: other, fieldId: 'f-date', value: demoDay(45), setBy: userId },
    ])
  }
  const count = async (bindings: object) => {
    const res = await get('/stats', bindings)
    expect(res.status).toBe(200)
    return (await res.json() as { calendarUpcomingCount: number }).calendarUpcomingCount
  }

  it(`counts from the demo date on ${DATED.name}: the hearing five days out and the date field, nothing past 30 days and nothing near the real today`, async () => {
    await seed()
    expect(await count(DATED.bindings)).toBe(2) // demo-plus-5 and the date field at demo +7
  })

  it.each(NORMAL)('counts from the real clock on $name', async ({ bindings }) => {
    await seed()
    expect(await count(bindings)).toBe(3) // real-plus-5, real-plus-6, and real-plus-7
  })

  it(`counts nothing on ${DATED.name} when the only hearings are near the real today`, async () => {
    await hearing('real-plus-5', realDay(5))
    expect(await count(DATED.bindings)).toBe(0)
  })

  it.each(NORMAL)('counts nothing on $name when the only hearings are near the demo date', async ({ bindings }) => {
    await hearing('demo-plus-5', demoDay(5))
    await hearing('demo-plus-60', demoDay(60))
    expect(await count(bindings)).toBe(0)
  })
})

describe('GET /api/calendar/events: the default window', () => {
  const seed = async () => {
    await hearing('demo-minus-100', demoDay(-100))
    await hearing('demo-minus-60', demoDay(-60))
    await hearing('demo-plus-5', demoDay(5))
    await hearing('demo-cancelled-1', demoDay(-1), { status: 'cancelled' })
    await hearing('demo-cancelled-5', demoDay(-5), { status: 'cancelled' })
    await hearing('real-plus-300', realDay(300)) // past the demo's 365 days
    await hearing('real-cancelled-plus-299', realDay(299), { status: 'cancelled' })
  }
  const uids = async (bindings: object, query = '') => {
    const res = await get(`/calendar/events${query}`, bindings)
    expect(res.status).toBe(200)
    return (await res.json() as Array<{ uid: string }>).map(e => e.uid).sort()
  }

  it(`runs from 90 days before the demo date to 365 after on ${DATED.name}, with the two-day grace for a cancelled hearing counted from it`, async () => {
    await seed()
    expect(await uids(DATED.bindings)).toEqual(['demo-cancelled-1', 'demo-minus-60', 'demo-plus-5'])
  })

  it.each(NORMAL)('runs from 90 days before the real today to 365 after on $name', async ({ bindings }) => {
    await seed()
    expect(await uids(bindings)).toEqual(['real-cancelled-plus-299', 'real-plus-300'])
  })

  it.each([DATED, ...NORMAL])('returns exactly the days asked for on $name', async ({ bindings }) => {
    await seed()
    expect(await uids(bindings, `?from=${realDay(290)}&to=${realDay(310)}`)).toEqual(['real-cancelled-plus-299', 'real-plus-300'])
  })
})

describe('GET /api/stats/sidebar: the upcoming hearings of a demo', () => {
  const seed = async () => {
    await getDb(env.DB).insert(associationConfig).values({ key: 'modules', value: JSON.stringify({ 'upcoming-hearings': { enabled: true } }) })
    await hearing('demo-yesterday', demoDay(-1))
    await hearing('demo-plus-5', demoDay(5))
    await hearing('demo-plus-60', demoDay(60))
    await hearing('real-plus-5', realDay(5))
  }
  const dates = async (bindings: object) => {
    const res = await get('/stats/sidebar', bindings)
    expect(res.status).toBe(200)
    return (await res.json() as { upcomingHearings: Array<{ date: string }> }).upcomingHearings.map(h => h.date)
  }

  it(`lists the 30 days from the demo date on ${DATED.name}`, async () => {
    await seed()
    expect(await dates(DATED.bindings)).toEqual([demoDay(5)])
  })

  it(`lists the 30 days from the real today on ${NORMAL[0].name}`, async () => {
    await seed()
    expect(await dates(NORMAL[0].bindings)).toEqual([realDay(5)])
  })
})

describe('GET /api/calendar/feed: the subscribed feed', () => {
  const seed = async () => {
    await getDb(env.DB).insert(associationConfig).values({ key: 'calendar_feed_slug', value: 'feedslugfeedslug1' })
    await hearing('demo-minus-10', demoDay(-10))
    await hearing('demo-minus-5', demoDay(-5))
    await hearing('demo-plus-5', demoDay(5))
    await hearing('demo-cancelled-5', demoDay(-5), { status: 'cancelled' })
    await hearing('demo-cancelled-1', demoDay(-1), { status: 'cancelled' })
    await hearing('real-minus-5', realDay(-5))
    await hearing('real-cancelled-1', realDay(-1), { status: 'cancelled' })
  }
  const feedUids = async (bindings: object) => {
    const res = await get('/calendar/feed/feedslugfeedslug1.ics', bindings, false)
    expect(res.status).toBe(200)
    return [...(await res.text()).matchAll(/^UID:(.+?)\r?$/gm)].map(m => m[1]).sort()
  }

  it(`keeps a week back from the demo date, and a cancelled hearing two days back, on ${DATED.name}`, async () => {
    await seed()
    // The feed has no upper bound, so everything from a week before the demo date on is in it.
    expect(await feedUids(DATED.bindings)).toEqual(['demo-cancelled-1', 'demo-minus-5', 'demo-plus-5', 'real-cancelled-1', 'real-minus-5'])
  })

  it.each(NORMAL)('keeps a week back from the real today on $name', async ({ bindings }) => {
    await seed()
    expect(await feedUids(bindings)).toEqual(['real-cancelled-1', 'real-minus-5'])
  })

  it.each([DATED, ...NORMAL])('stamps the feed with the real clock on $name', async ({ bindings }) => {
    await seed()
    const res = await get('/calendar/feed/feedslugfeedslug1.ics', bindings, false)
    const stamp = /DTSTAMP:(\d{8})T/.exec(await res.text())?.[1]
    expect([realDay(0), realDay(-1)].map(d => d.replaceAll('-', ''))).toContain(stamp)
  })
})

describe('GET /api/admin/event-rules: the upcoming events it previews', () => {
  const body = (id: string, date: string) => ({
    id, uid: `${id}@test`, billId: null, source: 'body' as const, sequence: 0, date, time: '09:00:00', description: id, status: 'confirmed' as const,
    ruleFacets: JSON.stringify({ state: 'MI', committeeId: 'c1', committee: 'Natural Resources', kind: 'hearing' }),
  })
  const seed = async () => {
    await getDb(env.DB).insert(calendarEvents).values([
      body('demo-yesterday', demoDay(-1)), body('demo-plus-5', demoDay(5)), body('demo-plus-121', demoDay(121)),
      body('real-plus-5', realDay(5)),
    ])
  }
  const ids = async (bindings: object) => {
    const res = await get('/admin/event-rules', bindings)
    expect(res.status).toBe(200)
    return (await res.json() as { events: Array<{ id: string }> }).events.map(e => e.id).sort()
  }

  it(`previews the 120 days from the demo date on ${DATED.name}`, async () => {
    await seed()
    expect(await ids(DATED.bindings)).toEqual(['demo-plus-5'])
  })

  it.each(NORMAL)('previews the 120 days from the real today on $name', async ({ bindings }) => {
    await seed()
    expect(await ids(bindings)).toEqual(['real-plus-5'])
  })
})
