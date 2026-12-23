import { describe, expect, it } from 'vitest'
import { paDocumentUrl, paTextPage } from '../../../src/providers/palegis/text'
import { paDocument } from '../../helpers/palegisDocument'

const page = async (body: string) => {
  const html = await paTextPage(paDocument(body).buffer as ArrayBuffer)
  return html && /<main>(.*)<\/main>/s.exec(html)![1]
}

describe('Pennsylvania bill text', () => {
  it('finds the word processor file beside the PDF', () => {
    expect(paDocumentUrl('https://www.palegis.us/legislation/bills/text/PDF/2025/0/HB2405/PN3489')).toBe('https://www.palegis.us/legislation/bills/text/DOC/2025/0/HB2405/PN3489')
    expect(paDocumentUrl('https://www.palegis.us/somewhere/else.pdf')).toBeNull()
  })

  it.each([
    ['struck words', '<text:p>The fee is <text:span text:style-name="T1">ten</text:span> dollars.</text:p>', '<p>The fee is <strike>ten</strike> dollars.</p>'],
    ['a paragraph whose style, or its parent, adds it', '<text:p text:style-name="P1">New law.</text:p>', '<p><u>New law.</u></p>'],
    ['words in an added paragraph that aren\'t', '<text:p text:style-name="P1">New<text:span text:style-name="T2"> old</text:span></text:p>', '<p><u>New</u> old</p>'],
    ['words both added and struck', '<text:p text:style-name="P1"><text:span text:style-name="T1">gone</text:span></text:p>', '<p><strike><u>gone</u></strike></p>'],
    ['runs of spaces, tabs, and line ends', '<text:p>(a)<text:s text:c="2"/>Rule<text:tab/>one<text:line-break/>two</text:p>', '<p>(a)  Rule one<br>two</p>'],
    ['a table', '<table:table><table:table-row><table:table-cell table:number-columns-spanned="2"><text:p>A &amp; B</text:p></table:table-cell></table:table-row></table:table>', '<table><tr><td colspan="2"><p>A &amp; B</p></td></tr></table>'],
  ])('keeps %s', async (_what, body, html) => {
    expect(await page(body)).toBe(html)
  })

  it('leaves out words the file hides and its record of edits', async () => {
    expect(await page('<text:tracked-changes><text:p>an older draft</text:p></text:tracked-changes><text:section text:display="none"><text:p>prior</text:p></text:section><text:p>Kept<text:span text:style-name="T3"> hidden</text:span></text:p>')).toBe('<p>Kept</p>')
  })

  it('has nothing for a file with no words, and refuses one that is cut short', async () => {
    expect(await page('<text:p/>')).toBeNull()
    const whole = paDocument('<text:p>Text</text:p>')
    await expect(paTextPage(whole.slice(0, whole.length - 30).buffer as ArrayBuffer)).rejects.toThrow(/ZIP/)
  })
})
