// Pasting bill text makes a bill quote (#1347). The composer lets a paste land
// as text, then checks it against the text the bill text panel has loaded and,
// in a separate step (so one undo returns the plain text), converts it or offers
// to. Invented bill HB 204 and its text.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { RichTextEditor } from './RichTextEditor'
import { sanitize } from './CommentContent'
import { apiFetch } from '../lib/api'
import type { BillQuoteSource } from '../lib/billQuoteMatch'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn(() => Promise.resolve([])) }))
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u2', role: 'member' } }) }))

beforeAll(() => {
  document.elementFromPoint = () => null
  Element.prototype.scrollIntoView = vi.fn()
})

const CURRENT = '<html><body><p>Section 1. Each county shall have at least one drop box for ballots.</p>'
  + '<p>Section 2. A drop box shall be emptied daily by two election workers of different parties.</p>'
  + '<p>Section 3. The clerk shall&nbsp;&nbsp;post the notice<br>at  each\npolling place before the polls open.</p>'
  + '<p>Section 5. Each county shall report every drop box location to the state board.</p>'
  + '<p>Section 6. Each county shall report every drop box location to the state board.</p></body></html>'
const OLDER = '<html><body><p>Section 2. A drop box shall be emptied weekly by one election worker appointed by the clerk.</p></body></html>'

const SOURCE: BillQuoteSource = {
  billNumber: 'HB 204',
  versions: [{ docId: '9003', label: 'Amended', html: CURRENT }, { docId: '9001', label: 'Introduced', html: OLDER }],
}

const EXACT = 'A drop box shall be emptied daily by two election workers of different parties.'
const SEVEN = 'emptied daily by two election workers of'
const CLOSE = 'A drop box must be emptied daily by two election workers of different parties.'
const TWICE = 'Each county shall report every drop box location to the state board.'
const OLD_ONLY = 'A drop box shall be emptied weekly by one election worker appointed by the clerk.'
const SPACED = 'The clerk shall post the notice at each polling place before the polls open.'

let fetchSpy: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response('{}'))
  vi.stubGlobal('fetch', fetchSpy)
})
afterEach(() => { vi.unstubAllGlobals() })

async function mount(source: (() => BillQuoteSource | null) | null = () => SOURCE, props: Partial<React.ComponentProps<typeof RichTextEditor>> = {}) {
  const onSubmit = vi.fn()
  const utils = render(<RichTextEditor onSubmit={onSubmit} billQuoteSource={source ?? undefined} {...props} />)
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
/** A button in the bar (the toolbar has an Undo of its own). */
const barButton = (name: string) => within(bar()!).getByRole('button', { name })

describe('pasting bill text: automatic conversion', () => {
  it('converts an exact passage of 8 words or more to a bill quote with its document and offsets, and shows Undo', async () => {
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    const q = billQuoteIn(editor)!
    expect(q).not.toBeNull()
    expect(q.getAttribute('data-doc-id')).toBe('9003')
    const start = Number(q.getAttribute('data-start'))
    const end = Number(q.getAttribute('data-end'))
    expect(end).toBeGreaterThan(start)
    expect(q.getAttribute('data-bill')).toBe('HB 204')
    expect(q.getAttribute('data-version')).toBe('Amended')
    expect(Array.from(q.querySelectorAll('p')).map(p => p.textContent)).toEqual(['HB 204, Amended', EXACT])
    expect(bar()!.textContent).toMatch(/bill quote/i)
    expect(barButton('Undo')).toBeTruthy()
    expect(barButton('Keep as text')).toBeTruthy()
  })

  it('converts a passage whose whitespace differs in the source', async () => {
    const { pm, editor } = await mount()
    paste(pm, SPACED)
    const q = billQuoteIn(editor)!
    expect(q.querySelectorAll('p')[1].textContent).toBe(SPACED)
  })

  it('converts a passage found only in an older version, labeled with that version', async () => {
    const { pm, editor } = await mount()
    paste(pm, OLD_ONLY)
    const q = billQuoteIn(editor)!
    expect(q.getAttribute('data-doc-id')).toBe('9001')
    expect(q.getAttribute('data-version')).toBe('Introduced')
    expect(q.querySelector('p')!.textContent).toBe('HB 204, Introduced')
    expect(bar()!.textContent).toContain('Introduced')
    expect(bar()!.textContent).toMatch(/older version/)
  })

  it('leaves the pasted plain text after Undo, and closes the bar', async () => {
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    fireEvent.click(barButton('Undo'))
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).toBe(EXACT)
    expect(bar()).toBeNull()
  })

  it('takes one undo step to go from the bill quote back to the plain text, and a second to remove the paste', async () => {
    const { pm, editor } = await mount()
    await act(async () => { editor.commands.insertContent('Look: ') })
    // A paste right after typing is still its own steps.
    paste(pm, EXACT)
    expect(billQuoteIn(editor)).not.toBeNull()
    act(() => { editor.commands.undo() })
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).toContain(EXACT)
    act(() => { editor.commands.undo() })
    expect(editor.getText()).not.toContain('drop box')
  })

  it('leaves plain text and closes the bar on "Keep as text"', async () => {
    const { pm, editor } = await mount()
    paste(pm, EXACT)
    fireEvent.click(barButton('Keep as text'))
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).toBe(EXACT)
    expect(bar()).toBeNull()
  })

  it('posts the bill quote with attributes the sanitizer keeps', async () => {
    const { pm, onSubmit } = await mount()
    paste(pm, EXACT)
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    const html = onSubmit.mock.calls[0][0] as string
    const q = body(sanitize(html)).querySelector('blockquote')!
    expect(q.getAttributeNames()).toEqual(['data-doc-id', 'data-start', 'data-end', 'data-bill', 'data-version'])
  })

  it('reads a bill quote back when a comment holding one is edited', async () => {
    const stored = '<blockquote data-doc-id="9003" data-start="70" data-end="150" data-bill="HB 204" data-version="Amended"><p>HB 204, Amended</p><p>Quoted words.</p></blockquote><p>Mine.</p>'
    const { editor } = await mount(null, { initialContent: stored })
    const q = billQuoteIn(editor)!
    expect([q.getAttribute('data-doc-id'), q.getAttribute('data-start'), q.getAttribute('data-end'), q.getAttribute('data-version')]).toEqual(['9003', '70', '150', 'Amended'])
    expect(q.querySelectorAll('p')[1].textContent).toBe('Quoted words.')
  })
})

