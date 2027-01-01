import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { buildPdfText, findInPdf, loadPdfText, normalizePdfText, resetPdfTextCache, PDF_RETRY_AFTER_MS } from './pdfText'
import { makePdf, pdfResponse } from '../test/pdfFixture'

// Reading a PDF's text, a page at a time, to match a pasted passage against it
// (#1348). Invented bill text and generated fixture PDFs.

const P1 = 'Section 1. Each county shall have at least one drop box for ballots in every precinct.'
const P2 = 'Section 2. A drop box shall be emptied daily by two election workers of different parties.'
const P3 = 'Section 3. The clerk shall post the notice at each polling place before the polls open.'

describe('normalizePdfText', () => {
  it('joins a word the line end broke with a hyphen', () => {
    expect(normalizePdfText('The mater-\nial is here')).toBe('The material is here')
    expect(normalizePdfText('The mater- ial is here')).toBe('The material is here')
    expect(normalizePdfText('mater-\n  ial')).toBe('material')
  })

  it('applies the same rule to copied text, so a copy with the break and one without still meet', () => {
    expect(normalizePdfText('material')).toBe(normalizePdfText('mater-\nial'))
  })

  it('keeps a hyphen with a letter on both sides, a number around it, or a space before it', () => {
    expect(normalizePdfText('a well-known rule')).toBe('a well-known rule')
    expect(normalizePdfText('sections 4-\n7')).toBe('sections 4-\n7')
    expect(normalizePdfText('a - b')).toBe('a - b')
    expect(normalizePdfText('Mater-\nial')).toBe('Material')
  })

  it('drops soft hyphens and folds ligatures and compatibility characters', () => {
    expect(normalizePdfText('of\u00ADfice')).toBe('office')
    expect(normalizePdfText('o\uFB03ce \uFB01le')).toBe('office file')
  })
})

describe('findInPdf', () => {
  const pdf = buildPdfText([[P1], [P2], [P3]].map(p => p.join('\n')))

  it('finds an exact passage on its page', () => {
    expect(findInPdf(pdf, 'A drop box shall be emptied daily by two election workers of different parties.')).toMatchObject({ status: 'exact', pages: [2] })
  })

  it('finds a passage across line breaks and runs of spaces', () => {
    const lined = buildPdfText(['Section 1. Each county shall\nhave at least one\n  drop box for ballots in every precinct.'])
    expect(findInPdf(lined, P1)).toMatchObject({ status: 'normalized', pages: [1] })
    expect(findInPdf(pdf, 'Each  county shall have\nat least one drop box for ballots')).toMatchObject({ pages: [1] })
  })

  it('finds a passage the PDF broke with a line-end hyphen, and the copy that kept the break', () => {
    const hyph = buildPdfText(['Each county shall pro-\nvide a drop box for ballots in every precinct.'])
    expect(findInPdf(hyph, 'Each county shall provide a drop box for ballots in every precinct.')?.pages).toEqual([1])
    expect(findInPdf(hyph, 'Each county shall pro-\nvide a drop box for ballots in every precinct.')?.pages).toEqual([1])
    expect(findInPdf(hyph, 'Each county shall pro- vide a drop box for ballots in every precinct.')?.pages).toEqual([1])
  })

  it('records the first page of a passage that runs onto the next, once', () => {
    const two = buildPdfText(['Section 4. Each county shall report every drop box location', 'to the state board within thirty days.'])
    const found = findInPdf(two, 'report every drop box location to the state board within thirty days.')
    expect(found).toMatchObject({ pages: [1] })
    expect(found?.pages).toHaveLength(1)
  })

  it('reports every page a passage is on', () => {
    const twice = buildPdfText([P1, P2, `${P1}`])
    expect(findInPdf(twice, P1)?.pages).toEqual([1, 3])
  })

  it('counts two copies on one page as two places', () => {
    const same = buildPdfText([`${P1}\n${P1}`])
    expect(findInPdf(same, P1)?.pages).toEqual([1, 1])
  })

  it('finds a close match, as fuzzy, on its page', () => {
    expect(findInPdf(pdf, 'A drop box must be emptied daily by two election workers of different parties.')).toMatchObject({ status: 'fuzzy', pages: [2] })
  })

  it('finds nothing for text that is not in the PDF, or for blank text', () => {
    expect(findInPdf(pdf, 'Nothing like this appears in the document at all, anywhere.')).toBeNull()
    expect(findInPdf(pdf, '   ')).toBeNull()
  })

  it('does not match text that the page boundary alone joins into words', () => {
    const edge = buildPdfText(['ends with the word dro', 'pbox starts the next page'])
    const found = findInPdf(edge, 'the word dropbox starts')
    expect(found === null || found.status === 'fuzzy').toBe(true)
  })
})

describe('buildPdfText', () => {
  it('has a text layer when the pages have text, and counts the pages', () => {
    const t = buildPdfText([P1, '', P3])
    expect(t.pageCount).toBe(3)
    expect(t.hasText).toBe(true)
  })

  it('has no text layer when most pages have only a stamp, header, or footer line', () => {
    const stamped = Array.from({ length: 6 }, (_, i) => `Clerk received 01/05/2026 page ${i + 1}`)
    expect(buildPdfText(stamped).hasText).toBe(false)
  })

  it('keeps a text layer when most pages have text, though a cover sheet has only a stamp', () => {
    expect(buildPdfText(['Clerk received 01/05/2026', P1, P2, P3]).hasText).toBe(true)
  })

  it('has a text layer for a PDF of one or two pages with 40 characters of text in all', () => {
    expect(buildPdfText(['Section 1. Repealed effective on the first of January.']).hasText).toBe(true)
    expect(buildPdfText(['Section 1. Repealed.', 'Effective January 1, 2027.']).hasText).toBe(true)
    expect(buildPdfText(['Repealed.']).hasText).toBe(false)
  })

  it('counts every page of the file as the page count, though only some pages were read', () => {
    expect(buildPdfText([P1, P2], 2400).pageCount).toBe(2400)
    expect(buildPdfText([P1, P2]).pageCount).toBe(2)
  })

  it('has no text layer when no page has text, or only a stray mark', () => {
    expect(buildPdfText(['', '', '']).hasText).toBe(false)
    expect(buildPdfText([' \n ', '1', '']).hasText).toBe(false)
    expect(buildPdfText([]).pageCount).toBe(0)
  })
})

