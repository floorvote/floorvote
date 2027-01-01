// Reply quotes in the composer (#1344). A Reply button hands the editor a quote
// through its ref: a blockquote that records the comment it came from
// (data-comment-id), whose first line is the author's mention pill.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { createRef } from 'react'
import { render, waitFor, act } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { RichTextEditor, type RichTextEditorHandle } from './RichTextEditor'
import type { ReplyQuote } from '../lib/replyQuote'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn(() => Promise.resolve([])) }))
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u2', role: 'member' } }) }))

beforeAll(() => {
  document.elementFromPoint = () => null
  Element.prototype.scrollIntoView = vi.fn()
})

const aaron: ReplyQuote = { commentId: 'c-aaron', author: { id: 'u1', name: 'Aaron Greer' }, paragraphs: ['Notice should be thirty days.'] }
const sofia: ReplyQuote = { commentId: 'c-sofia', author: { id: 'u3', name: 'Sofia Marino' }, paragraphs: ['I disagree.', 'Ten days is plenty.'] }

async function mount(props: Partial<React.ComponentProps<typeof RichTextEditor>> = {}) {
  const handle = createRef<RichTextEditorHandle>()
  const html = { current: '' }
  const { container } = render(
    <RichTextEditor ref={handle} onSubmit={() => {}} onChange={h => { html.current = h }} {...props} />,
  )
  await waitFor(() => expect(container.querySelector('.ProseMirror')).not.toBeNull())
  const editor = (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor
  // tiptap's focus() finishes in the next animation frame (and scrolls the cursor into view then), so wait for it.
  const quoteIn = (q: ReplyQuote) => act(async () => {
    handle.current?.insertQuote(q)
    await new Promise(r => requestAnimationFrame(r))
  })
  return { editor, html, quoteIn }
}

const doc = (html: string) => new DOMParser().parseFromString(html, 'text/html').body

describe('RichTextEditor insertQuote', () => {
  it('adds a blockquote with the comment id and the author\'s mention as its first line', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const quote = doc(editor.getHTML()).querySelector('blockquote')!
    expect(quote.getAttribute('data-comment-id')).toBe('c-aaron')
    const first = quote.querySelector('p')!
    const pill = first.querySelector('span[data-type="mention"]')!
    expect(pill.getAttribute('data-id')).toBe('user:u1')
    expect(pill.getAttribute('data-label')).toBe('Aaron Greer')
    expect(pill.textContent).toBe('@Aaron Greer')
    expect(quote.textContent).toContain('Notice should be thirty days.')
  })

  it('puts each quoted paragraph in its own paragraph after the pill', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(sofia)
    const paras = Array.from(doc(editor.getHTML()).querySelectorAll('blockquote > p')).map(p => p.textContent)
    expect(paras).toEqual(['@Sofia Marino', 'I disagree.', 'Ten days is plenty.'])
  })

  it('leaves an empty paragraph after the quote, with the cursor in it', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    await act(async () => { editor.commands.insertContent('Agreed, and more.') })
    const body = doc(editor.getHTML())
    const kids = Array.from(body.children).map(c => c.tagName)
    expect(kids).toEqual(['BLOCKQUOTE', 'P'])
    expect(body.lastElementChild!.textContent).toBe('Agreed, and more.')
  })

  it('appends a second quote below the first and keeps the first', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    await quoteIn(sofia)
    const quotes = Array.from(doc(editor.getHTML()).querySelectorAll('blockquote'))
    expect(quotes.map(q => q.getAttribute('data-comment-id'))).toEqual(['c-aaron', 'c-sofia'])
    expect(quotes[0].textContent).toContain('Notice should be thirty days.')
  })

  it('adds a quote while the composer has focus and the cursor is in it, with no layout engine to measure', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>Draft so far.</p>' })
    await act(async () => { editor.commands.focus('start') })
    window.getSelection()!.collapse(editor.view.dom.querySelector('p')!.firstChild!, 2)
    await quoteIn(aaron)
    expect(editor.getHTML()).toContain('data-comment-id="c-aaron"')
  })

  it('appends below text already written, without moving it', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>Draft so far.</p>' })
    await quoteIn(aaron)
    const kids = Array.from(doc(editor.getHTML()).children).map(c => `${c.tagName}:${c.getAttribute('data-comment-id') ?? ''}`)
    expect(kids).toEqual(['P:', 'BLOCKQUOTE:c-aaron', 'P:'])
    expect(doc(editor.getHTML()).querySelector('p')!.textContent).toBe('Draft so far.')
  })

  it('appends at the end even when the cursor is earlier in the text', async () => {
    const { editor, quoteIn } = await mount({ initialContent: '<p>First.</p><p>Last.</p>' })
    await act(async () => { editor.commands.setTextSelection(1) })
    await quoteIn(aaron)
    const kids = Array.from(doc(editor.getHTML()).children).map(c => c.tagName)
    expect(kids).toEqual(['P', 'P', 'BLOCKQUOTE', 'P'])
  })

  it('reports the quote through onChange, so the draft counts as written', async () => {
    const { html, quoteIn } = await mount()
    await quoteIn(aaron)
    expect(html.current).toContain('data-comment-id="c-aaron"')
  })

  it('keeps the quote editable: the quoted text can be trimmed', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    let at = -1
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'Notice should be thirty days.') at = pos
    })
    expect(at).toBeGreaterThan(0)
    await act(async () => { editor.commands.deleteRange({ from: at + 6, to: at + 'Notice should be thirty days.'.length }) })
    expect(editor.getText()).toContain('Notice')
    expect(editor.getText()).not.toContain('thirty days')
  })

  // The pill can't be deleted alone (the header line is read-only): deleting the whole quote is how a writer
  // decides not to notify its author.
  it('removes the notification when the whole quote is deleted', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    let range: { from: number; to: number } | null = null
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'blockquote') range = { from: pos, to: pos + node.nodeSize }
    })
    expect(range).not.toBeNull()
    await act(async () => { editor.commands.deleteRange(range!) })
    const html = editor.getHTML()
    expect(html).not.toContain('data-type="mention"')
    expect(html).not.toContain('data-comment-id')
  })

  it('adds a quote without a pill when mentions are off', async () => {
    const { editor, quoteIn } = await mount({ enableMentions: false })
    await quoteIn(aaron)
    const html = editor.getHTML()
    expect(html).toContain('data-comment-id="c-aaron"')
    expect(html).not.toContain('data-type="mention"')
  })
})

