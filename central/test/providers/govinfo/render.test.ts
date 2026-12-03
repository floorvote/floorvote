import { describe, it, expect } from 'vitest'
import { renderBillXml, checkTextPreserved, BillXmlError, MAX_XML_BYTES, type RenderReport } from '../../../src/providers/govinfo/render'
import { anyMarkPattern } from '../../../../shared/renderMarks'
import bill from '../../fixtures/govinfo/text/bill.xml?raw'
import resolution from '../../fixtures/govinfo/text/resolution.xml?raw'
import table from '../../fixtures/govinfo/text/table.xml?raw'
import amendsLaw from '../../fixtures/govinfo/text/amends-law.xml?raw'
import engrossedAmendment from '../../fixtures/govinfo/text/engrossed-amendment.xml?raw'
import amendsLawRendered from '../../fixtures/govinfo/text/amends-law.rendered.html?raw'

// GovInfo publishes each text version as XML in Congress's bill schema, and the
// renderer turns it into HTML a reader can use (#1101). Every fixture is invented
// prose in the real files' structure, never real bill text.

const FIXTURES = { bill, resolution, table, 'a bill that amends existing law': amendsLaw, 'an engrossed amendment': engrossedAmendment }

/** The text of an XML document, written independently of the renderer: tags, the prolog, and comments out, entities decoded. */
function xmlText(xml: string): string {
  return xml
    .replace(/<\?[\s\S]*?\?>/g, '').replace(/<!DOCTYPE[^>]*>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&amp;/g, '&')
}

/** The text of the HTML a reader would see, written independently of the renderer: the style block and tags out, entities decoded. */
function htmlText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&amp;/g, '&')
}

/** The page without the marks the renderer adds (quotation marks, heading punctuation, section labels), which the XML doesn't have. */
const withoutMarks = (html: string) => html.replace(anyMarkPattern, '')

const mark = (c: string) => `<span class="fv-mark">${c}</span>`
/** An inline quote as the renderer marks it: its quotation marks are text the XML doesn't have, in marks the check ignores. */
const quotedHtml = (open: string, text: string, close: string) => `<span class="fv-quote">${mark(open)}${text}${mark(close)}</span>`

const squash = (s: string) => s.replace(/\s+/g, '')

