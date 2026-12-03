import { describe, it, expect } from 'vitest'
import { renderBillXml, checkTextPreserved } from '../../../src/providers/govinfo/render'
import { billHtmlToText } from '../../../../shared/billHtmlToText'
import { MARKS, anyMarkPattern, unregisteredMarks, type MarkName } from '../../../../shared/renderMarks'

// The marks the renderer adds (quotation marks, heading punctuation, section labels) are defined once, in
// shared/renderMarks.ts, and the renderer, billHtmlToText, and the web's citation highlighting all read that table.
// These tests keep the renderer from adding a mark the table doesn't know, and keep the model's text equal to the XML's words.
// The corpus script (scripts/govinfo-text-corpus.ts) runs the same exhaustiveness check over every cached bill when it runs.

const fixtures = import.meta.glob('../../fixtures/govinfo/text/*.xml', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const xmls = Object.entries(fixtures)

/** Extra documents that make every kind of mark: a first section, later sections, one without a heading, quoted blocks. */
const synthetic: Record<string, string> = {
  'every mark': '<bill><legis-body>'
    + '<section section-type="section-one"><enum>1.</enum><header>Findings</header><text>Words with <quote>a quote</quote>.</text></section>'
    + '<section><enum>2.</enum><header>Amendment</header><text>Insert:</text><quoted-block><section><enum>3.</enum><header>Inner</header><text>Text.</text></section></quoted-block></section>'
    + '<section><enum>8.</enum><header>Code</header><text>Insert:</text><quoted-block style="USC"><section><enum>50924.</enum><header>Fees</header><text>Text.</text></section></quoted-block></section>'
    + '<section section-type="undesignated-section"><enum/><text>That Congress agrees.</text></section>'
    + '<section><enum>4.</enum><text display-inline="yes-display-inline">A section with no heading.</text></section>'
    + '<section section-type="section-one"><enum>5.</enum><text>A first section with no heading.</text></section>'
    + '<section><enum>6.</enum><text>Strike:</text><quoted-block><text>Bare text opens its own mark.</text></quoted-block></section>'
    + '<section><enum>7.</enum><header>Sub</header><subsection><enum>(a)</enum><header>Heading.</header><text>T.</text></subsection><subsection><enum>(b)</enum><header>Other</header><paragraph><enum>(1)</enum><text>One.</text></paragraph></subsection></section>'
    + '</legis-body></bill>',
}

const all = [...xmls.map(([path, xml]) => [path.split('/').at(-1)!, xml] as const), ...Object.entries(synthetic)]

/** A page's words as the XML has them: the same normalization as the preservation check, whitespace aside. */
const squash = (s: string) => s.replace(/\s+/g, '')
const xmlText = (xml: string) => xml
  .replace(/<\?[\s\S]*?\?>/g, '').replace(/<!DOCTYPE[^>]*>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, '')
  .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&amp;/g, '&')

describe('every mark the renderer emits is in the table', () => {
  it('has at least the fixtures to render', () => {
    expect(xmls.length).toBeGreaterThanOrEqual(5)
  })

  it.each(all)('%s', (_name, xml) => {
    expect(unregisteredMarks(renderBillXml(xml))).toEqual([])
  })

  it('sees every kind of mark in the documents above, so the table has no row the renderer never uses', () => {
    const seen = new Set<string>()
    for (const [, xml] of all) {
      for (const m of renderBillXml(xml).matchAll(anyMarkPattern)) seen.add(m[0])
    }
    const classes = new Set([...seen].map((s) => /class="([^"]*)"/.exec(s)![1]))
    for (const [name, kind] of Object.entries(MARKS)) expect(classes, `the "${name}" mark`).toContain(kind.cls)
  })

  it('would catch a mark the table doesn\'t list', () => {
    const html = renderBillXml(synthetic['every mark']).replace('<span class="fv-mark fv-mark-sec">SEC.</span>', '<span class="fv-mark fv-mark-sec-new">SEC.</span>')
    expect(unregisteredMarks(html)).toEqual(['<span class="fv-mark fv-mark-sec-new">SEC.</span>'])
    expect(unregisteredMarks(renderBillXml(synthetic['every mark']).replace('SEC.', 'SEC'))).toHaveLength(1)
  })
})

