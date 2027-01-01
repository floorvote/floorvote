import { billHtmlToText } from '../../../shared/billHtmlToText'
import { findPassage, preparePassageDoc, PASTE_WORK_BUDGET, type PassageDoc, type PassageMatch } from '../../../shared/claimResolution'
import { passageFromOffsets } from './claimLinks'
import { safeBillLabel, safeVersionLabel, type BillQuote, type HtmlBillQuote, type PdfBillQuote } from './billQuote'
import { findInPdf, loadPdfText, type PdfText } from './pdfText'

// What a paste into a comment becomes (#1347). The composer lets the paste land
// as text, then asks this whether it is a passage of the open bill: matched with
// the matcher summary citations use (shared/claimResolution.ts) against the
// bill text the panel has already loaded, so nothing is sent anywhere.
//
// The rules (the spec's table) are in `decidePaste`, apart from how a document
// is searched, so a PDF's pages (#1348) are judged by the same rules: `judgePaste`
// searches a bill's HTML, and `judgePasteAsync` its PDFs too, which need reading first.

/** A version of the bill: its document, the label the panel shows for it, and its HTML once the panel has loaded it. */
export type BillQuoteVersion = { docId: string; label: string; html: string | null; pdf?: { url: string } }

/** The open bill's versions, newest (the current one) first. */
export type BillQuoteSource = { billNumber: string; versions: BillQuoteVersion[] }

export type PasteVerdict<Q extends BillQuote = BillQuote> =
  | { kind: 'none' }
  /** Convert by itself. `older`: the passage is only in an older version, which its label names. */
  | { kind: 'convert'; quote: Q; older: boolean }
  /** Offer to convert. `places`: how many places in the version it is; `close`: only a close match. */
  | { kind: 'offer'; quote: Q; older: boolean; places: number; close: boolean }

/** The fewest words a paste needs to be a bill quote at all, and to convert by itself. */
export const MIN_OFFER_WORDS = 3
export const MIN_CONVERT_WORDS = 8

/** Where a paste was found in one version: its place in the version list (0 is current), how, and every place. */
export type FoundIn<Place> = { version: number; status: PassageMatch['status']; places: Place[] }

export type Decision<Place> =
  | { kind: 'none' }
  | { kind: 'convert' | 'offer'; version: number; place: Place; places: number; close: boolean }

/**
 * The spec's rules for a paste of `words` words found in `found` (each version
 * it is in, in version order): an exact or normalized match beats a close one,
 * and among those the newest version wins. Then it converts with 8 words or
 * more in one place, and is offered when it is close, shorter, or in several
 * places. Under 3 words, or not found, is nothing.
 */
export function decidePaste<Place>(words: number, found: readonly FoundIn<Place>[]): Decision<Place> {
  if (words < MIN_OFFER_WORDS) return { kind: 'none' }
  const best = found.find(f => f.status !== 'fuzzy' && f.places.length > 0) ?? found.find(f => f.places.length > 0)
  if (!best) return { kind: 'none' }
  const close = best.status === 'fuzzy'
  const places = best.places.length
  const kind = !close && places === 1 && words >= MIN_CONVERT_WORDS ? 'convert' : 'offer'
  return { kind, version: best.version, place: best.places[0], places, close }
}

/** How many words a paste has. */
export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

const ENTITY_CACHE = new Map<string, string>()

/** A named entity as the rendered page shows it. Parsed inertly: nothing in it loads or runs. */
function decodeEntity(token: string): string {
  let ch = ENTITY_CACHE.get(token)
  if (ch === undefined) {
    ch = new DOMParser().parseFromString(`<!DOCTYPE html><body>${token}`, 'text/html').body.textContent ?? token
    ENTITY_CACHE.set(token, ch)
  }
  return ch
}

/** Named entities as the rendered page shows them, in a passage of the text, which leaves them as written. */
function decodeEntities(text: string): string {
  return text.replace(/&[A-Za-z][A-Za-z0-9]{0,31};/g, decodeEntity)
}

/**
 * The last few documents, prepared for searching: their text and its
 * normalized form, so pasting again into the same bill neither converts its
 * HTML nor normalizes its text again. On a long bill the normalizing is most of
 * what a paste costs.
 */
const DOC_CACHE = new Map<string, PassageDoc>()
function docOf(html: string): PassageDoc {
  let doc = DOC_CACHE.get(html)
  if (doc === undefined) {
    doc = preparePassageDoc(billHtmlToText(html), decodeEntity)
    if (DOC_CACHE.size >= 4) DOC_CACHE.delete(DOC_CACHE.keys().next().value!)
    DOC_CACHE.set(html, doc)
  }
  return doc
}

/** What a paste becomes, against the versions of the bill the panel has loaded. */
export function judgePaste(pasted: string, source: BillQuoteSource | null | undefined): PasteVerdict<HtmlBillQuote> {
  const words = wordCount(pasted)
  if (!source || words < MIN_OFFER_WORDS) return { kind: 'none' }
  const loaded = source.versions.map((v, version) => ({ ...v, version })).filter((v): v is BillQuoteVersion & { html: string; version: number } => typeof v.html === 'string')
  const found: FoundIn<{ start: number; end: number }>[] = []
  // One fuzzy budget for the whole paste, the current version first: a paste
  // of someone's own words, in no version, waits on one budget, not one per version.
  const fuzzyBudget = { left: PASTE_WORK_BUDGET }
  for (const v of loaded) {
    const m = findPassage(docOf(v.html), pasted, { fuzzyBudget })
    if (m) found.push({ version: v.version, status: m.status, places: m.at })
    // An exact or normalized match in a newer version is the one used: older versions needn't be searched.
    if (m && m.status !== 'fuzzy') break
  }
  const d = decidePaste(words, found)
  if (d.kind === 'none') return d
  const v = source.versions[d.version]
  const passage = passageFromOffsets(v.html!, d.place)?.matched
  const text = passage === undefined ? pasted.replace(/\s+/g, ' ').trim() : decodeEntities(passage)
  const quote: HtmlBillQuote = { docId: v.docId, start: d.place.start, end: d.place.end, bill: safeBillLabel(source.billNumber), version: safeVersionLabel(v.label), text }
  const older = d.version > 0
  return d.kind === 'convert' ? { kind: 'convert', quote, older } : { kind: 'offer', quote, older, places: d.places, close: d.close }
}

