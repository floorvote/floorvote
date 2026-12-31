// The attributes a quote in a comment carries, and the values each may hold.
// Both comment sanitizers use this one module: the server's on write
// (api/src/lib/sanitizeHtml.ts) and the client's on render
// (web/src/lib/sanitizeHtml.ts), so their rules can't drift.
//
// - A reply quote (#1344) is a blockquote with `data-comment-id`, the comment it quotes.
// - A bill quote (#1347) is a blockquote with `data-doc-id`, `data-start`, and
//   `data-end` (the passage, as offsets into `billHtmlToText` of the document,
//   which the passage hash `#text-{docId}:{start}-{end}` names), `data-bill`
//   (the bill number), and `data-version` (the version's label).
//
// Every value is checked as a plain value, never as markup or a URL. An
// attribute that fails is dropped, and a bill quote whose document, offsets, or
// bill number fails loses all its attributes, so it stays a plain blockquote.

export const COMMENT_ID_VALUE = /^[A-Za-z0-9_-]{1,64}$/
/** A document id: the characters a passage hash's doc id may contain (web/src/lib/claimLinks.ts). */
export const DOC_ID_VALUE = /^[A-Za-z0-9_.~-]{1,64}$/
/** A non-negative integer with no leading zero, as a passage hash's offsets are parsed. */
export const OFFSET_VALUE = /^(?:0|[1-9][0-9]{0,8})$/
/** A bill number such as "HB 204" or "S.B. 12-A". */
export const BILL_LABEL_VALUE = /^[A-Za-z0-9][A-Za-z0-9 ./-]{0,31}$/
/** A version's label such as "Introduced" or "Amended (House)": letters, digits, spaces, and plain punctuation, never `<`, `>`, `"`, or `:`. */
export const VERSION_LABEL_VALUE = /^[\p{L}\p{N}][\p{L}\p{N} .,()'/&-]{0,79}$/u

export const BILL_QUOTE_ATTRS = ['data-doc-id', 'data-start', 'data-end', 'data-bill', 'data-version'] as const

/** Every attribute a quote may carry. Both allow-lists include these. */
export const QUOTE_ATTRS = ['data-comment-id', ...BILL_QUOTE_ATTRS] as const

/**
 * The quote attributes to drop from an element: `tag` is its lower-case tag
 * name, and `get` reads an attribute's decoded value (null when absent). Other
 * attributes are the caller's.
 */
export function rejectedQuoteAttrs(tag: string, get: (name: string) => string | null): Set<string> {
  const present = QUOTE_ATTRS.filter(name => get(name) !== null)
  if (tag !== 'blockquote') return new Set(present)
  const rejected = new Set<string>()
  const commentId = get('data-comment-id')
  if (commentId !== null && !COMMENT_ID_VALUE.test(commentId)) rejected.add('data-comment-id')

  if (BILL_QUOTE_ATTRS.some(name => get(name) !== null)) {
    const docId = get('data-doc-id') ?? ''
    const start = get('data-start') ?? ''
    const end = get('data-end') ?? ''
    const bill = get('data-bill') ?? ''
    const whole = DOC_ID_VALUE.test(docId) && OFFSET_VALUE.test(start) && OFFSET_VALUE.test(end)
      && Number(start) < Number(end) && BILL_LABEL_VALUE.test(bill)
    if (!whole) for (const name of BILL_QUOTE_ATTRS) rejected.add(name)
    const version = get('data-version')
    if (version !== null && !VERSION_LABEL_VALUE.test(version)) rejected.add('data-version')
  }
  return rejected
}
