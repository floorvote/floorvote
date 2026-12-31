import { describe, it, expect, vi, afterEach } from 'vitest'
import { judgePaste, type BillQuoteSource } from './billQuoteMatch'
import { billHtmlToText } from '../../../shared/billHtmlToText'
import { passageFromOffsets } from './claimLinks'
import { preparePassageDoc } from '../../../shared/claimResolution'

vi.mock('../../../shared/claimResolution', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../shared/claimResolution')>()
  return { ...actual, preparePassageDoc: vi.fn(actual.preparePassageDoc) }
})

// Deciding what a paste into a comment becomes (#1347), by the spec's table:
//
// - exact or whitespace-normalized, 8 words or more, one place in one version: convert
// - close (the citation matcher's 80% similarity), or 3 to 7 words: offer
// - several places: offer, saying how many
// - only in an older version: convert, labeled with that version
// - under 3 words, or no match: nothing
//
// Invented bill HB 204 and its text.

const CURRENT = '<html><body><p>Section 1. Each county shall have at least one drop box for ballots.</p>'
  + '<p>Section 2. A drop box shall be emptied daily by two election workers of different parties.</p>'
  + '<p>Section 3. The clerk shall&nbsp;&nbsp;post the notice<br>at  each\npolling place before the polls open.</p>'
  + '<p>Section 4. The board may certify results under &sect;&nbsp;12 of the election code within ten days.</p>'
  + '<p>Section 5. Each county shall report every drop box location to the state board.</p>'
  + '<p>Section 6. Each county shall report every drop box location to the state board.</p></body></html>'
const OLDER = '<html><body><p>Section 1. Each county may have one drop box.</p>'
  + '<p>Section 2. A drop box shall be emptied weekly by one election worker appointed by the clerk.</p>'
  + '<p>Section 4. The board may certify results under &sect;&nbsp;12 of the election code within ten days.</p></body></html>'

const source = (current: string | null = CURRENT, older: string | null = OLDER): BillQuoteSource => ({
  billNumber: 'HB 204',
  versions: [
    { docId: '9003', label: 'Amended', html: current },
    { docId: '9001', label: 'Introduced', html: older },
  ],
})

/** The passage the panel would highlight for a converted quote: billHtmlToText at its offsets, as a passage hash opens it. */
const opened = (html: string, q: { start: number; end: number }) => passageFromOffsets(html, { start: q.start, end: q.end })?.matched

afterEach(() => { vi.unstubAllGlobals() })

