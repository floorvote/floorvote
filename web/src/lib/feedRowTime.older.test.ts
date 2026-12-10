// Every Feed row carries a relative age (#1187). Past a week it counts weeks, then whole calendar
// months, then years, so it never repeats the day header above it (a plain date would) and never
// runs to three digits. From "Yesterday" up it counts the viewer's local calendar days, as the
// day header does.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { feedRowTime, relativeTime, setDemoOffsetDays } from './time'

const NOW = new Date(2026, 11, 3, 12, 0, 0) // a Thursday, local noon
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers(); setDemoOffsetDays(undefined) })

const at = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m, d, h, min).toISOString()
// A row stamped at local noon `n` calendar days before NOW.
const daysBack = (n: number) => new Date(2026, 11, 3 - n, 12, 0).toISOString()

describe('feedRowTime past a week', () => {
  it('reads a row under 168 hours old but seven calendar days back as "1w ago"', () => {
    // Wednesday 4:10 p.m., viewed the next Wednesday at 1:20 p.m.
    vi.setSystemTime(new Date(2026, 11, 2, 13, 20))
    expect(feedRowTime(at(2026, 10, 25, 16, 10), false).text).toBe('1w ago')
  })

  it('reads a row late in the evening six calendar days back as "6d ago" at any time of day', () => {
    const lateEvening = at(2026, 10, 27, 23, 30)
    for (const hour of [0, 1, 9, 12, 23]) {
      vi.setSystemTime(new Date(2026, 11, 3, hour, 0))
      expect(feedRowTime(lateEvening, false).text).toBe('6d ago')
    }
  })

  it('counts weeks, then months, by calendar days', () => {
    expect(feedRowTime(daysBack(7), false).text).toBe('1w ago')
    expect(feedRowTime(daysBack(13), false).text).toBe('1w ago')
    expect(feedRowTime(daysBack(14), false).text).toBe('2w ago')
    expect(feedRowTime(daysBack(27), false).text).toBe('3w ago')
    expect(feedRowTime(daysBack(28), false).text).toBe('1mo ago')
  })

  it('counts whole calendar months, at least one', () => {
    // Nov 5 is 28 days back but not yet a whole month: still "1mo ago", never "0mo ago".
    expect(feedRowTime(at(2026, 10, 5, 12, 0), false).text).toBe('1mo ago')
    expect(feedRowTime(at(2026, 9, 3, 12, 0), false).text).toBe('2mo ago')
    expect(feedRowTime(at(2026, 9, 4, 12, 0), false).text).toBe('1mo ago')
    expect(feedRowTime(at(2026, 4, 21, 14, 15), false).text).toBe('6mo ago')
  })

  it('turns to years on the same day number a year earlier, never past "11mo ago" before that', () => {
    expect(feedRowTime(at(2025, 11, 4, 12, 0), false).text).toBe('11mo ago')
    expect(feedRowTime(at(2025, 11, 3, 12, 0), false).text).toBe('1y ago')
    expect(feedRowTime(at(2025, 9, 14, 9, 5), false).text).toBe('1y ago')
    expect(feedRowTime(at(2024, 11, 3, 12, 0), false).text).toBe('2y ago')
  })

  it('never leaves a row without a label', () => {
    for (let n = 0; n < 800; n += 1) expect(feedRowTime(daysBack(n), n % 2 === 0).text).not.toBe('')
  })

  it('keeps the hover text as the full date and time', () => {
    expect(feedRowTime(at(2026, 4, 21, 14, 15), false).title).toMatch(/May 21, 2026 at 2:15/)
  })
})

describe('feedRowTime under a week', () => {
  it('stays in minutes and hours under 24 hours, even across midnight', () => {
    expect(feedRowTime(new Date(NOW.getTime() - 30_000).toISOString(), false).text).toBe('Just now')
    expect(feedRowTime(new Date(NOW.getTime() - 5 * 60_000).toISOString(), false).text).toBe('5m ago')
    expect(feedRowTime(at(2026, 11, 2, 13, 0), false).text).toBe('23h ago')
  })

  it('counts calendar days from "Yesterday" to "6d ago"', () => {
    expect(feedRowTime(daysBack(1), false).text).toBe('Yesterday')
    expect(feedRowTime(daysBack(2), false).text).toBe('2d ago')
    expect(feedRowTime(daysBack(6), false).text).toBe('6d ago')
  })
})

describe('feedRowTime on a dated demo', () => {
  it('follows the same table by calendar days, for a legislative row and a member row', () => {
    setDemoOffsetDays(272) // March 6, 2026
    expect(feedRowTime(at(2026, 1, 10, 0, 0), true).text).toBe('3w ago')
    expect(feedRowTime(at(2026, 1, 10, 9, 20), false).text).toBe('3w ago')
    expect(feedRowTime(at(2026, 2, 6, 0, 0), true).text).toBe('Today')
    expect(feedRowTime(at(2025, 11, 1, 0, 0), true).text).toBe('3mo ago')
  })

  it('keeps a legislative row\'s hover text to its day', () => {
    setDemoOffsetDays(272)
    expect(feedRowTime(at(2026, 1, 10, 0, 0), true).title).toBe('February 10, 2026')
  })
})

describe('relativeTime outside the Feed', () => {
  it('still turns to a plain date at seven days', () => {
    expect(relativeTime(at(2026, 4, 21, 14, 15))).toBe('May 21')
  })
})
