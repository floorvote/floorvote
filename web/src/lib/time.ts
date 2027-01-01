import { dbTsToEpoch, epochToLocalDay } from '../../../shared/time'
import { formatLongDayOfTimestamp, formatShortMonthDay, formatShortMonthDayYear } from './calendarDate'

// Re-export under the historical name so existing importers
// (FeedUnreadContext, time.test.ts) are untouched.
export const feedTsToEpoch = dbTsToEpoch

// Minutes, hours, "Yesterday", and days through six days; from seven days on a
// plain date ("Oct 14", with the year when it is not the current one), in the
// viewer's time zone. Hover text (absoluteTime) keeps the full date and time.
// The Feed (feedRowTime) turns to weeks, months and years at the same point instead.
const PLAIN_DATE_FROM_DAYS = 7

// What "now" is for display. On a demo whose seed declares a date (the Demo date), GET /config
// carries a whole-day offset and "now" is the real clock minus it, so the demo reads as that day
// and keeps ticking. Everywhere else the offset is zero and this is the real clock. Anything in
// the web app that decides what "now", "today", or "ago" means for display asks here, and nothing
// that talks to the server or schedules work does: those stay on the real clock.
let demoOffsetMs = 0
let datedDemo = false

/** Set from GET /config's `demoOffsetDays` when it loads; undefined (an instance with no demo date) clears it. */
export function setDemoOffsetDays(days: number | undefined): void {
  datedDemo = Number.isFinite(days)
  demoOffsetMs = datedDemo ? (days as number) * 86400_000 : 0
}

/** True on a dated demo (config carried `demoOffsetDays`, which is present even when it is 0). */
export function isDatedDemo(): boolean {
  return datedDemo
}

export function displayNow(): number {
  return Date.now() - demoOffsetMs
}

/** `displayNow` as an ISO instant, for a write the page shows before the server answers (it carries the demo's now, like the stored one). */
export function displayNowIso(): string {
  return new Date(displayNow()).toISOString()
}

export function relativeTime(iso: string): string {
  const epoch = dbTsToEpoch(iso)
  const now = displayNow()
  const minutes = Math.floor((now - epoch) / 60000)
  // A row stamped later than now (a dated demo's seeded morning row seen early in the day, or a
  // little clock skew) is "Just now", never a negative count.
  if (minutes < 60) return minutes <= 1 ? 'Just now' : `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'Yesterday'
  if (days < PLAIN_DATE_FROM_DAYS) return `${days}d ago`
  return plainDate(iso)
}

/** relativeTime's date form: "Oct 14", with the year when it is not the current one. A reply quote's "said on" (#1345) uses it. */
export function plainDate(iso: string): string {
  const sameYear = new Date(dbTsToEpoch(iso)).getFullYear() === new Date(displayNow()).getFullYear()
  return sameYear ? formatShortMonthDay(iso) : formatShortMonthDayYear(iso)
}

// Whole local calendar days from `epoch` to `now`.
function localDaysAgo(epoch: number, now: number): number {
  const asUtcDay = (ms: number) => Date.parse(`${epochToLocalDay(ms)}T00:00:00Z`)
  return Math.round((asUtcDay(now) - asUtcDay(epoch)) / 86400_000)
}

// The calendar day of an instant, as "Today", "Yesterday", then relativeTime's day-count and
// plain-date forms, by local calendar days against displayNow (not by 24-hour spans).
export function relativeDay(iso: string): string {
  const epoch = dbTsToEpoch(iso)
  const now = displayNow()
  const days = localDaysAgo(epoch, now)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < PLAIN_DATE_FROM_DAYS) return `${days}d ago`
  const sameYear = new Date(epoch).getFullYear() === new Date(now).getFullYear()
  return sameYear ? formatShortMonthDay(iso) : formatShortMonthDayYear(iso)
}

// A Feed row's age past a week, in coarser units so it never runs to three digits and never
// repeats its day header: weeks through 27 days, then whole calendar months (at least one), then
// years from the same day a year on. `days` is whole local calendar days, 7 or more.
function coarseAge(epoch: number, now: number, days: number): string {
  if (days < 28) return `${Math.floor(days / 7)}w ago`
  const from = new Date(epoch)
  const to = new Date(now)
  const months = (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth())
    - (to.getDate() < from.getDate() ? 1 : 0)
  if (months >= 12) return `${Math.floor(months / 12)}y ago`
  return `${Math.max(1, months)}mo ago`
}

/**
 * A feed row's time label (#1187). Every row has one. Under 24 hours it reads as relativeTime
 * does ("Just now", "5m ago", "3h ago"). From there it counts the viewer's local calendar days,
 * as the day header above it does, so the two agree: "Yesterday", "2d ago" to "6d ago", then
 * weeks, months and years (coarseAge). A change from the legislature is known only by its
 * calendar day, and a frozen dated demo receives no new ones, so on a dated demo every such row
 * is day-precision: it reads "Today" rather than an hour count, then the same table.
 */
export function feedRowTime(iso: string, legislative: boolean | undefined): { text: string; title: string } {
  const epoch = dbTsToEpoch(iso)
  const now = displayNow()
  const days = localDaysAgo(epoch, now)
  if (legislative && isDatedDemo()) {
    return { text: days >= PLAIN_DATE_FROM_DAYS ? coarseAge(epoch, now, days) : relativeDay(iso), title: formatLongDayOfTimestamp(iso) }
  }
  // A row stamped later than now, or under 24 hours old, stays in minutes and hours.
  if (now - epoch < 86400_000) return { text: relativeTime(iso), title: absoluteTime(iso) }
  // At least a day: a 25-hour daylight-saving day can hold 24 hours within one calendar day.
  const calendarDays = Math.max(1, days)
  const text = calendarDays === 1 ? 'Yesterday'
    : calendarDays < PLAIN_DATE_FROM_DAYS ? `${calendarDays}d ago`
      : coarseAge(epoch, now, calendarDays)
  return { text, title: absoluteTime(iso) }
}

// A feed item (row) is "unread" — and gets a blue dot — when it happened after
// the user's last Feed visit AND wasn't done by the user themselves. Your own
// actions never dot. `seenAt` null (never visited) shows no dots.
export function isUnreadItem(
  itemCreatedAt: string,
  itemUserId: string | null,
  seenAt: string | null,
  currentUserId: string | null,
): boolean {
  if (seenAt === null) return false
  if (currentUserId !== null && itemUserId === currentUserId) return false
  return feedTsToEpoch(itemCreatedAt) > feedTsToEpoch(seenAt)
}

export function absoluteTime(iso: string): string {
  // On a dated demo a time still ahead of the demo's now shows its day only, as a legislature's
  // row does: a seeded 9:20 comment must not show a clock time the visitor's own clock has not reached.
  if (isDatedDemo() && dbTsToEpoch(iso) > displayNow()) return formatLongDayOfTimestamp(iso)
  return new Date(dbTsToEpoch(iso)).toLocaleString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  })
}
