// Reply quotes (#1344): the text a Reply button puts into the composer.

/** What the composer needs to add a quote: which comment, who wrote it, and the quoted text. */
export interface ReplyQuote {
  commentId: string
  author: { id: string; name: string }
  /** One entry per paragraph, plain text. */
  paragraphs: string[]
}

/**
 * The blocks that hold text, each counted once. The editor writes a list item as <li><p>…</p></li>, so an
 * <li> counts only when it has no <p> of its own, and then with its own text, not its nested list's.
 */
function leafBlocks(root: ParentNode): string[] {
  return Array.from(root.querySelectorAll('p, li'))
    .filter(el => el.tagName === 'P' || !el.querySelector(':scope > p'))
    .map(el => ownText(el))
    .filter(Boolean)
}

function ownText(el: Element): string {
  const copy = el.cloneNode(true) as Element
  copy.querySelectorAll('ul, ol').forEach(l => l.remove())
  return (copy.textContent ?? '').trim()
}

/**
 * A comment's text as plain paragraphs. A quote the comment holds is left out, so
 * quotes never nest, and a mention becomes plain "@Name" text, so quoting a comment
 * never notifies the people it mentions.
 */
export function commentQuoteParagraphs(content: string): string[] {
  if (!/<[a-z][\s\S]*>/i.test(content)) return splitLines(content)
  const doc = new DOMParser().parseFromString(content, 'text/html')
  doc.querySelectorAll('blockquote').forEach(q => q.remove())
  const blocks = leafBlocks(doc.body)
  return blocks.length > 0 ? blocks : splitLines(doc.body.textContent ?? '')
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
  // A quote the comment itself holds is not quoted again.
  const common = range.commonAncestorContainer
  const within = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement
  if (within?.closest('blockquote') && body.contains(within.closest('blockquote'))) return []
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return []
  // Range.toString joins blocks without a separator in some engines, so read the fragment's blocks.
  const holder = document.createElement('div')
  holder.appendChild(range.cloneContents())
  holder.querySelectorAll('blockquote').forEach(q => q.remove())
  // A selection inside one paragraph clones only text.
  const blocks = leafBlocks(holder)
  return blocks.length > 0 ? blocks : splitLines(holder.textContent ?? '')
}
