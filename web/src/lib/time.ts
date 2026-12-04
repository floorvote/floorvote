import { dbTsToEpoch } from '../../../shared/time'
import { formatShortMonthDay, formatShortMonthDayYear } from './calendarDate'

// Re-export under the historical name so existing importers
// (FeedUnreadContext, time.test.ts) are untouched.
export const feedTsToEpoch = dbTsToEpoch

// Minutes, hours, "Yesterday", and days through six days; from seven days on a
// plain date ("Oct 14", with the year when it is not the current one), in the
// viewer's time zone. Hover text (absoluteTime) keeps the full date and time.
const PLAIN_DATE_FROM_DAYS = 7

export function relativeTime(iso: string): string {
  const epoch = dbTsToEpoch(iso)
  const minutes = Math.floor((Date.now() - epoch) / 60000)
  if (minutes < 60) return minutes <= 1 ? 'Just now' : `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'Yesterday'
  if (days < PLAIN_DATE_FROM_DAYS) return `${days}d ago`
  const sameYear = new Date(epoch).getFullYear() === new Date().getFullYear()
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
