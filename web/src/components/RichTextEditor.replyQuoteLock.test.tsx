// Reply quotes in the composer, round 2 (#1344):
// 1. the header reads "@Name said on <date>:", as a posted quote does, so the writer sees what will post;
// 2. the header line is read-only: no typing on it and no cursor in it;
// 3. quoted text can be trimmed but not added to.
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { createRef } from 'react'
import { render, waitFor, act } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import { RichTextEditor, type RichTextEditorHandle } from './RichTextEditor'
import type { ReplyQuote } from '../lib/replyQuote'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn(() => Promise.resolve([])) }))
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u2', role: 'member' } }) }))

beforeAll(() => {
  document.elementFromPoint = () => null
  Element.prototype.scrollIntoView = vi.fn()
  // jsdom has no layout. The editor's own commands (deleting a selected node) scroll the cursor into view,
  // which measures it: give the measuring something empty to read.
  const proto = Range.prototype as unknown as { getClientRects?: () => DOMRect[]; getBoundingClientRect?: () => DOMRect }
  proto.getClientRects ??= () => []
  proto.getBoundingClientRect ??= () => new DOMRect()
  // jsdom has no ClipboardEvent; ProseMirror's pasteText and pasteHTML make one.
  if (!('ClipboardEvent' in globalThis)) {
    class ClipboardEventStub extends Event { clipboardData = null }
    Object.assign(globalThis, { ClipboardEvent: ClipboardEventStub })
  }
})

afterEach(() => {
  vi.useRealTimers()
})

const aaron: ReplyQuote = { commentId: 'c-aaron', author: { id: 'u1', name: 'Aaron Greer' }, paragraphs: ['Notice should be thirty days.', 'Or more.'] }
const sofia: ReplyQuote = { commentId: 'c-sofia', author: { id: 'u3', name: 'Sofia Marino' }, paragraphs: ['Ten days is plenty.'] }

const QUOTED_HTML = '<blockquote data-comment-id="c-aaron"><p><span data-type="mention" data-id="user:u1" data-label="Aaron Greer">@Aaron Greer</span></p><p>Earlier point.</p></blockquote>'

type Props = Partial<React.ComponentProps<typeof RichTextEditor>>

async function mount(props: Props = {}) {
  const handle = createRef<RichTextEditorHandle>()
  const html = { current: '' }
  const ui = (p: Props) => <RichTextEditor ref={handle} onSubmit={() => {}} onChange={h => { html.current = h }} {...p} />
  const { container, rerender } = render(ui(props))
  await waitFor(() => expect(container.querySelector('.ProseMirror')).not.toBeNull())
  const editor = (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor
  const quoteIn = (q: ReplyQuote) => act(async () => {
    handle.current?.insertQuote(q)
    await new Promise(r => requestAnimationFrame(r))
  })
  // Let a microtask the editor queued on creation (if any) run.
  await act(async () => { await Promise.resolve() })
  return { editor, html, quoteIn, container, rerender: (p: Props) => rerender(ui({ ...props, ...p })) }
}

/** The position of the first character of a text node with exactly this text. */
function textPos(editor: Editor, text: string): number {
  let at = -1
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text === text) at = pos
  })
  if (at < 0) throw new Error(`no text "${text}"`)
  return at
}

/** The i-th blockquote node and where it starts. */
function quoteAt(editor: Editor, i = 0): { pos: number; size: number } {
  const found: Array<{ pos: number; size: number }> = []
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'blockquote') found.push({ pos, size: node.nodeSize })
  })
  return found[i]
}

function key(editor: Editor, k: string, opts: KeyboardEventInit = {}): void {
  act(() => {
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }))
  })
}

function setCursor(editor: Editor, pos: number): void {
  act(() => { editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos))) })
}

function dispatch(editor: Editor, build: (tr: Editor['state']['tr']) => Editor['state']['tr']): void {
  act(() => { editor.view.dispatch(build(editor.state.tr)) })
}

const header = (editor: Editor) => editor.view.dom.querySelector('blockquote > p:first-child') as HTMLElement
const blocks = (editor: Editor) => {
  const out: string[] = []
  editor.state.doc.forEach(n => out.push(n.type.name))
  return out
}
/** The cursor's block: "quote" when inside a blockquote, else the top-level block index. */
const cursorBlock = (editor: Editor) => {
  const $h = editor.state.selection.$head
  for (let d = $h.depth; d > 0; d--) if ($h.node(d).type.name === 'blockquote') return 'quote'
  return `top:${$h.index(0)}`
}

