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
