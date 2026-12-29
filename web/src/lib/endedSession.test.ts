import { describe, it, expect } from 'vitest'
import { endedSessionLabel, endedSessionConfirm, bulkEndedSessionConfirm, isPastBill } from './endedSession'

describe('endedSessionLabel', () => {
  it('is null unless the bill\'s session is known to have ended', () => {
    expect(endedSessionLabel({ sessionCurrent: true, yearStart: 2026, yearEnd: 2026 })).toBeNull()
    expect(endedSessionLabel({ sessionCurrent: null, yearStart: 2026, yearEnd: 2026 })).toBeNull()
    expect(endedSessionLabel({ yearStart: 2026, yearEnd: 2026 })).toBeNull()
  })

  it('names a one-year session by its year and a two-year one by both', () => {
    expect(endedSessionLabel({ sessionCurrent: false, yearStart: 2026, yearEnd: 2026 })).toBe('2026')
    expect(endedSessionLabel({ sessionCurrent: false, yearStart: 2025, yearEnd: 2026 })).toBe('2025–2026')
    expect(endedSessionLabel({ sessionCurrent: false, yearStart: 2025, yearEnd: null })).toBe('2025')
  })

  it('falls back on the session name, without its trailing "session", then on a plain word', () => {
    expect(endedSessionLabel({ sessionCurrent: false, session: '2026 First Special Session' })).toBe('2026 First Special')
    expect(endedSessionLabel({ sessionCurrent: false, session: null, yearStart: null })).toBe('earlier')
  })
})

describe('endedSessionConfirm', () => {
  it('asks the ticket\'s question', () => {
    expect(endedSessionConfirm('2026')).toBe('This bill is from a past session (2026). Set its priority anyway?')
  })
})

describe('bulkEndedSessionConfirm', () => {
  it('names the count of ended-session bills among the selection', () => {
    expect(bulkEndedSessionConfirm(3, 12)).toBe('3 of these 12 bills are from past sessions. Set their priority anyway?')
    expect(bulkEndedSessionConfirm(1, 12)).toBe('1 of these 12 bills is from a past session. Set its priority anyway?')
    expect(bulkEndedSessionConfirm(1, 1)).toBe('This bill is from a past session. Set its priority anyway?')
    expect(bulkEndedSessionConfirm(1200, 1500)).toBe('1,200 of these 1,500 bills are from past sessions. Set their priority anyway?')
  })
})

describe('isPastBill', () => {
  it('is true only for a non-draft bill whose session is known not to be current', () => {
    expect(isPastBill({ sessionCurrent: false })).toBe(true)
    expect(isPastBill({ sessionCurrent: false, isDraft: false })).toBe(true)
  })

  it('is false for a current bill, a draft, and a bill whose currentness is unknown', () => {
    expect(isPastBill({ sessionCurrent: true })).toBe(false)
    expect(isPastBill({ sessionCurrent: false, isDraft: true })).toBe(false)
    expect(isPastBill({ sessionCurrent: null })).toBe(false)
    expect(isPastBill({})).toBe(false)
  })
})

describe('the warning when the bill gives no years or name', () => {
  it('leaves out the parenthetical rather than naming "earlier"', () => {
    expect(endedSessionConfirm('earlier')).toBe('This bill is from a past session. Set its priority anyway?')
  })
})