describe('the reply quote header in the composer', () => {
  it('reads "@Name said on <date>:" with the quoted comment\'s date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-31T17:00:00Z'))
    const { editor, quoteIn } = await mount({ quoteDates: new Map([['c-aaron', '2026-12-30 17:00:00']]) })
    await quoteIn(aaron)
    expect(header(editor).textContent).toBe('@Aaron Greer said on Dec 30:')
  })

  it('names the year when the quoted comment is from another year', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-31T17:00:00Z'))
    const { editor, quoteIn } = await mount({ quoteDates: new Map([['c-aaron', '2025-06-14 17:00:00']]) })
    await quoteIn(aaron)
    expect(header(editor).textContent).toBe('@Aaron Greer said on Jun 14, 2025:')
  })

  it('reads "@Name said:" when the date is not known', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    expect(header(editor).textContent).toBe('@Aaron Greer said:')
  })

  it('picks up a date passed in after the quote was added', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-31T17:00:00Z'))
    const { editor, quoteIn, rerender } = await mount()
    await quoteIn(aaron)
    expect(header(editor).textContent).toBe('@Aaron Greer said:')
    await act(async () => { rerender({ quoteDates: new Map([['c-aaron', '2026-12-30 17:00:00']]) }) })
    expect(header(editor).textContent).toBe('@Aaron Greer said on Dec 30:')
  })

  it('dates each quote by its own comment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-31T17:00:00Z'))
    const { editor, quoteIn } = await mount({ quoteDates: new Map([['c-aaron', '2026-12-30 17:00:00'], ['c-sofia', '2026-12-29 17:00:00']]) })
    await quoteIn(aaron)
    await quoteIn(sofia)
    const heads = Array.from(editor.view.dom.querySelectorAll('blockquote > p:first-child')).map(p => p.textContent)
    expect(heads).toEqual(['@Aaron Greer said on Dec 30:', '@Sofia Marino said on Dec 29:'])
  })

  it('shows the header on a quote loaded for editing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-31T17:00:00Z'))
    const { editor } = await mount({ initialContent: `${QUOTED_HTML}<p>My answer.</p>`, quoteDates: new Map([['c-aaron', '2026-12-30 17:00:00']]) })
    expect(header(editor).textContent).toBe('@Aaron Greer said on Dec 30:')
  })

  it('keeps " said…" outside the pill, so the pill reads only the name', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const pill = header(editor).querySelector('[data-type="mention"]')!
    expect(pill.textContent).toBe('@Aaron Greer')
    expect(pill.parentElement).toBe(header(editor))
  })

  it('does not change what is stored: the pill and no "said"', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const html = editor.getHTML()
    expect(html).toContain('<blockquote data-comment-id="c-aaron"><p><span class="mention" data-type="mention" data-id="user:u1" data-label="Aaron Greer">@Aaron Greer</span></p>')
    expect(html).not.toContain('said')
  })

  it('adds no header to a blockquote a member types', async () => {
    const { editor } = await mount({ initialContent: '<blockquote><p>Typed quote.</p></blockquote>' })
    expect(editor.view.dom.textContent).not.toContain('said')
  })

  it('adds no header to a reply quote without a pill (mentions off)', async () => {
    const { editor, quoteIn } = await mount({ enableMentions: false })
    await quoteIn(aaron)
    expect(editor.view.dom.textContent).not.toContain('said')
  })
})

describe('the reply quote header is read-only', () => {
  it('marks the header line as not editable', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    expect(header(editor).getAttribute('contenteditable')).toBe('false')
  })

  it('moves a cursor placed on the header line to the quoted text below it', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const { pos } = quoteAt(editor)
    setCursor(editor, pos + 3) // after the pill, at the end of the header line
    expect(editor.state.selection.from).toBe(textPos(editor, 'Notice should be thirty days.'))
  })

  it('moves a cursor going up into the header to the line above the quote', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>Above.</p>' })
    await quoteIn(aaron)
    setCursor(editor, textPos(editor, 'Notice should be thirty days.') + 2)
    setCursor(editor, quoteAt(editor).pos + 3)
    expect(cursorBlock(editor)).toBe('top:0')
    expect(editor.state.selection.from).toBe(textPos(editor, 'Above.') + 'Above.'.length)
  })

  it('rejects typing on the header line', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    const { pos } = quoteAt(editor)
    dispatch(editor, tr => tr.insertText(' hi', pos + 3))
    expect(editor.getHTML()).toBe(before)
  })

  it('keeps the pill: deleting it alone is rejected, so the author is still notified', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    let range: { from: number; to: number } | null = null
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'mention') range = { from: pos, to: pos + node.nodeSize }
    })
    await act(async () => { editor.commands.deleteRange(range!) })
    expect(editor.getHTML()).toContain('data-type="mention"')
  })

  it('rejects Backspace at the start of the quoted text, which would join it onto the header', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    setCursor(editor, textPos(editor, 'Notice should be thirty days.'))
    key(editor, 'Backspace')
    expect(editor.getHTML()).toBe(before)
  })
})

