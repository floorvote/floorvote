import { findPassage, preparePassageDoc, PASTE_WORK_BUDGET, type PassageDoc, type PassageMatch } from '../../../shared/claimResolution'
import { looksLikePdf } from './pdfPages'

// Reading a PDF's text, to match a pasted passage against it (#1348). The bill
// text panel shows a PDF in the browser's own viewer, so the page never has its
// text; pdf.js reads it here, only to read, never to display. It is loaded by a
// dynamic import() the first time a paste needs it, so it is no part of the
// main bundle, and its worker is a file of its own.
//
// A PDF's text is read once per document and kept: pasting twice into the same
// bill fetches and reads it once. A document that failed (it didn't load, isn't
// a PDF, or pdf.js couldn't read it) is not asked again for a while, so a paste
// never loops on a bad file, and the paste is then a plain paste.

/** How long a document that failed is left alone before a paste asks again. */
export const PDF_RETRY_AFTER_MS = 30_000
/** The longest a fetch and read may take before it counts as failed. */
const LOAD_TIMEOUT_MS = 30_000
/** Fewer non-space characters than this in a whole PDF means no text layer (a scan, or a page number stamped on one). */
const NO_TEXT_LAYER_CHARS = 10
/** The most pages read. A longer file's later pages are left unread. */
const MAX_PAGES = 1500

/** A PDF's text: every page's text in one document for searching, and where each page starts in it. */
export type PdfText = {
  pageCount: number
  /** False for a file with no text layer, such as a scan. */
  hasText: boolean
  readonly doc: PassageDoc
  /** Where each page's text starts in `doc.text`, in page order. */
  readonly pageStarts: readonly number[]
}

/**
 * Text as a PDF and a copy of it can meet: compatibility characters folded
 * (ligatures such as "ﬃ"), soft hyphens dropped, and a word a line end broke
 * with a hyphen joined ("mater-\nial" and "mater- ial" become "material").
 * Copied text gets the same treatment, so a copy that kept the break and one
 * that didn't both find the page. A hyphen between a letter and a letter is the
 * only kind joined; "4-\n7" and "a - b" are left alone. A real hyphenated
 * compound that broke at its hyphen ("well-\nknown") is joined as well, and
 * matches a copy that has the break but not one that keeps the hyphen.
 */
export function normalizePdfText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\u00AD/g, '')
    .replace(/(\p{L})[-\u2010\u2011]\s+(?=\p{Ll})/gu, '$1')
}

/** Pages' text as one searchable document. */
export function buildPdfText(pages: readonly string[]): PdfText {
  const normalized = pages.map(normalizePdfText)
  const pageStarts: number[] = []
  let text = ''
  for (const page of normalized) {
    pageStarts.push(text.length)
    text += `${page}\n`
  }
  const characters = normalized.reduce((n, page) => n + page.replace(/\s/g, '').length, 0)
  return { pageCount: pages.length, hasText: characters >= NO_TEXT_LAYER_CHARS, doc: preparePassageDoc(text), pageStarts }
}

/** The page (counting from 1) the character at `offset` of a PDF's text is on. */
function pageAt(pdf: PdfText, offset: number): number {
  let lo = 0
  let hi = pdf.pageStarts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (pdf.pageStarts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

/** A pasted passage's place in a PDF: how it matched, and the page of each place it is (in page order). */
export type PdfMatch = { status: PassageMatch['status']; pages: number[] }

/**
 * Where a pasted passage is in a PDF, by the rules a bill's HTML is searched
 * by (`findPassage`): exact, whitespace-normalized, then close. Each place is
 * one page, the one it starts on, so a passage that runs onto the next page is
 * one place, on its first page. Null when it isn't there.
 */
export function findInPdf(pdf: PdfText, pasted: string, opts: { fuzzyBudget?: { left: number } } = {}): PdfMatch | null {
  const m = findPassage(pdf.doc, normalizePdfText(pasted), { fuzzyBudget: opts.fuzzyBudget ?? { left: PASTE_WORK_BUDGET } })
  if (!m) return null
  return { status: m.status, pages: m.at.map(span => pageAt(pdf, span.start)) }
}

// ── Loading ─────────────────────────────────────────────────────────────────

type Entry = { at: number; result: Promise<PdfText | null>; failed: boolean }
const CACHE = new Map<string, Entry>()

/** Forget every document read (tests). */
export function resetPdfTextCache(): void {
  CACHE.clear()
}

/** pdf.js, loaded on first use, with its worker set up for Vite: a file of its own, served by the app. */
async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist')
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  }
  return pdfjs
}

async function readPdf(url: string): Promise<PdfText | null> {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) return null
  const bytes = await res.arrayBuffer()
  // A legislature's HTML error page under a PDF's key is no PDF, as the panel decides too.
  if (!looksLikePdf(bytes)) return null
  const pdfjs = await loadPdfjs()
  // Never `eval` (the page's CSP has none), and quiet: a warning about a font it doesn't need is noise.
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0 })
  try {
    const doc = await task.promise
    const pages: string[] = []
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      const page = await doc.getPage(n)
      const content = await page.getTextContent()
      pages.push(content.items.map(item => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join(''))
    }
    return buildPdfText(pages)
  } finally {
    void task.destroy()
  }
}

/**
 * A PDF's text, fetched from `url` (the one the viewer uses) and read with
 * pdf.js, once per document. Null when it couldn't be: the answer is kept for
 * `PDF_RETRY_AFTER_MS`, so a paste while it fails doesn't fetch again.
 */
export function loadPdfText(url: string): Promise<PdfText | null> {
  const kept = CACHE.get(url)
  if (kept && !(kept.failed && Date.now() - kept.at > PDF_RETRY_AFTER_MS)) return kept.result
  const entry: Entry = { at: Date.now(), failed: false, result: Promise.resolve(null) }
  entry.result = Promise.race([
    readPdf(url),
    new Promise<null>(resolve => setTimeout(resolve, LOAD_TIMEOUT_MS, null)),
  ]).catch(() => null).then(pdf => {
    if (pdf === null) { entry.failed = true; entry.at = Date.now() }
    return pdf
  })
  CACHE.set(url, entry)
  return entry.result
}
