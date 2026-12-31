// Reply quotes (#1344): the text a Reply button puts into the composer.

/** What the composer needs to add a quote: which comment, who wrote it, and the quoted text. */
export interface ReplyQuote {
  commentId: string
  author: { id: string; name: string }
  /** One entry per paragraph, plain text. */
  paragraphs: string[]
}

const BLOCKS = 'p, li'

/**
 * A comment's text as plain paragraphs. A quote the comment holds is left out, so
 * quotes never nest, and a mention becomes plain "@Name" text, so quoting a comment
 * never notifies the people it mentions.
 */
export function commentQuoteParagraphs(content: string): string[] {
  if (!/<[a-z][\s\S]*>/i.test(content)) return splitLines(content)
  const doc = new DOMParser().parseFromString(content, 'text/html')
  doc.querySelectorAll('blockquote').forEach(q => q.remove())
  const blocks = Array.from(doc.body.querySelectorAll(BLOCKS))
  if (blocks.length === 0) return splitLines(doc.body.textContent ?? '')
  return blocks.map(b => (b.textContent ?? '').trim()).filter(Boolean)
}

function splitLines(text: string): string[] {
  return text.split(/\n+/).map(l => l.trim()).filter(Boolean)
}

/**
 * The quote for a comment's Reply button. Text selected inside that comment's body is
 * quoted alone. With no selection, or one outside the comment (including one that
 * runs into another comment), the whole comment is quoted.
 */
export function replyQuoteFor({ comment, body, selection }: {
  comment: { id: string; userId: string; userName: string; content: string }
  body: Element | null
  selection: Selection | null
}): ReplyQuote {
  const selected = body && selection ? selectedParagraphs(body, selection) : []
  return {
    commentId: comment.id,
    author: { id: comment.userId, name: comment.userName },
    paragraphs: selected.length > 0 ? selected : commentQuoteParagraphs(comment.content),
  }
}

function selectedParagraphs(body: Element, selection: Selection): string[] {
  if (selection.rangeCount === 0 || selection.isCollapsed) return []
  const range = selection.getRangeAt(0)
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return []
  // Range.toString joins blocks without a separator in some engines, so read the fragment's blocks.
  const holder = document.createElement('div')
  holder.appendChild(range.cloneContents())
  holder.querySelectorAll('blockquote').forEach(q => q.remove())
  const blocks = Array.from(holder.querySelectorAll(BLOCKS))
  // A selection inside one paragraph clones only text.
  const paragraphs = blocks.length > 0
    ? blocks.map(b => (b.textContent ?? '').trim())
    : splitLines(holder.textContent ?? '')
  return paragraphs.filter(Boolean)
}
