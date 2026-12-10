// Passage deep links (#1129): parsing a #text- hash, building a citation's
// href, deriving the highlight from offsets alone, and unwrapping the dead
// placeholder links older builds let a reader copy.
import { describe, it, expect } from 'vitest'
import { billHtmlToText } from '../../../shared/billHtmlToText'
import {
  isDeadClaimHref, linkClaimsInHtml, markPassage, parseTextHash, passageFromOffsets, passageHash, PASSAGE_ID,
  unwrapDeadClaimLinks, type PageLink, type PassageLink,
} from './claimLinks'

describe('parseTextHash', () => {
  it('reads an HTML passage range', () => {
    expect(parseTextHash('#text-9001:12-40')).toEqual({ docId: '9001', range: { start: 12, end: 40 } })
    expect(parseTextHash('#text-9001:0-1')).toEqual({ docId: '9001', range: { start: 0, end: 1 } })
  })

  it('reads a PDF page', () => {
    expect(parseTextHash('#text-9101:p7')).toEqual({ docId: '9101', page: 7 })
  })

  it('reads a document with no passage, as the page always has', () => {
    expect(parseTextHash('#text-9001')).toEqual({ docId: '9001' })
  })

  it('keeps the document but drops a malformed passage', () => {
    for (const bad of ['abc-def', '-5-10', '10--5', '40-12', '12-12', '12-40-60', '12-40:p3', 'p0', 'p-1', 'px', '', '1e3-2e3', '99999999999-99999999999']) {
      expect(parseTextHash(`#text-9001:${bad}`), bad).toEqual({ docId: '9001' })
    }
  })

  it('is null for a missing or unsafe doc id and for other hashes', () => {
    expect(parseTextHash('#text-')).toBeNull()
    expect(parseTextHash('#text-:1-2')).toBeNull()
    expect(parseTextHash('#text-<img src=x>:1-2')).toBeNull()
    expect(parseTextHash('#text-90"01:1-2')).toBeNull()
    expect(parseTextHash('#section-actions')).toBeNull()
    expect(parseTextHash('#fv-claim-passage')).toBeNull()
  })
})

const html: PassageLink = { index: 0, claim: 'c', quoteAt: { start: 10, end: 25 }, matched: 'x', popover: 'p' }
const pdf: PageLink = { index: 1, claim: 'd', quote: 'q', page: 4, popover: 'p' }

describe('passageHash', () => {
  it('names an HTML passage by offsets and a PDF by page', () => {
    expect(passageHash('9001', html)).toBe('#text-9001:10-25')
    expect(passageHash('9101', pdf)).toBe('#text-9101:p4')
  })

  it('names only the document when there is no page or a bad range', () => {
    expect(passageHash('9101', { ...pdf, page: null })).toBe('#text-9101')
    expect(passageHash('9001', { ...html, quoteAt: { start: 25, end: 10 } })).toBe('#text-9001')
  })

  it('round-trips through parseTextHash', () => {
    expect(parseTextHash(passageHash('9001', html)!)).toEqual({ docId: '9001', range: { start: 10, end: 25 } })
    expect(parseTextHash(passageHash('9101', pdf)!)).toEqual({ docId: '9101', page: 4 })
  })

  it('gives no link for a doc id that cannot be carried safely', () => {
    expect(passageHash('a b', html)).toBeUndefined()
  })
})

describe('linkClaimsInHtml with deep links', () => {
  const linkOf = (out: string) => {
    const t = document.createElement('template')
    t.innerHTML = out
    return t.content.querySelector('a.claim-link')!
  }

  it('emits the HTML citation\'s passage href', () => {
    const out = linkClaimsInHtml('<p>Requires a drop box.</p>', [{ index: 0, claim: 'Requires a drop box.', href: '#text-9001:10-25' }])
    expect(linkOf(out).getAttribute('href')).toBe('#text-9001:10-25')
    expect(linkOf(out).getAttribute('data-claim')).toBe('0')
  })

  it('emits the PDF citation\'s page href', () => {
    const out = linkClaimsInHtml('<p>Requires a drop box.</p>', [{ index: 2, claim: 'Requires a drop box.', popover: 'Page 4', href: '#text-9101:p4' }])
    expect(linkOf(out).getAttribute('href')).toBe('#text-9101:p4')
  })

  it('emits the first passage\'s href for a claim with several passages', () => {
    const several: PassageLink = { ...html, rest: [{ matched: 'y', quoteAt: { start: 40, end: 50 } }] }
    const out = linkClaimsInHtml('<p>c</p>', [{ index: 0, claim: 'c', href: passageHash('9001', several) }])
    expect(linkOf(out).getAttribute('href')).toBe('#text-9001:10-25')
  })

  it('falls back to the placeholder for an href that is not a text hash', () => {
    const out = linkClaimsInHtml('<p>c</p>', [{ index: 0, claim: 'c', href: 'javascript:alert(1)' }])
    expect(linkOf(out).getAttribute('href')).toBe(`#${PASSAGE_ID}`)
  })
})

