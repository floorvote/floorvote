// A Feed row sits under its day's header, so a row old enough to read as a plain date would
// repeat the header. It shows its time of day instead, or nothing when only the day is known.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { feedRowTime, setDemoOffsetDays } from './time'

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 3, 12, 0, 0)) })
afterEach(() => { vi.useRealTimers(); setDemoOffsetDays(undefined) })

const at = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m, d, h, min).toISOString()

describe('feedRowTime on a row old enough for a plain date', () => {
  it('shows the time of day, not the date its day header already gives', () => {
    const t = feedRowTime(at(2026, 4, 21, 14, 15), true)
    expect(t.text).toBe('2:15 PM')
    expect(t.title).toMatch(/May 21, 2026 at 2:15/)
  })

  it('does the same for a row from an earlier year', () => {
    expect(feedRowTime(at(2025, 9, 14, 9, 5), false).text).toBe('9:05 AM')
  })

  it('still counts days through six', () => {
    expect(feedRowTime(at(2026, 10, 27, 12, 0), false).text).toBe('6d ago')
  })

  it('switches at exactly seven days, where relativeTime turns to a plain date', () => {
    const now = Date.now()
    expect(feedRowTime(new Date(now - 7 * 86400_000 + 1).toISOString(), false).text).toBe('6d ago')
    expect(feedRowTime(new Date(now - 7 * 86400_000).toISOString(), false).text).toBe('12:00 PM')
  })

  it('shows nothing on a dated demo\'s legislative row, which is known only by its day', () => {
    setDemoOffsetDays(272) // March 6, 2026
    const t = feedRowTime(at(2026, 1, 10, 0, 0), true)
    expect(t.text).toBe('')
    expect(t.title).toBe('February 10, 2026')
  })

  it('shows the time of day on a dated demo\'s member row', () => {
    setDemoOffsetDays(272)
    expect(feedRowTime(at(2026, 1, 10, 9, 20), false).text).toBe('9:20 AM')
  })
})
