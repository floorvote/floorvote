import { todayIso } from './calendarGrid'
import { dbTsToEpoch } from '../../../shared/time'

// Day-header strings shared by the agenda date dividers and the event popovers,
// rendered through <DateLabel> (uppercased, amber when today).

// "Thu, Jun 11"
export function formatDateHeader(iso: string): string {
  const d = new Date(`${iso}T00:00:00`)
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

// "TODAY, JUN 11"
export function formatTodayHeader(iso: string): string {
  const d = new Date(`${iso}T00:00:00`)
  return `TODAY, ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }).toUpperCase()}`
}

// Label + isToday for an event's date, ready to spread into <DateLabel>.
export function eventDateLabel(iso: string): { label: string; isToday: boolean } {
  const isToday = iso === todayIso()
  return { label: isToday ? formatTodayHeader(iso) : formatDateHeader(iso), isToday }
}

// "Mar 2026" — month + year, for a date-only string such as a referral date.
export function formatMonthYear(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return ''
  const d = new Date(`${iso}T00:00:00`)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
}

// "Jun 9" — month + day, for compact date stamps (e.g. change-history tooltips).
// Accepts a date-only string or a full timestamp.
export function formatMonthDay(iso: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00`) : new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

// "Oct 14" — the short month and day of a database timestamp (either UTC
// shape), in the viewer's time zone. For a comment thread's activity lines.
export function formatShortMonthDay(dbTs: string): string {
  const d = new Date(dbTsToEpoch(dbTs))
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

// "Oct 14, 2025" — the short month, day, and year of a database timestamp
// (either UTC shape), in the viewer's time zone. For a relative time old enough
// to read as a date, when it is not in the current year.
export function formatShortMonthDayYear(dbTs: string): string {
  const d = new Date(dbTsToEpoch(dbTs))
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// "October 11" — the full month and day of a database timestamp (either UTC
// shape), in the viewer's time zone. For prose such as a comment thread's
// grouping line.
export function formatLongMonthDay(dbTs: string): string {
  const d = new Date(dbTsToEpoch(dbTs))
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
}

// "March 6, 2026" — the full month, day, and year of a date-only string, for
// prose such as the dated demo's welcome screen and marker.
export function formatLongDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return ''
  const d = new Date(`${iso}T00:00:00`)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

// "Mar 6, 2026" — the same calendar day where a line is short on room.
export function formatShortDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return ''
  const d = new Date(`${iso}T00:00:00`)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// "March 5, 2026" — the long date of a database timestamp (either UTC shape), in the viewer's
// time zone, with no time of day. For the hover title of a row known only by its day.
export function formatLongDayOfTimestamp(dbTs: string): string {
  const d = new Date(dbTsToEpoch(dbTs))
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

// "2:15 PM" — the time of day of a database timestamp, in the viewer's time zone.
// For a Feed row old enough that its day header already gives the date.
export function formatClockTime(dbTs: string): string {
  const d = new Date(dbTsToEpoch(dbTs))
  if (isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}
