import { describe, it, expect } from 'vitest'
import { demoDateOf, demoOrgName } from './demoDate'
import { formatLongDate, formatShortDate } from './calendarDate'

describe('demoDateOf', () => {
  it('reads the demo date from config', () => {
    expect(demoDateOf({ demoDate: '2026-03-06' })).toBe('2026-03-06')
  })

  it('is null when config has not loaded, has no demo date, or carries something that is not a calendar day', () => {
    expect(demoDateOf(null)).toBeNull()
    expect(demoDateOf({})).toBeNull()
    expect(demoDateOf({ demoDate: '' })).toBeNull()
    expect(demoDateOf({ demoDate: '2026-03-06T00:00:00Z' })).toBeNull()
    expect(demoDateOf({ demoDate: 20260306 } as unknown as { demoDate?: string })).toBeNull()
  })
})

describe('demoDateOf with an impossible day', () => {
  it('is null for a well-shaped date that is not on the calendar', () => {
    expect(demoDateOf({ demoDate: '2026-13-45' })).toBeNull()
    expect(demoDateOf({ demoDate: '2026-02-30' })).toBeNull()
    expect(demoDateOf({ demoDate: '2026-00-10' })).toBeNull()
  })

  it('keeps a leap day', () => {
    expect(demoDateOf({ demoDate: '2028-02-29' })).toBe('2028-02-29')
  })

  it('rejects February 29 in a year that is not a leap year', () => {
    expect(demoDateOf({ demoDate: '2026-02-29' })).toBeNull()
  })
})

describe('demoOrgName', () => {
  it('drops the "Demo — " prefix the reset puts on the organization name', () => {
    expect(demoOrgName('Demo — Lake Michigan Alliance')).toBe('Lake Michigan Alliance')
  })

  it('leaves a name without the prefix alone', () => {
    expect(demoOrgName('Lake Michigan Alliance')).toBe('Lake Michigan Alliance')
    expect(demoOrgName('Demotic Studies Group')).toBe('Demotic Studies Group')
  })
})

describe('formatLongDate', () => {
  it('writes a calendar day as full month, day, and year', () => {
    expect(formatLongDate('2026-03-06')).toBe('March 6, 2026')
    expect(formatLongDate('2025-11-20')).toBe('November 20, 2025')
  })

  it('is empty for anything that is not a calendar day', () => {
    expect(formatLongDate('not a date')).toBe('')
  })
})

describe('formatShortDate', () => {
  it('writes a calendar day as short month, day, and year', () => {
    expect(formatShortDate('2026-03-06')).toBe('Mar 6, 2026')
  })

  it('is empty for anything that is not a calendar day', () => {
    expect(formatShortDate('2026-03-06 10:00:00')).toBe('')
  })
})
