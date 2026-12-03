import { describe, it, expect } from 'vitest'
import { billHtmlToText } from '../../src/lib/billText'

describe('billHtmlToText', () => {
  it('drops script and style CONTENTS, not just their tags', () => {
    const html = `<html><head>
      <style>td { font-family: Courier; } .footerLink a { color: white; }</style>
      <script>function googleTranslateElementInit() { new google.translate.TranslateElement(); }</script>
      </head><body><p>SECTION 1. The Election Code is amended.</p></body></html>`
    const out = billHtmlToText(html)
    expect(out).toContain('SECTION 1. The Election Code is amended.')
    expect(out).not.toContain('font-family')
    expect(out).not.toContain('googleTranslateElementInit')
    expect(out).not.toContain('footerLink')
  })

  it('preserves California strike and font-colour redline verbatim', () => {
    // Shape taken from CA AB2230, doc 3425474.
    const html = `<p>is<font color="#B30000"><strike><s>guilty of a felony,</s></strike></font>` +
      ` punishable by a fine<font color="blue" class="blue_text"><i> of ten thousand dollars</i></font></p>`
    const out = billHtmlToText(html)
    expect(out).toContain('<strike>')
    expect(out).toContain('<s>')
    expect(out).toContain('<font color="#B30000">')
    expect(out).toContain('<font color="blue" class="blue_text">')
    expect(out).toContain('guilty of a felony,')
    expect(out).toContain('of ten thousand dollars')
  })

  it('preserves Texas underline and strike AND the literal brackets', () => {
    // Shape taken from TX SB1209.
    const html = `<td>&#xA0;&#xA0;&#xA0;; [<s>or</s>]</td><td><u>for a special taxing unit</u></td>`
    const out = billHtmlToText(html)
    expect(out).toContain('<s>')
    expect(out).toContain('<u>')
    expect(out).toContain('[')
    expect(out).toContain(']')
    expect(out).toContain('for a special taxing unit')
  })

  it('preserves New Jersey bolded bracket deletions', () => {
    const html = `<p>(14) (Deleted by amendment<b><span style="font-family:Albertus">[</span></b>` +
      `.<b><span style="font-family:Albertus">]</span></b>)</p>`
    const out = billHtmlToText(html)
    expect(out).toContain('<b>')
    expect(out).toContain('[')
    expect(out).toContain(']')
    expect(out).not.toContain('<span')
  })

  it('is inert on a document with no redline markup', () => {
    const html = `<html><body><p>Requires counties to report within 48 hours.</p>` +
      `<p>This act takes effect immediately.</p></body></html>`
    const out = billHtmlToText(html)
    expect(out.replace(/\s+/g, ' ').trim())
      .toBe('Requires counties to report within 48 hours. This act takes effect immediately.')
    expect(out).not.toMatch(/<[a-z]/i)
  })

  it('decodes entities and collapses whitespace', () => {
    const html = `<p>A&nbsp;&nbsp;B &amp; C &lt;D&gt; &quot;E&quot; &#39;F&#39;</p>`
    const out = billHtmlToText(html)
    expect(out).toBe(`A B & C <D> "E" 'F'`)
  })

  it('separates block elements with newlines rather than joining words', () => {
    const html = `<div>first line</div><div>second line</div>`
    expect(billHtmlToText(html)).toBe('first line\nsecond line')
  })

  // Central's GovInfo renderer adds the printed bill's punctuation after a heading (#1124). It is the page's, not the
  // bill's words: the model reads without it, so a quote made before it was added still matches the page.
  it('leaves out the punctuation the GovInfo renderer adds after a heading, keeping the words apart', () => {
    expect(billHtmlToText('<p class="fv-line"><span class="fv-enum">(a)</span> <span class="fv-header">In general</span><span class="fv-mark fv-mark-sep">.\u2014</span>Each county shall act.</p>'))
      .toBe('(a) In general Each county shall act.')
    expect(billHtmlToText('<p class="fv-line"><span class="fv-header">Short title</span><span class="fv-mark fv-mark-sep">.</span></p><p>This Act</p>'))
      .toBe('Short title\nThis Act')
  })

  // The renderer also labels a section as the printed bill does ("SECTION 1.", "SEC. 2."), in a mark span of its own.
  it('leaves out the label the GovInfo renderer puts before a section\'s number, keeping the number apart from the heading', () => {
    expect(billHtmlToText('<p class="fv-line"><span class="fv-mark fv-mark-sec">SEC.</span> <span class="fv-enum">2.</span> <span class="fv-header">Definitions</span><span class="fv-mark fv-mark-sep">.</span></p><p>In this Act:</p>'))
      .toBe('2. Definitions\nIn this Act:')
    expect(billHtmlToText('<p class="fv-line"><span class="fv-mark fv-mark-sec">SECTION</span> <span class="fv-enum">1.</span></p>')).toBe('1.')
    expect(billHtmlToText('<p class="fv-line"><span class="fv-mark fv-mark-sec-run">Sec.</span> <span class="fv-enum">101.</span></p><p>Such amounts.</p>')).toBe('101.\nSuch amounts.')
  })

  it('reads a section\'s number and heading as the XML has them, with or without the label', () => {
    const body = '<span class="fv-enum">2.</span> <span class="fv-header">Definitions</span>'
    expect(billHtmlToText(`<p><span class="fv-mark fv-mark-sec">SEC.</span> ${body}</p>`)).toBe(billHtmlToText(`<p>${body}</p>`))
  })

  it('keeps a bill\'s own words in a label-classed span that is not the renderer\'s label', () => {
    expect(billHtmlToText('<p><span class="fv-mark fv-mark-sec">a bill\'s own words</span></p>')).toBe('a bill\'s own words')
    expect(billHtmlToText('<p><span class="fv-mark fv-mark-sec">SEC. 9</span></p>')).toBe('SEC. 9')
  })

  it('keeps the quotation marks the GovInfo renderer adds, which the model reads', () => {
    expect(billHtmlToText('<p>the <span class="fv-quote"><span class="fv-mark">\u201c</span>Act<span class="fv-mark">\u201d</span></span>.</p>'))
      .toBe('the \u201c Act \u201d .')
  })

  it('leaves a bill\'s own words in a span of that class only when it is the renderer\'s short mark', () => {
    expect(billHtmlToText('<p><span class="fv-mark fv-mark-sep">whole sentence of a bill</span></p>')).toBe('whole sentence of a bill')
  })

  it('drops HTML comments', () => {
    expect(billHtmlToText(`<p>kept</p><!-- dropped --><p>also kept</p>`))
      .toBe('kept\nalso kept')
  })
})
