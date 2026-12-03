import { describe, it, expect } from 'vitest'
import { MARKS, anyMarkPattern, droppedMarkPattern, isDroppedMark, isRegisteredMark, markSelector, renderMark, unregisteredMarks, type MarkName } from './renderMarks'
import { billHtmlToText } from './billHtmlToText'

// The contract between the renderer's marks and everything that reads them: for every row of the table, the builder, the
// patterns derived from it, the predicate the web uses, and the text the model reads all agree. A row can't be added
// that one of them disagrees about, because each reads the same table.

const rows = (Object.keys(MARKS) as MarkName[]).flatMap((name) => MARKS[name].texts.map((text) => ({ name, text, dropped: MARKS[name].dropped })))
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')

describe('the table of marks', () => {
  it('has a distinct class for every kind, a non-empty text set, and no repeated text within a kind', () => {
    const kinds = Object.values(MARKS)
    expect(new Set(kinds.map((k) => k.cls)).size).toBe(kinds.length)
    for (const k of kinds) {
      expect(k.cls.startsWith('fv-mark')).toBe(true)
      expect(k.texts.length).toBeGreaterThan(0)
      expect(new Set(k.texts).size).toBe(k.texts.length)
      for (const t of k.texts) expect(t).toMatch(/^[^<>&"]+$/)
    }
  })

  it('drops the heading punctuation and the section label, and keeps the quotation marks, as billHtmlToText always has', () => {
    expect(MARKS.quote.dropped).toBe(false)
    expect(MARKS.open.dropped).toBe(false)
    expect(MARKS.close.dropped).toBe(false)
    expect(MARKS.sep.dropped).toBe(true)
    expect(MARKS.section.dropped).toBe(true)
    expect(MARKS.sectionRun.dropped).toBe(true)
  })
})

describe.each(rows)('the $name mark holding "$text"', ({ name, text, dropped }) => {
  const html = renderMark(name, text)

  it('is matched whole by the pattern for every mark, which the renderer\'s text check strips', () => {
    expect(html.replace(anyMarkPattern, '')).toBe('')
  })

  it(`is ${dropped ? '' : 'not '}matched by the pattern for the dropped marks`, () => {
    expect(html.replace(droppedMarkPattern, '')).toBe(dropped ? '' : html)
  })

  it('parses back to the class and text the predicates expect, and the predicate agrees with "dropped"', () => {
    const el = parse(`<p>${html}</p>`).querySelector('span')!
    expect(el.getAttribute('class')).toBe(MARKS[name].cls)
    expect(el.textContent).toBe(text)
    expect(isRegisteredMark(el.getAttribute('class'), el.textContent ?? '')).toBe(true)
    expect(isDroppedMark(el.getAttribute('class'), el.textContent ?? '')).toBe(dropped)
  })

  it(`is ${dropped ? 'left out of' : 'kept in'} the text the model reads, with the words around it apart`, () => {
    expect(billHtmlToText(`<p>before${html}after</p>`)).toBe(dropped ? 'before after' : `before ${text} after`)
  })

  it('is registered, so the exhaustiveness check finds nothing in it', () => {
    expect(unregisteredMarks(html)).toEqual([])
  })
})

describe('what is not a mark', () => {
  it('is refused by the builder: a text the kind doesn\'t hold, and an unknown kind', () => {
    expect(() => renderMark('section', 'SEC. 9')).toThrow()
    expect(() => renderMark('sep', 'a bill\'s own words')).toThrow()
    expect(() => renderMark('sectionRun', 'SEC.')).toThrow()
    expect(() => renderMark('nonsense' as MarkName, '.')).toThrow()
  })

  it('is left alone by every pattern and predicate: a bill\'s own words in a span of a mark\'s class, or a mark\'s text in another class', () => {
    for (const html of [
      '<span class="fv-mark fv-mark-sec">a bill\'s own words</span>',
      '<span class="fv-mark fv-mark-sep">whole sentence of a bill</span>',
      '<span class="fv-mark fv-mark-sec">Sec.</span>',
      '<span class="fv-mark fv-mark-sec-run">SEC.</span>',
      '<span class="fv-header">SEC.</span>',
      '<span class="fv-mark fv-mark-new">.</span>',
      // The texts hold regex metacharacters ("." in "SEC." and ".—"); an unescaped one would match any character.
      '<span class="fv-mark fv-mark-sep">x</span>',
      '<span class="fv-mark fv-mark-sep">x—</span>',
      '<span class="fv-mark fv-mark-sec">SECX</span>',
      '<span class="fv-mark fv-mark-sec">SEC,</span>',
      '<span class="fv-mark fv-mark-sec-run">Secx</span>',
      '<span class="fv-mark fv-mark-usc">S</span>',
      '<span class="fv-markXfv-mark-sep">.</span>',
    ]) {
      expect(html.replace(droppedMarkPattern, '')).toBe(html)
      expect(html.replace(anyMarkPattern, '')).toBe(html)
      const el = parse(html).querySelector('span')!
      expect(isDroppedMark(el.getAttribute('class'), el.textContent ?? '')).toBe(false)
    }
    expect(isDroppedMark(null, '.')).toBe(false)
  })

  it('is reported by the exhaustiveness helper when a renderer would emit it', () => {
    expect(unregisteredMarks('<span class="fv-mark fv-mark-new">.</span> <span class="fv-mark fv-mark-sec">SEC.</span> <span class="fv-mark">x</span>'))
      .toEqual(['<span class="fv-mark fv-mark-new">.</span>', '<span class="fv-mark">x</span>'])
  })

  it('names a mark\'s class for the stylesheet without spelling it', () => {
    expect(markSelector('sectionRun')).toBe('.fv-mark-sec-run')
    expect(markSelector('open')).toBe('.fv-mark-open')
    expect(markSelector('close')).toBe('.fv-mark-close')
  })
})
