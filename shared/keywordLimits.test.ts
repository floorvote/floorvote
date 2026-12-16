import { describe, it, expect } from 'vitest'
import {
  MAX_KEYWORD_LENGTH,
  MAX_KEYWORD_WILDCARDS,
  MAX_KEYWORDS,
  keywordCountMessage,
  keywordWithinLimits,
  keywordLimitMessage,
  keywordsOverLimit,
  MAX_REGISTERED_KEYWORD_LENGTH,
  compileKeyword,
  matchesKeywords,
} from './keywords'

describe('keyword limits', () => {
  it('caps a keyword at 60 characters and 3 wildcards', () => {
    expect(MAX_KEYWORD_LENGTH).toBe(60)
    expect(MAX_KEYWORD_WILDCARDS).toBe(3)
  })

  it('accepts a keyword at both limits', () => {
    expect(keywordWithinLimits('a'.repeat(60))).toBe(true)
    expect(keywordWithinLimits('*a*a*a*')).toBe(false) // four wildcards
    expect(keywordWithinLimits('*a*a*a')).toBe(true)
  })

  it('refuses a keyword over 60 characters', () => {
    expect(keywordWithinLimits('a'.repeat(61))).toBe(false)
  })

  it('caps a list at 500 keywords', () => {
    expect(MAX_KEYWORDS).toBe(500)
    expect(keywordCountMessage()).toBe('A keyword list can hold at most 500 keywords.')
  })

  it('counts a run of stars as one wildcard, so match-all keywords stay within the cap', () => {
    expect(keywordWithinLimits('****')).toBe(true)
    expect(keywordWithinLimits('a*****b')).toBe(true)
    expect(keywordWithinLimits('a*b*c*d*e')).toBe(false)
  })

  it('counts every digit token', () => {
    expect(keywordWithinLimits('5.##*')).toBe(true)
    expect(keywordWithinLimits('5.###*')).toBe(false)
  })

  it('refuses a non-string', () => {
    expect(keywordWithinLimits(42 as unknown as string)).toBe(false)
  })

  it('names both limits and every offending keyword in its message', () => {
    expect(keywordLimitMessage(['a*b*c*d*e', 'x'.repeat(61)])).toBe(
      `Each new keyword can be at most 60 characters with at most 3 wildcards (* or #): "a*b*c*d*e", "${'x'.repeat(61)}".`,
    )
  })

  it('checks only keywords that are not already saved', () => {
    const saved = ['ab*c*d*e*f', 'election']
    expect(keywordsOverLimit(['election', 'ab*c*d*e*f', 'ballot*'], saved)).toEqual([])
    expect(keywordsOverLimit(['election', 'ab*c*d*e*f', 'a'.repeat(61)], saved)).toEqual(['a'.repeat(61)])
    expect(keywordsOverLimit(['a*b*c*d*e'], [])).toEqual(['a*b*c*d*e'])
  })

  it('bounds what central registers at 200 characters', () => {
    expect(MAX_REGISTERED_KEYWORD_LENGTH).toBe(200)
  })

  it('compiles and matches a keyword of any length or wildcard count, so a saved one keeps matching', () => {
    const manyWildcards = 'ab*c*d*e*f'
    expect(compileKeyword(manyWildcards)).not.toBeNull()
    expect(matchesKeywords('ab c d e f', [manyWildcards])).toBe(true)
    expect(matchesKeywords('ab c d e', [manyWildcards])).toBe(false)
    expect(matchesKeywords('chapter 12.34-56.78 of the statutes', ['##.##-##.##'])).toBe(true)
    expect(matchesKeywords('x'.repeat(100), ['x'.repeat(100)])).toBe(true)
  })

  it('keeps a gap between pieces on one line', () => {
    expect(matchesKeywords('alpha beta', ['alpha*beta'])).toBe(true)
    expect(matchesKeywords('alpha\nbeta', ['alpha*beta'])).toBe(false)
    expect(matchesKeywords('beta\nalpha beta', ['alpha*beta'])).toBe(true)
  })
})

describe('worst-case keywords within the cap', () => {
  // Each ends in a piece that is present in the text but fails its boundary, so a
  // backtracking matcher tries every combination of the wildcards.
  const adversarial = [
    'a*a*a*ab',
    'a*a*a*a',
    '*a*a*ab',
    'a#*a*ab',
    `${'a'.repeat(27)}*${'a'.repeat(15)}*a*ab`,
  ]

  it.each(adversarial)('%s is within the cap', (kw) => {
    expect(keywordWithinLimits(kw)).toBe(true)
  })

  it.each(adversarial)('%s runs in linear time on a short text', (kw) => {
    const text = 'a1 '.repeat(1500) + 'abc'
    const start = performance.now()
    matchesKeywords(text, [kw])
    expect(performance.now() - start).toBeLessThan(250)
  })

  it.each(adversarial)('%s finishes quickly on about 1 MB of text', (kw) => {
    const text = 'a1 '.repeat(350_000) + 'abc'
    const start = performance.now()
    matchesKeywords(text, [kw])
    expect(performance.now() - start).toBeLessThan(2000)
  })
})

describe('a keyword well over the cap', () => {
  // 200 characters and 10 wildcards. Every piece is in the text, so the literal prefilter
  // passes, but the last piece never ends at a token boundary (each run of a's is followed by
  // a digit), so the matcher scans the whole text and finds nothing.
  const kw = Array.from({ length: 10 }, () => 'a'.repeat(17)).join('*') + '*' + 'a'.repeat(20)
  const text = ('a'.repeat(40) + '1 ').repeat(24_000) + 'abc'

  it('is 200 characters with 10 wildcards, and its longest piece is in the text', () => {
    expect(kw).toHaveLength(200)
    expect(kw.split('*')).toHaveLength(11)
    expect(keywordWithinLimits(kw)).toBe(false)
    expect(text.includes('a'.repeat(20))).toBe(true)
  })

  it('finishes quickly on about 1 MB of adversarial text', () => {
    const start = performance.now()
    expect(matchesKeywords(text, [kw])).toBe(false)
    expect(performance.now() - start).toBeLessThan(2000)
  })

  it('still matches when the text has a place for it', () => {
    expect(matchesKeywords(text + ' ' + 'a'.repeat(20), [kw])).toBe(true)
  })
})