describe('quoted text can be trimmed but not added to', () => {
  it('rejects text typed inside the quote', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    dispatch(editor, tr => tr.insertText('not ', textPos(editor, 'Notice should be thirty days.') + 'Notice should be '.length))
    expect(editor.getHTML()).toBe(before)
  })

  it('rejects text inserted by a command with the cursor inside the quote', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    setCursor(editor, textPos(editor, 'Or more.') + 2)
    await act(async () => { editor.commands.insertContent('<p>Extra paragraph.</p>') })
    await act(async () => { editor.commands.insertContent(' extra') })
    expect(editor.getHTML()).toBe(before)
  })

  it('rejects replacing quoted words with others', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    const at = textPos(editor, 'Notice should be thirty days.') + 'Notice should be '.length
    dispatch(editor, tr => tr.insertText('ten', at, at + 'thirty'.length))
    expect(editor.getHTML()).toBe(before)
  })

  it('rejects pasted text and pasted HTML inside the quote', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    setCursor(editor, textPos(editor, 'Or more.') + 2)
    act(() => { editor.view.pasteText('pasted words') })
    act(() => { editor.view.pasteHTML('<p>pasted <strong>html</strong></p><p>two</p>') })
    expect(editor.getHTML()).toBe(before)
  })

  it('rejects content dropped inside the quote', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    dispatch(editor, tr => tr.insertText('dropped', textPos(editor, 'Or more.') + 2).setMeta('uiEvent', 'drop'))
    expect(editor.getHTML()).toBe(before)
  })

  it('rejects IME composition inside the quote', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    dispatch(editor, tr => tr.insertText('か', textPos(editor, 'Or more.') + 2).setMeta('composition', 1))
    expect(editor.getHTML()).toBe(before)
  })

  it('rejects a line break inside the quote (Shift+Enter)', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    setCursor(editor, textPos(editor, 'Or more.') + 2)
    key(editor, 'Enter', { shiftKey: true })
    expect(editor.getHTML()).toBe(before)
  })

  it('rejects a mention typed into the quote', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    setCursor(editor, textPos(editor, 'Or more.') + 2)
    await act(async () => { editor.commands.insertContent({ type: 'mention', attrs: { id: 'user:u9', label: 'Someone Else' } }) })
    expect(editor.getHTML()).toBe(before)
  })

  it('rejects a new reply quote pasted in, so a quote cannot be made up', async () => {
    const { editor } = await mount({ initialContent: '<p>Mine.</p>' })
    setCursor(editor, textPos(editor, 'Mine.') + 'Mine.'.length)
    // Text on both sides keeps the quote whole in the pasted slice, so it would land as a quote.
    act(() => { editor.view.pasteHTML('<p>lead</p><blockquote data-comment-id="c-x"><p>Words nobody said.</p></blockquote><p>tail</p>') })
    expect(editor.getHTML()).not.toContain('data-comment-id')
  })

  it('lets a blockquote a member types be edited freely', async () => {
    const { editor } = await mount({ initialContent: '<blockquote><p>Typed quote.</p></blockquote>' })
    dispatch(editor, tr => tr.insertText('My ', textPos(editor, 'Typed quote.')))
    expect(editor.getHTML()).toContain('My Typed quote.')
  })

  it('allows trimming the quoted text', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const at = textPos(editor, 'Notice should be thirty days.')
    await act(async () => { editor.commands.deleteRange({ from: at + 'Notice'.length, to: at + 'Notice should be thirty days'.length }) })
    expect(editor.getText()).toContain('Notice.')
  })

  it('allows deleting a whole quoted paragraph and joining two (Backspace at the start of the second)', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    setCursor(editor, textPos(editor, 'Or more.'))
    key(editor, 'Backspace')
    const paras = Array.from(new DOMParser().parseFromString(editor.getHTML(), 'text/html').querySelectorAll('blockquote > p')).map(p => p.textContent)
    expect(paras).toEqual(['@Aaron Greer', 'Notice should be thirty days.Or more.'])
  })

  it('allows bold on quoted words: it adds none', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const at = textPos(editor, 'Or more.')
    await act(async () => { editor.chain().setTextSelection({ from: at, to: at + 2 }).toggleBold().run() })
    expect(editor.getHTML()).toContain('<strong>Or</strong>')
  })
})

