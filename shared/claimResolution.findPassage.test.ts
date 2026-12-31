import { describe, it, expect } from 'vitest'
import { findPassage } from './claimResolution'
import { billHtmlToText } from './billHtmlToText'

// Finding a passage a member pasted into a comment (#1347), with the matcher
// summary citations use. Offsets are into billHtmlToText of the document, the
// same text a passage hash (#text-{docId}:{start}-{end}) is into. Invented text.

const decodeEntity = (token: string) => new DOMParser().parseFromString(`<!DOCTYPE html><body>${token}`, 'text/html').body.textContent ?? token

const HTML = '<html><body><p>Section 1. Each county shall have at least one drop box for ballots.</p>'
  + '<p>Section 2. A drop box shall be emptied daily by two election workers.</p>'
  + '<p>Section 3. Each county shall have at least one drop box for ballots.</p></body></html>'
const TEXT = billHtmlToText(HTML)

describe('findPassage', () => {
  it('finds an exact passage once, at its offsets', () => {
    const quote = 'A drop box shall be emptied daily by two election workers.'
    const m = findPassage(TEXT, quote)
    expect(m?.status).toBe('exact')
    expect(m?.at).toHaveLength(1)
    expect(TEXT.slice(m!.at[0].start, m!.at[0].end)).toBe(quote)
  })

  it('finds every place a repeated passage is', () => {
    const quote = 'Each county shall have at least one drop box for ballots.'
    const m = findPassage(TEXT, quote)
    expect(m?.status).toBe('exact')
    expect(m?.at.map(s => TEXT.slice(s.start, s.end))).toEqual([quote, quote])
    expect(m!.at[0].start).toBeLessThan(m!.at[1].start)
  })

  it('ignores surrounding whitespace on the pasted text', () => {
    const m = findPassage(TEXT, '\n  emptied daily by two election workers.  \n')
    expect(m?.status).toBe('exact')
    expect(TEXT.slice(m!.at[0].start, m!.at[0].end)).toBe('emptied daily by two election workers.')
  })

  it('finds a passage whose whitespace differs (line breaks, non-breaking and double spaces in the source)', () => {
    const html = '<p>The clerk shall&nbsp;&nbsp;post the notice<br>at  each\npolling place before the polls open.</p>'
    const text = billHtmlToText(html)
    const quote = 'The clerk shall post the notice at each polling place before the polls open.'
    const m = findPassage(text, quote)
    expect(m?.status).toBe('normalized')
    const found = text.slice(m!.at[0].start, m!.at[0].end)
    expect(found.replace(/\s+/g, ' ')).toBe(quote)
  })

  it('finds a passage across a named entity the text leaves as written, covering the whole entity', () => {
    const html = '<p>Under &sect;&nbsp;12 of the election code, the clerk shall certify the results.</p>'
    const text = billHtmlToText(html)
    expect(text).toContain('&sect;')
    const quote = 'Under § 12 of the election code, the clerk shall certify the results.'
    const m = findPassage(text, quote, { decodeEntity })
    expect(m?.status).toBe('normalized')
    expect(text.slice(m!.at[0].start, m!.at[0].end)).toBe('Under &sect; 12 of the election code, the clerk shall certify the results.')
  })

  it('folds curly quotes and dashes as the citation matcher does', () => {
    const text = billHtmlToText('<p>The term "voter" means a person who is registered - and eligible - to vote.</p>')
    const m = findPassage(text, 'The term \u201cvoter\u201d means a person who is registered \u2014 and eligible \u2014 to vote.')
    expect(m?.status).toBe('normalized')
    expect(m?.at).toHaveLength(1)
  })

  it('finds a close match at the citation matcher\'s similarity, once', () => {
    const quote = 'A drop box must be emptied daily by two election workers.'
    const m = findPassage(TEXT, quote)
    expect(m?.status).toBe('fuzzy')
    expect(m?.at).toHaveLength(1)
    expect(TEXT.slice(m!.at[0].start, m!.at[0].end)).toContain('emptied daily by two election workers')
  })

  it('finds nothing for text the document does not have', () => {
    expect(findPassage(TEXT, 'The governor may veto any line item of an appropriation bill.')).toBeNull()
  })

  it('finds nothing for an empty or blank paste', () => {
    expect(findPassage(TEXT, '')).toBeNull()
    expect(findPassage(TEXT, '   \n ')).toBeNull()
  })

  it('finds a passage across the retained redline markup', () => {
    const text = billHtmlToText('<p>The polls shall close at <strike>seven</strike><u>eight</u> o\'clock in the evening.</p>')
    const m = findPassage(text, 'The polls shall close at seveneight o\'clock in the evening.')
    expect(m?.status).toBe('normalized')
  })
})
