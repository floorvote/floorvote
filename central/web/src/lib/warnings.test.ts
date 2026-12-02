import { describe, it, expect } from 'vitest'
import { warningSentences, type Warning } from './warnings'

const w = (over: Partial<Warning>): Warning => ({ kind: 'k', sentence: 's', link: '/x', ...over })

describe('warningSentences', () => {
  it('returns the sentence of a warning that names the tenant', () => {
    expect(warningSentences([w({ sentence: 'one', tenantId: 'a' })], 'a')).toEqual(['one'])
  })

  it("returns the tenant's own sentence, not the combined one, from a multi-tenant warning", () => {
    const warning = w({ sentence: 'combined: A (1), B (2)', tenants: [{ tenantId: 'a', sentence: 'own a' }, { tenantId: 'b', sentence: 'own b' }] })
    expect(warningSentences([warning], 'b')).toEqual(['own b'])
    expect(warningSentences([warning], 'a')).toEqual(['own a'])
  })

  it('leaves out warnings for other tenants and warnings that name no tenant', () => {
    const list = [w({ sentence: 'other', tenantId: 'b' }), w({ sentence: 'list', tenants: [{ tenantId: 'b', sentence: 'own b' }] }), w({ sentence: 'state' })]
    expect(warningSentences(list, 'a')).toEqual([])
  })

  it('keeps every matching sentence, in order', () => {
    const list = [w({ sentence: 'first', tenantId: 'a' }), w({ sentence: 'combined', tenants: [{ tenantId: 'a', sentence: 'second' }] })]
    expect(warningSentences(list, 'a')).toEqual(['first', 'second'])
  })
})
