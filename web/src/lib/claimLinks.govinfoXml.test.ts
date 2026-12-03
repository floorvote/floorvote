import { describe, it, expect } from 'vitest'
import { billHtmlToText } from '../../../shared/billHtmlToText'
import { MARKS, renderMark, type MarkName } from '../../../shared/renderMarks'
import { markPassage } from './claimLinks'
// A GovInfo text version rendered from its XML by central (#1101): central/test/fixtures/govinfo/text/amends-law.xml,
// invented prose in the real files' structure. Central's renderer test keeps this copy current.
import rendered from '../../../central/test/fixtures/govinfo/text/amends-law.rendered.html?raw'

// The bill page opens a summary citation on the passage in the document, highlighted. A GovInfo text rendered from
// XML is an HTML document like any other, so the same highlighting works on it.

const TEXT = billHtmlToText(rendered)
const passageOf = (matched: string) => {
  const start = TEXT.indexOf(matched)
  if (start === -1) throw new Error(`the fixture lacks "${matched}"`)
  return { matched, quoteAt: { start, end: start + matched.length } }
}
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')
const marked = (doc: Document) => [...doc.querySelectorAll('mark[data-fv-passage]')].map(m => m.textContent)

describe('highlighting a citation in a GovInfo text rendered from XML', () => {
  it('marks a passage inside one paragraph', () => {
    const html = markPassage(rendered, passageOf('shall notify the voter if the signatures do not match'))
    expect(html).not.toBeNull()
    expect(marked(parse(html!)).join('')).toContain('shall notify the voter if the signatures do not match')
  })

  it('marks a passage across inline markup, and sends the frame to it', () => {
    const html = markPassage(rendered, passageOf('at least 7 days to cure the mismatch'))!
    const doc = parse(html)
    expect(marked(doc).join('').replace(/\s+/g, ' ')).toContain('at least 7 days to cure the mismatch')
    expect(doc.querySelectorAll('[id]').length).toBeGreaterThan(0)
  })

  // The renderer adds the printed bill's ".\u2014" after a heading (#1124), which the model doesn't read: a quote
  // from a heading into its text, made before or after, still finds the passage, and the mark spans the punctuation.
  it('marks a passage that runs from a heading into its text, the punctuation between them included', () => {
    const doc = parse(markPassage(rendered, passageOf('Requirement An election office shall compare the signature'))!)
    expect(marked(doc).join('')).toBe('Requirement.\u2014An election office shall compare the signature')
  })

  // The renderer also labels a section "SECTION 1." or "SEC. 2." (the printed bill's), in a mark the model doesn't read:
  // a quote across the label finds the passage, and the mark spans the label.
  it('marks a passage that runs from a section\'s number into its heading, the label before it left out of the match', () => {
    expect(rendered).toContain('<span class="fv-mark fv-mark-sec">SEC.</span> <span class="fv-enum">2.</span>')
    const doc = parse(markPassage(rendered, passageOf('2. Signature verification'))!)
    expect(marked(doc).join('')).toBe('2. Signature verification')
  })

  it('marks a quote that begins at the first section\'s number, which follows the "SECTION" label', () => {
    expect(rendered).toContain('<span class="fv-mark fv-mark-sec">SECTION</span> <span class="fv-enum">1.</span>')
    const doc = parse(markPassage(rendered, passageOf('1. Short title'))!)
    expect(marked(doc).join('')).toBe('1. Short title')
  })

  it('marks a passage that runs across the end of one section and into the next one\'s label', () => {
    const across = TEXT.slice(TEXT.indexOf('Signature Verification Act'), TEXT.indexOf('2. Signature verification') + '2. Signature verification'.length)
    expect(across).toContain('\n2. Signature')
    const doc = parse(markPassage(rendered, passageOf(across))!)
    expect(marked(doc).join('').replace(/\s+/g, ' ')).toContain('Signature Verification Act')
    expect(marked(doc).join('')).toContain('SEC.')
    expect(marked(doc).join('')).toContain('2. Signature verification')
  })

  // Every mark the model's text leaves out: a quote across it finds the passage, and the mark spans the mark's text. The
  // kinds are listed here and checked against the registry's flags, so flipping one (the section sign's included) fails.
  const droppedKinds: MarkName[] = ['sep', 'section', 'sectionRun', 'usc']
  it('drops exactly these kinds, as the registry says', () => {
    expect((Object.keys(MARKS) as MarkName[]).filter((n) => MARKS[n].dropped).sort()).toEqual([...droppedKinds].sort())
  })
  it.each(droppedKinds.flatMap((name) => MARKS[name].texts.map((text) => [name, text] as const)))('marks a passage across a "%s" mark holding "%s"', (name, text) => {
    const html = `<!doctype html><html><body><p>The county shall act${renderMark(name, text)}Each office shall comply</p></body></html>`
    const matched = billHtmlToText(html)
    expect(matched).not.toContain(text)
    const marks = parse(markPassage(html, { matched, quoteAt: { start: 0, end: matched.length } })!)
    expect(marked(marks).join('')).toBe(`The county shall act${text}Each office shall comply`)
  })

  it('does not take a label for words: a passage of only "SEC." is not found', () => {
    expect(markPassage(rendered, { matched: 'SEC. 2.', quoteAt: { start: 0, end: 7 } })).toBeNull()
  })

  it('marks a passage inside the text a bill inserts into existing law', () => {
    const doc = parse(markPassage(rendered, passageOf('Nested quoted text appears here.'))!)
    expect(marked(doc).join('')).toContain('Nested quoted text appears here.')
    expect(doc.querySelector('blockquote mark, blockquote blockquote mark')).not.toBeNull()
  })

  it('leaves the document\'s own structure and styling in place around the highlight', () => {
    const doc = parse(markPassage(rendered, passageOf('shall have at least 7 days'))!)
    expect(doc.querySelectorAll('blockquote').length).toBeGreaterThan(0)
    expect(doc.querySelector('h1')).not.toBeNull()
    expect(doc.querySelector('script')).toBeNull()
  })
})