describe('every kind of text version renders, and keeps every word in order', () => {
  it.each(Object.entries(FIXTURES))('%s', (_name, xml) => {
    const html = renderBillXml(xml)
    // The words are the XML's, and only the quotation marks the renderer adds are besides.
    expect(squash(htmlText(html.replace(/<span class="fv-mark(?: [a-z-]+)?">[^<]*<\/span>/g, '')))).toBe(squash(xmlText(xml)))
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('renders a whole HTML document that is safe to show in a sandboxed frame with no scripts', () => {
    for (const xml of Object.values(FIXTURES)) {
      const html = renderBillXml(xml)
      expect(html.startsWith('<!doctype html>')).toBe(true)
      expect(html).toContain('<meta charset="utf-8">')
      expect(html).not.toMatch(/<script/i)
      expect(html).not.toMatch(/\son[a-z]+\s*=/i)
      expect(html).not.toMatch(/javascript:/i)
      expect(html).not.toMatch(/<(iframe|object|embed|link|img|a)\b/i)
    }
  })
})

describe('a bill', () => {
  const html = renderBillXml(bill)

  it('heads the document with its number, chamber, and official title', () => {
    expect(html).toMatch(/<h1[^>]*>H\. R\. 9001<\/h1>/)
    expect(html).toContain('IN THE HOUSE OF REPRESENTATIVES')
    expect(html).toMatch(/<p class="fv-official-title">To require each county election office to provide secure ballot drop boxes &amp; for other purposes\.<\/p>/)
  })

  it('shows a section\'s number and heading on a line of their own, and its text on the next', () => {
    expect(html).toMatch(/<div class="fv-level fv-section"><p class="fv-line"><span class="fv-mark fv-mark-sec">SEC\.<\/span> <span class="fv-enum">2\.<\/span> <span class="fv-header">Definitions<\/span><span class="fv-mark fv-mark-sep">\.<\/span><\/p><p class="fv-text">In this Act:<\/p>/)
  })

  it('nests subsections, paragraphs, and subparagraphs inside the section they belong to', () => {
    expect(html).toMatch(/fv-paragraph[\s\S]*?fv-subparagraph[\s\S]*?administers elections; and/)
    expect(html).toMatch(/<div class="fv-level fv-subparagraph"><p class="fv-line"><span class="fv-enum">\(A\)<\/span>/)
  })

  it('makes a title a heading, with its number and name', () => {
    expect(html).toMatch(/<h2 class="fv-heading"><span class="fv-enum">I<\/span> ?<span class="fv-header">Drop boxes<\/span><\/h2>/)
  })

  it('renders quoted terms as quotes, so the reader sees the quotation marks the printed bill has', () => {
    expect(html).toContain(quotedHtml('\u201c', 'Ballot Drop Box Access Act', '\u201d'))
  })

  it('renders the table of contents as a list of entries, each at its own level', () => {
    expect(html).toMatch(/<div class="fv-toc">/)
    expect(html).toMatch(/<div class="fv-toc-entry fv-toc-level-section">Sec\. 2\. Definitions\.<\/div>/)
    expect(html).toMatch(/<div class="fv-toc-entry fv-toc-level-title">TITLE I—Drop boxes<\/div>/)
  })

  it('renders continuation text as a paragraph of its own', () => {
    expect(html).toMatch(/<p class="fv-continuation-text">The Secretary shall publish the list each year\.<\/p>/)
  })

  it('shows the sponsor, cosponsor, and committee as plain text in the action line', () => {
    expect(html).toContain('Ms. Example')
    expect(html).toContain('Committee on House Administration')
  })

  it('puts the document\'s metadata where it reads as such, folded away', () => {
    expect(html).toMatch(/<details class="fv-metadata">/)
    expect(html).toContain('119 HR 9001 IH: Example Drop Box Access Act')
  })

  it('keeps an em dash written as a character reference', () => {
    expect(html).toContain('if the parish or borough—')
  })
})

describe('a resolution', () => {
  const html = renderBillXml(resolution)

  it('renders each whereas clause as a paragraph of its own, in the preamble', () => {
    expect(html).toMatch(/<div class="fv-preamble">\s*<p class="fv-whereas">Whereas poll workers serve more than 100,000 precincts each election;<\/p>/)
    expect(html.match(/class="fv-whereas"/g)).toHaveLength(3)
  })

  it('renders the resolved clause and its numbered paragraphs', () => {
    expect(html).toMatch(/That the House of Representatives—/)
    expect(html).toMatch(/<span class="fv-enum">\(2\)<\/span>/)
  })

  it('renders the attestation and the clerk', () => {
    expect(html).toContain('Passed the House of Representatives March 5, 2025.')
    expect(html).toContain('Example Clerk,')
  })
})

describe('a bill with a table', () => {
  const html = renderBillXml(table)

  it('renders a real table, with the heading rows as header cells and the others as data cells', () => {
    expect(html).toMatch(/<table class="fv-table">/)
    expect(html).toMatch(/<thead>[\s\S]*<th[^>]*>(?:<b>)?County size(?:<\/b>)?<\/th>[\s\S]*<\/thead>/)
    expect(html).toMatch(/<tbody>[\s\S]*<td[^>]*>Fewer than 10,000 voters<\/td>/)
  })

  it('spans a heading over the columns it covers, and over the rows it covers', () => {
    expect(html).toMatch(/<th colspan="2"[^>]*>(?:<b>)?Grant(?:<\/b>)?<\/th>/)
    expect(html).toMatch(/<th rowspan="2"[^>]*>(?:<b>)?County size(?:<\/b>)?<\/th>/)
  })

  it('keeps every cell\'s figure, with a dollar sign and an ampersand escaped', () => {
    expect(html).toContain('$25,000')
    expect(html).toContain('$100,000 &amp; up')
  })

  it('aligns a cell the way the bill does, with a class and not a style', () => {
    expect(html).toMatch(/<td class="fv-align-right">\$5,000<\/td>/)
  })

  it('puts a table inside a section\'s text without losing the text after it', () => {
    expect(html).toContain('Source: invented example.')
  })
})

describe('a bill that amends existing law', () => {
  const html = renderBillXml(amendsLaw)

  it('renders the text it inserts as a quoted block, indented, with its own structure', () => {
    expect(html).toMatch(/<blockquote class="fv-quoted-block">[\s\S]*<span class="fv-enum">\(g\)<\/span> ?<span class="fv-header">Signature verification<\/span>/)
  })

  it('keeps a quoted block\'s closing punctuation after it', () => {
    expect(html).toContain(`<p class="fv-after-quoted-block">${mark('\u201d')}.</p></blockquote>`)
  })

  it('nests a quoted block inside a quoted block', () => {
    expect(html.match(/<blockquote/g)).toHaveLength(2)
    expect(html).toMatch(/<blockquote class="fv-quoted-block">[\s\S]*<blockquote class="fv-quoted-block">[\s\S]*Nested quoted text appears here\.[\s\S]*<\/blockquote>[\s\S]*<\/blockquote>/)
  })

  it('renders the words a bill strikes and inserts as quotes', () => {
    expect(html).toContain(`striking ${quotedHtml('\u201c', 'Sec. 301. Standards.', '\u201d')} and inserting ${quotedHtml('\u201c', 'Sec. 301. Standards; signature verification.', '\u201d')}`)
  })

  it('renders an act name and a citation as the plain words they are, with no link', () => {
    expect(html).toContain('(52 U.S.C. 21081)')
    expect(html).not.toMatch(/<a\b/)
  })
})

describe('an engrossed amendment', () => {
  const html = renderBillXml(engrossedAmendment)

  it('renders the amendment\'s instruction and the text it inserts', () => {
    expect(html).toMatch(/<p class="fv-amendment-instruction">Strike all after the first word, and insert the following:<\/p>/)
    expect(html).toMatch(/<div class="fv-amendment-block">[\s\S]*The Secretary may make example grants\./)
  })

  it('renders the chamber and date it was agreed', () => {
    expect(html).toContain('IN THE SENATE OF THE UNITED STATES')
    expect(html).toContain('July 1, 2025.')
  })

  it('names the document kind in its outer class', () => {
    expect(html).toMatch(/<div class="fv-doc fv-amendment-doc">/)
  })
})

describe('an element the renderer doesn\'t know', () => {
  const wrap = (inner: string) => `<?xml version="1.0"?>\n<!DOCTYPE bill PUBLIC "-//US Congress//DTDs/bill.dtd//EN" "bill.dtd">\n<bill><legis-body><section><enum>1.</enum><header>Heading</header><text>${inner}</text></section></legis-body></bill>`

  it('renders its text in place, so no word is dropped', () => {
    const html = renderBillXml(wrap('Before <novel-element kind="x">middle words</novel-element> after.'))
    expect(htmlText(html)).toContain('Before middle words after.')
  })

  it('renders the known elements inside it as it would anywhere else', () => {
    const html = renderBillXml(wrap('A <novel-element>holds <quote>a quote</quote></novel-element>.'))
    expect(html).toContain(quotedHtml('\u201c', 'a quote', '\u201d'))
  })

  it('renders an unknown block-sized element between sections without losing its text', () => {
    const xml = '<bill><legis-body><section><enum>1.</enum><text>One.</text></section><mystery-block>Between sections.</mystery-block><section><enum>2.</enum><text>Two.</text></section></legis-body></bill>'
    const html = renderBillXml(xml)
    expect(squash(htmlText(withoutMarks(html)))).toBe(squash(xmlText(xml)))
    expect(htmlText(html).indexOf('Between sections.')).toBeGreaterThan(htmlText(html).indexOf('One.'))
    expect(htmlText(html).indexOf('Between sections.')).toBeLessThan(htmlText(html).indexOf('Two.'))
  })

  it('reports the unknown element by name, and counts every element it saw', () => {
    const report: RenderReport = { elements: {}, unknown: [] }
    renderBillXml(wrap('Before <novel-element>middle</novel-element> <novel-element>again</novel-element>.'), report)
    expect(report.unknown).toEqual(['novel-element'])
    expect(report.elements['novel-element']).toBe(2)
    expect(report.elements.section).toBe(1)
    expect(report.elements.bill).toBe(1)
  })

  it('reports no unknown element for a bill made of known ones', () => {
    for (const xml of Object.values(FIXTURES)) {
      const report: RenderReport = { elements: {}, unknown: [] }
      renderBillXml(xml, report)
      expect(Object.keys(report.elements).length).toBeGreaterThan(5)
      expect(report.unknown).toEqual([])
    }
  })

  it('never lets an element\'s name or attributes reach the markup', () => {
    const html = renderBillXml(wrap('Hi <script type="x" onload="alert(1)">evil()</script><img src="x" onerror="alert(2)"/> there'))
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/<img/i)
    expect(html).not.toMatch(/onerror|onload/i)
    expect(htmlText(html)).toContain('Hi evil() there')
  })
})

// The elements the 119th Congress's corpus run (scripts/govinfo-text-corpus.ts) found that had no structure of their
// own, and that read badly as run-on text: each is invented prose in the real element's place.
describe('elements the corpus run found, which now have structure', () => {
  const doc = (body: string) => `<bill><metadata></metadata><form><distribution-code>IV</distribution-code>${body}</form><legis-body><section><enum>1.</enum><header>Heading</header><text>Text.</text></section></legis-body></bill>`
  const rendered = (xml: string) => {
    const report: RenderReport = { elements: {}, unknown: [] }
    const html = renderBillXml(xml, report)
    return { html, report }
  }

  it('puts the calendar line, the associated document, and each action instruction on a line of their own', () => {
    const { html, report } = rendered(doc('<calendar display="yes">Union Calendar No. 12</calendar><associated-doc role="report">[Report No. 119–7]</associated-doc><action><action-desc>Reported.</action-desc><action-instruction>Strike all after the enacting clause.</action-instruction><action-instruction>See the bill as introduced.</action-instruction></action>'))
    expect(html).toContain('<p class="fv-calendar">Union Calendar No. 12</p>')
    expect(html).toContain('<p class="fv-associated-doc">[Report No. 119–7]</p>')
    expect(html).toContain('<p class="fv-action-instruction">Strike all after the enacting clause.</p>')
    expect(html).toContain('<p class="fv-action-instruction">See the bill as introduced.</p>')
    expect(report.unknown).toEqual([])
  })

  it('renders a list as a list, and its items as items', () => {
    const xml = '<bill><legis-body><section><enum>1.</enum><text>The levels are:</text><list list-type="none"><list-item>Year one: $1.</list-item><list-item>Year two: $2.</list-item></list></section></legis-body></bill>'
    const { html, report } = rendered(xml)
    expect(html).toContain('<ul class="fv-list"><li class="fv-list-item">Year one: $1.</li><li class="fv-list-item">Year two: $2.</li></ul>')
    expect(report.unknown).toEqual([])
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('marks an added phrase and a deleted phrase, and keeps the words of both', () => {
    const xml = '<bill><legis-body><section><enum>1.</enum><header>Patents<deleted-phrase reported-display-style="strikethrough">; Old Fund</deleted-phrase></header><text>On page 4, insert <added-phrase reported-display-style="italic">Division H</added-phrase>.</text></section></legis-body></bill>'
    const { html, report } = rendered(xml)
    expect(html).toContain('<del class="fv-deleted-phrase">; Old Fund</del>')
    expect(html).toContain('<ins class="fv-added-phrase">Division H</ins>')
    expect(report.unknown).toEqual([])
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('renders a committee appointment and a rules clause as numbered parts, with the header and text in one line', () => {
    const xml = '<resolution><resolution-body><committee-appointment-paragraph><header>Committee on Agriculture:</header><text>Mr. Example.</text></committee-appointment-paragraph><rules-clause><enum>22.</enum><text>A Member may not do a thing.</text></rules-clause></resolution-body></resolution>'
    const { html, report } = rendered(xml)
    expect(html).toMatch(/<div class="fv-level fv-committee-appointment-paragraph"><p class="fv-line"><span class="fv-header">Committee on Agriculture:<\/span>/)
    expect(html).toMatch(/<div class="fv-level fv-rules-clause"><p class="fv-line"><span class="fv-enum">22\.<\/span>/)
    expect(report.unknown).toEqual([])
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('renders a title amendment, a table title, and a quoted table-of-contents entry', () => {
    const xml = '<bill><legis-body><section><enum>1.</enum><text>Text.</text></section></legis-body><title-amends><official-title-amendment>Amend the title so as to read: <quote>A bill.</quote>.</official-title-amendment></title-amends><table><ttitle><bold>Army</bold></ttitle><tgroup cols="1"><colspec colname="c1"/><tbody><row><entry>1</entry></row></tbody></tgroup></table><toc><toc-quoted-entry><toc-entry level="section">Sec. 1. Short title.</toc-entry></toc-quoted-entry></toc></bill>'
    const { html, report } = rendered(xml)
    expect(html).toContain(`<p class="fv-official-title-amendment">Amend the title so as to read: ${quotedHtml('\u201c', 'A bill.', '\u201d')}.</p>`)
    expect(html).toContain('<p class="fv-ttitle"><b>Army</b></p>')
    expect(html).toContain('fv-toc-quoted-entry')
    expect(report.unknown).toEqual([])
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('reads an inline target, and an empty editorial note, as the words around them', () => {
    const xml = '<bill><legis-body><section><enum>1.</enum><header>Heading<editorial></editorial></header><text>See section <target>3301</target> now.</text></section></legis-body></bill>'
    const { html, report } = rendered(xml)
    expect(htmlText(html)).toContain('See section 3301 now.')
    expect(report.unknown).toEqual([])
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('renders the House rules\' own levels as numbered parts, and a clause\'s header before its number', () => {
    const xml = '<resolution><resolution-body><rules-clause><rules-clause-header>Proxy voting</rules-clause-header><enum>4.</enum><rules-paragraph><enum>(a)</enum><text>A rule.</text><rules-subparagraph><enum>(1)</enum><text>Sub.</text><rules-subdivision><enum>(A)</enum><text>Div.</text><rules-item><enum>(i)</enum><text>Item.</text></rules-item></rules-subdivision></rules-subparagraph></rules-paragraph></rules-clause></resolution-body></resolution>'
    const { html, report } = rendered(xml)
    expect(report.unknown).toEqual([])
    expect(html).toContain('<span class="fv-header">Proxy voting</span>')
    expect(html).toMatch(/fv-rules-paragraph[\s\S]*fv-rules-subparagraph[\s\S]*fv-rules-subdivision[\s\S]*fv-rules-item/)
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('keeps a legislative comment\'s words, set apart from the text around them', () => {
    const xml = '<bill><legis-body><section><enum>1.</enum><text>Strike it.<legis-comment display="no">currently 17(f)</legis-comment></text></section></legis-body></bill>'
    const { html, report } = rendered(xml)
    expect(report.unknown).toEqual([])
    expect(html).toContain('<span class="fv-legis-comment">currently 17(f)</span>')
    expect(checkTextPreserved(xml, html)).toBeNull()
  })
})

// Printed bills show quotation marks the XML leaves to the stylesheet (GPO's billres.xsl): a quote is in double marks,
// or single marks inside a quoted block or another quote; a quoted block opens a mark on each of its numbered parts and
// closes with one before its trailing punctuation. The renderer adds them as text, in `fv-mark` spans that the
// text-preservation check strips, so a reader (and the summary model that reads the text) sees what the print shows.
describe('the punctuation after a heading, as the printed bill has it', () => {
  /** The words a reader sees, with their spacing, and a space where a paragraph ends. */
  const words = (xml: string) => htmlText(renderBillXml(xml).replace(/<\/(p|h\d)>/g, ' ')).replace(/\s+/g, ' ')
  const doc = (inner: string) => `<bill><legis-body>${inner}</legis-body></bill>`

  it('puts a period and an em dash after a subsection\'s heading, and runs its text on from there', () => {
    const xml = doc('<section><enum>1.</enum><text>Words.</text><subsection><enum>(a)</enum><header>In general</header><text>Each county shall act.</text></subsection></section>')
    expect(words(xml)).toContain('(a) In general.\u2014Each county shall act.')
    expect(checkTextPreserved(xml, renderBillXml(xml))).toBeNull()
  })

  it('does the same at every level below a section', () => {
    for (const level of ['paragraph', 'subparagraph', 'clause', 'subclause', 'item', 'subitem']) {
      const xml = doc(`<section><enum>1.</enum><text>Words.</text><${level}><enum>(x)</enum><header>A heading</header><text>The text.</text></${level}></section>`)
      expect(words(xml)).toContain('(x) A heading.\u2014The text.')
    }
  })

  it('ends a heading with no text of its own, only parts under it, the same way', () => {
    const xml = doc('<section><enum>1.</enum><text>Words.</text><subsection><enum>(b)</enum><header>Exceptions</header><paragraph><enum>(1)</enum><text>One.</text></paragraph></subsection></section>')
    expect(words(xml)).toContain('(b) Exceptions.\u2014 (1) One.')
    expect(renderBillXml(xml)).toContain('<p class="fv-line"><span class="fv-enum">(b)</span> <span class="fv-header">Exceptions</span><span class="fv-mark fv-mark-sep">.\u2014</span></p>')
  })

  it('puts a period after a section\'s heading, with the text on a line of its own below it', () => {
    const xml = doc('<section><enum>3.</enum><header>Rule of construction</header><text>Nothing in this Act shall apply.</text></section>')
    const html = renderBillXml(xml)
    expect(words(xml)).toContain('3. Rule of construction. Nothing in this Act shall apply.')
    expect(html).toContain('<span class="fv-header">Rule of construction</span><span class="fv-mark fv-mark-sep">.</span></p><p class="fv-text">Nothing in this Act shall apply.</p>')
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('keeps the parts under a section after its text', () => {
    const xml = doc('<section><enum>3.</enum><header>Rules</header><text>In this section:</text><subsection><enum>(a)</enum><text>One.</text></subsection></section>')
    expect(renderBillXml(xml)).toMatch(/<p class="fv-text">In this section:<\/p><div class="fv-level fv-subsection">/)
  })

  it('adds no second period to a heading that ends in one, and nothing to one that ends in other punctuation', () => {
    expect(words(doc('<section><enum>1.</enum><text>W.</text><subsection><enum>(a)</enum><header>In general.</header><text>Text.</text></subsection></section>'))).toContain('(a) In general.\u2014Text.')
    expect(words(doc('<section><enum>1.</enum><header>Definitions.</header><text>Text.</text></section>'))).toContain('1. Definitions. Text.')
    expect(words(doc('<section><enum>1.</enum><text>W.</text><subsection><enum>(a)</enum><header>Requirements:</header><text>Text.</text></subsection></section>'))).toContain('(a) Requirements: Text.')
    expect(words(doc('<section><enum>1.</enum><text>W.</text><subsection><enum>(a)</enum><header>In general\u2014</header><text>Text.</text></subsection></section>'))).toContain('(a) In general\u2014Text.')
  })

  it('spaces a number from its heading, or its text, with a real space, though the XML has none', () => {
    expect(words(doc('<section><enum>1.</enum><text>W.</text><subsection><enum>(a)</enum><header>In general</header><text>T.</text></subsection></section>'))).toContain('(a) In general')
    expect(words(doc('<section><enum>1.</enum><text>W.</text><subsection><enum>(c)</enum><text>Plain text.</text></subsection></section>'))).toContain('(c) Plain text.')
  })

  it('punctuates a heading inside a quoted block the same way, after its opening mark', () => {
    const xml = doc('<section><enum>1.</enum><text>Insert:</text><quoted-block><subsection><enum>(g)</enum><header>Signature verification</header><text>Each official shall verify.</text></subsection></quoted-block></section>')
    expect(words(xml)).toContain('\u201c(g) Signature verification.\u2014Each official shall verify.')
    expect(checkTextPreserved(xml, renderBillXml(xml))).toBeNull()
  })

  it('leaves a House rules clause\'s header, which comes before its number, unpunctuated', () => {
    const xml = '<resolution><resolution-body><rules-clause><rules-clause-header>Proxy voting</rules-clause-header><enum>4.</enum><text>A rule.</text></rules-clause></resolution-body></resolution>'
    expect(words(xml)).toContain('Proxy voting 4. A rule.')
  })

  it('leaves a committee appointment\'s heading, which ends in a colon, as it is', () => {
    const xml = '<resolution><resolution-body><committee-appointment-paragraph><header>Committee on Agriculture:</header><text>Mr. Example.</text></committee-appointment-paragraph></resolution-body></resolution>'
    expect(words(xml)).toContain('Committee on Agriculture: Mr. Example.')
  })

  // Found by the corpus run: an appropriations heading's text was taken as the heading's own and dropped.
  it('keeps the text after a division\'s heading, as in an appropriations act', () => {
    const xml = '<bill><legis-body><title><enum>I</enum><header>Department of Agriculture</header><appropriations-small><header>Rural health</header><text>For an additional amount, $1,000.</text></appropriations-small></title></legis-body></bill>'
    const html = renderBillXml(xml)
    expect(words(xml)).toContain('Rural health For an additional amount, $1,000.')
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('draws the dash as text, not with the stylesheet', () => {
    expect(renderBillXml(bill)).not.toContain('::after{content:" \\2014 "}')
  })
})

describe('the prefix the printed bill puts before a section\'s number', () => {
  const doc = (inner: string) => `<bill><legis-body>${inner}</legis-body></bill>`
  /** The words a reader sees, with their spacing, and a space where a paragraph ends. */
  const words = (xml: string) => htmlText(renderBillXml(xml).replace(/<\/(p|h\d)>/g, ' ')).replace(/\s+/g, ' ')
  /** The label as the renderer marks it, up to the number's span. */
  const prefix = (text: string, cls = 'fv-mark-sec') => `<span class="fv-mark ${cls}">${text}</span> <span class="fv-enum">`

  // The printed bill (checked against GovInfo's text and PDF of H.R. 5371, H.R. 1968, S. 1071, and an introduced
  // Senate bill) opens the bill's first section "SECTION 1." and the rest "SEC. n.", whatever title or division they are in.
  it('labels the first section of the bill "SECTION", and the sections after it "SEC."', () => {
    const html = renderBillXml(bill)
    expect(html).toContain(`<p class="fv-line">${prefix('SECTION')}1.</span>`)
    expect(html).toContain(`<p class="fv-line">${prefix('SEC.')}2.</span>`)
  })

  it('reads as the printed bill does once the marks are text: "SECTION 1. Short title" and "SEC. 2. Definitions"', () => {
    const text = words(bill)
    expect(text).toContain('SECTION 1. Short title; table of contents.')
    expect(text).toContain('SEC. 2. Definitions.')
  })

  it('keeps a real space between the label and the number, outside the mark', () => {
    expect(renderBillXml(bill)).toContain('fv-mark-sec">SEC.</span> <span class="fv-enum">2.')
  })

  it('does not restart in a title or a division: a section there is "SEC." with the number the bill gives it', () => {
    const html = renderBillXml(bill)
    expect(html).toContain(`<p class="fv-line">${prefix('SEC.')}101.</span>`)
    expect(html).not.toContain('SECTION</span> <span class="fv-enum">101.')
    const xml = doc('<division><enum>A</enum><header>One</header><section section-type="section-one"><enum>1.</enum><header>First</header><text>Words.</text></section><section><enum>2.</enum><header>Second</header><text>More.</text></section></division><division><enum>B</enum><header>Two</header><section><enum>101.</enum><header>Third</header><text>Even more.</text></section></division>')
    const text = words(xml)
    expect(text).toContain('SECTION 1. First.')
    expect(text).toContain('SEC. 2. Second.')
    expect(text).toContain('SEC. 101. Third.')
  })

  it('labels a section inside a quoted block "SEC." too, after the block\'s opening quotation mark', () => {
    const xml = doc('<section section-type="section-one"><enum>1.</enum><header>Amendment</header><text>Insert:</text><quoted-block><section><enum>17.</enum><header>Leasing of parcels</header><text>The Secretary shall lease.</text></section></quoted-block></section>')
    const html = renderBillXml(xml)
    expect(html).toContain(`<p class="fv-line"><span class="fv-mark">“</span>${prefix('SEC.')}17.</span>`)
    expect(words(xml)).toContain('“SEC. 17. Leasing of parcels.')
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('labels a quoted section "SECTION" when the XML marks it as a first section, as the printed bill does', () => {
    const xml = doc('<section><enum>3.</enum><header>Substitute</header><text>Strike all and insert:</text><quoted-block><section section-type="section-one"><enum>1.</enum><header>Findings</header><text>Congress finds.</text></section></quoted-block></section>')
    expect(renderBillXml(xml)).toContain(`${prefix('SECTION')}1.</span>`)
  })

  it('goes by the XML marking the first section, not by the number: a first section numbered otherwise is still "SECTION"', () => {
    const xml = doc('<section section-type="section-one"><enum>7301.</enum><header>Credentials</header><text>Words.</text></section><section><enum>1.</enum><header>Not first</header><text>Words.</text></section>')
    const text = words(xml)
    expect(text).toContain('SECTION 7301. Credentials.')
    expect(text).toContain('SEC. 1. Not first.')
  })

  it('prints a section with no heading as "Sec.", and a first section with no heading as "Section", in the mixed case the printed bill uses', () => {
    const xml = doc('<section section-type="section-one"><enum>1.</enum><text>This Act may be cited as the Example Act.</text></section><section><enum>101.</enum><text display-inline="yes-display-inline">Such amounts as may be necessary.</text></section>')
    const html = renderBillXml(xml)
    expect(html).toContain(`${prefix('Section', 'fv-mark-sec-run')}1.</span>`)
    expect(html).toContain(`${prefix('Sec.', 'fv-mark-sec-run')}101.</span>`)
    expect(words(xml)).toContain('Section 1. This Act may be cited')
    expect(words(xml)).toContain('Sec. 101. Such amounts')
    expect(checkTextPreserved(xml, html)).toBeNull()
  })

  it('adds nothing to a section that has no number', () => {
    const xml = doc('<section section-type="undesignated-section"><text>The following sums are hereby appropriated.</text></section>')
    expect(renderBillXml(xml)).not.toContain('<span class="fv-mark fv-mark-sec')
    expect(checkTextPreserved(xml, renderBillXml(xml))).toBeNull()
  })

  it('adds nothing to a numbered part below a section, or to a title\'s number', () => {
    const html = renderBillXml(bill)
    expect(html).not.toMatch(/fv-mark-sec[^>]*>[^<]*<\/span> <span class="fv-enum">\(/)
    expect(html).toMatch(/<h2 class="fv-heading"><span class="fv-enum">I<\/span>/)
  })

  it('makes the label a mark, so the text the check compares is still only the XML\'s', () => {
    for (const xml of [bill, amendsLaw]) {
      const html = renderBillXml(xml)
      expect(html).toContain('<span class="fv-mark fv-mark-sec">SEC.</span>')
      expect(checkTextPreserved(xml, html)).toBeNull()
    }
  })

  it('still fails the check when a section\'s own words are dropped beside the label', () => {
    const html = renderBillXml(bill).replace('Duty to provide drop boxes', '')
    expect(checkTextPreserved(bill, html)).not.toBeNull()
  })

  it('does not let a label written in the XML\'s own text hide words from the check', () => {
    const xml = doc('<section><enum>1.</enum><header>Heading</header><text>&lt;span class="fv-mark fv-mark-sec"&gt;SEC.&lt;/span&gt; hidden</text></section>')
    expect(checkTextPreserved(xml, renderBillXml(xml))).toBeNull()
    expect(checkTextPreserved(xml, renderBillXml(xml).replace('hidden', ''))).not.toBeNull()
  })
})

// The printed bill sets a section's heading and a title's or division's in capitals, and the headings below them (a
// subsection's, a part's or chapter's) and the "Sec." of a section with no heading in small capitals. All of it is
// `font-variant: small-caps` here, never `text-transform`, because Chrome and Safari copy transformed text in its
// transformed case, and small caps keep the XML's case in what is copied. A subtitle's heading is bold mixed case in print.
describe('the capitals and small capitals of the printed bill\'s headings', () => {
  const style = /<style>([\s\S]*?)<\/style>/.exec(renderBillXml(bill))![1]
  /** The declarations of the first rule whose selector list contains `selector`. */
  const rule = (selector: string): string => {
    for (const m of style.matchAll(/([^{}]+)\{([^}]*)\}/g)) if (m[1].split(',').includes(selector)) return m[2]
    return ''
  }

  it('sets the label a section with no heading has in small capitals, with CSS and not by changing its text', () => {
    expect(rule('.fv-mark-sec-run')).toContain('font-variant:small-caps')
  })

  it('sets the headings of a section and below it in small capitals', () => {
    expect(rule('.fv-line .fv-header')).toContain('font-variant:small-caps')
  })

  it('sets a title\'s or division\'s heading, and a part\'s or chapter\'s, in small capitals', () => {
    expect(rule('h2.fv-heading')).toContain('font-variant:small-caps')
    expect(rule('.fv-part>.fv-heading')).toContain('font-variant:small-caps')
    expect(rule('.fv-chapter>.fv-heading')).toContain('font-variant:small-caps')
  })

  it('leaves a subtitle\'s heading as it is, which the printed bill sets in bold mixed case', () => {
    for (const sel of ['h3.fv-heading', 'h4.fv-heading', '.fv-subtitle>.fv-heading']) expect(rule(sel)).not.toContain('small-caps')
  })

  it('leaves a section quoted into the U.S. Code in mixed case', () => {
    expect(rule('.fv-section-usc>.fv-line .fv-header')).toContain('font-variant:normal')
  })

  it('never changes case with text-transform, so copied text keeps the XML\'s case', () => {
    expect(style).not.toContain('text-transform')
  })

  it('leaves the XML\'s case in the page\'s text', () => {
    const html = renderBillXml(bill)
    expect(html).toContain('<span class="fv-header">Definitions</span>')
    expect(html).toContain('<span class="fv-header">Drop boxes</span>')
  })
})

describe('a section with an empty number, as a resolution\'s operative section has', () => {
  const doc = (inner: string) => `<resolution><resolution-body>${inner}</resolution-body></resolution>`
  const noLabel = (xml: string) => {
    const html = renderBillXml(xml)
    expect(html).not.toContain('<span class="fv-mark fv-mark-sec')
    expect(checkTextPreserved(xml, html)).toBeNull()
    return html
  }

  it('gets no label, for an empty element in any spelling, with or without the XML marking it undesignated', () => {
    for (const enumXml of ['<enum/>', '<enum></enum>', '<enum> </enum>']) {
      noLabel(doc(`<section section-type="undesignated-section" display-inline="yes-display-inline">${enumXml}<text>That Congress—</text></section>`))
      noLabel(doc(`<section>${enumXml}<text>That Congress—</text></section>`))
    }
  })

  it('gets no label when a heading follows the empty number, and the heading is kept', () => {
    const html = noLabel(doc('<section section-type="undesignated-section"><enum/><header>Disapproval</header><text>That Congress disapproves.</text></section>'))
    expect(html).toContain('Disapproval')
  })

  it('leaves no line of only a label above the text', () => {
    expect(noLabel(doc('<section section-type="undesignated-section"><enum/><text>That Congress—</text></section>'))).toContain('That Congress')
  })
})

describe('a section quoted into the U.S. Code, which print opens with a section sign', () => {
  const doc = (inner: string) => `<bill><legis-body><section section-type="section-one"><enum>1.</enum><header>Amendment</header><text>Insert:</text>${inner}</section></legis-body></bill>`
  const usc = (inner: string, attrs = 'style="USC"') => `<quoted-block ${attrs}>${inner}</quoted-block>`
  const sec = '<section><enum>50924.</enum><header>Space launch fees</header><text>The Secretary shall set fees.</text></section>'
  const words = (xml: string) => htmlText(renderBillXml(xml).replace(/<\/(p|h\d)>/g, ' ')).replace(/\s+/g, ' ')

  it('labels it with a section sign, as a mark, and a real space before the number', () => {
    const html = renderBillXml(doc(usc(sec)))
    expect(html).toContain('<span class="fv-mark fv-mark-usc">§</span> <span class="fv-enum">50924.</span>')
    expect(html).not.toContain('fv-mark-sec">SEC.</span> <span class="fv-enum">50924.')
  })

  it('reads as the printed bill does, § 50924. and its heading, with no period after the heading', () => {
    expect(words(doc(usc(sec)))).toContain('“§ 50924. Space launch fees The Secretary shall set fees.')
  })

  it('marks the section so its heading is not set in capitals', () => {
    expect(renderBillXml(doc(usc(sec)))).toContain('<div class="fv-level fv-section fv-section-usc">')
  })

  it('does the same for a quoted block the XML styles as a codification, and for one with no heading', () => {
    expect(renderBillXml(doc(usc(sec, 'style="other" other-style="codification-quoted"')))).toContain('fv-mark-usc">§</span>')
    expect(renderBillXml(doc(usc('<section><enum>12.</enum><text>Plain.</text></section>')))).toContain('fv-mark-usc">§</span> <span class="fv-enum">12.</span>')
  })

  it('leaves the other styles of quoted block with "SEC." in capitals', () => {
    for (const attrs of ['style="OLC"', 'style="traditional"', 'style="other" other-style="something-else"', '']) {
      const html = renderBillXml(doc(usc(sec, attrs)))
      expect(html, attrs).toContain('fv-mark-sec">SEC.</span> <span class="fv-enum">50924.</span>')
      expect(html, attrs).not.toContain('fv-mark-usc')
    }
  })

  it('goes by the nearest quoted block: an OLC block inside a USC block, and a section after one, are "SEC."', () => {
    const inner = usc(`<section><enum>9.</enum><header>Outer</header><text>Text.</text></section>${usc(sec, 'style="OLC"')}`)
    const html = renderBillXml(`<bill><legis-body><section><enum>2.</enum><header>First</header><text>Words.</text>${inner}</section><section><enum>3.</enum><header>After</header><text>More.</text></section></legis-body></bill>`)
    expect(html).toContain('fv-mark-usc">§</span> <span class="fv-enum">9.</span>')
    expect(html).toContain('fv-mark-sec">SEC.</span> <span class="fv-enum">50924.</span>')
    expect(html).toContain('fv-mark-sec">SEC.</span> <span class="fv-enum">3.</span>')
  })

  it('keeps every word, so the check passes', () => {
    const xml = doc(usc(sec))
    expect(checkTextPreserved(xml, renderBillXml(xml))).toBeNull()
  })
})

describe('quotation marks', () => {
  /** The words a reader sees, marks included. */
  const read = (xml: string) => squash(htmlText(renderBillXml(xml)))
  const body = (inner: string) => `<bill><legis-body><section><enum>1.</enum><text>${inner}</text></section></legis-body></bill>`

  it('puts curly double quotes around a quote, so an amendment reads striking "A" and inserting "B"', () => {
    expect(read(body('by striking <quote>A</quote> and inserting <quote>B</quote>.'))).toContain('bystriking\u201cA\u201dandinserting\u201cB\u201d.')
  })

  it('shows the marks of the amends-law fixture, in the text a reader and the model see', () => {
    const text = read(amendsLaw)
    expect(text).toContain('striking\u201cSec.301.Standards.\u201dandinserting\u201cSec.301.Standards;signatureverification.\u201d.')
    expect(text).toContain('citedasthe\u201cSignatureVerificationAct\u201d.')
  })

  it('uses single marks for a quote inside a quote', () => {
    expect(read(body('<quote>outer <quote>inner</quote> end</quote>'))).toContain('\u201couter\u2018inner\u2019end\u201d')
  })

  it('uses single marks for a quote or a term inside a quoted block', () => {
    const text = read('<bill><legis-body><section><enum>1.</enum><text>Add:</text><quoted-block><paragraph><enum>(a)</enum><text>The <term>county</term> means <quote>a place</quote>.</text></paragraph></quoted-block></section></legis-body></bill>')
    expect(text).toContain('\u2018county\u2019means\u2018aplace\u2019')
  })

  it('puts double marks on a term outside a quoted block', () => {
    expect(read(body('In this Act, the term <term>county</term> means a place.'))).toContain('theterm\u201ccounty\u201dmeans')
  })

  it('opens a quoted block\'s numbered parts with a mark, and closes the block before its trailing punctuation', () => {
    const text = read(amendsLaw)
    expect(text).toContain('\u201c(g)Signatureverification')
    expect(text).toContain('\u201c(1)Requirement')
    expect(text).toContain('\u201c(2)Cureperiod')
    expect(text).toMatch(/\u2018\(i\)Nestedquotedtextappearshere\.\u2019;/)
    expect(text).toMatch(/signaturesdonotmatch\.[\s\S]*\u201d\./)
  })

  it('opens a quoted block that has no numbered part with a mark of its own, and closes it', () => {
    const text = read('<bill><legis-body><section><enum>1.</enum><text>Insert:</text><quoted-block><text>Plain words.</text><after-quoted-block>.</after-quoted-block></quoted-block></section></legis-body></bill>')
    expect(text).toContain('\u201cPlainwords.\u201d.')
  })

  it('leaves the opening mark off a numbered part that runs into the text before it (display-inline), and opens the block instead', () => {
    const text = read('<bill><legis-body><section><enum>1.</enum><text>Insert:</text><quoted-block><paragraph display-inline="yes-display-inline"><enum>(a)</enum><text>Words.</text></paragraph><after-quoted-block>.</after-quoted-block></quoted-block></section></legis-body></bill>')
    expect(text.match(/\u201c/g)).toHaveLength(1)
    expect(text).toContain('\u201c(a)Words.')
  })

  it('wraps each mark in a span the check ignores, and the check passes on every fixture', () => {
    for (const xml of Object.values(FIXTURES)) {
      const html = renderBillXml(xml)
      if (xml.includes('<quote>')) expect(html).toContain('class="fv-mark"')
      expect(checkTextPreserved(xml, html)).toBeNull()
    }
  })

  it('still fails the check on a dropped word, a duplicated word, or a word added inside a mark span\'s neighbour', () => {
    const html = renderBillXml(amendsLaw)
    expect(checkTextPreserved(amendsLaw, html.replace('Cure period', 'Period'))).toEqual(expect.stringMatching(/\S/))
    expect(checkTextPreserved(amendsLaw, html.replace('Cure period', 'Cure Cure period'))).toEqual(expect.stringMatching(/\S/))
    expect(checkTextPreserved(amendsLaw, html.replace('striking ', 'striking not '))).toEqual(expect.stringMatching(/\S/))
  })

  it('does not let a mark span written into the XML\'s own text hide words from the check', () => {
    const xml = '<bill><legis-body><section><enum>1.</enum><text>Hello &lt;span class="fv-mark"&gt;hidden&lt;/span&gt; there.</text></section></legis-body></bill>'
    const html = renderBillXml(xml)
    expect(checkTextPreserved(xml, html)).toBeNull()
    expect(checkTextPreserved(xml, html.replace('hidden', ''))).toEqual(expect.stringMatching(/\S/))
  })
})

describe('text that looks like markup', () => {
  it('is escaped wherever it appears, so it shows as the characters it is', () => {
    const xml = '<bill><legis-body><section><enum>1.</enum><text>Use &lt;script&gt;alert(1)&lt;/script&gt; and <![CDATA[<img src=x onerror=alert(2)>]]> &amp; &quot;quotes&quot; &apos;too&apos;.</text></section></legis-body></bill>'
    const html = renderBillXml(xml)
    expect(html).not.toMatch(/<script|<img/i)
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;')
    expect(htmlText(html)).toContain('Use <script>alert(1)</script> and <img src=x onerror=alert(2)> & "quotes" \'too\'.')
  })

  it('is escaped in a table cell, and in the metadata', () => {
    const xml = '<bill><metadata><dublinCore><dc:title>a &lt;b&gt; title</dc:title></dublinCore></metadata><legis-body><table><tgroup cols="1"><tbody><row><entry>&lt;i&gt;cell&lt;/i&gt;</entry></row></tbody></tgroup></table></legis-body></bill>'
    const html = renderBillXml(xml)
    expect(html).not.toMatch(/<b>|<i>/)
    expect(html).toContain('a &lt;b&gt; title')
    expect(html).toContain('&lt;i&gt;cell&lt;/i&gt;')
  })

  it('keeps text that holds non-ASCII characters, controls the parser would drop, and astral characters', () => {
    const xml = '<bill><legis-body><section><enum>1.</enum><text>Veterans’ Affairs — Español 日本語 \u{1F3DB} and a non-breaking space.</text></section></legis-body></bill>'
    expect(squash(htmlText(withoutMarks(renderBillXml(xml))))).toBe(squash(xmlText(xml)))
  })
})

describe('the text-preservation check', () => {
  const xml = '<bill><legis-body><section><enum>1.</enum><text>The county shall report the totals.</text></section></legis-body></bill>'

  it('passes the same words in the same order, whatever the markup and spacing around them', () => {
    expect(checkTextPreserved(xml, '<div>1.\n<p>The   county shall report the <b>totals</b>.</p></div>')).toBeNull()
  })

  it('fails a word that is missing', () => {
    expect(checkTextPreserved(xml, '<p>1. The county shall report totals.</p>')).toMatch(/missing|differs/i)
  })

  it('fails words that are in a different order', () => {
    expect(checkTextPreserved(xml, '<p>The county shall report the totals. 1.</p>')).toEqual(expect.stringMatching(/\S/))
  })

  it('fails a word added that the XML never had', () => {
    expect(checkTextPreserved(xml, '<p>1. The county shall not report the totals.</p>')).toEqual(expect.stringMatching(/\S/))
  })

  it('fails a word that is only later in the HTML, even when its letters appear there', () => {
    // A check that looked for the XML's characters as a subsequence would pass this: the missing "shall" has its letters later on.
    expect(checkTextPreserved(xml, '<p>1. The county report the totals. shall</p>')).toEqual(expect.stringMatching(/\S/))
  })

  it('does not count the style block, or markup, as text', () => {
    expect(checkTextPreserved(xml, '<style>.x{content:"extra"}</style><p class="1.">1. The county shall report the totals.</p>')).toBeNull()
    expect(checkTextPreserved(xml, '<p>1. The county shall report the totals.<span title="extra"></span></p>')).toBeNull()
  })

  it('says where the texts first differ, for the log', () => {
    expect(checkTextPreserved(xml, '<p>1. The county shall report totals.</p>')).toMatch(/shall report/)
  })
})

describe('failing closed', () => {
  it.each([
    ['XML that is cut off', '<bill><legis-body><section>'],
    ['text that isn\'t XML', 'this is not XML'],
    ['an empty document', ''],
    ['an entity the file declares itself', '<!DOCTYPE bill [<!ENTITY boom "boom">]><bill>&boom;</bill>'],
    ['mismatched tags', '<bill><section></bill></section>'],
  ])('throws a BillXmlError for %s', (_what, xml) => {
    expect(() => renderBillXml(xml)).toThrow(BillXmlError)
  })

  // A 200 answer that is well-formed XML but not a bill (an XHTML error page) must not render as a text version.
  it.each([
    ['a well-formed XHTML error page', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Not found</title></head><body><p>The page you asked for is gone.</p></body></html>'],
    ['an XML document of another kind', '<?xml version="1.0"?><error><message>Service unavailable</message></error>'],
    ['a USLM public law', '<pLaw xmlns="http://schemas.gpo.gov/xml/uslm"><meta><dc:title>Some law</dc:title></meta><main><section><num>1.</num><content>Text.</content></section></main></pLaw>'],
  ])('throws, naming the root, for %s', (_what, xml) => {
    expect(() => renderBillXml(xml)).toThrow(BillXmlError)
    expect(() => renderBillXml(xml)).toThrow(/not a bill|root/i)
  })

  it.each(['bill', 'resolution', 'amendment-doc', 'engrossed-amendment'])('accepts a %s as the root', root => {
    expect(() => renderBillXml(`<${root}><legis-body><section><enum>1.</enum><text>Words.</text></section></legis-body></${root}>`)).not.toThrow()
  })

  it('throws for a file with no text at all, which is no text version', () => {
    expect(() => renderBillXml('<bill><legis-body/></bill>')).toThrow(BillXmlError)
  })

  it('throws for a file larger than a Worker can hold, naming the limit', () => {
    const big = `<bill><legis-body><section><text>${'x'.repeat(MAX_XML_BYTES + 1)}</text></section></legis-body></bill>`
    expect(() => renderBillXml(big)).toThrow(/too large/i)
  })
})

describe('a large bill', () => {
  it('renders a file of many thousands of sections without losing a word', () => {
    const sections = Array.from({ length: 6000 }, (_, i) => `<section id="s${i}"><enum>${i + 1}.</enum><header>Heading ${i}</header><text>The county shall act ${i} &amp; report.</text><subsection><enum>(a)</enum><text>Sub text ${i}.</text></subsection></section>`).join('')
    const xml = `<bill><legis-body>${sections}</legis-body></bill>`
    const html = renderBillXml(xml)
    expect(squash(htmlText(html.replace(/<span class="fv-mark(?: [a-z-]+)?">[^<]*<\/span>/g, '')))).toBe(squash(xmlText(xml)))
  })
})

describe('the rendered copy the instance tests use', () => {
  it('is what the renderer makes of amends-law.xml now', () => {
    // api/test/lib/claimResolution.govinfoXml.test.ts and web/src/lib/claimLinks.govinfoXml.test.ts read this file. After a
    // change to the renderer, regenerate it: npx tsx scripts/govinfo-text-corpus.ts --render
    // central/test/fixtures/govinfo/text/amends-law.xml central/test/fixtures/govinfo/text/amends-law.rendered.html
    expect(renderBillXml(amendsLaw)).toBe(amendsLawRendered)
  })
})
