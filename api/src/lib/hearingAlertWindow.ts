import { tzidForState } from '../../../shared/stateTimezones'

// The short-notice window of hearing alerts (#1074), as pure functions of the
// time a hearing was recorded, its date and time, and its state.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/

/** A hearing's time as 'HH:MM:SS', or null when it has none (null, all zero, or unreadable): a date-only hearing. */
export function hearingClock(time: string | null): string | null {
  const m = time?.match(TIME_RE)
  if (!m) return null
  const [h, mi, s = '0'] = m.slice(1)
  if (Number(h) === 0 && Number(mi) === 0 && Number(s) === 0) return null
  return `${h.padStart(2, '0')}:${mi.padStart(2, '0')}:${s.padStart(2, '0')}`
}

/** The capitol zone of a state, else the fallback. */
export function zoneFor(state: string | null, fallbackZone = 'America/New_York'): string {
  return tzidForState(state) ?? fallbackZone
}

/** An instant's wall-clock date ('YYYY-MM-DD') and time ('HH:MM:SS') in a zone. */
export function localParts(instant: Date, zone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant)
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '00'
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}:${get('second')}` }
}

/** A calendar date `days` after another. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10) // ts-write-ok: date arithmetic, never stored
}

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()

/** The second business day (Monday to Friday) after a date. Holidays are ignored. */
export function secondBusinessDayAfter(date: string): string {
  let d = date
  for (let counted = 0; counted < 2;) {
    d = addDays(d, 1)
    const w = weekday(d)
    if (w !== 0 && w !== 6) counted++
  }
  return d
}

export type AlertWindowInput = { recordedAt: Date; date: string | null; time: string | null; state: string | null }

/**
 * Whether a hearing recorded at `recordedAt` is short notice: it starts before
 * the end of the second business day after the day it was recorded, both read in
 * the state's capitol zone, and hadn't started when it was recorded. A hearing
 * with a date and no time counts from the start of its date, and isn't over
 * until its date is, so one later the same day still counts.
 */
export function inAlertWindow(input: AlertWindowInput, fallbackZone?: string): boolean {
  const { date } = input
  if (!date || !DATE_RE.test(date)) return false
  const recorded = localParts(input.recordedAt, zoneFor(input.state, fallbackZone))
  if (!hasNotStarted(date, hearingClock(input.time), recorded)) return false
  return date <= secondBusinessDayAfter(recorded.date)
}

/** A hearing hadn't started at a local moment: a later date, or the same date and a time not yet reached (or no time). */
export function hasNotStarted(date: string, clock: string | null, at: { date: string; time: string }): boolean {
  if (date !== at.date) return date > at.date
  return clock === null || clock >= at.time
}
