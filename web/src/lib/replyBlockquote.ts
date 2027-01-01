import { Blockquote } from '@tiptap/extension-blockquote'
import type { JSONContent } from '@tiptap/core'
import type { ReplyQuote } from './replyQuote'

/**
 * The editor's blockquote, taking the place of StarterKit's (#1344). A reply quote
 * records the comment it quotes as `data-comment-id`; a blockquote a member types
 * has none and is unchanged.
 */
export const ReplyBlockquote = Blockquote.extend({
  addAttributes() {
    return {
      commentId: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute('data-comment-id'),
        renderHTML: (attrs: { commentId?: string | null }) => (attrs.commentId ? { 'data-comment-id': attrs.commentId } : {}),
      },
    }
  },
})

/**
 * The content a reply quote adds to the composer: the quote (the author's mention
 * pill as its first line, then the quoted paragraphs) and an empty paragraph after
 * it for the reply. Without mentions the pill is left out, as nothing could notify.
 */
export function replyQuoteContent(quote: ReplyQuote, withMention: boolean): JSONContent[] {
  // A bill quote the quoted comment held (#1347) stays one, shown in the posted reply quote as a chip.
  const paragraph = (p: ReplyQuote['paragraphs'][number]): JSONContent =>
    typeof p === 'string' ? { type: 'paragraph', content: [{ type: 'text', text: p }] } : { type: 'billQuote', attrs: { ...p.billQuote } }
  const pill: JSONContent[] = withMention
    ? [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: `user:${quote.author.id}`, label: quote.author.name } }] }]
    : []
  return [
    { type: 'blockquote', attrs: { commentId: quote.commentId }, content: [...pill, ...quote.paragraphs.map(paragraph)] },
    { type: 'paragraph' },
  ]
}

/**
 * A reply quote with no quoted text left (only its header) never posts: drop it
 * from the HTML about to be submitted, so it neither shows nor notifies (#1344).
 */
export function dropEmptyReplyQuotes(html: string): string {
  if (!html.includes('data-comment-id')) return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  let dropped = false
  doc.querySelectorAll('blockquote[data-comment-id]').forEach(quote => {
    const blocks = Array.from(quote.children)
    const first = blocks[0]
    const isHeader = first?.tagName === 'P' && first.children.length === 1 && first.firstElementChild?.getAttribute('data-type') === 'mention' && first.textContent === first.firstElementChild.textContent
    const body = isHeader ? blocks.slice(1) : blocks
    if (body.some(b => b.textContent?.trim() || b.querySelector('[data-type="mention"]'))) return
    quote.remove()
    dropped = true
  })
  return dropped ? doc.body.innerHTML : html
}