describe('the model\'s text of a rendered page is the XML\'s words', () => {
  // Which marks the model's text keeps and which it drops is written out here, not read from the registry's `dropped`
  // flags, so flipping a flag (the section sign's included) fails these tests instead of moving them along with it.
  const KEPT: MarkName[] = ['quote', 'open', 'close']
  const DROPPED: MarkName[] = ['sep', 'section', 'sectionRun', 'usc']

  it('has the registry drop exactly the marks that are the printed page\'s and not the bill\'s words', () => {
    expect((Object.keys(MARKS) as MarkName[]).filter((n) => MARKS[n].dropped).sort()).toEqual([...DROPPED].sort())
    expect((Object.keys(MARKS) as MarkName[]).filter((n) => !MARKS[n].dropped).sort()).toEqual([...KEPT].sort())
  })

  /** The page with the marks the model keeps (the quotation marks) taken out, since the XML has none of them. */
  const keptClasses = KEPT.map((n) => MARKS[n].cls)
  const withoutKeptMarks = (html: string) => html.replace(anyMarkPattern, (span) => {
    const cls = /class="([^"]*)"/.exec(span)![1]
    return keptClasses.includes(cls) ? '' : span
  })

  it.each(all)('%s', (_name, xml) => {
    const html = renderBillXml(xml)
    expect(checkTextPreserved(xml, html)).toBeNull()
    // billHtmlToText passes a bill's own emphasis tags (a table heading's bold) through, and those are not words.
    expect(squash(billHtmlToText(withoutKeptMarks(html)).replace(/<[^>]*>/g, ''))).toBe(squash(xmlText(xml)))
  })

  it('keeps the quotation marks the renderer adds, which the model reads', () => {
    expect(billHtmlToText(renderBillXml(synthetic['every mark']))).toContain('“')
  })
})

describe('nothing outside the table spells a mark', () => {
  // Sources and stylesheets across the repo, tests and the registry itself aside. Comments are not stripped, so a class
  // written after a `//` is found too: a comment points at the registry without spelling a class. Not covered: a class
  // built by concatenation (the exhaustiveness and round-trip tests above catch that when it is rendered), and docs.
  const sources = {
    ...import.meta.glob(['../../../src/**/*.{ts,tsx,css,scss,html}'], { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob(['../../../web/src/**/*.{ts,tsx,css,scss,html}', '!../../../web/src/**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob(['../../../../shared/*.{ts,tsx}', '!../../../../shared/*.test.{ts,tsx}', '!../../../../shared/renderMarks.ts'], { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob(['../../../../web/src/**/*.{ts,tsx,css,scss,html}', '!../../../../web/src/**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob(['../../../../api/src/**/*.{ts,css,html}'], { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob(['../../../../root/src/**/*.{ts,css,html}'], { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob(['../../../../scripts/**/*.{ts,mjs,sh}'], { query: '?raw', import: 'default', eager: true }),
  } as Record<string, string>

  it('finds the source files', () => {
    const paths = Object.keys(sources)
    expect(paths.length).toBeGreaterThan(50)
    expect(paths.some((p) => p.endsWith('govinfo/render.ts'))).toBe(true)
    expect(paths.some((p) => p.endsWith('claimLinks.ts'))).toBe(true)
    expect(paths.some((p) => p.endsWith('govinfo-text-corpus.ts'))).toBe(true)
    expect(paths.some((p) => /\.s?css$/.test(p))).toBe(true)
  })

  it('has no mark class and no section-label span written in any of them', () => {
    const offenders = Object.entries(sources)
      .filter(([, text]) => /fv-mark|>\s*(?:SECTION|SEC\.)\s*</.test(text))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })

  it('would catch a class written in a stylesheet, after a "//" on a line, or in a comment', () => {
    const spelled = /fv-mark|>\s*(?:SECTION|SEC\.)\s*</
    expect(spelled.test('.fv-mark-sec{color:red}')).toBe(true)
    expect(spelled.test("const u = 'https://example.org'; const c = 'fv-mark-sep'")).toBe(true)
    expect(spelled.test('// the fv-mark-sep class')).toBe(true)
  })
})
