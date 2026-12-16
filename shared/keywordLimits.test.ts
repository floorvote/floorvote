import { describe, it, expect } from 'vitest'
import {
  MAX_KEYWORD_LENGTH,
  MAX_KEYWORD_WILDCARDS,
  MAX_KEYWORDS,
  keywordCountMessage,
  keywordWithinLimits,
  keywordLimitMessage,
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

  it('names both limits in its message', () => {
    expect(keywordLimitMessage()).toBe('Each keyword can be at most 60 characters with at most 3 wildcards (* or #).')
  })

  it('never compiles an over-cap pattern, so it matches nothing', () => {
    const tooMany = 'ab*c*d*e*f'
    expect(compileKeyword(tooMany)).toBeNull()
    expect(matchesKeywords('ab c d e f', [tooMany])).toBe(false)
    expect(matchesKeywords('ab c d e f', ['ab*c*d*e'])).toBe(true)
    expect(matchesKeywords('x'.repeat(100), ['x'.repeat(100)])).toBe(false)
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