describe('writing after a reply quote', () => {
  it('Enter inside the quote moves the cursor to the paragraph below it, without splitting the quote', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    setCursor(editor, textPos(editor, 'Or more.') + 'Or more.'.length)
    key(editor, 'Enter')
    expect(editor.getHTML()).toBe(before)
    expect(cursorBlock(editor)).toBe('top:1')
    await act(async () => { editor.commands.insertContent('My reply.') })
    expect(editor.getHTML()).toContain('</blockquote><p>My reply.</p>')
  })

  it('ArrowDown at the end of the quote moves the cursor below it', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    setCursor(editor, textPos(editor, 'Or more.') + 'Or more.'.length)
    key(editor, 'ArrowDown')
    expect(cursorBlock(editor)).toBe('top:1')
  })

  it('keeps a paragraph after a quote loaded at the end of the content', async () => {
    const { editor } = await mount({ initialContent: QUOTED_HTML })
    expect(blocks(editor)).toEqual(['blockquote', 'paragraph'])
  })

  it('makes a paragraph on Enter when the quote has none after it', async () => {
    const { editor } = await mount({ initialContent: QUOTED_HTML })
    // Remove the paragraph after the quote, as a deletion might, and press Enter in the quote.
    const { pos, size } = quoteAt(editor)
    dispatch(editor, tr => tr.delete(pos + size, editor.state.doc.content.size).setMeta('addToHistory', false))
    setCursor(editor, textPos(editor, 'Earlier point.') + 3)
    key(editor, 'Enter')
    expect(blocks(editor)).toEqual(['blockquote', 'paragraph'])
    expect(cursorBlock(editor)).toBe('top:1')
  })

  it('keeps a paragraph between two quotes', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    await quoteIn(sofia)
    expect(blocks(editor)).toEqual(['blockquote', 'paragraph', 'blockquote', 'paragraph'])
  })

  it('does not block the Reply button adding a second quote, even with the cursor inside the first', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    setCursor(editor, textPos(editor, 'Or more.') + 2)
    await quoteIn(sofia)
    const ids = Array.from(new DOMParser().parseFromString(editor.getHTML(), 'text/html').querySelectorAll('blockquote')).map(q => q.getAttribute('data-comment-id'))
    expect(ids).toEqual(['c-aaron', 'c-sofia'])
  })
})

describe('deleting a whole reply quote', () => {
  it('Backspace at the start of the paragraph after a quote selects the quote, and a second Backspace deletes it', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    await act(async () => { editor.commands.insertContent('My reply.') })
    setCursor(editor, textPos(editor, 'My reply.'))
    key(editor, 'Backspace')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect((editor.state.selection as NodeSelection).node.type.name).toBe('blockquote')
    key(editor, 'Backspace')
    expect(editor.getHTML()).toBe('<p>My reply.</p>')
  })

  it('Backspace in the empty paragraph after a quote selects the quote rather than pulling the cursor into it', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    key(editor, 'Backspace')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    key(editor, 'Backspace')
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(editor.getHTML()).not.toContain('data-type="mention"')
  })

  it('deletes a selected quote node, taking the mention with it', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const { pos } = quoteAt(editor)
    dispatch(editor, tr => tr.setSelection(NodeSelection.create(tr.doc, pos)))
    await act(async () => { editor.commands.deleteSelection() })
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(editor.getHTML()).not.toContain('data-type="mention"')
  })

  it('deletes the whole quote when all of its text is selected and Backspace is pressed', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>Above.</p>' })
    await quoteIn(aaron)
    const { pos, size } = quoteAt(editor)
    dispatch(editor, tr => tr.setSelection(TextSelection.create(tr.doc, pos + 2, pos + size - 2)))
    key(editor, 'Backspace')
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(editor.getHTML()).toContain('Above.')
  })

  it('deletes a selection running from the text above through the whole quote', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>Above.</p>' })
    await quoteIn(aaron)
    const { pos, size } = quoteAt(editor)
    dispatch(editor, tr => tr.setSelection(TextSelection.create(tr.doc, textPos(editor, 'Above.') + 3, pos + size - 2)))
    key(editor, 'Delete')
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(editor.getText()).toContain('Abo')
  })
})

