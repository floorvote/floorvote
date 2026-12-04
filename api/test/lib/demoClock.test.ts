import { describe, it, expect } from 'vitest'
import { datedDemo, demoCreatedAt, demoNowDb, demoNowMs, demoOffsetDays, demoToday, seedAnchorMs, DEFAULT_DEMO_TIME_ZONE } from '../../src/lib/demoClock'
import { DEMO_SEEDS } from '../../src/lib/demoSeeds'

describe('every registered seed', () => {
  for (const [slug, seed] of Object.entries(DEMO_SEEDS)) {
    it(`${slug} declares no date, or a real calendar day in a valid time zone`, () => {
      if (seed.date === undefined) {
        expect(seed.timeZone).toBeUndefined()
        return
      }
      expect(seed.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(new Date(`${seed.date}T00:00:00Z`).toISOString().slice(0, 10)).toBe(seed.date)
      expect(() => new Intl.DateTimeFormat('en-US', { timeZone: seed.timeZone ?? DEFAULT_DEMO_TIME_ZONE })).not.toThrow()
      expect(seedAnchorMs(seed)).not.toBeNull()
    })
  }
})

const DAY = 86400_000
const DATED = { date: '2026-03-06' } // time zone defaults to America/Chicago
const DATED_ENV = { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' }
const chicagoDay = (ms: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(ms))

describe('demoOffsetDays', () => {
  it('counts whole days from the seed date to today in the seed time zone', () => {
    expect(demoOffsetDays(DATED, Date.parse('2026-12-03T18:00:00Z'))).toBe(272)
  })

  it('reads today in the seed time zone, not in UTC', () => {
    // 21:00 in Chicago on December 3 is already December 4 in UTC.
    expect(demoOffsetDays(DATED, Date.parse('2026-12-04T03:00:00Z'))).toBe(272)
    // 00:30 in Chicago on December 4 is 06:30 in UTC.
    expect(demoOffsetDays(DATED, Date.parse('2026-12-04T06:30:00Z'))).toBe(273)
  })

  it('honors a seed time zone other than the default', () => {
    expect(demoOffsetDays({ date: '2026-03-06', timeZone: 'Pacific/Auckland' }, Date.parse('2026-12-03T18:00:00Z'))).toBe(273)
  })

  it('is null for a seed with no date', () => {
    expect(demoOffsetDays({}, Date.parse('2026-12-03T18:00:00Z'))).toBeNull()
  })
})

describe('seedAnchorMs', () => {
  it('is the start of the seed date in the seed time zone', () => {
    // March 6, 2026 is CST (UTC-6): midnight there is 06:00 UTC.
    expect(seedAnchorMs(DATED)).toBe(Date.parse('2026-03-06T06:00:00Z'))
  })

  it('follows daylight time on the seed date, not on today', () => {
    expect(seedAnchorMs({ date: '2026-07-01' })).toBe(Date.parse('2026-07-01T05:00:00Z'))
  })

  it('is null for a seed with no date', () => {
    expect(seedAnchorMs({})).toBeNull()
  })
})

describe('the demo clock of a dated demo', () => {
  const real = Date.parse('2026-12-03T18:00:00Z')

  it('reads the real instant minus the offset', () => {
    expect(demoNowMs(DATED_ENV, real)).toBe(real - 272 * DAY)
  })

  it('always falls on the seed date in the seed time zone, whatever the real day', () => {
    for (const iso of ['2026-12-03T18:00:00Z', '2026-12-04T03:00:00Z', '2027-02-14T09:15:00Z', '2027-06-30T23:59:00Z']) {
      expect(chicagoDay(demoNowMs(DATED_ENV, Date.parse(iso))), iso).toBe('2026-03-06')
    }
  })

  it('never reads earlier than the start of the seed date', () => {
    // In July Chicago is on daylight time and March 6 on standard time, so subtracting whole days
    // alone lands an hour before midnight, on March 5.
    const justAfterMidnight = Date.parse('2027-07-01T05:20:00Z')
    expect(demoNowMs(DATED_ENV, justAfterMidnight)).toBeGreaterThanOrEqual(Date.parse('2026-03-06T06:00:00Z'))
  })

  it('never reads earlier than a minute after the newest row the seed stamps on its date', () => {
    // Real 07:00 in Chicago on the demo day's twin is before the seeded 9:20 team comment, so a visitor's write sorts after it.
    const earlyMorning = Date.parse('2026-12-03T13:00:00Z')
    expect(demoNowDb(DATED_ENV, earlyMorning)).toBe('2026-03-06 15:21:00')
    // Later in the day the clock is its own.
    expect(demoNowDb(DATED_ENV, Date.parse('2026-12-03T18:00:00Z'))).toBe('2026-03-06 18:00:00')
  })

  it('formats as a stored timestamp', () => {
    expect(demoNowDb(DATED_ENV, real)).toBe('2026-03-06 18:00:00')
  })

  it('gives createdAt for an insert to set', () => {
    expect(demoCreatedAt(DATED_ENV, real)).toEqual({ createdAt: '2026-03-06 18:00:00' })
  })

  it('reports the date and the offset', () => {
    expect(datedDemo(DATED_ENV, real)).toEqual({ date: '2026-03-06', offsetDays: 272 })
  })
})

describe('every other instance keeps the real clock', () => {
  const real = Date.parse('2026-12-03T18:00:00Z')
  const cases: Array<[string, { DEMO_MODE?: string; DEMO_SEED?: string }]> = [
    ['a demo on the undated seed', { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' }],
    ['a demo with no seed named', { DEMO_MODE: 'true' }],
    ['a demo naming a seed that does not exist', { DEMO_MODE: 'true', DEMO_SEED: 'nope' }],
    ['a non-demo instance, even one that names the dated seed', { DEMO_SEED: 'lake-michigan-2026-03' }],
    ['an instance with DEMO_MODE off', { DEMO_MODE: 'false', DEMO_SEED: 'lake-michigan-2026-03' }],
  ]
  for (const [name, env] of cases) {
    it(name, () => {
      expect(datedDemo(env, real)).toBeNull()
      expect(demoNowMs(env, real)).toBe(real)
      expect(demoNowDb(env, real)).toBe('2026-12-03 18:00:00')
      expect(demoCreatedAt(env, real)).toEqual({})
    })
  }
})

// "Today" as a calendar day, for the windows that decide what is upcoming (#1135).
describe('demoToday', () => {
  const EVENING = Date.parse('2026-12-04T03:00:00Z') // 21:00 on December 3 in Chicago, already December 4 in UTC

  it('is the demo date on a dated demo, whatever the hour', () => {
    expect(demoToday(DATED_ENV, 0, Date.parse('2026-12-03T18:00:00Z'))).toBe('2026-03-06')
    expect(demoToday(DATED_ENV, 0, EVENING)).toBe('2026-03-06')
  })

  it('counts days from the demo date, forward and back, across a month and a year', () => {
    expect(demoToday(DATED_ENV, 5, EVENING)).toBe('2026-03-11')
    expect(demoToday(DATED_ENV, 30, EVENING)).toBe('2026-04-05')
    expect(demoToday(DATED_ENV, -90, EVENING)).toBe('2025-12-06')
    expect(demoToday(DATED_ENV, 365, EVENING)).toBe('2027-03-06')
  })

  it.each([
    ['an instance that is not a demo', {}],
    ['a demo on the undated seed', { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' }],
    ['a demo naming no seed', { DEMO_MODE: 'true' }],
    ['an instance that names the dated seed but is not a demo', { DEMO_SEED: 'lake-michigan-2026-03' }],
  ])('is the UTC day of the real clock on %s, as the routes computed it before', (_name, bindings) => {
    for (const offset of [0, 5, 30, -2, -90, 365]) {
      expect(demoToday(bindings, offset, EVENING)).toBe(new Date(EVENING + offset * DAY).toISOString().slice(0, 10))
    }
  })
})
