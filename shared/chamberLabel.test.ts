import { describe, it, expect } from 'vitest'
import { chamberLabel } from './chamberLabel'

describe('chamberLabel', () => {
  it('maps S to Senate', () => expect(chamberLabel('S')).toBe('Senate'))
  it('maps upper to Senate', () => expect(chamberLabel('upper')).toBe('Senate'))
  it('maps H to House', () => expect(chamberLabel('H')).toBe('House'))
  it('maps lower to House', () => expect(chamberLabel('lower')).toBe('House'))
  it('maps A to Assembly', () => expect(chamberLabel('A')).toBe('Assembly'))
  it('maps C to Council', () => expect(chamberLabel('C')).toBe('Council'))
  it('maps J to Joint', () => expect(chamberLabel('J')).toBe('Joint'))
  it('returns empty string for undefined', () => expect(chamberLabel(undefined)).toBe(''))
  it('returns value as-is for unknown code', () => expect(chamberLabel('X')).toBe('X'))
})