// ── PDF bills (#1348) ───────────────────────────────────────────────────────

/** Whether any of the bill's versions is a PDF, so judging a paste may need to read one. */
export function sourceHasPdf(source: BillQuoteSource | null | undefined): boolean {
  return !!source?.versions.some(v => v.pdf)
}

/**
 * A paste into a bill whose newest PDF with no text layer is `docId`, a scan,
 * which can't be searched. The member says what page the paste (`text`) is
 * from, of the PDF's `pageCount`.
 */
export type PageAsk = { kind: 'ask-page'; docId: string; bill: string; version: string; pageCount: number; older: boolean; text: string }

/**
 * The fewest words a paste into a bill with a scan needs before it asks for the
 * page: a paste shorter than a quotation is likelier the member's own words.
 */
const MIN_ASK_PAGE_WORDS = MIN_CONVERT_WORDS

/**
 * What a paste becomes on a bill with a PDF version: the same rules as
 * `judgePaste`, over each version newest first, HTML ones from the text the
 * panel loaded and PDF ones from `load` (pdf.js, read once per document). A
 * paste is searched in a newer version before an older one, and a PDF is not
 * read when a newer version already has the passage as an exact match. A
 * passage in a PDF is on a page (the first, when it runs on to the next). A
 * PDF that could not be read is skipped. When nothing matches and a PDF has no
 * text layer, a paste of 8 words or more asks for the page instead of being a
 * plain paste (`ask-page`).
 */
export async function judgePasteAsync(
  pasted: string,
  source: BillQuoteSource | null | undefined,
  load: (url: string) => Promise<PdfText | null> = loadPdfText,
): Promise<PasteVerdict | PageAsk> {
  const words = wordCount(pasted)
  if (!source || words < MIN_OFFER_WORDS) return { kind: 'none' }
  type Place = { start: number; end: number } | { page: number }
  const found: FoundIn<Place>[] = []
  const fuzzyBudget = { left: PASTE_WORK_BUDGET }
  let scan: { version: number; pageCount: number } | null = null
  for (const [version, v] of source.versions.entries()) {
    let m: { status: PassageMatch['status']; places: Place[] } | null = null
    if (v.pdf) {
      const pdf = await load(v.pdf.url)
      if (!pdf) continue
      if (!pdf.hasText) { scan ??= { version, pageCount: pdf.pageCount }; continue }
      const f = findInPdf(pdf, pasted, { fuzzyBudget })
      if (f) m = { status: f.status, places: f.pages.map(page => ({ page })) }
    } else if (typeof v.html === 'string') {
      const f = findPassage(docOf(v.html), pasted, { fuzzyBudget })
      if (f) m = { status: f.status, places: f.at }
    }
    if (m) found.push({ version, status: m.status, places: m.places })
    if (m && m.status !== 'fuzzy') break
  }
  const d = decidePaste(words, found)
  if (d.kind === 'none') {
    if (!scan || words < MIN_ASK_PAGE_WORDS) return { kind: 'none' }
    const v = source.versions[scan.version]
    return { kind: 'ask-page', docId: v.docId, bill: safeBillLabel(source.billNumber), version: safeVersionLabel(v.label), pageCount: scan.pageCount, older: scan.version > 0, text: pasted.replace(/\s+/g, ' ').trim() }
  }
  const v = source.versions[d.version]
  const older = d.version > 0
  const base = { docId: v.docId, bill: safeBillLabel(source.billNumber), version: safeVersionLabel(v.label) }
  const place = d.place
  let quote: BillQuote
  if ('page' in place) {
    quote = { ...base, page: place.page, text: pasted.replace(/\s+/g, ' ').trim() } satisfies PdfBillQuote
  } else {
    const passage = passageFromOffsets(v.html!, place)?.matched
    quote = { ...base, start: place.start, end: place.end, text: passage === undefined ? pasted.replace(/\s+/g, ' ').trim() : decodeEntities(passage) } satisfies HtmlBillQuote
  }
  return d.kind === 'convert' ? { kind: 'convert', quote, older } : { kind: 'offer', quote, older, places: d.places, close: d.close }
}

/**
 * Which PDF versions a paste may read (#1348): the one the bill text panel is
 * showing, and the newest version when that is a different PDF. Pasting a
 * member's own words on a bill with many PDF versions would otherwise download
 * and parse each of them. `docs` are the bill's versions, newest first.
 */
export function readablePdfDocIds(docs: readonly { docId: string; pdf: boolean }[], shownDocId: string | null): Set<string> {
  const ids = new Set<string>()
  if (docs[0]?.pdf) ids.add(docs[0].docId)
  const shown = docs.find(d => d.docId === shownDocId)
  if (shown?.pdf) ids.add(shown.docId)
  return ids
}
