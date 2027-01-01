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
// A quote of a PDF (#1348) has `data-page="3"` in place of the offsets, and its
// label says the page ("HB 204, Introduced, p. 3").
//
// Both sanitizers keep those attributes only with valid values
// (shared/commentQuoteAttrs.ts), and the link is built from them, never stored.

import { BILL_LABEL_VALUE, DOC_ID_VALUE, OFFSET_VALUE, PAGE_VALUE, VERSION_LABEL_VALUE } from '../../../shared/commentQuoteAttrs'

/**
 * A bill quote: the document and passage it links to, the labels it shows, and
 * the quoted text. A quote of an HTML document has the passage's offsets; a
 * quote of a PDF (#1348) has the page instead, and no offsets.
 */
type BillQuoteBase = {
  docId: string
  /** The bill's number, such as "HB 204". */
  bill: string
  /** The version's label, such as "Introduced". */
  version: string
  /** The passage as the document has it, whitespace collapsed. */
  text: string
}
export type HtmlBillQuote = BillQuoteBase & { start: number; end: number; page?: undefined }
export type PdfBillQuote = BillQuoteBase & { page: number; start?: undefined; end?: undefined }
export type BillQuote = HtmlBillQuote | PdfBillQuote

/** What a bill quote's first line says: the bill, the version, and the page of a PDF's. */
export function billQuoteLabel(q: { bill: string; version: string; page?: number | null }): string {
  const named = q.version ? `${q.bill}, ${q.version}` : q.bill
  return q.page ? `${named}, p. ${q.page}` : named
}

/**
 * A bill number as it is compared: lowercase, spacing removed, and leading zeros in a number dropped
 * ("HB 0204", "HB204", and "hb 204" are one bill). Punctuation stays, so "HB 1-2" is not "HB 12".
 */
function billKey(n: string): string {
  return n.toLowerCase().replace(/\s+/g, '').replace(/(^|[^0-9])0+(?=[0-9])/g, '$1')
}

/** Whether two bill numbers name the same bill, ignoring case, spacing, and leading zeros. */
export function sameBill(a: string, b: string | null | undefined): boolean {
  if (!b) return false
  // A stored label lost the characters safeBillLabel refuses, so the page's number is also compared as it would be stored.
  return billKey(a) === billKey(b) || billKey(a) === billKey(safeBillLabel(b))
}

/**
 * What a bill quote's header shows, made when it is shown from its data-bill, data-version and (a PDF's)
 * data-page; the stored first paragraph is left as it is. "From the bill text (Introduced)" on the quote's own
 * bill page, "From the bill text (Introduced, p. 3)" for a PDF's, and with the bill's chip, "From the bill text
 * of [HB 205] (Introduced)", anywhere else or when the page's bill isn't known. `chip` is the bill number for
 * that chip, or null; `detail` is what goes in the parentheses, or '' for none.
 */
export function billQuoteHeader(
  q: { bill: string; version: string; page?: number | null },
  currentBill: string | null | undefined,
): { chip: string | null; detail: string } {
  return {
    chip: q.bill && !sameBill(q.bill, currentBill) ? q.bill : null,
    detail: [q.version, q.page ? `p. ${q.page}` : ''].filter(Boolean).join(', '),
  }
}

/** The header as plain text. */
export function billQuoteHeaderText(q: { bill: string; version: string; page?: number | null }, currentBill: string | null | undefined): string {
  const { chip, detail } = billQuoteHeader(q, currentBill)
  return `From the bill text${chip ? ` of ${chip}` : ''}${detail ? ` (${detail})` : ''}`
}

/** The passage hash a bill quote opens: its offsets, or its PDF page. */
export function billQuoteHash(q: { docId: string; start?: number; end?: number; page?: number }): string {
  return q.page !== undefined ? `#text-${q.docId}:p${q.page}` : `#text-${q.docId}:${q.start}-${q.end}`
}

/**
 * The passage hash of a rendered bill quote element, or null when it isn't a
 * whole one (the sanitizer leaves none half-kept, but this checks again): a
 * document with offsets start < end, or a document with a page and no offsets.
 */
export function billQuoteHashOf(el: Element): string | null {
  const docId = el.getAttribute('data-doc-id') ?? ''
  if (!DOC_ID_VALUE.test(docId)) return null
  const page = el.getAttribute('data-page')
  const start = el.getAttribute('data-start')
  const end = el.getAttribute('data-end')
  if (page !== null) {
    if (start !== null || end !== null || !PAGE_VALUE.test(page)) return null
    return billQuoteHash({ docId, page: Number(page) })
  }
  if (start === null || end === null || !OFFSET_VALUE.test(start) || !OFFSET_VALUE.test(end) || Number(start) >= Number(end)) return null
  return billQuoteHash({ docId, start: Number(start), end: Number(end) })
}

/** A stored bill quote element read back, or null when its attributes don't make a whole one. */
export function readBillQuote(el: Element): BillQuote | null {
  if (billQuoteHashOf(el) === null) return null
  const base = {
    docId: el.getAttribute('data-doc-id')!,
    bill: el.getAttribute('data-bill') ?? '',
    version: el.getAttribute('data-version') ?? '',
    // The first paragraph is the label, written again from the attributes; the rest is the quoted text.
    text: Array.from(el.querySelectorAll(':scope > p')).slice(1).map(p => (p.textContent ?? '').trim()).filter(Boolean).join(' '),
  }
  const page = el.getAttribute('data-page')
  if (page !== null) return { ...base, page: Number(page) }
  return { ...base, start: Number(el.getAttribute('data-start')), end: Number(el.getAttribute('data-end')) }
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

/** The longest quoted text the bill text panel shows above a PDF page. */
const MAX_QUOTED_TEXT = 4000

/**
 * The quoted text a PDF bill quote's click handed over in the router's state
 * (#1348), or '' when there is none or it isn't text. The state is only ever
 * shown as text, never as markup.
 */
export function quotedTextOf(state: unknown): string {
  const text = (state as { billQuote?: { text?: unknown } } | null)?.billQuote?.text
  return typeof text === 'string' ? text.trim().slice(0, MAX_QUOTED_TEXT) : ''
}