describe('highlight from offsets alone', () => {
  const highlightOf = (doc: string, start: number, end: number) => {
    const p = passageFromOffsets(doc, { start, end })
    if (!p) return null
    const out = markPassage(doc, p)
    return out === null ? null : new DOMParser().parseFromString(out, 'text/html')
  }

  it('highlights the occurrence the offsets point to when the passage repeats', () => {
    const doc = '<html><body><p>The clerk shall post notice.</p><p>Later, the clerk shall post notice.</p></body></html>'
    const text = billHtmlToText(doc)
    const second = text.lastIndexOf('the clerk shall post notice.')
    const out = highlightOf(doc, second, second + 'the clerk shall post notice.'.length)!
    const mark = out.getElementById(PASSAGE_ID)!
    expect(mark.closest('p')!.textContent).toBe('Later, the clerk shall post notice.')
  })

  it('highlights a passage that crosses inline markup', () => {
    const doc = '<html><body><p>Each <em>county</em> shall have <b>a drop box</b>.</p></body></html>'
    const text = billHtmlToText(doc)
    // billHtmlToText keeps the legislature's inline markup, so the offsets span it.
    const start = text.indexOf('county')
    const end = text.indexOf('a drop') + 'a drop'.length
    expect(passageFromOffsets(doc, { start, end })!.matched).toBe('county shall have a drop')
    const out = highlightOf(doc, start, end)!
    const marks = [...out.querySelectorAll('mark[data-fv-passage]')].map(m => m.textContent).join('|')
    expect(marks.replace(/\|/g, '')).toBe('county shall have a drop')
  })

  it('finds nothing for a range past the end, an empty range, or whitespace', () => {
    const doc = '<html><body><p>Short.</p></body></html>'
    expect(passageFromOffsets(doc, { start: 0, end: 5000 })).toBeNull()
    expect(passageFromOffsets(doc, { start: 3, end: 3 })).toBeNull()
    expect(passageFromOffsets('<html><body><p>a</p>   <p>b</p></body></html>', { start: 1, end: 2 })).toBeNull()
  })
})

describe('dead placeholder links', () => {
  it('knows the bare placeholder, relative or absolute, and nothing else', () => {
    expect(isDeadClaimHref(`#${PASSAGE_ID}`)).toBe(true)
    expect(isDeadClaimHref(`https://example.test/XX/2027-regular-session/HB12#${PASSAGE_ID}`)).toBe(true)
    expect(isDeadClaimHref('https://example.test/XX/2027-regular-session/HB12#text-9001:1-5')).toBe(false)
    expect(isDeadClaimHref('https://example.test/')).toBe(false)
    expect(isDeadClaimHref(null)).toBe(false)
  })

  it('unwraps a dead link to its contents, keeping nested marks, and leaves other links', () => {
    const stored = '<p>I support the first part.</p><p><a target="_blank" rel="noopener noreferrer nofollow" href="https://example.test/XX/s/HB12#fv-claim-passage"><strong>Notice period</strong>: Requires notice.</a> See <a href="https://example.test/other">this</a>.</p>'
    const out = unwrapDeadClaimLinks(stored)
    expect(out).toBe('<p>I support the first part.</p><p><strong>Notice period</strong>: Requires notice. See <a href="https://example.test/other">this</a>.</p>')
  })

  it('returns HTML with no dead link unchanged', () => {
    const s = '<p><a href="#comment-3">earlier</a></p>'
    expect(unwrapDeadClaimLinks(s)).toBe(s)
  })
})
