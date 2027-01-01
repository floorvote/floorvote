// Pasting bill text makes a bill quote (#1347). The composer lets a paste land
// as text, then checks it against the text the bill text panel has loaded and,
// in a separate step (so one undo returns the plain text), converts it or offers
// to. Invented bill HB 204 and its text.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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
  // The test DOM has no layout: ProseMirror's scroll after an undo asks for a node's rects.
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => new DOMRect()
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
/** The bill quote as the composer shows it, and its header line. */
const shown = (pm: HTMLElement) => pm.querySelector('blockquote[data-doc-id]') as HTMLElement
const shownHeader = (pm: HTMLElement) => shown(pm).querySelector(':scope > p:first-child') as HTMLElement
const optionsButton = (pm: HTMLElement) => within(shown(pm)).getByRole('button', { name: 'Bill quote options' })

describe('pasting bill text: automatic conversion', () => {
  it('converts an exact passage of 8 words or more to a bill quote with its document and offsets', async () => {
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

/** Paste, and wait for the composer to draw the bill quote it makes (its view is drawn just after the conversion). */
async function pasteShown(pm: HTMLElement, text: string) {
  paste(pm, text)
  await waitFor(() => expect(shown(pm)).not.toBeNull())
}

// What the product owner asked for after trying it on staging.
describe('a converted bill quote in the composer', () => {
  it('shows the header "From the bill text (<version>)", with no bill number, as posted comments do', async () => {
    const { pm } = await mount()
    await pasteShown(pm, EXACT)
    expect(shownHeader(pm).textContent).toBe('From the bill text (Amended)')
    expect(shown(pm).querySelector('[data-bill-chip]')).toBeNull()
  })

  it('shows the version of an older text it was found in', async () => {
    const { pm } = await mount()
    await pasteShown(pm, OLD_ONLY)
    expect(shownHeader(pm).textContent).toBe('From the bill text (Introduced)')
  })

  it('shows a bill chip with the version for a quote from a different bill, as when editing a comment that holds one', async () => {
    const stored = '<blockquote data-doc-id="9003" data-start="70" data-end="150" data-bill="SB 88" data-version="Amended"><p>SB 88, Amended</p><p>Quoted words.</p></blockquote><p>Mine.</p>'
    const { pm } = await mount(() => SOURCE, { initialContent: stored })
    expect(shownHeader(pm).textContent).toBe('From the bill text of SB 88 (Amended)')
    expect(shown(pm).querySelector('[data-bill-chip]')!.textContent).toBe('SB 88')
  })

  it('stores the quote as before: the attributes and the label paragraph are unchanged', async () => {
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    const q = billQuoteIn(editor)!
    expect(q.getAttributeNames()).toEqual(['data-doc-id', 'data-start', 'data-end', 'data-bill', 'data-version'])
    expect(q.querySelector('p')!.textContent).toBe('HB 204, Amended')
  })

  it('shows no confirmation bar, and no Undo button of its own', async () => {
    const { pm } = await mount()
    await pasteShown(pm, EXACT)
    expect(bar()).toBeNull()
    expect(screen.queryByText(/Made a bill quote/i)).toBeNull()
    // The toolbar's own Undo is the only one.
    expect(screen.getAllByRole('button', { name: /^Undo$/ })).toHaveLength(1)
    expect(within(shown(pm)).queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('has no outline around it after it converts, and none is set for a selected quote', async () => {
    const { pm, container } = await mount()
    await pasteShown(pm, EXACT)
    const css = Array.from(container.querySelectorAll('style')).map(s => s.textContent).join('\n')
    expect(css).not.toMatch(/ProseMirror-selectednode[^{]*\{[^}]*outline\s*:\s*[^;}]*(solid|\dpx)/)
    expect(getComputedStyle(shown(pm)).outlineStyle || 'none').toBe('none')
  })

  it('has an options button at its top right with an accessible name, that opens a menu with "Keep as text"', async () => {
    const user = userEvent.setup()
    const { pm } = await mount()
    await pasteShown(pm, EXACT)
    const button = optionsButton(pm)
    // The same vertical, centered kebab as the options button on the bill page (the shared KebabButton).
    expect(button.textContent).not.toMatch(/…|\.\.\./)
    expect(button.querySelector('.material-symbols-outlined')?.textContent).toBe('more_vert')
    expect(button.getAttribute('data-kebab-button')).not.toBeNull()
    expect(button.getAttribute('aria-haspopup')).toBe('menu')
    await user.click(button)
    const items = await screen.findAllByRole('menuitem')
    expect(items.map(i => i.textContent)).toEqual(['Keep as text'])
  })

  it('styles the menu like the app\'s other short menus (white panel, 1px border, sm items), not the editor toolbar\'s', async () => {
    const user = userEvent.setup()
    const { pm } = await mount()
    await pasteShown(pm, EXACT)
    await user.click(optionsButton(pm))
    const item = await screen.findByRole('menuitem', { name: 'Keep as text' })
    const menu = screen.getByRole('menu')
    expect(menu.hasAttribute('data-app-menu')).toBe(true)
    expect(menu.className).not.toMatch(/tiptap-dropdown-menu-content/)
    expect(menu.style.border).toMatch(/^1px solid/)
    expect(menu.style.minWidth).toBe('140px')
    expect(menu.style.padding).toBe('4px 0px')
    expect(item.className).not.toMatch(/tiptap-dropdown-menu-item/)
    expect(item.style.fontSize).toBe('12px')
    expect(item.style.padding).toBe('6px 14px')
  })

  it('opens the menu from the keyboard', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    optionsButton(pm).focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('menuitem', { name: 'Keep as text' })).toBeTruthy()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
    expect(billQuoteIn(editor)).not.toBeNull()
  })

  it('turns the quote back into the pasted text on "Keep as text"', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).toBe(EXACT)
    expect(pm.querySelector('blockquote')).toBeNull()
  })

  it('gives back the words that were pasted, not the bill\'s, for a close match that was made a quote', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    paste(pm, CLOSE)
    fireEvent.click(barButton('Make it a bill quote'))
    await waitFor(() => expect(shown(pm)).not.toBeNull())
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    expect(editor.getText()).toBe(CLOSE)
  })

  it('keeps what was typed around it when it goes back to text', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    await act(async () => { editor.chain().setTextSelection(1).insertContent('So: ').run() })
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).toContain('So:')
    expect(editor.getText()).toContain(EXACT)
  })

  it('puts the words back in the line they were pasted into, rejoining what the conversion split', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    await act(async () => { editor.commands.insertContent('Look: and more') })
    await act(async () => { editor.commands.setTextSelection(7) })
    await pasteShown(pm, EXACT)
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    expect(editor.getHTML()).toBe(`<p>Look: ${EXACT}and more</p>`)
  })

  // Where the words come back depends on where they were pasted: a paste in a line splits it, a paste on its own line does not.
  describe.each([
    ['on its own line after a paragraph', '<p>Hello</p><p></p>', 'end', (w: string) => `<p>Hello</p><p>${w}</p>`],
    ['between two paragraphs, at the start of the second', '<p>Hello</p><p>World</p>', 'secondStart', (w: string) => `<p>Hello</p><p>${w}World</p>`],
    ['at the start of a paragraph', '<p>World</p>', 'start', (w: string) => `<p>${w}World</p>`],
    ['at the end of a paragraph, on the same line', '<p>Hello</p>', 'end', (w: string) => `<p>Hello${w}</p>`],
    ['in the middle of a paragraph', '<p>Look and more</p>', 'mid', (w: string) => `<p>Look ${w}and more</p>`],
    ['into an empty composer', '', 'start', (w: string) => `<p>${w}</p>`],
  ])('keeps as text a paste %s', (_name, initial, where, expected) => {
    it('puts the words back exactly where the quote was, touching no other paragraph', async () => {
      const user = userEvent.setup()
      const { pm, editor } = await mount(() => SOURCE, initial ? { initialContent: initial } : {})
      const size = editor.state.doc.content.size
      const second = initial.indexOf('<p>World') > 0 ? editor.state.doc.child(0).nodeSize + 1 : 1
      const at = { start: 1, end: size - 1, mid: 6, secondStart: second }[where as 'start' | 'end' | 'mid' | 'secondStart']
      await act(async () => { editor.commands.setTextSelection(at) })
      await pasteShown(pm, EXACT)
      await user.click(optionsButton(pm))
      await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
      expect(editor.getHTML()).toBe(expected(EXACT))
    })
  })

  it('puts a quote with no pasted words (one loaded from a comment) back as a paragraph of its own', async () => {
    const user = userEvent.setup()
    const stored = '<p>Before</p><blockquote data-doc-id="9003" data-start="70" data-end="150" data-bill="HB 204" data-version="Amended"><p>HB 204, Amended</p><p>Quoted words.</p></blockquote><p>After</p>'
    const { pm, editor } = await mount(() => SOURCE, { initialContent: stored })
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    expect(editor.getHTML()).toBe('<p>Before</p><p>Quoted words.</p><p>After</p>')
  })

  it('returns focus to the options button when the menu is closed with Escape', async () => {
    const user = userEvent.setup()
    const { pm } = await mount()
    await pasteShown(pm, EXACT)
    const button = optionsButton(pm)
    await user.click(button)
    await screen.findByRole('menuitem', { name: 'Keep as text' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
    expect(document.activeElement).toBe(button)
  })

  it('closes the menu on a click away, leaving the quote, with focus back on the button', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    await user.click(optionsButton(pm))
    await screen.findByRole('menuitem', { name: 'Keep as text' })
    await user.click(document.body)
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
    expect(billQuoteIn(editor)).not.toBeNull()
  })

  it('leaves focus where the user clicked when the menu is closed by a click into the editor text', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount(() => SOURCE, { initialContent: '<p>Hello there</p>' })
    await act(async () => { editor.commands.setTextSelection(1) })
    await act(async () => { editor.commands.setTextSelection(editor.state.doc.content.size - 1) })
    await pasteShown(pm, EXACT)
    const button = optionsButton(pm)
    await user.click(button)
    await screen.findByRole('menuitem', { name: 'Keep as text' })
    await user.click(pm.querySelector('p')!)
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
    expect(document.activeElement).not.toBe(button)
    expect(pm.contains(document.activeElement)).toBe(true)
  })

  it('puts the cursor at the end of the restored text after "Keep as text"', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    await waitFor(() => expect(editor.state.selection.empty).toBe(true))
    expect(editor.state.selection.$from.parent.textContent).toBe(EXACT)
    expect(editor.state.selection.$from.parentOffset).toBe(EXACT.length)
  })

  it('moves focus into the editor, not to a missing button, after "Keep as text"', async () => {
    const user = userEvent.setup()
    const { pm } = await mount()
    await pasteShown(pm, EXACT)
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    await waitFor(() => expect(pm.contains(document.activeElement)).toBe(true))
  })

  it('can be reached from the keyboard with Shift+Tab from the Post button', async () => {
    const user = userEvent.setup()
    const { pm } = await mount()
    await pasteShown(pm, EXACT)
    screen.getByRole('button', { name: 'Post' }).focus()
    await user.tab({ shift: true })
    await waitFor(() => expect(document.activeElement).toBe(optionsButton(pm)))
  })

  it('returns to the quote with the editor\'s normal undo after "Keep as text"', async () => {
    const user = userEvent.setup()
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    await user.click(optionsButton(pm))
    await user.click(await screen.findByRole('menuitem', { name: 'Keep as text' }))
    act(() => { editor.commands.undo() })
    expect(billQuoteIn(editor)).not.toBeNull()
  })

  it('is removed by Backspace when it is selected', async () => {
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    let at = -1
    editor.state.doc.descendants((n, p) => { if (n.type.name === 'billQuote') at = p })
    act(() => { editor.commands.setNodeSelection(at) })
    fireEvent.keyDown(pm, { key: 'Backspace' })
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).not.toContain('drop box')
  })

  it('is removed by Delete when it is selected', async () => {
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    let at = -1
    editor.state.doc.descendants((n, p) => { if (n.type.name === 'billQuote') at = p })
    act(() => { editor.commands.setNodeSelection(at) })
    fireEvent.keyDown(pm, { key: 'Delete' })
    expect(billQuoteIn(editor)).toBeNull()
  })

  it('goes back to the plain text with the editor\'s undo, with no bar or button involved', async () => {
    const { pm, editor } = await mount()
    await pasteShown(pm, EXACT)
    act(() => { editor.commands.undo() })
    expect(billQuoteIn(editor)).toBeNull()
    expect(editor.getText()).toBe(EXACT)
    expect(pm.querySelector('[aria-label="Bill quote options"]')).toBeNull()
  })

  it('still posts with the passage, and the menu button is not in what is posted', async () => {
    const { pm, onSubmit } = await mount()
    await pasteShown(pm, EXACT)
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    const html = onSubmit.mock.calls[0][0] as string
    expect(html).not.toMatch(/button|Bill quote options|…|more_vert|data-kebab-button|bill-quote-options|material-symbols|Keep as text|menu/i)
    expect(body(html).querySelectorAll('blockquote p')[1].textContent).toBe(EXACT)
  })
})
