// Bill quotes (#1347): a passage of the bill pasted into a comment, kept as a
// block that names the bill, the version, and the quoted text, and links to
// the passage in the bill text panel by the passage hash
// `#text-{docId}:{start}-{end}` (#1129).
//
// In stored HTML a bill quote is a blockquote:
//
//   <blockquote data-doc-id="…" data-start="…" data-end="…" data-bill="HB 204" data-version="Introduced">
//     <p>HB 204, Introduced</p><p>the quoted text</p>
//   </blockquote>
//
// Both sanitizers keep those attributes only with valid values
// (shared/commentQuoteAttrs.ts), and the link is built from them, never stored.

import { BILL_LABEL_VALUE, DOC_ID_VALUE, OFFSET_VALUE, VERSION_LABEL_VALUE } from '../../../shared/commentQuoteAttrs'

/** A bill quote: the document and passage it links to, the labels it shows, and the quoted text. */
export type BillQuote = {
  docId: string
  start: number
  end: number
  /** The bill's number, such as "HB 204". */
  bill: string
  /** The version's label, such as "Introduced". */
  version: string
  /** The passage as the document has it, whitespace collapsed. */
  text: string
}

/** What a bill quote's first line says: the bill, and the version. */
export function billQuoteLabel(q: { bill: string; version: string }): string {
  return q.version ? `${q.bill}, ${q.version}` : q.bill
}

/** The passage hash a bill quote opens. */
export function billQuoteHash(q: { docId: string; start: number; end: number }): string {
  return `#text-${q.docId}:${q.start}-${q.end}`
}

/**
 * The passage hash of a rendered bill quote element, or null when it isn't a
 * whole one (the sanitizer leaves none half-kept, but this checks again).
 */
export function billQuoteHashOf(el: Element): string | null {
  const docId = el.getAttribute('data-doc-id') ?? ''
  const start = el.getAttribute('data-start') ?? ''
  const end = el.getAttribute('data-end') ?? ''
  if (!DOC_ID_VALUE.test(docId) || !OFFSET_VALUE.test(start) || !OFFSET_VALUE.test(end) || Number(start) >= Number(end)) return null
  return billQuoteHash({ docId, start: Number(start), end: Number(end) })
}

/** A stored bill quote element read back, or null when its attributes don't make a whole one. */
export function readBillQuote(el: Element): BillQuote | null {
  if (billQuoteHashOf(el) === null) return null
  return {
    docId: el.getAttribute('data-doc-id')!,
    start: Number(el.getAttribute('data-start')),
    end: Number(el.getAttribute('data-end')),
    bill: el.getAttribute('data-bill') ?? '',
    version: el.getAttribute('data-version') ?? '',
    // The first paragraph is the label, written again from the attributes; the rest is the quoted text.
    text: Array.from(el.querySelectorAll(':scope > p')).slice(1).map(p => (p.textContent ?? '').trim()).filter(Boolean).join(' '),
  }
}

/**
 * A label made safe to store: characters the sanitizers would refuse become
 * spaces, and it is cut to the allowed length. Empty when nothing is left.
 */
function safeLabel(raw: string, allowed: RegExp, keep: RegExp, max: number): string {
  const cleaned = raw.replace(keep, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim()
  return allowed.test(cleaned) ? cleaned : ''
}

export const safeBillLabel = (raw: string) => safeLabel(raw, BILL_LABEL_VALUE, /[^A-Za-z0-9 ./-]/g, 32)
export const safeVersionLabel = (raw: string) => safeLabel(raw, VERSION_LABEL_VALUE, /[^\p{L}\p{N} .,()'/&-]/gu, 80)