describe('undo and redo with a locked quote', () => {
  it('undoes and redoes a trim', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const at = textPos(editor, 'Or more.')
    await act(async () => { editor.commands.deleteRange({ from: at, to: at + 3 }) })
    expect(editor.getText()).not.toContain('Or more.')
    await act(async () => { editor.commands.undo() })
    expect(editor.getText()).toContain('Or more.')
    await act(async () => { editor.commands.redo() })
    expect(editor.getText()).not.toContain('Or more.')
  })

  it('undoes and redoes adding a quote', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    await act(async () => { editor.commands.undo() })
    expect(editor.getHTML()).not.toContain('blockquote')
    await act(async () => { editor.commands.redo() })
    expect(editor.getHTML()).toContain('data-comment-id="c-aaron"')
  })

  it('undoes deleting a whole quote', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const { pos } = quoteAt(editor)
    dispatch(editor, tr => tr.setSelection(NodeSelection.create(tr.doc, pos)))
    await act(async () => { editor.commands.deleteSelection() })
    await act(async () => { editor.commands.undo() })
    expect(editor.getHTML()).toContain('data-comment-id="c-aaron"')
    expect(editor.getHTML()).toContain('data-type="mention"')
  })
})

// Review round (#1344): a selection that crosses a quote's edge deletes normally; one that takes in the
// header takes the whole quote; typing or pasting over either lands outside the quote.
describe('selections that cross a reply quote\'s edge', () => {
  /** A quote, then "Reply here." below it, with the selection from inside "Or more." to inside "Reply here.". */
  async function crossEdge() {
    const m = await mount()
    await m.quoteIn(aaron)
    await act(async () => { m.editor.commands.insertContent('Reply here.') })
    // What comes next is its own undo step, as it would be after a pause.
    dispatch(m.editor, tr => closeHistory(tr))
    const from = textPos(m.editor, 'Or more.') + 2
    const to = textPos(m.editor, 'Reply here.') + 'Reply '.length
    dispatch(m.editor, tr => tr.setSelection(TextSelection.create(tr.doc, from, to)))
    return m
  }
  const quoteParas = (editor: Editor) => Array.from(new DOMParser().parseFromString(editor.getHTML(), 'text/html').querySelectorAll('blockquote > p')).map(p => p.textContent)
  const after = (editor: Editor) => {
    const body = new DOMParser().parseFromString(editor.getHTML(), 'text/html').body
    return Array.from(body.children).filter(c => c.tagName === 'P').map(p => p.textContent)
  }
  function cut(editor: Editor): void {
    const data = new Map<string, string>()
    const event = new Event('cut', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { clearData: () => data.clear(), setData: (t: string, v: string) => data.set(t, v), getData: (t: string) => data.get(t) ?? '' } })
    act(() => { editor.view.dom.dispatchEvent(event) })
  }
  async function flush() { await act(async () => { await Promise.resolve() }) }

  it('Backspace deletes the selected end of the quote and the start of the text below, keeping both apart', async () => {
    const { editor } = await crossEdge()
    key(editor, 'Backspace')
    expect(quoteParas(editor)).toEqual(['@Aaron Greer', 'Notice should be thirty days.', 'Or'])
    expect(after(editor)).toEqual(['here.'])
  })

  it('Delete does the same', async () => {
    const { editor } = await crossEdge()
    key(editor, 'Delete')
    expect(quoteParas(editor)).toEqual(['@Aaron Greer', 'Notice should be thirty days.', 'Or'])
    expect(after(editor)).toEqual(['here.'])
  })

  it('Cut does the same', async () => {
    const { editor } = await crossEdge()
    cut(editor)
    await flush()
    expect(quoteParas(editor)).toEqual(['@Aaron Greer', 'Notice should be thirty days.', 'Or'])
    expect(after(editor)).toEqual(['here.'])
  })

  it('typing over the selection writes below the quote, never inside it', async () => {
    const { editor } = await crossEdge()
    act(() => { editor.view.dom.dispatchEvent(new KeyboardEvent('keypress', { key: 'X', charCode: 88, bubbles: true, cancelable: true })) })
    expect(quoteParas(editor)).toEqual(['@Aaron Greer', 'Notice should be thirty days.', 'Or'])
    expect(after(editor)).toEqual(['Xhere.'])
  })

  it('pasting over the selection writes below the quote, never inside it', async () => {
    const { editor } = await crossEdge()
    act(() => { editor.view.pasteText('Pasted ') })
    expect(quoteParas(editor)).toEqual(['@Aaron Greer', 'Notice should be thirty days.', 'Or'])
    expect(after(editor)).toEqual(['Pasted here.'])
  })

  it('undo brings back what a cross-edge delete took', async () => {
    const { editor } = await crossEdge()
    const before = editor.getHTML()
    key(editor, 'Backspace')
    await act(async () => { editor.commands.undo() })
    expect(editor.getHTML()).toBe(before)
  })

  it('a selection from the text above into the quoted text takes the whole quote, as it takes in the header', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>Above.</p>' })
    await quoteIn(aaron)
    dispatch(editor, tr => tr.setSelection(TextSelection.create(tr.doc, textPos(editor, 'Above.') + 3, textPos(editor, 'Or more.') + 2)))
    key(editor, 'Backspace')
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(editor.getText()).toContain('Abo')
    // None of the quoted text is left behind as the writer's own.
    expect(editor.getText()).not.toContain('more.')
  })

  it('composing (IME) over the selection clears it first and composes below the quote', async () => {
    const { editor } = await crossEdge()
    act(() => { editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' })) })
    expect(quoteParas(editor)).toEqual(['@Aaron Greer', 'Notice should be thirty days.', 'Or'])
    expect(after(editor)).toEqual(['here.'])
    expect(cursorBlock(editor)).toBe('top:1')
  })

  it('Cut of a selection starting on the header line deletes the whole quote', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>Above.</p>' })
    await quoteIn(aaron)
    const { pos, size } = quoteAt(editor)
    dispatch(editor, tr => tr.setSelection(TextSelection.create(tr.doc, pos + 2, pos + size - 2)))
    cut(editor)
    await flush()
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(editor.getHTML()).not.toContain('data-type="mention"')
    expect(editor.getText()).toContain('Above.')
  })

  it('typing over a selection that takes in the header replaces the whole quote with the text, outside any quote', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>Above.</p>' })
    await quoteIn(aaron)
    await act(async () => { editor.commands.insertContent('Reply here.') })
    const { pos } = quoteAt(editor)
    dispatch(editor, tr => tr.setSelection(TextSelection.create(tr.doc, pos + 2, textPos(editor, 'Reply here.') + 'Reply '.length)))
    act(() => { editor.view.dom.dispatchEvent(new KeyboardEvent('keypress', { key: 'X', charCode: 88, bubbles: true, cancelable: true })) })
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(after(editor)).toEqual(['Above.', 'Xhere.'])
  })

  it('typing over a selection from the text above into the quote writes where the selection began', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>Above.</p>' })
    await quoteIn(aaron)
    dispatch(editor, tr => tr.setSelection(TextSelection.create(tr.doc, textPos(editor, 'Above.') + 3, textPos(editor, 'Or more.') + 2)))
    act(() => { editor.view.dom.dispatchEvent(new KeyboardEvent('keypress', { key: 'X', charCode: 88, bubbles: true, cancelable: true })) })
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(after(editor)[0]).toBe('AboX')
  })

  it('deleting all of the quoted text takes the whole quote, so no empty "said:" quote is left', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const from = textPos(editor, 'Notice should be thirty days.')
    const to = textPos(editor, 'Or more.') + 'Or more.'.length
    dispatch(editor, tr => tr.setSelection(TextSelection.create(tr.doc, from, to)))
    key(editor, 'Backspace')
    expect(editor.getHTML()).not.toContain('blockquote')
  })

  it('still rejects typing over a selection inside the quoted text', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const before = editor.getHTML()
    const at = textPos(editor, 'Notice should be thirty days.')
    dispatch(editor, tr => tr.setSelection(TextSelection.create(tr.doc, at, textPos(editor, 'Or more.') + 2)))
    act(() => { editor.view.dom.dispatchEvent(new KeyboardEvent('keypress', { key: 'X', charCode: 88, bubbles: true, cancelable: true })) })
    expect(editor.getHTML()).toBe(before)
  })
})

