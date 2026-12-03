/**
 * The marks central's GovInfo renderer (central/src/providers/govinfo/render.ts) adds to a bill's text: the printed
 * bill's quotation marks, the punctuation after a heading, and the label before a section's number. They are text the
 * printed bill has and the XML doesn't, in `<span class="fv-mark ...">` spans.
 *
 * THIS TABLE IS THE ONE PLACE A MARK IS DEFINED. Everything that has to agree about a mark reads it from here:
 *
 * - the renderer builds each mark with `renderMark`, and its text-preservation check strips them with `anyMarkPattern`;
 * - `billHtmlToText` (what the model reads) drops the dropped kinds with `droppedMarkPattern`;
 * - the web's citation highlighting skips the dropped kinds' characters with `isDroppedMark`.
 *
 * To add a mark, add a row; nothing else spells a mark's class or text. A mark the renderer emits that is not in the
 * table fails central's exhaustiveness test (central/test/providers/govinfo/renderMarks.test.ts), and the contract test
 * (shared/renderMarks.test.ts) keeps the three consumers agreeing on every row.
 *
 * `dropped` says whether the text the model reads leaves the mark out. The heading punctuation and the section label
 * are the printed page's and not the bill's words, so a quote made before the renderer added them still matches
 * (they are replaced by a space, so the words around them stay apart). The quotation marks are kept: the model reads
 * them, and an amendment reads striking "A" and inserting "B".
 */

export interface MarkKind {
  /** The element's whole class attribute. */
  readonly cls: string
  /** The texts the mark may hold. */
  readonly texts: readonly string[]
  /** Whether `billHtmlToText` and citation highlighting leave the mark out of the text. */
  readonly dropped: boolean
}

export const MARKS = {
  /** An inline quote's or term's quotation marks. */
  quote: { cls: 'fv-mark', texts: ['“', '”', '‘', '’'], dropped: false },
  /** The opening mark of a quoted block that has no numbered part to open it. */
  open: { cls: 'fv-mark fv-mark-open', texts: ['“', '‘'], dropped: false },
  /** The closing mark of a quoted block that no after-quoted-block closes. */
  close: { cls: 'fv-mark fv-mark-close', texts: ['”', '’'], dropped: false },
  /** The period and em dash the printed bill puts after a heading. */
  sep: { cls: 'fv-mark fv-mark-sep', texts: ['.', '—', '.—'], dropped: true },
  /** The label before a numbered section's number: capitals when the section has a heading. */
  section: { cls: 'fv-mark fv-mark-sec', texts: ['SECTION', 'SEC.'], dropped: true },
  /** The section sign a section quoted into the U.S. Code opens with, where print has no "SEC.". */
  usc: { cls: 'fv-mark fv-mark-usc', texts: ['\u00a7'], dropped: true },
  /** The same for a section with no heading, in the mixed case the printed bill sets in small capitals. */
  sectionRun: { cls: 'fv-mark fv-mark-sec-run', texts: ['Section', 'Sec.'], dropped: true },
} as const satisfies Record<string, MarkKind>

export type MarkName = keyof typeof MARKS

/** The mark's span. Throws for a text the mark may not hold, so a renderer bug can't make one the consumers don't know. */
export function renderMark(kind: MarkName, text: string): string {
  const mark: MarkKind = MARKS[kind]
  if (!mark.texts.includes(text)) throw new Error(`the "${kind}" mark may not hold ${JSON.stringify(text)}`)
  return `<span class="${mark.cls}">${text}</span>`
}

/** A CSS selector for the mark's own class (the last of its classes), so the renderer's stylesheet doesn't spell it either. */
export function markSelector(kind: MarkName): string {
  const classes = MARKS[kind].cls.split(' ')
  return `.${classes[classes.length - 1]}`
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function patternOf(kinds: readonly MarkKind[]): RegExp {
  const parts = kinds.map((k) => `<span class="${escapeRegExp(k.cls)}">(?:${k.texts.map(escapeRegExp).join('|')})</span>`)
  return new RegExp(parts.join('|'), 'g')
}

const ALL: readonly MarkKind[] = Object.values(MARKS)

/** Every mark's span in HTML, for a global replace. */
export const anyMarkPattern: RegExp = patternOf(ALL)

/** The spans of the marks the model's text leaves out, for a global replace. */
export const droppedMarkPattern: RegExp = patternOf(ALL.filter((k) => k.dropped))

/** Whether an element with this class attribute and text is a mark the model's text leaves out. */
export function isDroppedMark(className: string | null, text: string): boolean {
  return ALL.some((k) => k.dropped && k.cls === className && k.texts.includes(text))
}

/** Whether an element with this class attribute and text is any registered mark. */
export function isRegisteredMark(className: string | null, text: string): boolean {
  return ALL.some((k) => k.cls === className && k.texts.includes(text))
}

/**
 * The marks in rendered HTML that aren't in the table, each as its span, once. Central's exhaustiveness test and the
 * corpus script use it, so a mark added to the renderer without a row here fails there. A span's text is up to the next
 * `<`, since the renderer escapes the XML's own text and a mark holds none of it.
 */
export function unregisteredMarks(html: string): string[] {
  const found = new Set<string>()
  for (const m of html.matchAll(/<span class="(fv-mark[^"]*)">([^<]*)<\/span>/g)) {
    if (!isRegisteredMark(m[1], m[2])) found.add(m[0])
  }
  return [...found]
}
