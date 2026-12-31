// The shapes of claim sources (#568, design in #560), shared so the matcher in
// shared/claimResolution.ts can run in the browser too (#1347). The instance's
// reading and writing of them stays in api/src/lib/claimSources.ts.

/**
 * One claim and its quote, verbatim as the model returned them. `page` is set
 * only for a PDF: the page of the file the quote is on, counting from 1, or
 * null when the model gave no usable page.
 */
export type ClaimSource = { claim: string; quote: string; page?: number | null }

/**
 * How a claim source's quote resolved against the document it was pinned to
 * (shared/claimResolution.ts):
 *
 * - `exact`: found character for character.
 * - `normalized`: found after folding whitespace, curly quotes and dashes, and
 *   ignoring the retained redline markup. A whitespace-only difference is this
 *   too: the instance can't tell the two apart in a way a reader would care about.
 * - `fuzzy`: found by `@sanity/diff-match-patch` at similarity 0.8 or more,
 *   which is how a faithful copy broken by line numbers or a running header
 *   inside the span resolves.
 * - `anchored`: only the first or last 32 characters of a long quote matched.
 *   The location is that anchor, which is near the passage but isn't all of it.
 * - `ungrounded`: not found, or the quote was empty.
 * - `unverified`: a PDF's quote. The instance extracts no PDF text, so the quote
 *   was never matched, and the link goes by the cited page instead (#572).
 */
export type ClaimSourceStatus = 'exact' | 'normalized' | 'fuzzy' | 'anchored' | 'ungrounded' | 'unverified'

/** A half-open character range `[start, end)`. */
export type Span = { start: number; end: number }

/**
 * A claim source after resolution, as stored in `bills.claim_sources`.
 *
 * - `claimAt`: where the claim is in the summary the bill stores.
 * - `quoteAt`: where the quote is in the pinned document, for an `exact`,
 *   `normalized`, `fuzzy`, or `anchored` item, and absent otherwise. Offsets are
 *   into `billHtmlToText(document)`, the text the model read, which is a
 *   function of the pinned document alone.
 * - `matched`: the passage at `quoteAt`, markup removed and whitespace
 *   collapsed, so a reader of the rendered page can look for it without
 *   reproducing `billHtmlToText`.
 */
export type ResolvedClaimSource = ClaimSource & {
  status: ClaimSourceStatus
  claimAt: Span
  quoteAt?: Span
  matched?: string
}

