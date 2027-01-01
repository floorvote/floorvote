import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { BillTextPanel, type HtmlPassageRequest } from './BillTextPanel'
import { judgePaste } from '../lib/billQuoteMatch'

// Bill quotes (#1347) end to end at the panel: a pasted passage is matched
// against the text the panel loaded, and the posted quote opens the panel at
// its passage hash, #text-{docId}:{start}-{end}. These open the panel at the
// offsets the matcher produced, as the bill page does for that hash, and check
// the highlighted text is the pasted passage, whitespace and entities included.
// They also check the panel hands each document it loads to the composer.
// Invented bill HB 204.

const HTML = '<!DOCTYPE html><html><body>'
  + '<p>Section 1. Each county shall have at least one drop box for ballots.</p>'
  + '<p>Section 2. The clerk shall&nbsp;&nbsp;post the <b>notice</b><br>at  each\npolling place before the polls open.</p>'
  + '<p>Section 3. The board may certify results under &sect;&nbsp;12 of the election code within ten days.</p>'
  + '</body></html>'
const TEXT = { docId: '9001', type: 'Introduced', date: '2026-01-01', mime: 'text/html', stateLink: null, altStateLink: null }

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === '/api/bills/hb204/text/9001') return new Response(HTML, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    return new Response('{}', { status: 404 })
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

const frame = () => screen.getByTitle(/^Bill text/) as HTMLIFrameElement
/** Every highlighted piece of the passage, joined: a passage across inline markup is several marks. */
const highlighted = () => {
  const doc = new DOMParser().parseFromString(frame().getAttribute('srcdoc') ?? '', 'text/html')
  return Array.from(doc.querySelectorAll('mark[data-fv-passage]')).map(m => m.textContent).join('')
}

/** Open the panel at a converted quote's offsets, as the bill page does for its hash. */
async function openAt(pasted: string) {
  const v = judgePaste(pasted, { billNumber: 'HB 204', versions: [{ docId: '9001', label: 'Introduced', html: HTML }] })
  if (v.kind !== 'convert') throw new Error(`expected a conversion, got ${v.kind}`)
  const passage: HtmlPassageRequest = { key: 1, billId: 'hb204', billNumber: 'HB 204', document: TEXT, matched: '', quoteAt: { start: v.quote.start, end: v.quote.end }, fromOffsets: true }
  render(<BillTextPanel billId="hb204" texts={[TEXT]} externalOpen passage={passage} />)
  await waitFor(() => expect(frame().title).toMatch(/passage highlighted/))
}

const squash = (s: string) => s.replace(/\s+/g, '')

describe('BillTextPanel, opening a bill quote', () => {
  it('highlights exactly the pasted passage', async () => {
    const pasted = 'Each county shall have at least one drop box for ballots.'
    await openAt(pasted)
    expect(highlighted()).toBe(pasted)
  })

  it('highlights a passage whose whitespace and markup differ from the paste (line breaks, double and non-breaking spaces)', async () => {
    const pasted = 'The clerk shall post the notice at each polling place before the polls open.'
    await openAt(pasted)
    // The frame's text nodes keep the document's own spacing; the characters are the paste's.
    expect(squash(highlighted())).toBe(squash(pasted))
    expect(highlighted().startsWith('The clerk')).toBe(true)
    expect(highlighted().endsWith('polls open.')).toBe(true)
  })

  it('highlights a passage across an entity', async () => {
    const pasted = 'The board may certify results under § 12 of the election code within ten days.'
    await openAt(pasted)
    expect(squash(highlighted())).toBe(squash(pasted))
  })
})

describe('BillTextPanel, handing loaded text to the composer', () => {
  it('reports each HTML document it loads, with its text', async () => {
    const onTextLoaded = vi.fn()
    render(<BillTextPanel billId="hb204" texts={[TEXT]} externalOpen onTextLoaded={onTextLoaded} />)
    await waitFor(() => expect(onTextLoaded).toHaveBeenCalledWith('9001', HTML))
  })
})

describe('BillTextPanel, the version shown (#1348)', () => {
  it('tells the page which document it shows, at first and when another version is picked', async () => {
    const PDF = { docId: '9101', type: 'Printed', date: '2026-01-03', mime: 'application/pdf', stateLink: null, altStateLink: null }
    const onVersionShown = vi.fn()
    render(<BillTextPanel billId="hb204" texts={[TEXT, PDF]} externalOpen onVersionShown={onVersionShown} />)
    await waitFor(() => expect(onVersionShown).toHaveBeenLastCalledWith('9001'))
    fireEvent.click(screen.getByRole('button', { name: /Printed/ }))
    await waitFor(() => expect(onVersionShown).toHaveBeenLastCalledWith('9101'))
  })
})
