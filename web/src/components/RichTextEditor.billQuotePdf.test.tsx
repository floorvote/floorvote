// Pasting text from a PDF bill makes a bill quote with a page (#1348). The same
// rules as an HTML bill: the paste lands as text, then converts (its options menu has Keep as text) or is
// offered. pdf.js reads the PDF, and loads only when a paste needs it. A PDF with
// no text layer asks for the page. Invented bill HB 204 and generated PDFs.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { RichTextEditor } from './RichTextEditor'
import { sanitize } from './CommentContent'
import { resetPdfTextCache } from '../lib/pdfText'
import { pdfResponse } from '../test/pdfFixture'
import type { BillQuoteSource } from '../lib/billQuoteMatch'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn(() => Promise.resolve([])) }))
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u2', role: 'member' } }) }))

beforeAll(() => {
  document.elementFromPoint = () => null
  Element.prototype.scrollIntoView = vi.fn()
  // The test DOM has no layout: ProseMirror's scroll after an undo asks for rects.
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => new DOMRect()
})

const PAGES = [
  ['Section 1. Each county shall have at least one drop box for ballots in every precinct.'],
  ['Section 2. A drop box shall be emptied daily by two election workers of different parties.', 'Section 3. The clerk shall post the notice at each polling place before the polls open.'],
  ['Section 4. Each county shall report every drop box location to the state board.'],
  ['Section 5. Each county shall report every drop box location to the state board.'],
  ['Section 6. Each county shall pro-', 'vide a receipt to each voter who returns a ballot at a drop box.'],
]
const URLS = { current: '/api/bills/b1/text/9003', scan: '/api/bills/b1/text/9004', html: '/api/bills/b1/text/9010' }
const pdf = (docId: string, label: string) => ({ docId, label, html: null, pdf: { url: `/api/bills/b1/text/${docId}` } })
const PDF_SOURCE: BillQuoteSource = { billNumber: 'HB 204', versions: [pdf('9003', 'Amended')] }
const SCAN_SOURCE: BillQuoteSource = { billNumber: 'HB 204', versions: [pdf('9004', 'Printed')] }

const EXACT = 'A drop box shall be emptied daily by two election workers of different parties.'
const TWICE = 'Each county shall report every drop box location to the state board.'
const HYPHEN = 'Each county shall provide a receipt to each voter who returns a ballot at a drop box.'
const EIGHT = 'The board shall certify the results of each election within ten days.'

