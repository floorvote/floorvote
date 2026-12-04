import { dbTsToEpoch, epochToLocalDay } from '../../../shared/time'
import { formatClockTime, formatLongDayOfTimestamp, formatShortMonthDay, formatShortMonthDayYear } from './calendarDate'

// Re-export under the historical name so existing importers
// (FeedUnreadContext, time.test.ts) are untouched.
export const feedTsToEpoch = dbTsToEpoch

// Minutes, hours, "Yesterday", and days through six days; from seven days on a
// plain date ("Oct 14", with the year when it is not the current one), in the
// viewer's time zone. Hover text (absoluteTime) keeps the full date and time.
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
  const sameYear = new Date(epoch).getFullYear() === new Date(now).getFullYear()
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

/**
 * A feed row's time label. A change from the legislature is known only by its calendar day, and a
 * frozen dated demo receives no new ones, so on a dated demo every such row is day-precision:
 * it reads as a day, never an hour count. Member rows, and every row on any other instance,
 * read as relativeTime and absoluteTime do, until the label would be a plain date.
 */
export function feedRowTime(iso: string, legislative: boolean | undefined): { text: string; title: string } {
  const epoch = dbTsToEpoch(iso)
  const now = displayNow()
  // A row sits under its day's header, so once the label would be a plain date it would repeat
  // the header: the row shows its time of day instead, or no label when only its day is known.
  if (legislative && isDatedDemo()) {
    return { text: localDaysAgo(epoch, now) >= PLAIN_DATE_FROM_DAYS ? '' : relativeDay(iso), title: formatLongDayOfTimestamp(iso) }
  }
  const old = now - epoch >= PLAIN_DATE_FROM_DAYS * 86400_000
  return { text: old ? formatClockTime(iso) : relativeTime(iso), title: absoluteTime(iso) }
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
