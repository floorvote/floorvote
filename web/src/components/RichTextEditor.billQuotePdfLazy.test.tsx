// pdf.js loads only when a paste needs it (#1348). The mock counts how many times the
// module is evaluated. A mock's factory runs once per test file, so these tests run in
// order in a file of their own: first the pastes that must not load pdf.js, then the one
// that does. Invented bill HB 204 and generated PDFs.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { RichTextEditor } from './RichTextEditor'
import { pdfResponse } from '../test/pdfFixture'
import type { BillQuoteSource } from '../lib/billQuoteMatch'

const pdfjs = vi.hoisted(() => ({ loaded: 0 }))
vi.mock('pdfjs-dist', async importOriginal => {
  pdfjs.loaded++
  return importOriginal()
})
vi.mock('../lib/api', () => ({ apiFetch: vi.fn(() => Promise.resolve([])) }))
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u2', role: 'member' } }) }))

beforeAll(() => {
  document.elementFromPoint = () => null
  Element.prototype.scrollIntoView = vi.fn()
  // The test DOM has no layout: ProseMirror's scroll after an edit asks for rects.
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => new DOMRect()
})

const PAGES = [
  ['Section 1. Each county shall have at least one drop box for ballots in every precinct.'],
  ['Section 2. A drop box shall be emptied daily by two election workers of different parties.'],
]
const EXACT = 'A drop box shall be emptied daily by two election workers of different parties.'
const pdfVersion = { docId: '9003', label: 'Amended', html: null, pdf: { url: '/api/bills/b1/text/9003' } }
const PDF_SOURCE: BillQuoteSource = { billNumber: 'HB 204', versions: [pdfVersion] }
const HTML_SOURCE: BillQuoteSource = { billNumber: 'HB 204', versions: [{ docId: '9010', label: 'Amended', html: `<html><body><p>${EXACT}</p></body></html>` }] }
const NEWER_HTML_SOURCE: BillQuoteSource = { billNumber: 'HB 204', versions: [HTML_SOURCE.versions[0], { ...pdfVersion, label: 'Introduced' }] }

let fetched: string[]
beforeEach(() => {
  fetched = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    fetched.push(String(input))
    return pdfResponse(PAGES)
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

async function mount(source: BillQuoteSource | null) {
  const utils = render(<RichTextEditor onSubmit={vi.fn()} billQuoteSource={source ? () => source : undefined} />)
  await waitFor(() => expect(utils.container.querySelector('.ProseMirror')).not.toBeNull())
  const pm = utils.container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }
  return { ...utils, pm, editor: pm.editor }
}

function paste(pm: HTMLElement, text: string) {
  fireEvent.paste(pm, {
    clipboardData: { types: ['text/plain'], files: [], items: [], getData: (t: string) => (t === 'text/plain' ? text : '') },
  })
}

const billQuoteIn = (editor: Editor) => new DOMParser().parseFromString(editor.getHTML(), 'text/html').body.querySelector('blockquote[data-doc-id]')
const settle = () => new Promise(r => setTimeout(r, 50))

describe('pdf.js is loaded only by a paste on a PDF bill', () => {
  it('is not loaded when the composer mounts on a PDF bill', async () => {
    await mount(PDF_SOURCE)
    expect(pdfjs.loaded).toBe(0)
  })

  it('is not loaded by a paste on a bill with no PDF, which converts from the HTML', async () => {
    const { pm, editor } = await mount(HTML_SOURCE)
    paste(pm, EXACT)
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    expect(pdfjs.loaded).toBe(0)
    expect(fetched).toEqual([])
  })

  it('is not loaded by a composer with no bill', async () => {
    const { pm } = await mount(null)
    paste(pm, EXACT)
    await settle()
    expect(pdfjs.loaded).toBe(0)
    expect(fetched).toEqual([])
  })

  it('is not loaded by a paste of under 3 words on a PDF bill, which reads nothing', async () => {
    const { pm } = await mount(PDF_SOURCE)
    paste(pm, 'two words')
    await settle()
    expect(pdfjs.loaded).toBe(0)
    expect(fetched).toEqual([])
  })

  it('is not loaded when a newer HTML version already has the passage', async () => {
    const { pm, editor } = await mount(NEWER_HTML_SOURCE)
    paste(pm, EXACT)
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    expect(billQuoteIn(editor)!.getAttribute('data-doc-id')).toBe('9010')
    expect(pdfjs.loaded).toBe(0)
    expect(fetched).toEqual([])
  })

  it('is loaded by the first paste of a passage on a PDF bill, once, however many pastes follow', async () => {
    const { pm, editor } = await mount(PDF_SOURCE)
    expect(pdfjs.loaded).toBe(0)
    paste(pm, EXACT)
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    expect(pdfjs.loaded).toBe(1)
    await userEvent.click(await screen.findByRole('button', { name: 'Bill quote options' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    paste(pm, 'Each county shall have at least one drop box for ballots in every precinct.')
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    expect(pdfjs.loaded).toBe(1)
    expect(fetched).toEqual(['/api/bills/b1/text/9003'])
  })
})