let fetched: string[]
let answer: (url: string) => Response | Promise<Response>
beforeEach(() => {
  resetPdfTextCache()
  fetched = []
  answer = url => (url === URLS.scan ? pdfResponse([[], [], []]) : pdfResponse(PAGES))
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    fetched.push(String(input))
    return answer(String(input))
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

async function mount(source: BillQuoteSource | null = PDF_SOURCE) {
  const onSubmit = vi.fn()
  const utils = render(<RichTextEditor onSubmit={onSubmit} billQuoteSource={source ? () => source : undefined} />)
  await waitFor(() => expect(utils.container.querySelector('.ProseMirror')).not.toBeNull())
  const pm = utils.container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }
  return { ...utils, onSubmit, pm, editor: pm.editor }
}

function paste(pm: HTMLElement, text: string) {
  fireEvent.paste(pm, {
    clipboardData: { types: ['text/plain'], files: [], items: [], getData: (t: string) => (t === 'text/plain' ? text : '') },
  })
}

const body = (html: string) => new DOMParser().parseFromString(html, 'text/html').body
const billQuoteIn = (editor: Editor) => body(editor.getHTML()).querySelector('blockquote[data-doc-id]')
const bar = () => screen.queryByTestId('bill-quote-bar')
const barButton = (name: string | RegExp) => within(bar()!).getByRole('button', { name })
const textIn = (editor: Editor) => editor.getText()
/** The bill quote as the composer shows it (its view is drawn just after the conversion), its header, and its options button. */
const shown = (pm: HTMLElement) => pm.querySelector('blockquote[data-doc-id]') as HTMLElement
const shownHeader = (pm: HTMLElement) => shown(pm).querySelector(':scope > p:first-child') as HTMLElement
const optionsButton = (pm: HTMLElement) => within(shown(pm)).getByRole('button', { name: 'Bill quote options' })

describe('pasting from a text PDF', () => {
  it('converts an exact passage of 8 words or more to a bill quote with its page, and shows no bar', async () => {
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    const q = billQuoteIn(editor)!
    expect(q.getAttribute('data-doc-id')).toBe('9003')
    expect(q.getAttribute('data-page')).toBe('2')
    expect(q.hasAttribute('data-start')).toBe(false)
    expect(q.hasAttribute('data-end')).toBe(false)
    expect(q.getAttribute('data-bill')).toBe('HB 204')
    expect(q.getAttribute('data-version')).toBe('Amended')
    expect(Array.from(q.querySelectorAll('p')).map(p => p.textContent)).toEqual(['HB 204, Amended, p. 2', EXACT])
    expect(bar()).toBeNull()
    expect(fetched).toEqual([URLS.current])
  })

  it('shows the header "From the bill text (<version>, p. N)", with no bill number, and an options menu', async () => {
    const { pm } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(shown(pm)).not.toBeNull())
    expect(shownHeader(pm).textContent).toBe('From the bill text (Amended, p. 2)')
    expect(shown(pm).querySelector('[data-bill-chip]')).toBeNull()
    expect(shown(pm).getAttribute('data-page')).toBe('2')
    expect(shown(pm).hasAttribute('data-start')).toBe(false)
    expect(optionsButton(pm).getAttribute('aria-haspopup')).toBe('menu')
    expect(optionsButton(pm).querySelector('.material-symbols-outlined')?.textContent).toBe('more_vert')
  })

  it('shows a bill chip, the version, and the page for a PDF quote from a different bill, as when editing a comment that holds one', async () => {
    const stored = '<blockquote data-doc-id="9003" data-page="4" data-bill="SB 88" data-version="Amended"><p>SB 88, Amended, p. 4</p><p>Quoted words.</p></blockquote><p>Mine.</p>'
    const onSubmit = vi.fn()
    const utils = render(<RichTextEditor onSubmit={onSubmit} billQuoteSource={() => PDF_SOURCE} initialContent={stored} />)
    await waitFor(() => expect(utils.container.querySelector('blockquote[data-doc-id]')).not.toBeNull())
    const pm = utils.container.querySelector('.ProseMirror') as HTMLElement
    expect(shownHeader(pm).textContent).toBe('From the bill text of SB 88 (Amended, p. 4)')
    expect(shown(pm).querySelector('[data-bill-chip]')!.textContent).toBe('SB 88')
  })

  it('stores the quote as before, label paragraph with its page included', async () => {
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    expect(billQuoteIn(editor)!.getAttributeNames()).toEqual(['data-doc-id', 'data-page', 'data-bill', 'data-version'])
    expect(billQuoteIn(editor)!.querySelector('p')!.textContent).toBe('HB 204, Amended, p. 2')
  })

  it('shows the pasted text first, and keeps a stored quote through the sanitizer', async () => {
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    expect(textIn(editor)).toContain(EXACT)
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    const stored = editor.getHTML()
    expect(sanitize(stored)).toBe(stored)
  })

  it('has no Undo action of its own', async () => {
    const { pm } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(shown(pm)).not.toBeNull())
    expect(within(shown(pm)).queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(screen.queryByText(/Made a bill quote/i)).toBeNull()
  })

  it('returns the plain text on a single editor undo, as its own step', async () => {
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    act(() => { editor.commands.undo() })
    expect(billQuoteIn(editor)).toBeNull()
    expect(textIn(editor)).toContain(EXACT)
  })

  it('gives back the pasted text on "Keep as text" in the quote\'s options menu', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(shown(pm)).not.toBeNull())
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    expect(billQuoteIn(editor)).toBeNull()
    expect(textIn(editor)).toBe(EXACT)
    expect(bar()).toBeNull()
  })

  it('puts a PDF paste made on its own line back on its own line, touching the paragraph before it', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const utils = render(<RichTextEditor onSubmit={onSubmit} billQuoteSource={() => PDF_SOURCE} initialContent="<p>Hello</p><p></p>" />)
    await waitFor(() => expect(utils.container.querySelector('.ProseMirror')).not.toBeNull())
    const pm = utils.container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }
    await act(async () => { pm.editor.commands.setTextSelection(pm.editor.state.doc.content.size - 1) })
    paste(pm, EXACT)
    await waitFor(() => expect(shown(pm)).not.toBeNull())
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    expect(pm.editor.getHTML()).toBe(`<p>Hello</p><p>${EXACT}</p>`)
  })

  it('returns focus to the options button when the menu is closed with Escape', async () => {
    const user = userEvent.setup()
    const { pm } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(shown(pm)).not.toBeNull())
    const button = optionsButton(pm)
    await user.click(button)
    await screen.findByRole('menuitem', { name: 'Keep as text' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
    expect(document.activeElement).toBe(button)
  })

  it('leaves focus where the user clicked when the menu is closed by a click into the editor text', async () => {
    const user = userEvent.setup()
    const utils = render(<RichTextEditor onSubmit={vi.fn()} billQuoteSource={() => PDF_SOURCE} initialContent="<p>Hello there</p>" />)
    await waitFor(() => expect(utils.container.querySelector('.ProseMirror')).not.toBeNull())
    const pm = utils.container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }
    await act(async () => { pm.editor.commands.setTextSelection(pm.editor.state.doc.content.size - 1) })
    paste(pm, EXACT)
    await waitFor(() => expect(shown(pm)).not.toBeNull())
    const button = optionsButton(pm)
    await user.click(button)
    await screen.findByRole('menuitem', { name: 'Keep as text' })
    await user.click(pm.querySelector('p')!)
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
    expect(document.activeElement).not.toBe(button)
    expect(pm.contains(document.activeElement)).toBe(true)
  })

  it('returns to the quote with the editor\'s undo after "Keep as text"', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(shown(pm)).not.toBeNull())
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    act(() => { editor.commands.undo() })
    expect(billQuoteIn(editor)).not.toBeNull()
    expect(billQuoteIn(editor)!.getAttribute('data-page')).toBe('2')
  })

  it('records the first page of a passage that runs onto the next page', async () => {
    answer = () => pdfResponse([['Section 7. Each county shall publish the results of every election'], ['within thirty days and post a copy at the county office.']])
    const { pm, editor } = await mount()
    paste(pm, 'publish the results of every election within thirty days and post a copy at the county office.')
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    expect(billQuoteIn(editor)!.getAttribute('data-page')).toBe('1')
  })

  it('offers, and says 2 places, for the same passage on two pages, and converts to the first page when taken', async () => {
    const { pm, editor } = await mount()
    paste(pm, TWICE)
    await waitFor(() => expect(bar()).not.toBeNull())
    expect(bar()!.textContent).toMatch(/2 places/)
    expect(billQuoteIn(editor)).toBeNull()
    fireEvent.click(barButton('Make it a bill quote'))
    expect(billQuoteIn(editor)!.getAttribute('data-page')).toBe('3')
  })

  it('offers for 7 words and a close match, and converts nothing by itself', async () => {
    const { pm, editor } = await mount()
    paste(pm, 'emptied daily by two election workers of')
    await waitFor(() => expect(bar()).not.toBeNull())
    expect(bar()!.textContent).toMatch(/Make it a bill quote\?/)
    expect(billQuoteIn(editor)).toBeNull()
    fireEvent.click(barButton('Keep as text'))
    paste(pm, 'A drop box must be emptied daily by two election workers of different parties.')
    await waitFor(() => expect(bar()!.textContent).toMatch(/looks like/))
    expect(billQuoteIn(editor)).toBeNull()
  })

  it('finds a passage the PDF broke with a line-end hyphen', async () => {
    const { pm, editor } = await mount()
    paste(pm, HYPHEN)
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    expect(billQuoteIn(editor)!.getAttribute('data-page')).toBe('5')
  })

  it('shows nothing for text that is not in the PDF, or under 3 words', async () => {
    const { pm, editor } = await mount()
    paste(pm, 'Words that appear nowhere in this bill, not even close at all, honestly.')
    await new Promise(r => setTimeout(r, 50))
    paste(pm, 'two words')
    await new Promise(r => setTimeout(r, 50))
    expect(bar()).toBeNull()
    expect(billQuoteIn(editor)).toBeNull()
  })
})

