import { describe, it, expect } from 'vitest'
import { resolveClaimSources } from '../../src/lib/claimResolution'
import { billHtmlToText } from '../../src/lib/billText'
// A GovInfo text version rendered from its XML by central (#1101): central/test/fixtures/govinfo/text/amends-law.xml,
// invented prose in the real files' structure. Central's renderer test keeps this copy current.
import rendered from '../../../central/test/fixtures/govinfo/text/amends-law.rendered.html?raw'

// An instance reads a rendered GovInfo text like any HTML text: the model reads `billHtmlToText` of it, and a claim
// source's quote is resolved to a place in that text. Nothing in the instance knows the HTML came from XML.

const DOC = billHtmlToText(rendered)
const summary = 'Election offices must compare signatures and give voters at least 7 days to cure a mismatch.'
const resolve = (quote: string) => resolveClaimSources([{ claim: summary, quote }], summary, DOC).items[0]

describe('a summary citation on a GovInfo text rendered from XML', () => {
  it('finds a quote from inside one paragraph, and says where', () => {
    const quote = 'shall compare the signature on each mail ballot envelope with the signature on file'
    const item = resolve(quote)
    expect(item.status).toBe('exact')
    expect(DOC.slice(item.quoteAt!.start, item.quoteAt!.end)).toBe(quote)
  })

  it('finds a quote that runs across inline markup, as the model reads it without the quotation marks', () => {
    const item = resolve('A voter notified under paragraph (1) shall have at least 7 days to cure the mismatch, without penalty.')
    expect(['exact', 'normalized', 'fuzzy']).toContain(item.status)
    expect(item.matched).toContain('at least 7 days to cure the mismatch')
    expect(item.matched).toContain('without penalty')
  })

  it('finds a quote that runs from a paragraph\'s number and heading into its text', () => {
    const item = resolve('(1) Requirement An election office shall compare the signature')
    expect(['exact', 'normalized', 'fuzzy']).toContain(item.status)
    expect(item.matched).toContain('An election office shall compare the signature')
  })

  it('finds a quote inside the text a bill inserts into existing law', () => {
    const item = resolve('if the signatures do not match')
    expect(item.status).toBe('exact')
    expect(item.quoteAt).toBeDefined()
  })

  it('finds the nested quoted text', () => {
    expect(resolve('Nested quoted text appears here.').status).toBe('exact')
  })

  it('does not find a passage the bill does not have', () => {
    expect(DOC).toContain('Signature verification')
    expect(resolve('Every voter must show a photo identification card at the polls.').status).toBe('ungrounded')
  })

  it('reads the rendered text without the styling the document carries', () => {
    expect(DOC).not.toMatch(/font-family|border-left|\.fv-/)
    expect(DOC).toContain('Signature verification')
  })
})
