import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { feedTsToEpoch, isUnreadItem, relativeTime, relativeDay, isDatedDemo, absoluteTime, displayNow, displayNowIso, setDemoOffsetDays } from './time'

describe('feedTsToEpoch', () => {
  it('parses ISO-8601 (last_seen_feed) as UTC', () => {
    expect(feedTsToEpoch('2026-06-06T14:00:00.000Z')).toBe(Date.UTC(2026, 5, 6, 14, 0, 0))
  })

  it('parses SQLite datetime("now") space format as UTC', () => {
    // feed_events.created_at has no T and no Z but is UTC
    expect(feedTsToEpoch('2026-06-06 14:00:00')).toBe(Date.UTC(2026, 5, 6, 14, 0, 0))
  })

  it('compares a same-day event against last-seen correctly (the dot bug)', () => {
    // Event 1h after last visit, same calendar day. Naive string compare fails here
    // because " " (0x20) < "T" (0x54); epoch comparison must say event is newer.
    const event = '2026-06-06 14:00:00' // space format from DB
    const lastSeen = '2026-06-06T13:00:00.000Z' // ISO format
    expect(feedTsToEpoch(event) > feedTsToEpoch(lastSeen)).toBe(true)
  })

  it('treats an event before last-seen on the same day as not newer', () => {
    const event = '2026-06-06 12:00:00'
    const lastSeen = '2026-06-06T13:00:00.000Z'
    expect(feedTsToEpoch(event) > feedTsToEpoch(lastSeen)).toBe(false)
  })

  it('still detects cross-day activity', () => {
    const event = '2026-06-07 09:00:00'
    const lastSeen = '2026-06-06T16:00:00.000Z'
    expect(feedTsToEpoch(event) > feedTsToEpoch(lastSeen)).toBe(true)
  })
})

describe('isUnreadItem', () => {
  const seen = '2026-06-06T13:00:00.000Z'
  const me = 'user-me'

  it('returns false when last-seen is null (first visit shows no dots)', () => {
    expect(isUnreadItem('2026-06-07 09:00:00', 'user-other', null, me)).toBe(false)
  })

  it('marks another user\'s newer item as unread', () => {
    expect(isUnreadItem('2026-06-06 14:00:00', 'user-other', seen, me)).toBe(true)
  })

  it('marks a system item (cron/hearing) as unread', () => {
    expect(isUnreadItem('2026-06-06 14:00:00', 'system', seen, me)).toBe(true)
  })

  it('never marks the current user\'s own action as unread, even if newer', () => {
    expect(isUnreadItem('2026-06-08 09:00:00', me, seen, me)).toBe(false)
  })

  it('returns false for an item older than last-seen', () => {
    expect(isUnreadItem('2026-06-06 12:00:00', 'user-other', seen, me)).toBe(false)
  })

  it('handles a null currentUserId (logged-out edge) without excluding anything', () => {
    expect(isUnreadItem('2026-06-06 14:00:00', 'user-other', seen, null)).toBe(true)
  })
})

describe('relativeTime / absoluteTime mixed-format invariance', () => {
  it('relativeTime gives the same label for space-format and ISO of one instant', () => {
    const space = '2026-06-06 14:00:00'
    const iso = '2026-06-06T14:00:00.000Z'
    expect(relativeTime(space)).toBe(relativeTime(iso))
  })

  it('absoluteTime gives the same rendering for space-format and ISO of one instant', () => {
    const space = '2026-06-06 14:00:00'
    const iso = '2026-06-06T14:00:00.000Z'
    expect(absoluteTime(space)).toBe(absoluteTime(iso))
  })
})

describe('relativeTime: plain dates from seven days on', () => {
  const NOW = new Date(2026, 2, 6, 12, 0, 0) // local noon, March 6, 2026
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
  const MIN = 60_000
  const HOUR = 60 * MIN
  const DAY = 24 * HOUR

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
  afterEach(() => vi.useRealTimers())

  it('keeps the existing outputs under a week', () => {
    expect(relativeTime(ago(MIN / 2))).toBe('Just now')
    expect(relativeTime(ago(12 * MIN))).toBe('12m ago')
    expect(relativeTime(ago(5 * HOUR))).toBe('5h ago')
    expect(relativeTime(ago(DAY))).toBe('Yesterday')
    expect(relativeTime(ago(3 * DAY))).toBe('3d ago')
  })

  it('still says "6d ago" at six days', () => {
    expect(relativeTime(ago(6 * DAY))).toBe('6d ago')
  })

  it('shows a short date with no year at seven days in the current year', () => {
    expect(relativeTime(ago(7 * DAY))).toBe('Feb 27')
    expect(relativeTime(ago(30 * DAY))).toBe('Feb 4')
  })

  it('shows the year for an earlier year', () => {
    expect(relativeTime(new Date(2025, 9, 14, 12).toISOString())).toBe('Oct 14, 2025')
  })

  it("reads the date in the viewer's local time zone", () => {
    expect(relativeTime(new Date(2026, 0, 5, 23, 30).toISOString())).toBe('Jan 5')
  })
})