describe('loadPdfText', () => {
  let fetched: string[]
  let respond: (url: string) => Response | Promise<Response>
  beforeEach(() => {
    resetPdfTextCache()
    fetched = []
    respond = () => pdfResponse([[P1], [P2], [P3]])
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      fetched.push(String(input))
      return respond(String(input))
    }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('reads a real PDF page by page, from the URL given', async () => {
    const pdf = await loadPdfText('/api/bills/b1/text/9002')
    expect(fetched).toEqual(['/api/bills/b1/text/9002'])
    expect(pdf?.pageCount).toBe(3)
    expect(pdf?.hasText).toBe(true)
    expect(findInPdf(pdf!, P3)).toMatchObject({ pages: [3] })
    expect(findInPdf(pdf!, P1)).toMatchObject({ pages: [1] })
  })

  it('reads a PDF with no text as having no text layer', async () => {
    respond = () => pdfResponse([[], [], []])
    const pdf = await loadPdfText('/api/bills/b1/text/9003')
    expect(pdf).toMatchObject({ pageCount: 3, hasText: false })
  })

  it('fetches and reads a document once, however many pastes ask', async () => {
    const [a, b] = await Promise.all([loadPdfText('/api/bills/b1/text/9002'), loadPdfText('/api/bills/b1/text/9002')])
    await loadPdfText('/api/bills/b1/text/9002')
    expect(fetched).toHaveLength(1)
    expect(a).toBe(b)
  })

  it('reads each document on its own', async () => {
    await loadPdfText('/api/bills/b1/text/9002')
    await loadPdfText('/api/bills/b1/text/9004')
    expect(fetched).toEqual(['/api/bills/b1/text/9002', '/api/bills/b1/text/9004'])
  })

  it('is null for a failed fetch, a non-OK answer, a body that is not a PDF, or a PDF pdf.js cannot read', async () => {
    for (const make of [
      () => { throw new TypeError('Failed to fetch') },
      () => new Response('nope', { status: 404 }),
      () => new Response('<!DOCTYPE html><html><body>Not found</body></html>', { status: 200, headers: { 'Content-Type': 'application/pdf' } }),
      () => new Response('%PDF-1.4\nthis is not a pdf\n%%EOF', { status: 200 }),
    ]) {
      resetPdfTextCache()
      respond = make as () => Response
      await expect(loadPdfText('/api/bills/b1/text/9005')).resolves.toBeNull()
    }
  })

  it('does not fetch again at once after a failure, but tries again once the wait has passed', async () => {
    vi.useFakeTimers()
    respond = () => new Response('nope', { status: 500 })
    expect(await loadPdfText('/api/bills/b1/text/9006')).toBeNull()
    expect(await loadPdfText('/api/bills/b1/text/9006')).toBeNull()
    expect(await loadPdfText('/api/bills/b1/text/9006')).toBeNull()
    expect(fetched).toHaveLength(1)
    vi.advanceTimersByTime(PDF_RETRY_AFTER_MS + 1)
    respond = () => pdfResponse([[P1]])
    const pdf = await loadPdfText('/api/bills/b1/text/9006')
    expect(fetched).toHaveLength(2)
    expect(pdf?.pageCount).toBe(1)
  })

  it('reads a PDF whose every page has only a stamp as having no text layer', async () => {
    respond = () => pdfResponse([['Clerk received 01/05/2026'], ['Clerk received 01/05/2026'], ['Clerk received 01/05/2026']])
    expect(await loadPdfText('/api/bills/b1/text/9011')).toMatchObject({ pageCount: 3, hasText: false })
  })

  it('keeps only the last 4 documents it read: a fifth evicts the first, which is fetched again', async () => {
    const urls = [1, 2, 3, 4, 5].map(n => `/api/bills/b1/text/90${n}0`)
    for (const u of urls) await loadPdfText(u)
    expect(fetched).toHaveLength(5)
    for (const u of urls.slice(1)) await loadPdfText(u)
    expect(fetched).toHaveLength(5)
    await loadPdfText(urls[0])
    expect(fetched).toHaveLength(6)
  })

  it('aborts the fetch after the timeout, is null, leaves no timer running, and reads again once the wait has passed', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? undefined
      fetched.push('x')
      return new Promise<Response>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    }))
    const pending = loadPdfText('/api/bills/b1/text/9012')
    await vi.advanceTimersByTimeAsync(30_001)
    expect(signal?.aborted).toBe(true)
    expect(await pending).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(await loadPdfText('/api/bills/b1/text/9012')).toBeNull()
    expect(fetched).toHaveLength(1)
  })

  it('clears its timeout timer once a read finishes', async () => {
    vi.useFakeTimers()
    await loadPdfText('/api/bills/b1/text/9013')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('fixture sanity: the generated PDF is a PDF', () => {
    expect(new TextDecoder().decode(makePdf([[P1]]).subarray(0, 5))).toBe('%PDF-')
  })
})
