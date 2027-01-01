import { Node } from '@tiptap/core'
import { ReactNodeViewRenderer } from '@tiptap/react'
import type { Node as PmNode, Schema } from '@tiptap/pm/model'
import { billQuoteHashOf, billQuoteLabel, readBillQuote, type BillQuote } from './billQuote'
import { BillQuoteNodeView } from '../components/BillQuoteNodeView'

/**
 * A bill quote in the composer (#1347): one block that can't be edited inside,
 * holding the passage's document and offsets, the bill and version labels, and
 * the quoted text. It reads and writes the stored form in lib/billQuote.ts, so
 * editing a comment that holds one keeps it. Its rule goes before the
 * blockquote's, and a blockquote whose attributes don't make a whole bill
 * quote stays a plain blockquote.
 *
 * It is stored as the blockquote above, its label paragraph included, but shown
 * (BillQuoteNodeView) with a header made from the bill and version, as a posted
 * comment shows it, and a "…" menu. `currentBill` gives the number of the bill the
 * composer is on, so the header shows a chip only for another bill's text.
 */
export const BillQuoteNode = Node.create({
  name: 'billQuote',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return { currentBill: (() => null) as () => string | null }
  },

  addNodeView() {
    return ReactNodeViewRenderer(BillQuoteNodeView)
  },

  addAttributes() {
    const attr = (read: (el: HTMLElement) => unknown, fallback: unknown) => ({ default: fallback, rendered: false, parseHTML: read })
    return {
      docId: attr(el => el.getAttribute('data-doc-id'), null),
      start: attr(el => (el.hasAttribute('data-start') ? Number(el.getAttribute('data-start')) : null), null),
      end: attr(el => (el.hasAttribute('data-end') ? Number(el.getAttribute('data-end')) : null), null),
      page: attr(el => (el.hasAttribute('data-page') ? Number(el.getAttribute('data-page')) : null), null),
      bill: attr(el => el.getAttribute('data-bill') ?? '', ''),
      version: attr(el => el.getAttribute('data-version') ?? '', ''),
      text: attr(el => readBillQuote(el)?.text ?? '', ''),
      // The words as they were pasted, kept while the quote is in the composer so "Keep as text" gives them back. Never stored.
      pasted: attr(() => '', ''),
      // Whether text came before the paste in its paragraph, so the conversion split that paragraph and "Keep as text" rejoins it.
      joinBefore: attr(() => false, false),
    }
  },

  parseHTML() {
    return [{ tag: 'blockquote[data-doc-id]', priority: 100, getAttrs: el => (billQuoteHashOf(el as HTMLElement) ? null : false) }]
  },

  // The quote counts as text, so a comment that is only a bill quote can be posted.
  renderText({ node }) {
    const { bill, version, text, page } = node.attrs as BillQuote
    return `${billQuoteLabel({ bill, version, page })}\n${text}`
  },

  renderHTML({ node }) {
    const { docId, start, end, page, bill, version, text } = node.attrs as BillQuote
    // A PDF's quote has a page and no offsets (#1348).
    const where: Record<string, string> = page ? { 'data-page': String(page) } : { 'data-start': String(start), 'data-end': String(end) }
    const attrs: Record<string, string> = { 'data-doc-id': docId, ...where, 'data-bill': bill }
    if (version) attrs['data-version'] = version
    return ['blockquote', attrs, ['p', {}, billQuoteLabel({ bill, version, page })], ['p', {}, text]]
  },
})

/** A bill quote node for the composer's schema. */
export function billQuoteNode(schema: Schema, quote: BillQuote, pasted = '', joinBefore = false): PmNode {
  return schema.nodes.billQuote.create({ ...quote, pasted, joinBefore })
}