// The Demo date (#1132): on a demo whose seed declares one, config carries a whole-day offset and
// a relative time is measured from the real clock minus it. With none, from the real clock.
describe('relativeTime: a demo date', () => {
  const REAL = new Date(2026, 11, 3, 12, 0, 0) // local noon, December 3, 2026
  const OFFSET = 272 // December 3 back to March 6
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString()

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(REAL) })
  afterEach(() => { vi.useRealTimers(); setDemoOffsetDays(undefined) })

  it('reads a comment seeded two days before the demo date as "2d ago"', () => {
    setDemoOffsetDays(OFFSET)
    expect(relativeTime(at(2026, 2, 4))).toBe('2d ago')
  })

  it('reads a time at the demo date as "Just now" and one an hour before as "1h ago"', () => {
    setDemoOffsetDays(OFFSET)
    expect(relativeTime(at(2026, 2, 6, 12))).toBe('Just now')
    expect(relativeTime(at(2026, 2, 6, 11))).toBe('1h ago')
  })

  it('shows a plain date from seven days before the demo date, with the year only when it is not the demo year', () => {
    setDemoOffsetDays(OFFSET)
    expect(relativeTime(at(2026, 1, 27))).toBe('Feb 27')
    expect(relativeTime(at(2025, 9, 14))).toBe('Oct 14, 2025')
  })

  it('judges the year against the demo date, not the real one', () => {
    vi.setSystemTime(new Date(2027, 0, 10, 12)) // the real year is already 2027
    setDemoOffsetDays(310)
    expect(relativeTime(at(2026, 1, 27))).toBe('Feb 27')
  })

  it('measures from the real clock when there is no demo date', () => {
    setDemoOffsetDays(undefined)
    expect(relativeTime(at(2026, 2, 4))).toBe('Mar 4')
    expect(relativeTime(at(2026, 11, 1))).toBe('2d ago')
  })

  it('goes back to the real clock when the offset is cleared', () => {
    setDemoOffsetDays(OFFSET)
    setDemoOffsetDays(undefined)
    expect(displayNow()).toBe(REAL.getTime())
  })

  it('is the one place that answers what now is for display', () => {
    expect(displayNow()).toBe(REAL.getTime())
    setDemoOffsetDays(OFFSET)
    expect(new Date(displayNow()).getFullYear()).toBe(2026)
    expect(new Date(displayNow()).getMonth()).toBe(2)
    expect(new Date(displayNow()).getDate()).toBe(6)
  })

  it('ignores an offset that is not a number rather than turning every time into NaN', () => {
    setDemoOffsetDays('272' as unknown as number)
    expect(Number.isNaN(displayNow())).toBe(false)
    setDemoOffsetDays(NaN)
    expect(displayNow()).toBe(REAL.getTime())
    expect(relativeTime(at(2026, 11, 1))).toBe('2d ago')
  })

  it('stamps a write the page shows before the server answers with the same now', () => {
    setDemoOffsetDays(OFFSET)
    expect(displayNowIso()).toBe(new Date(2026, 2, 6, 12).toISOString())
    expect(relativeTime(displayNowIso())).toBe('Just now')
    setDemoOffsetDays(undefined)
    expect(displayNowIso()).toBe(REAL.toISOString())
  })
})

describe('relativeDay: a dated demo', () => {
  const REAL = new Date(2026, 11, 3, 12, 0, 0)
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString()
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(REAL) })
  afterEach(() => { vi.useRealTimers(); setDemoOffsetDays(undefined) })

  it('counts local calendar days from the demo date', () => {
    setDemoOffsetDays(272)
    expect(relativeDay(at(2026, 2, 6, 0))).toBe('Today')
    expect(relativeDay(at(2026, 2, 5, 23))).toBe('Yesterday')
    expect(relativeDay(at(2026, 2, 3))).toBe('3d ago')
    expect(relativeDay(at(2026, 1, 27))).toBe('Feb 27')
    expect(relativeDay(at(2025, 9, 14))).toBe('Oct 14, 2025')
  })

  it('knows a dated demo from none, including one at offset zero', () => {
    expect(isDatedDemo()).toBe(false)
    setDemoOffsetDays(0)
    expect(isDatedDemo()).toBe(true)
    setDemoOffsetDays(undefined)
    expect(isDatedDemo()).toBe(false)
  })
})
