// Reply quotes in the composer (#1344): the header "@Name said on <date>:", a
// read-only header line, and quoted text that can be trimmed but not added to.
//
// A reply quote is stored as <blockquote data-comment-id> whose first paragraph
// holds only the quoted author's mention pill (the header), then the quoted text.
// Nothing here changes what is stored: " said on <date>:" is a decoration, and the
// date comes from the page at display time.
import { Extension } from '@tiptap/core'
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { isHistoryTransaction } from '@tiptap/pm/history'
import { plainDate } from './time'

/**
 * Meta on a transaction allowed to add to reply quotes: the Reply button's insert
 * and the plugin's own fixes. Every other change may only take quoted text away.
 */
export const REPLY_QUOTE_INSERT = 'replyQuoteInsert'

interface LockState {
  /** When each quoted comment was posted (a stored timestamp), by comment id. */
  dates: ReadonlyMap<string, string>
  decorations: DecorationSet
}

export const replyQuoteKey = new PluginKey<LockState>('replyQuoteLock')

/** Tell the editor when the quoted comments were posted, for "said on <date>:". */
export function setQuoteDates(tr: Transaction, dates: ReadonlyMap<string, string>): Transaction {
  return tr.setMeta(replyQuoteKey, { dates }).setMeta('addToHistory', false)
}

/** The dates the editor has been given. */
export function quoteDatesOf(state: EditorState): ReadonlyMap<string, string> {
  return replyQuoteKey.getState(state)?.dates ?? new Map()
}

function isReplyQuote(node: PMNode): boolean {
  return node.type.name === 'blockquote' && !!node.attrs.commentId
}

/** The quote's header: a first paragraph holding only the author's mention pill. */
function headerOf(quote: PMNode): PMNode | null {
  const first = quote.firstChild
  return first && first.type.name === 'paragraph' && first.childCount === 1 && first.firstChild!.type.name === 'mention' ? first : null
}

function replyQuotes(doc: PMNode): Array<{ node: PMNode; pos: number }> {
  const found: Array<{ node: PMNode; pos: number }> = []
  doc.descendants((node, pos) => {
    if (!isReplyQuote(node)) return true
    found.push({ node, pos })
    return false
  })
  return found
}

/** The quote as a sequence: each character, each inline node, and the start of each block. */
function tokens(quote: PMNode): string[] {
  const out: string[] = []
  quote.descendants(node => {
    if (node.isText) out.push(...Array.from(node.text!))
    else if (node.isBlock) out.push(`<${node.type.name}>`)
    else out.push(`@${node.type.name}:${JSON.stringify(node.attrs)}`)
  })
  return out
}

function isSubsequence(small: string[], big: string[]): boolean {
  let i = 0
  for (const t of big) if (i < small.length && t === small[i]) i++
  return i === small.length
}

/** Whether `after` is `before` with only things taken away, and with its header (the pill) kept. */
function trimmedFrom(before: PMNode, after: PMNode): boolean {
  if (before.attrs.commentId !== after.attrs.commentId) return false
  const header = headerOf(before)
  if (header && !(after.firstChild && after.firstChild.eq(header))) return false
  return isSubsequence(tokens(after), tokens(before))
}

/**
 * Whether every reply quote in the new document is an earlier one trimmed. Quotes
 * keep their order, so each new quote is matched to the first old one it could
 * have come from; old quotes passed over were deleted whole, which is allowed.
 */
export function onlyTrims(before: PMNode, after: PMNode): boolean {
  const olds = replyQuotes(before)
  let i = 0
  for (const { node } of replyQuotes(after)) {
    let matched = false
    while (i < olds.length && !matched) matched = trimmedFrom(olds[i++].node, node)
    if (!matched) return false
  }
  return true
}

