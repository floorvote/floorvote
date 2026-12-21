import { DEMO_SEEDS, DEFAULT_DEMO_SEED } from './demoSeeds'
import { toDbTs } from './dbTime'
import type { DemoTourClosing, DemoTourStop, DemoWelcomeFacts } from '../../../shared/demoGuide'

export type DemoGuide = { welcome?: DemoWelcomeFacts; tour?: DemoTourStop[]; tourClosing?: DemoTourClosing }

/**
 * The demo clock: what "now" is on a demo whose seed declares a date (its "Demo date").
 *
 * It is display and stamping only. The server's and the database's own clocks are never
 * moved, so nothing here changes how any other instance keeps time. Every function takes
 * the instance's bindings and answers "the demo's now if this is a dated demo, else the
 * real clock", so a caller never has to ask which kind of instance it is on.
 *
 * The offset is a whole number of days, so the demo's now is the real instant minus that
 * many days: the clock keeps ticking and always falls on the demo date in the seed's time
 * zone. The web gets the same offset from GET /config and applies it the same way.
 */

const DAY = 86400_000

/** Where a seed's "today" is read when it names no zone. The demo's audience is in the US Midwest. */
export const DEFAULT_DEMO_TIME_ZONE = 'America/Chicago'

type SeedDate = { date?: string; welcome?: DemoWelcomeFacts; tour?: DemoTourStop[]; tourClosing?: DemoTourClosing; timeZone?: string; feedEvents?: ReadonlyArray<{ daysAgo: number; minutesLater?: number }> }
export type DemoEnv = { DEMO_MODE?: string; DEMO_SEED?: string }

const zoneOf = (seed: SeedDate) => seed.timeZone ?? DEFAULT_DEMO_TIME_ZONE

/** The calendar day at `ms` in `timeZone`, as YYYY-MM-DD. */
function dayInZone(ms: number, timeZone: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date(ms)).map((x) => [x.type, x.value]),
  )
  return `${p.year}-${p.month}-${p.day}`
}

/** How far `timeZone` is ahead of UTC at `ms`, in milliseconds (negative in the Americas). */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(new Date(ms)).map((p) => [p.type, Number(p.value)]),
  )
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(ms / 1000) * 1000
}

/** Whole days from the seed's date to today in the seed's time zone, or null for a seed with no date. */
export function demoOffsetDays(seed: SeedDate, nowMs: number = Date.now()): number | null {
  if (!seed.date) return null
  return Math.round((Date.parse(dayInZone(nowMs, zoneOf(seed))) - Date.parse(seed.date)) / DAY)
}

/**
 * The instant the seed's date begins in its time zone, or null for a seed with no date. Seeded
 * timestamps count back from here, so they are the same on every reset and never later than
 * the demo's now.
 */
export function seedAnchorMs(seed: SeedDate): number | null {
  if (!seed.date) return null
  const zone = zoneOf(seed)
  const wall = Date.parse(seed.date)
  // The zone's offset depends on the instant, which is what is being found: guess with the
  // offset at the wall time read as UTC, then correct it with the offset at that guess.
  const guess = wall - zoneOffsetMs(wall, zone)
  return wall - zoneOffsetMs(guess, zone)
}

/** The seed this instance runs, when it is a demo. Unknown names read as no seed, so a typo cannot break a write. */
function seedOf(env: DemoEnv): (SeedDate & { slug: string }) | null {
  if (env.DEMO_MODE !== 'true') return null
  return DEMO_SEEDS[env.DEMO_SEED ?? DEFAULT_DEMO_SEED] ?? null
}

/** What a dated demo's welcome and tour say (#1284), from its seed. Empty on every other instance, and for a seed that declares neither. */
export function datedDemoGuide(env: DemoEnv): DemoGuide {
  const seed = seedOf(env)
  if (!seed?.date) return {}
  return { ...(seed.welcome ? { welcome: seed.welcome } : {}), ...(seed.tour?.length ? { tour: seed.tour } : {}), ...(seed.tour?.length && seed.tourClosing ? { tourClosing: seed.tourClosing } : {}) }
}

/** The demo date and its offset, for an instance running a seed that declares a date. Null on every other instance. */
export function datedDemo(env: DemoEnv, nowMs: number = Date.now()): { date: string; offsetDays: number } | null {
  const seed = seedOf(env)
  const offsetDays = seed ? demoOffsetDays(seed, nowMs) : null
  return seed?.date && offsetDays !== null ? { date: seed.date, offsetDays } : null
}

/**
 * What time it is in a demo running `seed`. For a seed with a date, the real instant minus the
 * offset, and never earlier than the start of the demo date: in the months the seed's zone is on
 * daylight time, the first hour of each day would otherwise read as the day before, and a
 * visitor's write would sort ahead of content seeded at the start of the date. Nor earlier than a
 * minute after the newest event the seed stamps on its own date: a team row seeded at 9:20 is
 * ahead of a visitor at 7:00, and a visitor's write must not sort beneath it. The real instant
 * for a seed with none.
 */
export function seedNowMs(seed: SeedDate, nowMs: number = Date.now()): number {
  const offsetDays = demoOffsetDays(seed, nowMs)
  if (offsetDays === null) return nowMs
  const anchor = seedAnchorMs(seed)!
  const seededToday = (seed.feedEvents ?? []).filter((e) => e.daysAgo === 0).map((e) => (e.minutesLater ?? 0) * 60_000)
  const floor = seededToday.length > 0 ? anchor + Math.max(...seededToday) + 60_000 : anchor
  return Math.max(nowMs - offsetDays * DAY, floor)
}

/** `seedNowMs` for the seed this instance runs: the real instant on every instance that is not a dated demo. */
export function demoNowMs(env: DemoEnv, nowMs: number = Date.now()): number {
  const seed = seedOf(env)
  return seed ? seedNowMs(seed, nowMs) : nowMs
}

/** `demoNowMs` as a stored timestamp (docs/internal/dates.md). Exactly `nowDb()` off a dated demo. */
export function demoNowDb(env: DemoEnv, nowMs: number = Date.now()): string {
  return toDbTs(new Date(demoNowMs(env, nowMs)))
}

/**
 * The `createdAt` for an insert to spread in: the demo's now on a dated demo, nothing anywhere
 * else, so the column default stamps the row exactly as it always has.
 */
export function demoCreatedAt(env: DemoEnv, nowMs: number = Date.now()): { createdAt?: string } {
  return datedDemo(env, nowMs) ? { createdAt: demoNowDb(env, nowMs) } : {}
}

/**
 * Today as a calendar day (YYYY-MM-DD), moved by `offsetDays`, for the windows that decide what
 * is upcoming or past. On a dated demo it counts from the demo date itself, so both ends of a
 * window move together and the day does not turn over in the evening. Everywhere else it is the
 * UTC day of the real clock, which is what those windows have always read.
 */
export function demoToday(env: DemoEnv, offsetDays = 0, nowMs: number = Date.now()): string {
  const dated = datedDemo(env, nowMs)
  const from = dated ? Date.parse(dated.date) : nowMs
  return new Date(from + offsetDays * DAY).toISOString().slice(0, 10)
}
