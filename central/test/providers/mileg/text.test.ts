import { describe, expect, it } from 'vitest'
import { miPageUrl, miTextPage } from '../../../src/providers/mileg/text'

/** A page as the word processor saves it, in its own encoding. */
const page = (body: string, head = '<meta http-equiv=Content-Type content="text/html; charset=windows-1252">') =>
  miTextPage(Uint8Array.from(`<html>\n<head>\n${head}\n</head>\n<body lang=EN-US>${body}</body></html>`, c => (c === '“' ? 0x93 : c === '”' ? 0x94 : c.charCodeAt(0))).buffer)

describe('Michigan bill text', () => {
  it('finds the web page beside the PDF', () => {
    expect(miPageUrl('https://legislature.mi.gov/documents/2025-2026/billintroduced/House/pdf/2025-HIB-4001.pdf')).toBe('https://legislature.mi.gov/documents/2025-2026/billintroduced/House/htm/2025-HIB-4001.htm')
    expect(miPageUrl('https://legislature.mi.gov/documents/other.html')).toBeNull()
  })

  it('marks struck and added law with elements, across the spans inside them', () => {
    const html = page('<p class=Statute>January <span class=FormattedStrike><span\nstyle=\'color:black\'>2019, </span></span><span\nclass=FormattedNew>2030, </span><span style=\'color:black\'>the</span></p>')
    expect(html).toContain('<strike class=FormattedStrike><span\nstyle=\'color:black\'>2019, </span></strike><u\nclass=FormattedNew>2030, </u><span style=\'color:black\'>the</span>')
  })

  it('puts the picture of the sponsors in words, and drops the others', () => {
    const html = page('<p><img width=624\nsrc="a_files/image001.png" alt="March 18, 2025, Introduced by Senator CAMILLERI and referred to Committee on Appropriations."></p><p><img src="seal.png" alt="A picture"></p><p>Text</p>')
    expect(html).toContain('<p>March 18, 2025, Introduced by Senator CAMILLERI and referred to Committee on Appropriations.</p><p></p><p>Text</p>')
  })

  it('reads the page\'s own encoding, and says UTF-8', () => {
    const html = page('<p>“Workforce act”</p>')
    expect(html).toContain('“Workforce act”')
    expect(html).toContain('charset=utf-8')
  })

  it('has nothing for a page with no words, or in another encoding than it reads', () => {
    expect(page('<p>&nbsp;</p><img src="scan.png">')).toBeNull()
    expect(page('<p>Text</p>', '')).toBeNull()
  })
})