/** The header paragraph the position is in, if any, with its quote's position. */
function headerAt($pos: ResolvedPos): { quotePos: number; headerEnd: number } | null {
  for (let d = $pos.depth; d >= 1; d--) {
    const quote = $pos.node(d - 1)
    if (isReplyQuote(quote) && $pos.index(d - 1) === 0 && headerOf(quote) === $pos.node(d)) {
      return { quotePos: $pos.before(d - 1), headerEnd: $pos.after(d) }
    }
  }
  return null
}

/** The innermost reply quote around a position. */
function quoteAround($pos: ResolvedPos): { node: PMNode; pos: number; depth: number } | null {
  for (let d = $pos.depth; d >= 1; d--) {
    if (isReplyQuote($pos.node(d))) return { node: $pos.node(d), pos: $pos.before(d), depth: d }
  }
  return null
}

/**
 * A cursor never sits on the header line. One moved there goes on to the quoted
 * text below it, or, when it came from below, to the line above the quote.
 */
function outOfHeader(doc: PMNode, sel: Selection, prevHead: number): Selection | null {
  if (!(sel instanceof TextSelection)) return null
  const hit = headerAt(sel.$head)
  if (!hit) return null
  let target: Selection | null = null
  if (sel.head < prevHead) target = Selection.findFrom(doc.resolve(hit.quotePos), -1, true)
  if (!target) target = Selection.findFrom(doc.resolve(hit.headerEnd), 1, true)
  if (!target) return null
  return sel.empty ? target : TextSelection.between(sel.$anchor, target.$head)
}

/** Add an empty paragraph after every reply quote that has none, so there is always somewhere to write below it. */
function withParagraphsAfterQuotes(state: EditorState, tr: Transaction): boolean {
  const paragraph = state.schema.nodes.paragraph
  let changed = false
  for (const { node, pos } of replyQuotes(tr.doc).reverse()) {
    const $end = tr.doc.resolve(pos + node.nodeSize)
    if ($end.nodeAfter?.type === paragraph) continue
    if (!$end.parent.canReplaceWith($end.index(), $end.index(), paragraph)) continue
    tr.insert($end.pos, paragraph.create())
    changed = true
  }
  return changed
}

function buildDecorations(doc: PMNode, dates: ReadonlyMap<string, string>): DecorationSet {
  const decorations: Decoration[] = []
  for (const { node, pos } of replyQuotes(doc)) {
    const header = headerOf(node)
    if (!header) continue
    const from = pos + 1
    const to = from + header.nodeSize
    const postedAt = dates.get(node.attrs.commentId as string)
    const said = postedAt ? ` said on ${plainDate(postedAt)}:` : ' said:'
    decorations.push(Decoration.node(from, to, { contenteditable: 'false', class: 'reply-quote-header' }))
    decorations.push(Decoration.widget(to - 1, () => {
      const span = document.createElement('span')
      span.className = 'reply-quote-said'
      span.textContent = said
      return span
    }, { side: 1, ignoreSelection: true, key: `said:${said}` }))
  }
  return DecorationSet.create(doc, decorations)
}

/** Put the cursor at the start of the paragraph after a quote, making one if there is none. */
function moveBelow(view: EditorView, quote: { node: PMNode; pos: number }): void {
  const end = quote.pos + quote.node.nodeSize
  const tr = view.state.tr.setMeta(REPLY_QUOTE_INSERT, true)
  if (tr.doc.nodeAt(end)?.type.name !== 'paragraph') tr.insert(end, view.state.schema.nodes.paragraph.create())
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)))
}

/**
 * A selection covering all of a quote's text deletes the whole quote (its header
 * included), as a selection of the node itself would. Returns false to leave the
 * key to the editor.
 */
function deleteCoveredQuotes(view: EditorView): boolean {
  const { from, to, empty } = view.state.selection
  if (empty || view.state.selection instanceof NodeSelection) return false
  let start = from
  let end = to
  for (const { node, pos } of replyQuotes(view.state.doc)) {
    if (from <= pos + 2 && to >= pos + node.nodeSize - 2 && to > pos && from < pos + node.nodeSize) {
      start = Math.min(start, pos)
      end = Math.max(end, pos + node.nodeSize)
    }
  }
  if (start === from && end === to) return false
  view.dispatch(view.state.tr.delete(start, end))
  return true
}

