import { billQuoteHeader, readBillQuote } from './billQuote'

/** The attribute on the empty span where a posted bill quote's header puts a bill's chip. */
export const BILL_CHIP_ATTR = 'data-bill-chip'

/**
 * Posted bill quotes (#1347) with their header made for the page they are shown on: "From the bill text
 * (Introduced)", or with a bill's chip when the quote is from a different bill than `currentBill`. Done on
 * already-sanitized HTML, when it is shown, so nothing stored changes and a quote stored before this shows it too.
 *
 * Each chip is an empty `<span data-bill-chip="HB 205">`; the caller fills it with the app's bill chip.
 * A bill quote inside a reply quote is left alone: it shows as a small chip of its stored label (#1347).
 * A blockquote whose attributes don't make a whole bill quote is left alone as well.
 */
export function renderBillQuoteHeaders(html: string, currentBill: string | null | undefined): string {
  if (!html.includes('data-doc-id')) return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  let changed = false
  doc.body.querySelectorAll('blockquote[data-doc-id]').forEach(q => {
    if (q.parentElement?.closest('blockquote[data-comment-id]')) return
    const quote = readBillQuote(q)
    const label = q.querySelector(':scope > p')
    if (!quote || !label) return
    const { chip, version } = billQuoteHeader(quote, currentBill)
    label.textContent = 'From the bill text'
    if (chip) {
      label.append(' of ')
      const span = doc.createElement('span')
      span.setAttribute(BILL_CHIP_ATTR, chip)
      label.append(span)
    }
    if (version) label.append(` (${version})`)
    changed = true
  })
  return changed ? doc.body.innerHTML : html
}
