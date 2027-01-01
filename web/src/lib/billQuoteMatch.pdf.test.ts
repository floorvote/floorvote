import { describe, it, expect, vi } from 'vitest'
import { judgePasteAsync, readablePdfDocIds, sourceHasPdf, type BillQuoteSource } from './billQuoteMatch'
import { buildPdfText, type PdfText } from './pdfText'

// What a paste becomes on a PDF bill (#1348): the spec's rules for HTML bill
// quotes (judgePaste), over a PDF's pages. A PDF's text is read by the loader
// given, which here hands back pages built in memory. Invented bill HB 204.

const PAGES = [
  'Section 1. Each county shall have at least one drop box for ballots in every precinct.',
  'Section 2. A drop box shall be emptied daily by two election workers of different parties.\nSection 3. The clerk shall post the notice at each polling place before the polls open.',
  'Section 4. Each county shall report every drop box location to the state board.',
  'Section 5. Each county shall report every drop box location to the state board.',
]
const OLDER_PAGES = ['Section 2. A drop box shall be emptied weekly by one election worker appointed by the clerk.']

const texts: Record<string, PdfText | null> = {
  '/api/bills/b1/text/9003': buildPdfText(PAGES),
  '/api/bills/b1/text/9001': buildPdfText(OLDER_PAGES),
  '/api/bills/b1/text/9004': buildPdfText(['', '', '']),
  '/api/bills/b1/text/9005': null,
}
const load = vi.fn(async (url: string) => texts[url] ?? null)

const pdfVersion = (docId: string, label: string) => ({ docId, label, html: null, pdf: { url: `/api/bills/b1/text/${docId}` } })
const source = (...versions: BillQuoteSource['versions']): BillQuoteSource => ({ billNumber: 'HB 204', versions })
const SRC = source(pdfVersion('9003', 'Amended'), pdfVersion('9001', 'Introduced'))

const EXACT = 'A drop box shall be emptied daily by two election workers of different parties.'

describe('sourceHasPdf', () => {
  it('is true only when a version is a PDF', () => {
    expect(sourceHasPdf(SRC)).toBe(true)
    expect(sourceHasPdf(source({ docId: '1', label: 'A', html: '<p>x</p>' }))).toBe(false)
    expect(sourceHasPdf(null)).toBe(false)
  })
})

describe('judgePasteAsync, a PDF bill', () => {
  it('converts an exact passage of 8 words or more with the right page', async () => {
    const v = await judgePasteAsync(EXACT, SRC, load)
    expect(v).toMatchObject({ kind: 'convert', older: false })
    if (v.kind !== 'convert') return
    expect(v.quote).toEqual({ docId: '9003', page: 2, bill: 'HB 204', version: 'Amended', text: EXACT })
  })

  it('records the first page of a passage that runs onto the next page', async () => {
    const run = source({ docId: '9007', label: 'Amended', html: null, pdf: { url: '/api/bills/b1/text/9007' } })
    const t = buildPdfText(['Section 7. Each county shall publish the results of every election', 'within thirty days and post a copy at the county office.'])
    const v = await judgePasteAsync('publish the results of every election within thirty days and post a copy at the county office.', run, async () => t)
    expect(v).toMatchObject({ kind: 'convert', quote: { page: 1 } })
  })

  it('offers, and says 2 places, for a passage on two pages, with the first page', async () => {
    const v = await judgePasteAsync('Each county shall report every drop box location to the state board.', SRC, load)
    expect(v).toMatchObject({ kind: 'offer', places: 2, close: false, quote: { page: 3 } })
  })

  it('offers for 7 words and converts exactly 8', async () => {
    expect(await judgePasteAsync('emptied daily by two election workers of', SRC, load)).toMatchObject({ kind: 'offer', places: 1, quote: { page: 2 } })
    expect(await judgePasteAsync('emptied daily by two election workers of different', SRC, load)).toMatchObject({ kind: 'convert' })
  })

  it('offers a close match, saying it is close', async () => {
    const v = await judgePasteAsync('A drop box must be emptied daily by two election workers of different parties.', SRC, load)
    expect(v).toMatchObject({ kind: 'offer', close: true, quote: { page: 2 } })
  })

  it('finds a passage across a line-end hyphen and different whitespace', async () => {
    const hyph = buildPdfText(['Section 8. The clerk shall pro-\nvide a receipt to each voter who returns a ballot at a drop box.'])
    const one = source({ docId: '9008', label: 'Amended', html: null, pdf: { url: '/x' } })
    const v = await judgePasteAsync('The clerk shall provide a receipt to each voter who returns a ballot at a drop box.', one, async () => hyph)
    expect(v).toMatchObject({ kind: 'convert', quote: { page: 1 } })
    const spaced = await judgePasteAsync('The clerk shall  pro-\nvide a receipt to each voter who  returns a ballot at a drop box.', one, async () => hyph)
    expect(spaced).toMatchObject({ kind: 'convert', quote: { page: 1 } })
  })

  it('converts a passage found only in an older version, labeled with it', async () => {
    const v = await judgePasteAsync('A drop box shall be emptied weekly by one election worker appointed by the clerk.', SRC, load)
    expect(v).toMatchObject({ kind: 'convert', older: true, quote: { docId: '9001', version: 'Introduced', page: 1 } })
  })

  it('prefers an exact match in the current version over a close one', async () => {
    const v = await judgePasteAsync(EXACT, SRC, load)
    expect(v).toMatchObject({ quote: { docId: '9003' } })
  })

  it('is nothing for under 3 words, or text not in the PDF, and loads nothing for the first', async () => {
    load.mockClear()
    expect(await judgePasteAsync('two words', SRC, load)).toEqual({ kind: 'none' })
    expect(load).not.toHaveBeenCalled()
    expect(await judgePasteAsync('Words that appear nowhere in this bill, not even close at all.', SRC, load)).toEqual({ kind: 'none' })
  })

  it('judges a bill with HTML and PDF versions newest first, and loads no PDF when a newer HTML version has the passage', async () => {
    load.mockClear()
    const mixed = source(
      { docId: '9010', label: 'Amended', html: `<html><body><p>${EXACT}</p></body></html>` },
      pdfVersion('9003', 'Introduced'),
    )
    const v = await judgePasteAsync(EXACT, mixed, load)
    expect(v).toMatchObject({ kind: 'convert', quote: { docId: '9010', start: expect.any(Number) } })
    expect(load).not.toHaveBeenCalled()
  })

  it('finds a passage in an older PDF when the newer HTML version lacks it', async () => {
    const mixed = source({ docId: '9010', label: 'Amended', html: '<html><body><p>Something else entirely.</p></body></html>' }, pdfVersion('9003', 'Introduced'))
    expect(await judgePasteAsync(EXACT, mixed, load)).toMatchObject({ kind: 'convert', older: true, quote: { docId: '9003', page: 2 } })
  })

  it('skips an HTML version whose text has not loaded', async () => {
    const mixed = source({ docId: '9010', label: 'Amended', html: null }, pdfVersion('9003', 'Introduced'))
    expect(await judgePasteAsync(EXACT, mixed, load)).toMatchObject({ kind: 'convert', quote: { docId: '9003' } })
  })

  it('is nothing when the PDF could not be read', async () => {
    const failed = source(pdfVersion('9005', 'Amended'))
    expect(await judgePasteAsync(EXACT, failed, load)).toEqual({ kind: 'none' })
  })
})