describe('RichTextEditor insertQuote and scrolling', () => {
  it('scrolls the composer into view without asking ProseMirror to measure the cursor', async () => {
    // jsdom has no layout: ProseMirror's cursor measuring (Range.getClientRects) throws there, and in a browser
    // it is needless work for a scroll the element can do itself. Reaching it here would be an unhandled error.
    const measured = vi.fn(() => { throw new TypeError('target.getClientRects is not a function') })
    const proto = Range.prototype as unknown as { getClientRects?: unknown }
    const before = proto.getClientRects
    proto.getClientRects = measured
    try {
      const { editor, quoteIn } = await mount({ initialContent: '<p>Draft so far.</p>' })
      const scrolled = vi.spyOn(editor.view.dom, 'scrollIntoView')
      await act(async () => { editor.commands.focus('start') })
      window.getSelection()!.collapse(editor.view.dom.querySelector('p')!.firstChild!, 2)
      await quoteIn(aaron)
      await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      expect(measured).not.toHaveBeenCalled()
      expect(scrolled).toHaveBeenCalled()
    } finally {
      if (before) proto.getClientRects = before; else delete proto.getClientRects
    }
  })
})

describe('RichTextEditor blockquote node', () => {
  it('keeps data-comment-id when content with a quote is loaded and saved back (an edit)', async () => {
    const { editor } = await mount({
      initialContent: '<blockquote data-comment-id="c-aaron"><p><span data-type="mention" data-id="user:u1" data-label="Aaron Greer">@Aaron Greer</span></p><p>Earlier point.</p></blockquote><p>My answer.</p>',
    })
    const quote = doc(editor.getHTML()).querySelector('blockquote')!
    expect(quote.getAttribute('data-comment-id')).toBe('c-aaron')
  })

  it('renders a plain blockquote with no data-comment-id', async () => {
    const { editor } = await mount({ initialContent: '<blockquote><p>Typed quote.</p></blockquote>' })
    expect(editor.getHTML()).toBe('<blockquote><p>Typed quote.</p></blockquote>')
  })

  it('drops any other attribute on a blockquote it loads', async () => {
    const { editor } = await mount({ initialContent: '<blockquote data-comment-id="c1" onclick="alert(1)" data-foo="x"><p>q</p></blockquote>' })
    // A reply quote always has a paragraph after it to write in; posting trims it off.
    expect(editor.getHTML()).toBe('<blockquote data-comment-id="c1"><p>q</p></blockquote><p></p>')
  })

  it('puts a bill quote the quoted comment holds inside the reply quote (#1347)', async () => {
    const { editor, quoteIn } = await mount()
    const billQuote = { docId: '9001', start: 120, end: 188, bill: 'HB 204', version: 'Introduced', text: 'Each county shall have a drop box.' }
    await quoteIn({ commentId: 'c-dana', author: { id: 'u4', name: 'Dana Cole' }, paragraphs: ['Look here:', { billQuote }, 'This worries me.'] })
    const quote = doc(editor.getHTML()).querySelector('blockquote[data-comment-id="c-dana"]')!
    const inner = quote.querySelector('blockquote[data-doc-id]')!
    expect([inner.getAttribute('data-doc-id'), inner.getAttribute('data-start'), inner.getAttribute('data-end'), inner.getAttribute('data-bill')]).toEqual(['9001', '120', '188', 'HB 204'])
    expect(Array.from(quote.children).map(c => c.textContent)).toEqual(['@Dana Cole', 'Look here:', 'HB 204, IntroducedEach county shall have a drop box.', 'This worries me.'])
  })
})

// Staging feedback: the composer's header reads "@Name said:" like a posted comment (#1344). It is drawn by the
// quote's node view, never by CSS (which sat inside the pill's fill or ran under typed text), and never stored.
describe('RichTextEditor reply quote header', () => {
  it('shows "said:" in the composer from the node view, not from CSS or the stored HTML', async () => {
    const { editor, quoteIn } = await mount()
    await quoteIn(aaron)
    const css = Array.from(document.querySelectorAll('style')).map(s => s.textContent).join('\n')
    expect(css).not.toMatch(/said:/)
    expect(editor.getHTML()).not.toContain('said')
    expect(document.querySelector('.ProseMirror blockquote')!.textContent).toBe('@Aaron Greer said:Notice should be thirty days.')
  })
})
