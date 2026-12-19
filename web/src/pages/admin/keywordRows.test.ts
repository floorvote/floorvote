import { describe, it, expect } from 'vitest'
import { keywordProblems, parseKeywordPaste, rowsFromKeywords, rowsToKeywords } from './keywordRows'

describe('keyword rows', () => {
  it('round-trips a list, dropping blank rows and trimming', () => {
    expect(rowsToKeywords(rowsFromKeywords(['zoning', ' housing ']))).toEqual(['zoning', 'housing'])
    expect(rowsToKeywords([{ keyword: '  ' }, { keyword: 'a' }, { keyword: '' }])).toEqual(['a'])
  })

  it('splits a pasted list into one row per non-empty line', () => {
    expect(parseKeywordPaste('election\r\n\n health care \n')).toEqual([{ keyword: 'election' }, { keyword: 'health care' }])
  })

  it('flags a duplicate ignoring case, on every copy', () => {
    const rows = rowsFromKeywords(['Election', 'zoning', 'election'])
    expect(keywordProblems([])(rows)).toEqual({ 0: 'Duplicate', 2: 'Duplicate' })
  })

  it('flags duplicates that differ only in surrounding whitespace', () => {
    expect(keywordProblems([])(rowsFromKeywords(['zoning', '  zoning '])))
      .toEqual({ 0: 'Duplicate', 1: 'Duplicate' })
  })

  it('flags a new keyword over the wildcard or length rules, but not one already saved', () => {
    const tooMany = 'a*b*c*d*e'
    const tooLong = 'x'.repeat(61)
    const rows = rowsFromKeywords([tooMany, tooLong, 'ok*'])
    expect(keywordProblems([])(rows)).toEqual({ 0: 'Too long or too many wildcards', 1: 'Too long or too many wildcards' })
    expect(keywordProblems([tooMany])(rows)).toEqual({ 1: 'Too long or too many wildcards' })
  })

  it('does not flag a blank row or a match-all keyword', () => {
    expect(keywordProblems([])([{ keyword: '' }, { keyword: '****' }])).toEqual({})
  })
})