describe('judgePasteAsync, a PDF with no text layer', () => {
  const scan = source(pdfVersion('9004', 'Printed'))
  const EIGHT = 'The board shall certify the results of each election within ten days.'

  it('asks for the page of a paste of 8 words or more, with the page count', async () => {
    const v = await judgePasteAsync(EIGHT, scan, load)
    expect(v).toEqual({ kind: 'ask-page', docId: '9004', bill: 'HB 204', version: 'Printed', pageCount: 3, older: false, text: EIGHT })
  })

  it('asks nothing of a shorter paste, which is likelier the member\'s own words', async () => {
    expect(await judgePasteAsync('The board shall certify the results.', scan, load)).toEqual({ kind: 'none' })
  })

  it('uses a match in another version over asking', async () => {
    const both = source(pdfVersion('9004', 'Printed'), pdfVersion('9003', 'Introduced'))
    expect(await judgePasteAsync(EXACT, both, load)).toMatchObject({ kind: 'convert', quote: { docId: '9003', page: 2 } })
  })

  it('asks about the newest version with no text layer, and says so for an older one', async () => {
    const older = source(pdfVersion('9005', 'Amended'), pdfVersion('9004', 'Introduced'))
    expect(await judgePasteAsync(EIGHT, older, load)).toMatchObject({ kind: 'ask-page', docId: '9004', older: true })
  })

  it('collapses whitespace in the text it quotes', async () => {
    const v = await judgePasteAsync('The board   shall certify the results\nof each election within ten days.', scan, load)
    expect(v).toMatchObject({ kind: 'ask-page', text: 'The board shall certify the results of each election within ten days.' })
  })
})

describe('readablePdfDocIds', () => {
  const docs = [{ docId: 'a', pdf: false }, { docId: 'b', pdf: true }, { docId: 'c', pdf: true }, { docId: 'd', pdf: true }]

  it('is the PDF the panel shows, and the newest version when that is a different PDF', () => {
    expect(readablePdfDocIds([{ docId: 'n', pdf: true }, ...docs], 'c')).toEqual(new Set(['n', 'c']))
    expect(readablePdfDocIds([{ docId: 'n', pdf: true }, ...docs], 'n')).toEqual(new Set(['n']))
  })

  it('leaves out a newest version that is HTML, and a shown version that is HTML', () => {
    expect(readablePdfDocIds(docs, 'd')).toEqual(new Set(['d']))
    expect(readablePdfDocIds(docs, 'a')).toEqual(new Set())
  })

  it('reads no PDF when the panel shows none and the newest is not one', () => {
    expect(readablePdfDocIds(docs, null)).toEqual(new Set())
  })

  it('never includes the other PDF versions', () => {
    expect(readablePdfDocIds([{ docId: 'n', pdf: true }, ...docs], 'c').has('b')).toBe(false)
  })
})