describe('pasting from a PDF with no text layer', () => {
  it('asks for the page, with a page field, and creates a bill quote with that page', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount(SCAN_SOURCE)
    paste(pm, EIGHT)
    await waitFor(() => expect(bar()).not.toBeNull())
    expect(bar()!.textContent).toMatch(/scan/i)
    expect(billQuoteIn(editor)).toBeNull()
    const field = within(bar()!).getByRole('spinbutton', { name: /page/i })
    await user.type(field, '2')
    fireEvent.click(barButton('Make it a bill quote'))
    const q = billQuoteIn(editor)!
    expect(q.getAttribute('data-page')).toBe('2')
    expect(q.getAttribute('data-doc-id')).toBe('9004')
    expect(q.getAttribute('data-version')).toBe('Printed')
    expect(Array.from(q.querySelectorAll('p')).map(p => p.textContent)).toEqual(['HB 204, Printed, p. 2', EIGHT])
    expect(bar()).toBeNull()
  })

  it('rejects a page past the page count, zero, and a fraction, and creates nothing', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount(SCAN_SOURCE)
    paste(pm, EIGHT)
    await waitFor(() => expect(bar()).not.toBeNull())
    const field = within(bar()!).getByRole('spinbutton', { name: /page/i })
    for (const bad of ['4', '0', '2.5', '-1', '999']) {
      await user.clear(field)
      await user.type(field, bad)
      fireEvent.click(barButton('Make it a bill quote'))
      expect(billQuoteIn(editor), bad).toBeNull()
      expect(within(bar()!).getByRole('alert').textContent).toMatch(/1 to 3/)
    }
    expect(textIn(editor)).toContain(EIGHT)
  })

  it('rejects an empty page field', async () => {
    const { pm, editor } = await mount(SCAN_SOURCE)
    paste(pm, EIGHT)
    await waitFor(() => expect(bar()).not.toBeNull())
    fireEvent.click(barButton('Make it a bill quote'))
    expect(billQuoteIn(editor)).toBeNull()
    expect(within(bar()!).getByRole('alert')).toBeTruthy()
  })

  it('accepts the first and the last page, and Enter in the field', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount(SCAN_SOURCE)
    paste(pm, EIGHT)
    await waitFor(() => expect(bar()).not.toBeNull())
    await user.type(within(bar()!).getByRole('spinbutton', { name: /page/i }), '3{Enter}')
    expect(billQuoteIn(editor)!.getAttribute('data-page')).toBe('3')
  })

  it('keeps the text on "Keep as text"', async () => {
    const { pm, editor } = await mount(SCAN_SOURCE)
    paste(pm, EIGHT)
    await waitFor(() => expect(bar()).not.toBeNull())
    fireEvent.click(barButton('Keep as text'))
    expect(bar()).toBeNull()
    expect(billQuoteIn(editor)).toBeNull()
    expect(textIn(editor)).toContain(EIGHT)
  })

  it('shows nothing for a short paste', async () => {
    const { pm } = await mount(SCAN_SOURCE)
    paste(pm, 'The board shall certify.')
    await new Promise(r => setTimeout(r, 50))
    expect(bar()).toBeNull()
  })

  it('does not convert once the pasted text has been edited away', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount(SCAN_SOURCE)
    paste(pm, EIGHT)
    await waitFor(() => expect(bar()).not.toBeNull())
    act(() => { editor.commands.clearContent() })
    await waitFor(() => expect(bar()).toBeNull())
    expect(billQuoteIn(editor)).toBeNull()
    void user
  })
})

