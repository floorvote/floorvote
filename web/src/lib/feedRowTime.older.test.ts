// A Feed row sits under its day's header, so a row old enough to read as a plain date would
// only repeat the header. It carries no time label.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { feedRowTime, setDemoOffsetDays } from './time'

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 3, 12, 0, 0)) })
afterEach(() => { vi.useRealTimers(); setDemoOffsetDays(undefined) })

const at = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m, d, h, min).toISOString()

describe('feedRowTime on a row old enough for a plain date', () => {
  it('has no label, where relativeTime would repeat the day header', () => {
    expect(feedRowTime(at(2026, 4, 21, 14, 15), true).text).toBe('')
    expect(feedRowTime(at(2025, 9, 14, 9, 5), false).text).toBe('')
  })

  it('still counts days through six', () => {
    expect(feedRowTime(at(2026, 10, 27, 12, 0), false).text).toBe('6d ago')
  })

  it('switches at exactly seven days, where relativeTime turns to a plain date', () => {
    const now = Date.now()
    expect(feedRowTime(new Date(now - 7 * 86400_000 + 1).toISOString(), false).text).toBe('6d ago')
    expect(feedRowTime(new Date(now - 7 * 86400_000).toISOString(), false).text).toBe('')
  })

  it('has no label on a dated demo either, for a legislative row or a member row', () => {
    setDemoOffsetDays(272) // March 6, 2026
    expect(feedRowTime(at(2026, 1, 10, 0, 0), true).text).toBe('')
    expect(feedRowTime(at(2026, 1, 10, 9, 20), false).text).toBe('')
  })
})
