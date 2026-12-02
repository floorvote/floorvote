import { describe, it, expect } from 'vitest'
import { warningSentences, type Warning } from './warnings'

const w = (over: Partial<Warning>): Warning => ({ kind: 'k', sentence: 's', link: '/x', ...over })

describe('warningSentences', () => {
  it('returns the sentence of a warning that names the tenant', () => {
    expect(warningSentences([w({ sentence: 'one', tenantId: 'a' })], 'a')).toEqual(['one'])
  })

  it('returns the sentence of a warning that lists the tenant among several', () => {
    expect(warningSentences([w({ sentence: 'many', tenantIds: ['a', 'b'] })], 'b')).toEqual(['many'])
  })

  it('leaves out warnings for other tenants and warnings that name no tenant', () => {
    const list = [w({ sentence: 'other', tenantId: 'b' }), w({ sentence: 'list', tenantIds: ['b'] }), w({ sentence: 'state' })]
    expect(warningSentences(list, 'a')).toEqual([])
  })

  it('keeps every matching sentence, in order', () => {
    const list = [w({ sentence: 'first', tenantId: 'a' }), w({ sentence: 'second', tenantIds: ['a'] })]
    expect(warningSentences(list, 'a')).toEqual(['first', 'second'])
  })
})
