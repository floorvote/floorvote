import { describe, it, expect } from 'vitest'
import { billQuoteHash, billQuoteHashOf, billQuoteLabel, quotedTextOf, readBillQuote } from './billQuote'

// A bill quote of a PDF page (#1348): `data-page` in place of the offsets, opening `#text-{docId}:p{page}`.

const el = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.firstElementChild as Element
const PDF = '<blockquote data-doc-id="9002" data-page="3" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced, p. 3</p><p>Each county shall have a drop box.</p></blockquote>'

describe('a PDF bill quote', () => {
  it('opens the PDF at its page through the page hash', () => {
    expect(billQuoteHash({ docId: '9002', page: 3 })).toBe('#text-9002:p3')
    expect(billQuoteHashOf(el(PDF))).toBe('#text-9002:p3')
  })

  it('still opens an HTML quote through its offsets', () => {
    expect(billQuoteHash({ docId: '9001', start: 120, end: 188 })).toBe('#text-9001:120-188')
  })

  it('names the page in its label', () => {
    expect(billQuoteLabel({ bill: 'HB 204', version: 'Introduced', page: 3 })).toBe('HB 204, Introduced, p. 3')
    expect(billQuoteLabel({ bill: 'HB 204', version: '', page: 3 })).toBe('HB 204, p. 3')
    expect(billQuoteLabel({ bill: 'HB 204', version: 'Introduced' })).toBe('HB 204, Introduced')
  })

  it('reads back from its stored element, with the quoted text and no offsets', () => {
    expect(readBillQuote(el(PDF))).toEqual({ docId: '9002', page: 3, bill: 'HB 204', version: 'Introduced', text: 'Each county shall have a drop box.' })
  })

  it('is not a whole quote when the page is not a positive integer, or comes with offsets', () => {
    for (const page of ['0', '-1', '1.5', 'x', '']) {
      expect(billQuoteHashOf(el(`<blockquote data-doc-id="9002" data-page="${page}" data-bill="HB 204"><p>q</p></blockquote>`)), page).toBeNull()
    }
    expect(billQuoteHashOf(el('<blockquote data-doc-id="9002" data-page="3" data-start="1" data-end="9" data-bill="HB 204"><p>q</p></blockquote>'))).toBeNull()
    expect(readBillQuote(el('<blockquote data-doc-id="9002" data-page="0" data-bill="HB 204"><p>q</p></blockquote>'))).toBeNull()
  })
})

describe('quotedTextOf', () => {
  it('reads the text a PDF quote\'s click handed over', () => {
    expect(quotedTextOf({ billQuote: { text: '  Each county shall have a drop box.  ' } })).toBe('Each county shall have a drop box.')
  })

  it('is empty when there is no state, or it is not text', () => {
    for (const state of [null, undefined, {}, 'x', 7, { billQuote: null }, { billQuote: {} }, { billQuote: { text: 42 } }, { billQuote: { text: { toString: 'x' } } }, { billQuote: { text: ['a'] } }]) {
      expect(quotedTextOf(state), JSON.stringify(state)).toBe('')
    }
  })

  it('cuts a very long text', () => {
    expect(quotedTextOf({ billQuote: { text: 'a'.repeat(10000) } }).length).toBe(4000)
  })
})
