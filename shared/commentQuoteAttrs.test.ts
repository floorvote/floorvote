import { describe, it, expect } from 'vitest'
import { QUOTE_ATTRS, rejectedQuoteAttrs } from './commentQuoteAttrs'

// The attribute rules both comment sanitizers share. A bill quote (#1347, #1348) is
// one of two shapes: an HTML passage (doc id, start, end, bill) or a PDF page (doc id,
// page, bill). A mix of the two, or a value that isn't one, drops all of its attributes.

const rejected = (tag: string, attrs: Record<string, string>) =>
  [...rejectedQuoteAttrs(tag, name => (name in attrs ? attrs[name] : null))].sort()
const ALL_BILL = ['data-bill', 'data-doc-id', 'data-end', 'data-page', 'data-start', 'data-version']

describe('rejectedQuoteAttrs, a PDF bill quote', () => {
  const pdf = { 'data-doc-id': '9002', 'data-page': '3', 'data-bill': 'HB 204', 'data-version': 'Introduced' }

  it('allows data-page in the attribute list both sanitizers use', () => {
    expect(QUOTE_ATTRS).toContain('data-page')
  })

  it('keeps a whole PDF quote: doc id, page, and bill, with no offsets', () => {
    expect(rejected('blockquote', pdf)).toEqual([])
    expect(rejected('blockquote', { ...pdf, 'data-page': '1' })).toEqual([])
    expect(rejected('blockquote', { ...pdf, 'data-page': '999999' })).toEqual([])
  })

  it('keeps a PDF quote with no version label', () => {
    const { 'data-version': _v, ...noVersion } = pdf
    expect(rejected('blockquote', noVersion)).toEqual([])
  })

  it('drops every bill attribute when the page is not a positive integer', () => {
    for (const page of ['0', '-1', '1.5', 'abc', '01', '', ' 3', '3 ', '1e3', '+3', '0x10', 'javascript:alert(1)', '<b>3</b>', '3"><script>', '9999999999', '٣']) {
      expect(rejected('blockquote', { ...pdf, 'data-page': page }), `page ${JSON.stringify(page)}`).toEqual(ALL_BILL.filter(n => n in pdf || n === 'data-page'))
    }
  })

  it('drops every bill attribute when a page comes with offsets, in either shape', () => {
    expect(rejected('blockquote', { ...pdf, 'data-start': '1', 'data-end': '9' })).toEqual(ALL_BILL)
    expect(rejected('blockquote', { ...pdf, 'data-start': '1' })).toEqual(['data-bill', 'data-doc-id', 'data-page', 'data-start', 'data-version'])
    expect(rejected('blockquote', { ...pdf, 'data-end': '9' })).toEqual(['data-bill', 'data-doc-id', 'data-end', 'data-page', 'data-version'])
  })

  it('drops every bill attribute when the doc id or bill is missing or invalid', () => {
    const { 'data-doc-id': _d, ...noDoc } = pdf
    expect(rejected('blockquote', noDoc)).toEqual(['data-bill', 'data-page', 'data-version'])
    const { 'data-bill': _b, ...noBill } = pdf
    expect(rejected('blockquote', noBill)).toEqual(['data-doc-id', 'data-page', 'data-version'])
    expect(rejected('blockquote', { ...pdf, 'data-doc-id': 'a b' })).toEqual(['data-bill', 'data-doc-id', 'data-page', 'data-version'])
    expect(rejected('blockquote', { ...pdf, 'data-bill': '<b>HB' })).toEqual(['data-bill', 'data-doc-id', 'data-page', 'data-version'])
  })

  it('drops only the version label when it is the invalid part', () => {
    expect(rejected('blockquote', { ...pdf, 'data-version': 'javascript:alert(1)' })).toEqual(['data-version'])
  })

  it('drops data-page on any tag but a blockquote', () => {
    expect(rejected('p', pdf)).toEqual(Object.keys(pdf).sort())
    expect(rejected('span', { 'data-page': '3' })).toEqual(['data-page'])
  })

  it('still reads an HTML quote the way it did', () => {
    const html = { 'data-doc-id': '9001', 'data-start': '120', 'data-end': '188', 'data-bill': 'HB 204' }
    expect(rejected('blockquote', html)).toEqual([])
    expect(rejected('blockquote', { ...html, 'data-start': '188' })).toEqual(['data-bill', 'data-doc-id', 'data-end', 'data-start'])
  })
})