describe('marks that change what quoted words say', () => {
  it('rejects a link on quoted words', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const at = textPos(editor, 'Or more.')
    await act(async () => { editor.chain().setTextSelection({ from: at, to: at + 2 }).setLink({ href: 'https://example.com' }).run() })
    expect(editor.getHTML()).not.toContain('href')
  })

  it('rejects strikethrough on quoted words', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const at = textPos(editor, 'Or more.')
    await act(async () => { editor.chain().setTextSelection({ from: at, to: at + 2 }).toggleStrike().run() })
    expect(editor.getHTML()).not.toContain('<s>')
  })
})

describe('the reply quote for screen readers', () => {
  it('names whose quote it is on the quote itself', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-31T17:00:00Z'))
    const { editor, quoteIn } = await mount({ quoteDates: new Map([['c-aaron', '2026-12-30 17:00:00']]) })
    await quoteIn(aaron)
    expect(editor.view.dom.querySelector('blockquote')!.getAttribute('aria-label')).toBe('Quote from Aaron Greer, Dec 30')
  })
})

// A reply quote whose text is all gone (only the header left) is removed by the next Backspace or Delete,
// and never posts.
describe('a reply quote with no text left', () => {
  /** A quote trimmed down to its header and one empty paragraph, with the cursor in that paragraph. */
  async function emptied(props: Props = {}) {
    const m = await mount(props)
    await m.quoteIn(sofia)
    const at = textPos(m.editor, 'Ten days is plenty.')
    dispatch(m.editor, tr => tr.delete(at, at + 'Ten days is plenty.'.length))
    setCursor(m.editor, at)
    return m
  }

  it('is removed whole by the next Backspace, with the cursor where it was', async () => {
    const { editor } = await emptied({ initialContent: '<p>Above.</p>' })
    key(editor, 'Backspace')
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(editor.getHTML()).not.toContain('data-type="mention"')
    expect(cursorBlock(editor)).toBe('top:1')
    expect(blocks(editor)).toEqual(['paragraph', 'paragraph'])
  })

  it('is removed whole by the next Delete', async () => {
    const { editor } = await emptied()
    key(editor, 'Delete')
    expect(editor.getHTML()).not.toContain('blockquote')
    expect(cursorBlock(editor)).toBe('top:0')
  })

  it('keeps a quote that still has text: Backspace at the start of its text does nothing', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(sofia)
    const before = editor.getHTML()
    setCursor(editor, textPos(editor, 'Ten days is plenty.'))
    key(editor, 'Backspace')
    expect(editor.getHTML()).toBe(before)
  })

  it('undo brings the emptied quote back', async () => {
    const { editor } = await emptied()
    dispatch(editor, tr => closeHistory(tr))
    key(editor, 'Backspace')
    await act(async () => { editor.commands.undo() })
    expect(editor.getHTML()).toContain('data-comment-id="c-sofia"')
  })
})