describe('undo after a late conversion', () => {
  it('leaves what was typed right after the conversion as its own undo step, so one undo removes only that', async () => {
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    // Where the caret is after a paste: just after the quote that replaced it.
    let after = 0
    editor.state.doc.descendants((node, pos) => { if (node.type.name === 'billQuote') after = pos + node.nodeSize })
    act(() => { editor.chain().insertContentAt(after, { type: 'paragraph', content: [{ type: 'text', text: 'x' }] }).run() })
    expect(textIn(editor)).toContain('x')
    act(() => { editor.commands.undo() })
    expect(textIn(editor)).not.toMatch(/x$/)
    expect(billQuoteIn(editor)).not.toBeNull()
    act(() => { editor.commands.undo() })
    expect(billQuoteIn(editor)).toBeNull()
    expect(textIn(editor)).toContain(EXACT)
  })
})

describe('a PDF that cannot be read', () => {
  it('is a plain paste when the fetch fails, with no error, and the next paste does not fetch again', async () => {
    answer = () => { throw new TypeError('Failed to fetch') }
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(fetched).toHaveLength(1))
    await new Promise(r => setTimeout(r, 30))
    expect(textIn(editor)).toContain(EXACT)
    expect(bar()).toBeNull()
    expect(billQuoteIn(editor)).toBeNull()
    paste(pm, EXACT)
    await new Promise(r => setTimeout(r, 30))
    expect(fetched).toHaveLength(1)
    expect(bar()).toBeNull()
  })

  it('is a plain paste when the file is not a PDF', async () => {
    answer = () => new Response('<!DOCTYPE html><html><body>Not found</body></html>', { status: 200 })
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(fetched).toHaveLength(1))
    await new Promise(r => setTimeout(r, 30))
    expect(bar()).toBeNull()
    expect(textIn(editor)).toContain(EXACT)
  })
})