function handleBackspace(view: EditorView): boolean {
  if (deleteCoveredQuotes(view)) return true
  const { selection, doc } = view.state
  if (!selection.empty || !(selection instanceof TextSelection)) return false
  const $from = selection.$from
  if ($from.parentOffset !== 0) return false
  const inQuote = quoteAround($from)
  if (inQuote && $from.depth === inQuote.depth + 1) {
    const index = $from.index(inQuote.depth)
    if (index === 0) return true
    // Joining onto the header would add to it: nothing happens.
    if (index === 1 && headerOf(inQuote.node)) return true
    // Joining two quoted paragraphs only takes away a break.
    view.dispatch(view.state.tr.join($from.before()))
    return true
  }
  // At the start of the block after a quote, select the quote. The next Backspace deletes it.
  const $before = doc.resolve($from.before())
  const prev = $before.nodeBefore
  if (prev && isReplyQuote(prev)) {
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(doc, $before.pos - prev.nodeSize)))
    return true
  }
  return false
}

/**
 * The lock for reply quotes: header decorations and dates, the read-only header
 * line, trim-only quoted text, and the keys that move past a quote or delete it.
 */
export const ReplyQuoteLock = Extension.create({
  name: 'replyQuoteLock',
  // Its keys run before the editor's own Enter and Backspace.
  priority: 1000,

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const quote = quoteAround(this.editor.state.selection.$from)
        if (!quote) return false
        moveBelow(this.editor.view, quote)
        return true
      },
      ArrowDown: () => {
        const { selection } = this.editor.state
        const quote = selection.empty ? quoteAround(selection.$head) : null
        if (!quote) return false
        const $head = selection.$head
        const lastBlock = $head.depth === quote.depth + 1 && $head.index(quote.depth) === quote.node.childCount - 1
        if (!lastBlock || $head.parentOffset !== $head.parent.content.size) return false
        moveBelow(this.editor.view, quote)
        return true
      },
      Backspace: () => handleBackspace(this.editor.view),
      Delete: () => deleteCoveredQuotes(this.editor.view),
    }
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<LockState>({
        key: replyQuoteKey,
        state: {
          init: (_, state) => ({ dates: new Map(), decorations: buildDecorations(state.doc, new Map()) }),
          apply: (tr, value) => {
            const meta = tr.getMeta(replyQuoteKey) as { dates: ReadonlyMap<string, string> } | undefined
            if (!meta && !tr.docChanged) return value
            const dates = meta?.dates ?? value.dates
            return { dates, decorations: buildDecorations(tr.doc, dates) }
          },
        },
        props: {
          decorations: state => replyQuoteKey.getState(state)?.decorations,
        },
        filterTransaction: (tr, state) => {
          if (!tr.docChanged || tr.getMeta(REPLY_QUOTE_INSERT) || isHistoryTransaction(tr)) return true
          return onlyTrims(state.doc, tr.doc)
        },
        appendTransaction: (trs, oldState, newState) => {
          if (!trs.some(t => t.docChanged || t.selectionSet)) return null
          const tr = newState.tr
          let changed = withParagraphsAfterQuotes(newState, tr)
          const moved = outOfHeader(tr.doc, tr.selection, oldState.selection.head)
          if (moved) {
            tr.setSelection(moved)
            changed = true
          }
          return changed ? tr.setMeta(REPLY_QUOTE_INSERT, true) : null
        },
        // Content loaded with a quote at its end gets its paragraph too, once the editor is up.
        view: view => {
          queueMicrotask(() => {
            if (view.isDestroyed) return
            const tr = view.state.tr
            if (withParagraphsAfterQuotes(view.state, tr)) view.dispatch(tr.setMeta(REPLY_QUOTE_INSERT, true).setMeta('addToHistory', false))
          })
          return {}
        },
      }),
    ]
  },
})