describe('pasting bill text: offers', () => {
  it('offers, and does not convert, 3 to 7 words', async () => {
    const { pm, editor } = await mount()
    paste(pm, SEVEN)
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).toBe(SEVEN)
    expect(bar()!.textContent).toContain('Make it a bill quote?')
    fireEvent.click(barButton('Make it a bill quote'))
    const q = billQuoteIn(editor)!
    expect(q.getAttribute('data-doc-id')).toBe('9003')
    expect(q.querySelectorAll('p')[1].textContent).toBe(SEVEN)
    expect(bar()).toBeNull()
  })

  it('offers, and does not convert, a close match', async () => {
    const { pm, editor } = await mount()
    paste(pm, CLOSE)
    expect(billQuoteIn(editor)).toBeNull()
    expect(bar()!.textContent).toContain('Make it a bill quote?')
  })

  it('offers a passage found in two places and says so', async () => {
    const { pm, editor } = await mount()
    paste(pm, TWICE)
    expect(billQuoteIn(editor)).toBeNull()
    expect(bar()!.textContent).toContain('2 places')
  })

  it('closes the offer on "Keep as text", leaving the text', async () => {
    const { pm, editor } = await mount()
    paste(pm, SEVEN)
    fireEvent.click(barButton('Keep as text'))
    expect(bar()).toBeNull()
    expect(editor.getText()).toBe(SEVEN)
  })

  it('converts the pasted text where it now is, after typing before it', async () => {
    const { pm, editor } = await mount()
    paste(pm, SEVEN)
    await act(async () => { editor.chain().setTextSelection(1).insertContent('So: ').run() })
    fireEvent.click(barButton('Make it a bill quote'))
    expect(billQuoteIn(editor)!.querySelectorAll('p')[1].textContent).toBe(SEVEN)
    expect(editor.getText()).toContain('So:')
  })

  it('does not convert text the member changed after the offer', async () => {
    const { pm, editor } = await mount()
    paste(pm, SEVEN)
    await act(async () => { editor.commands.setContent('<p>Something else entirely now.</p>') })
    const make = bar() && within(bar()!).queryByRole('button', { name: 'Make it a bill quote' })
    if (make) fireEvent.click(make)
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).toBe('Something else entirely now.')
  })
})

describe('pasting text that is not a bill quote', () => {
  it('shows nothing for under 3 words', async () => {
    const { pm, editor } = await mount()
    paste(pm, 'election workers')
    expect(bar()).toBeNull()
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).toBe('election workers')
  })

  it('shows nothing for text not in the bill', async () => {
    const { pm, editor } = await mount()
    paste(pm, 'The governor may veto any line item of an appropriation bill passed by the legislature.')
    expect(bar()).toBeNull()
    expect(billQuoteIn(editor)).toBeNull()
  })

  it('is a plain paste, with no error, while no bill text is loaded', async () => {
    const { pm, editor } = await mount(() => ({ billNumber: 'HB 204', versions: [{ docId: '9003', label: 'Amended', html: null }] }))
    expect(() => paste(pm, EXACT)).not.toThrow()
    expect(editor.getText()).toBe(EXACT)
    expect(bar()).toBeNull()
  })

  it('is a plain paste in a composer with no bill', async () => {
    const { pm, editor } = await mount(null)
    paste(pm, EXACT)
    expect(editor.getText()).toBe(EXACT)
    expect(bar()).toBeNull()
  })

  it('makes no network request to match', async () => {
    const { pm } = await mount()
    const apiCalls = vi.mocked(apiFetch).mock.calls.length
    const fetches = fetchSpy.mock.calls.length
    paste(pm, EXACT)
    paste(pm, SEVEN)
    paste(pm, 'nothing in these words is in the bill at all')
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(vi.mocked(apiFetch).mock.calls.length).toBe(apiCalls)
    expect(fetchSpy.mock.calls.length).toBe(fetches)
  })
})