describe('while the PDF is being read', () => {
  it('does not convert when the pasted text was edited meanwhile', async () => {
    let release!: () => void
    answer = () => new Promise<Response>(resolve => { release = () => resolve(pdfResponse(PAGES)) })
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    await waitFor(() => expect(fetched).toHaveLength(1))
    act(() => { editor.commands.setContent('<p>something else now</p>') })
    release()
    await new Promise(r => setTimeout(r, 100))
    expect(bar()).toBeNull()
    expect(billQuoteIn(editor)).toBeNull()
    expect(textIn(editor)).toContain('something else now')
  })

  it('judges only the latest paste when a second comes before the first is read', async () => {
    let release!: () => void
    answer = () => new Promise<Response>(resolve => { release = () => resolve(pdfResponse(PAGES)) })
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    paste(pm, HYPHEN)
    await waitFor(() => expect(fetched).toHaveLength(1))
    release()
    await waitFor(() => expect(billQuoteIn(editor)).not.toBeNull())
    await new Promise(r => setTimeout(r, 50))
    const quotes = body(editor.getHTML()).querySelectorAll('blockquote[data-doc-id]')
    expect(quotes).toHaveLength(1)
    expect(quotes[0].getAttribute('data-page')).toBe('5')
    expect(textIn(editor)).toContain(EXACT)
  })
})
