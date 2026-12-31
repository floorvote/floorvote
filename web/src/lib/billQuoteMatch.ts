import { billHtmlToText } from '../../../shared/billHtmlToText'
import { findPassage, type PassageMatch } from '../../../shared/claimResolution'
import { passageFromOffsets } from './claimLinks'
import { safeBillLabel, safeVersionLabel, type BillQuote } from './billQuote'

// What a paste into a comment becomes (#1347). The composer lets the paste land
// as text, then asks this whether it is a passage of the open bill: matched with
// the matcher summary citations use (shared/claimResolution.ts) against the
// bill text the panel has already loaded, so nothing is sent anywhere.
//
// The rules (the spec's table) are in `decidePaste`, apart from how a document
// is searched, so a PDF's pages (#1348) can be judged by the same rules.

/** A version of the bill: its document, the label the panel shows for it, and its HTML once the panel has loaded it. */
export type BillQuoteVersion = { docId: string; label: string; html: string | null }

/** The open bill's versions, newest (the current one) first. */
export type BillQuoteSource = { billNumber: string; versions: BillQuoteVersion[] }

export type PasteVerdict =
  | { kind: 'none' }
  /** Convert by itself. `older`: the passage is only in an older version, which its label names. */
  | { kind: 'convert'; quote: BillQuote; older: boolean }
  /** Offer to convert. `places`: how many places in the version it is; `close`: only a close match. */
  | { kind: 'offer'; quote: BillQuote; older: boolean; places: number; close: boolean }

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

/** The last few documents' text, so pasting again into the same bill doesn't convert its HTML again. */
const TEXT_CACHE = new Map<string, string>()
function textOf(html: string): string {
  let text = TEXT_CACHE.get(html)
  if (text === undefined) {
    text = billHtmlToText(html)
    if (TEXT_CACHE.size >= 4) TEXT_CACHE.delete(TEXT_CACHE.keys().next().value!)
    TEXT_CACHE.set(html, text)
  }
  return text
}

/** What a paste becomes, against the versions of the bill the panel has loaded. */
export function judgePaste(pasted: string, source: BillQuoteSource | null | undefined): PasteVerdict {
  const words = wordCount(pasted)
  if (!source || words < MIN_OFFER_WORDS) return { kind: 'none' }
  const loaded = source.versions.map((v, version) => ({ ...v, version })).filter((v): v is BillQuoteVersion & { html: string; version: number } => typeof v.html === 'string')
  const found: FoundIn<{ start: number; end: number }>[] = []
  for (const v of loaded) {
    const m = findPassage(textOf(v.html), pasted, { decodeEntity })
    if (m) found.push({ version: v.version, status: m.status, places: m.at })
    // An exact or normalized match in a newer version is the one used: older versions needn't be searched.
    if (m && m.status !== 'fuzzy') break
  }
  const d = decidePaste(words, found)
  if (d.kind === 'none') return d
  const v = source.versions[d.version]
  const text = passageFromOffsets(v.html!, d.place)?.matched ?? pasted.replace(/\s+/g, ' ').trim()
  const quote: BillQuote = { docId: v.docId, start: d.place.start, end: d.place.end, bill: safeBillLabel(source.billNumber), version: safeVersionLabel(v.label), text }
  const older = d.version > 0
  return d.kind === 'convert' ? { kind: 'convert', quote, older } : { kind: 'offer', quote, older, places: d.places, close: d.close }
}
