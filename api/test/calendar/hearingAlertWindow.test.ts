import { describe, it, expect } from 'vitest'
import { inAlertWindow } from '../../src/lib/hearingAlerts'

// The short-notice window (#1074): a hearing qualifies when it starts before the
// end of the second business day after the instance recorded it. Business days
// are Monday to Friday in the state's capitol time zone, holidays ignored, and a
// hearing with a date and no time counts from the start of its date.
//
// December 2026: Tuesday the 1st, Friday the 4th, Monday the 7th.
// DC is Eastern (UTC-5 in winter, UTC-4 in summer); HI is UTC-10 all year.

type Row = { name: string; recordedAt: string; date: string | null; time: string | null; state: string | null; expected: boolean }

const rows: Row[] = [
  // Weekdays
  { name: 'Tuesday afternoon for Wednesday morning', recordedAt: '2026-12-01T20:00:00Z', date: '2026-12-02', time: '10:00:00', state: 'DC', expected: true },
  { name: 'Tuesday afternoon for Thursday (the second business day)', recordedAt: '2026-12-01T20:00:00Z', date: '2026-12-03', time: '16:30:00', state: 'DC', expected: true },
  { name: 'Tuesday afternoon for Friday', recordedAt: '2026-12-01T20:00:00Z', date: '2026-12-04', time: '09:00:00', state: 'DC', expected: false },
  { name: 'Wednesday for Friday', recordedAt: '2026-12-02T20:00:00Z', date: '2026-12-04', time: '09:00:00', state: 'DC', expected: true },
  { name: 'Monday for Wednesday', recordedAt: '2026-12-07T15:00:00Z', date: '2026-12-09', time: '09:00:00', state: 'DC', expected: true },
  { name: 'Monday for Thursday', recordedAt: '2026-12-07T15:00:00Z', date: '2026-12-10', time: '09:00:00', state: 'DC', expected: false },
  // Weekends
  { name: 'Friday afternoon for Monday', recordedAt: '2026-12-04T20:00:00Z', date: '2026-12-07', time: '09:00:00', state: 'DC', expected: true },
  { name: 'Friday afternoon for Tuesday', recordedAt: '2026-12-04T20:00:00Z', date: '2026-12-08', time: '16:00:00', state: 'DC', expected: true },
  { name: 'Friday afternoon for Wednesday', recordedAt: '2026-12-04T20:00:00Z', date: '2026-12-09', time: '09:00:00', state: 'DC', expected: false },
  { name: 'Saturday for Tuesday', recordedAt: '2026-12-05T16:00:00Z', date: '2026-12-08', time: '09:00:00', state: 'DC', expected: true },
  { name: 'Saturday for Wednesday', recordedAt: '2026-12-05T16:00:00Z', date: '2026-12-09', time: '09:00:00', state: 'DC', expected: false },
  { name: 'Sunday for Tuesday', recordedAt: '2026-12-06T16:00:00Z', date: '2026-12-08', time: '09:00:00', state: 'DC', expected: true },
  { name: 'Friday for a Saturday session', recordedAt: '2026-12-04T15:00:00Z', date: '2026-12-05', time: '10:00:00', state: 'DC', expected: true },
  // A date and no time counts from the start of its date
  { name: 'date-only hearing on the second business day', recordedAt: '2026-12-01T20:00:00Z', date: '2026-12-03', time: null, state: 'DC', expected: true },
  { name: 'date-only hearing with an all-zero time on the second business day', recordedAt: '2026-12-01T20:00:00Z', date: '2026-12-03', time: '00:00:00', state: 'DC', expected: true },
  { name: 'date-only hearing the day after the window', recordedAt: '2026-12-01T20:00:00Z', date: '2026-12-04', time: null, state: 'DC', expected: false },
  { name: 'date-only hearing later the same day', recordedAt: '2026-12-01T20:00:00Z', date: '2026-12-01', time: null, state: 'DC', expected: true },
  // Already started, or past
  { name: 'a hearing that started before it was recorded', recordedAt: '2026-12-01T20:00:00Z', date: '2026-12-01', time: '09:00:00', state: 'DC', expected: false },
  { name: 'a hearing later the same afternoon', recordedAt: '2026-12-01T20:00:00Z', date: '2026-12-01', time: '16:00:00', state: 'DC', expected: true },
  { name: 'a past date (a backfill)', recordedAt: '2026-12-01T20:00:00Z', date: '2026-11-20', time: '10:00:00', state: 'DC', expected: false },
  // The state's zone decides the day
  { name: 'early Friday UTC is Friday in DC, so Tuesday is in', recordedAt: '2026-12-04T07:30:00Z', date: '2026-12-08', time: '09:00:00', state: 'DC', expected: true },
  { name: 'early Friday UTC is still Thursday in HI, so Tuesday is out', recordedAt: '2026-12-04T07:30:00Z', date: '2026-12-08', time: '09:00:00', state: 'HI', expected: false },
  { name: 'early Friday UTC is still Thursday in HI, so Monday is in', recordedAt: '2026-12-04T07:30:00Z', date: '2026-12-07', time: '09:00:00', state: 'HI', expected: true },
  { name: 'a state code in lower case', recordedAt: '2026-12-04T07:30:00Z', date: '2026-12-08', time: '09:00:00', state: 'hi', expected: false },
  // Across a DST change (DC springs forward March 8, 2026, and falls back November 1)
  { name: 'after spring forward, 04:30 UTC is already Friday in DC', recordedAt: '2026-03-13T04:30:00Z', date: '2026-03-17', time: '09:00:00', state: 'DC', expected: true },
  { name: 'after fall back, 04:30 UTC is still Thursday in DC', recordedAt: '2026-11-06T04:30:00Z', date: '2026-11-10', time: '09:00:00', state: 'DC', expected: false },
  { name: 'after fall back, Thursday night in DC still reaches Monday', recordedAt: '2026-11-06T04:30:00Z', date: '2026-11-09', time: '09:00:00', state: 'DC', expected: true },
  // Nothing to place
  { name: 'no date', recordedAt: '2026-12-01T20:00:00Z', date: null, time: '10:00:00', state: 'DC', expected: false },
  { name: 'a malformed date', recordedAt: '2026-12-01T20:00:00Z', date: 'Dec 2', time: '10:00:00', state: 'DC', expected: false },
]

describe('the short-notice window', () => {
  it.each(rows)('$name: $expected', ({ recordedAt, date, time, state, expected }) => {
    expect(inAlertWindow({ recordedAt: new Date(recordedAt), date, time, state })).toBe(expected)
  })

  it('places a hearing with no known state in the fallback zone', () => {
    // 07:30 UTC Friday is Thursday night in Honolulu, so the window ends Monday.
    const input = { recordedAt: new Date('2026-12-04T07:30:00Z'), date: '2026-12-08', time: '09:00:00', state: null }
    expect(inAlertWindow(input, 'Pacific/Honolulu')).toBe(false)
    expect(inAlertWindow(input, 'America/New_York')).toBe(true)
  })

  it('reads a malformed time as no time', () => {
    expect(inAlertWindow({ recordedAt: new Date('2026-12-01T20:00:00Z'), date: '2026-12-01', time: 'TBA', state: 'DC' })).toBe(true)
  })
})
