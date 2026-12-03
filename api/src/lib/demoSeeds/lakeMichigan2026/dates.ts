/**
 * The dated Lake Michigan seed's "today": the calendar day this demo is set on.
 *
 * It is the seed's `date` (the Demo date), which the reset and the demo clock count from.
 * The seed format says when in days (`daysAgo`, `offsetDays`), so this seed's rows mean
 * days before or after this date, and the helpers below let the seed's source name the
 * real day instead: `on('2026-02-19')` is the row's `daysAgo: 15`. A reviewer checking a
 * row against a legislature's site reads the date, not an offset.
 */
export const LAKE_MICHIGAN_2026_03_DATE = '2026-03-06'

const DAY = 86400_000
const utcMidnight = (date: string): number => {
  const ms = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date) throw new Error(`Not a calendar day: "${date}"`)
  return ms
}

/** Whole days from `date` to the seed's date: positive for the past, negative for a day ahead. */
export const daysBefore = (date: string): number =>
  Math.round((utcMidnight(LAKE_MICHIGAN_2026_03_DATE) - utcMidnight(date)) / DAY)

/** The day of the week (0 is Sunday) that many days before the seed's date. */
export const weekdayOf = (daysAgo: number): number => new Date(utcMidnight(LAKE_MICHIGAN_2026_03_DATE) - daysAgo * DAY).getUTCDay()

/** When the team's day starts, in minutes after midnight: 9:00 in the seed's time zone. */
const WORKDAY_START = 9 * 60

/**
 * When a row the team wrote happened: `date`, at `minutes` into the working day.
 *
 * The reset counts from the start of the seed's date in its time zone (lib/demoClock.ts), so a
 * row with no minutes sits at midnight. That is where the legislative events are. A row that
 * reports something a legislature did that day is stamped after it happened: after the
 * hearing's start where the record gives one a time, and at 16:00 or later (`AFTER_THE_DAY`)
 * where the record gives only the day. A row on the date itself carries minutes like any other day.
 * The demo's now is the real time of day, so a row stamped 9:20 is still ahead of a visitor at
 * 7:00: the display reads it as "Just now" with the day alone as its hover (web lib/time.ts), and
 * the reset and the visitor's clock treat it as already seen (lib/demoReset.ts, lib/demoClock.ts).
 * Wording on the date must not depend on the visitor's hour.
 */
/** Minutes into the working day that put a row at 16:00, for a row about something that happened that day. */
export const AFTER_THE_DAY = 7 * 60

export const on = (date: string, minutes = 0): { daysAgo: number; minutesLater?: number } => {
  const daysAgo = daysBefore(date)
  if (minutes < 0) throw new Error(`${date}: negative minutes would land on the day before`)
  return { daysAgo, minutesLater: WORKDAY_START + minutes }
}
