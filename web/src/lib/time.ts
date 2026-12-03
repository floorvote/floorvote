import { dbTsToEpoch } from '../../../shared/time'
import { formatShortMonthDay, formatShortMonthDayYear } from './calendarDate'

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

/** Set from GET /config's `demoOffsetDays` when it loads; undefined (an instance with no demo date) clears it. */
export function setDemoOffsetDays(days: number | undefined): void {
  demoOffsetMs = Number.isFinite(days) ? (days as number) * 86400_000 : 0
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
  if (minutes < 60) return minutes <= 1 ? 'Just now' : `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'Yesterday'
  if (days < PLAIN_DATE_FROM_DAYS) return `${days}d ago`
  const sameYear = new Date(epoch).getFullYear() === new Date(now).getFullYear()
  return sameYear ? formatShortMonthDay(iso) : formatShortMonthDayYear(iso)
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
  return new Date(dbTsToEpoch(iso)).toLocaleString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  })
}