describe('posting with an empty reply quote', () => {
  async function post(onSubmit: ReturnType<typeof vi.fn>) {
    const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Post')!
    await act(async () => { button.click() })
    return onSubmit
  }

  it('drops a reply quote with no text, keeping the rest of the comment', async () => {
    const onSubmit = vi.fn()
    const { editor, quoteIn } = await mount({ onSubmit })
    await quoteIn(sofia)
    const at = textPos(editor, 'Ten days is plenty.')
    dispatch(editor, tr => tr.delete(at, at + 'Ten days is plenty.'.length))
    await quoteIn(aaron)
    await act(async () => { editor.commands.insertContent('My reply.') })
    await post(onSubmit)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    const html = onSubmit.mock.calls[0][0] as string
    expect(html).not.toContain('c-sofia')
    expect(html).not.toContain('Sofia Marino')
    expect(html).toContain('data-comment-id="c-aaron"')
    expect(html).toContain('My reply.')
  })

  it('does not post a comment that is only an empty reply quote', async () => {
    const onSubmit = vi.fn()
    const { editor, quoteIn } = await mount({ onSubmit })
    await quoteIn(sofia)
    const at = textPos(editor, 'Ten days is plenty.')
    dispatch(editor, tr => tr.delete(at, at + 'Ten days is plenty.'.length))
    await post(onSubmit)
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
