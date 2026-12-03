/**
 * The dated Lake Michigan seed's "today": the calendar day this demo is set on.
 *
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

/** When a seeded row happened: `date`, and for ordering within the day, minutes after the seed's time of day. */
export const on = (date: string, minutes?: number): { daysAgo: number; minutesLater?: number } =>
  ({ daysAgo: daysBefore(date), ...(minutes !== undefined ? { minutesLater: minutes } : {}) })