describe('judgePaste', () => {
  it('converts an exact passage of 8 words or more in the current version, with its document and offsets', () => {
    const pasted = 'A drop box shall be emptied daily by two election workers of different parties.'
    const v = judgePaste(pasted, source())
    expect(v.kind).toBe('convert')
    if (v.kind !== 'convert') return
    expect(v.older).toBe(false)
    expect(v.quote).toMatchObject({ docId: '9003', bill: 'HB 204', version: 'Amended', text: pasted })
    expect(billHtmlToText(CURRENT).slice(v.quote.start, v.quote.end)).toBe(pasted)
    expect(opened(CURRENT, v.quote)).toBe(pasted)
  })

  it('converts exactly 8 words', () => {
    const v = judgePaste('emptied daily by two election workers of different', source())
    expect(v.kind).toBe('convert')
  })

  it('offers, and does not convert, 7 words', () => {
    const v = judgePaste('emptied daily by two election workers of', source())
    expect(v).toMatchObject({ kind: 'offer', places: 1, close: false })
  })

  it('offers 3 words', () => {
    expect(judgePaste('two election workers', source())).toMatchObject({ kind: 'offer', places: 1 })
  })

  it('shows nothing for under 3 words, even when they are in the bill', () => {
    expect(judgePaste('election workers', source())).toEqual({ kind: 'none' })
    expect(judgePaste('ballots', source())).toEqual({ kind: 'none' })
    expect(judgePaste('', source())).toEqual({ kind: 'none' })
  })

  it('converts a passage whose whitespace differs in the source (line breaks, non-breaking and double spaces), with offsets that open it', () => {
    const pasted = 'The clerk shall post the notice at each polling place before the polls open.'
    const v = judgePaste(pasted, source())
    expect(v.kind).toBe('convert')
    if (v.kind !== 'convert') return
    expect(opened(CURRENT, v.quote)).toBe(pasted)
    expect(v.quote.text).toBe(pasted)
  })

  it('converts a passage across an entity the text leaves as written, covering the whole entity', () => {
    const pasted = 'The board may certify results under § 12 of the election code within ten days.'
    const v = judgePaste(pasted, source())
    expect(v.kind).toBe('convert')
    if (v.kind !== 'convert') return
    expect(billHtmlToText(CURRENT).slice(v.quote.start, v.quote.end)).toBe('The board may certify results under &sect; 12 of the election code within ten days.')
    expect(v.quote.docId).toBe('9003')
    // The quote's text is what the page shows, not the entity as written.
    expect(v.quote.text).toBe('The board may certify results under \u00a7 12 of the election code within ten days.')
  })

  it('decodes curly quotes, apostrophes, and dashes written as entities in the quote\'s text', () => {
    const html = '<p>Section 7. The clerk&rsquo;s office shall publish the &ldquo;voter guide&rdquo; thirty days before the election&mdash;in print.</p>'
    const pasted = 'The clerk\u2019s office shall publish the \u201cvoter guide\u201d thirty days before the election\u2014in print.'
    const v = judgePaste(pasted, { billNumber: 'HB 204', versions: [{ docId: '9007', label: 'Enrolled', html }] })
    expect(v.kind).toBe('convert')
    if (v.kind !== 'convert') return
    expect(v.quote.text).toBe(pasted)
    expect(v.quote.text).not.toMatch(/&[a-z]+;/)
  })

  it('offers, and does not convert, a passage the bill has twice when only one copy matches exactly', () => {
    const html = '<p>Section 8. Each precinct shall post a sample ballot at every entrance to the polling place.</p>'
      + '<p>Section 9. Each precinct shall post a sample ballot at every&nbsp;&nbsp;entrance\nto the polling place.</p>'
    const pasted = 'Each precinct shall post a sample ballot at every entrance to the polling place.'
    const v = judgePaste(pasted, { billNumber: 'HB 204', versions: [{ docId: '9008', label: 'Amended', html }] })
    expect(v).toMatchObject({ kind: 'offer', places: 2, close: false })
    if (v.kind !== 'offer') return
    // The exact copy's offsets.
    expect(billHtmlToText(html).slice(v.quote.start, v.quote.end)).toBe(pasted)
  })

  it('offers, and does not convert, a close match', () => {
    const v = judgePaste('A drop box must be emptied daily by two election workers of different parties.', source())
    expect(v).toMatchObject({ kind: 'offer', close: true, places: 1 })
    if (v.kind !== 'offer') return
    expect(v.quote.docId).toBe('9003')
    expect(opened(CURRENT, v.quote)).toContain('emptied daily by two election workers')
  })

  it('offers a passage found in two places and says so, pointing at the first', () => {
    const pasted = 'Each county shall report every drop box location to the state board.'
    const v = judgePaste(pasted, source())
    expect(v).toMatchObject({ kind: 'offer', places: 2, close: false })
    if (v.kind !== 'offer') return
    expect(opened(CURRENT, v.quote)).toBe(pasted)
    expect(billHtmlToText(CURRENT).indexOf(pasted)).toBe(v.quote.start)
  })

  it('converts a passage found only in an older version, labeled with that version', () => {
    const pasted = 'A drop box shall be emptied weekly by one election worker appointed by the clerk.'
    const v = judgePaste(pasted, source())
    expect(v.kind).toBe('convert')
    if (v.kind !== 'convert') return
    expect(v.older).toBe(true)
    expect(v.quote).toMatchObject({ docId: '9001', version: 'Introduced' })
    expect(opened(OLDER, v.quote)).toBe(pasted)
  })

  it('prefers the current version when the passage is in both', () => {
    const v = judgePaste('The board may certify results under § 12 of the election code within ten days.', source())
    expect(v.kind === 'convert' && v.quote.docId).toBe('9003')
    expect(v.kind === 'convert' && v.older).toBe(false)
  })

  it('prefers an exact passage in an older version to a close one in the current', () => {
    // "Each county may have one drop box." is the older Section 1; the current one is close but reworded.
    const v = judgePaste('Section 1. Each county may have one drop box.', source())
    expect(v.kind === 'offer' || v.kind === 'convert' ? v.quote.docId : null).toBe('9001')
  })

  it('shows nothing for text not in the bill', () => {
    expect(judgePaste('The governor may veto any line item of an appropriation bill passed by the legislature.', source())).toEqual({ kind: 'none' })
  })

  it('shows nothing while no bill text is loaded, or with no source at all', () => {
    const pasted = 'A drop box shall be emptied daily by two election workers of different parties.'
    expect(judgePaste(pasted, source(null, null))).toEqual({ kind: 'none' })
    expect(judgePaste(pasted, { billNumber: 'HB 204', versions: [] })).toEqual({ kind: 'none' })
    expect(judgePaste(pasted, null)).toEqual({ kind: 'none' })
  })

  it('matches against an older version that is loaded while the current one is not', () => {
    const v = judgePaste('A drop box shall be emptied weekly by one election worker appointed by the clerk.', source(null))
    expect(v.kind === 'convert' && v.quote.docId).toBe('9001')
  })

  it('makes no network request to match', () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    judgePaste('A drop box shall be emptied daily by two election workers of different parties.', source())
    judgePaste('nothing like the bill at all in these words here', source())
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('keeps the labels to what the sanitizers allow', () => {
    const v = judgePaste('A drop box shall be emptied daily by two election workers of different parties.', {
      billNumber: 'HB 204<script>',
      versions: [{ docId: '9003', label: 'Amended: "House" <b>', html: CURRENT }],
    })
    expect(v.kind === 'convert' && v.quote.bill).toBe('HB 204 script')
    expect(v.kind === 'convert' && v.quote.version).toBe('Amended House b')
  })

  it('normalizes a document once: a second paste into the same bill reuses it', () => {
    // A document no other test uses, so the cache starts without it.
    const html = '<p>Section 11. The secretary shall keep the canvass records for twenty two months after the count.</p>'
    const src = { billNumber: 'HB 204', versions: [{ docId: '9011', label: 'Introduced', html }] }
    const prepare = vi.mocked(preparePassageDoc)
    prepare.mockClear()
    judgePaste('The secretary shall keep the canvass records for twenty two months after the count.', src)
    judgePaste('a member\'s own words about something else entirely here', src)
    judgePaste('keep the canvass records', src)
    expect(prepare.mock.calls.filter(([text]) => text === billHtmlToText(html))).toHaveLength(1)
  })
})
