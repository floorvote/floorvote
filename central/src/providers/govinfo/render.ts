import { parseXml, XmlError, type XmlNode } from './xml'
import { anyMarkPattern, markSelector, renderMark, type MarkName } from '../sdk'

/**
 * Renders a GovInfo text version, which GovInfo publishes as XML in Congress's
 * bill schema (bill.dtd, res.dtd, amend.dtd), into a self-contained HTML page a
 * member can read: sections and their numbers, headings, quoted blocks for the
 * law a bill amends, tables, and tables of contents (#1101). GPO's `billres.xsl`
 * is the official rendering, and the reference for how a bill is laid out.
 *
 * The rules this holds to:
 *
 * - An element it knows gets structure. Any other element is rendered as
 *   plain text in place, and the elements inside it as they would be anywhere,
 *   so no word is ever dropped. `report.unknown` names each one.
 * - Everything is escaped. Element names and attributes never reach the markup:
 *   a class comes from this file's own tables, and the only attribute values
 *   taken from the file are checked against a short list (a table's alignment)
 *   or are numbers (a cell's span). There is no script, link, image, or
 *   external reference, and the one `<style>` is this file's own.
 * - The renderer adds no text of its own. A separator, a quotation mark, or a
 *   label is CSS (`::before`), which is no text node, so the page's text is
 *   exactly the XML's, and `checkTextPreserved` can require that.
 *
 * `checkTextPreserved` is the check a rendered version must pass to be stored:
 * the rendered text equals the XML's text, whitespace aside, character for
 * character and in order. The caller runs it on every version, since a
 * renderer bug that dropped a clause would otherwise reach a member's summary
 * and read as the bill.
 */

/**
 * A larger file isn't rendered, and the PDF stays. Parsing builds the whole tree, which is several times the file's size,
 * and a Worker has 128 MB. Set from the 119th Congress's 23,759 text versions with XML (scripts/govinfo-text-corpus.ts):
 * the median is 8 KB, the 99th percentile 217 KB, and the largest are 9.35, 8.95, 8.15, and 6.70 MB (omnibus and
 * appropriations bills). Those four peak at 90 to 130 MB of Node heap when rendered, too near a Worker's limit, so they
 * stay PDFs; the next largest, at 5.04 MB, peaks near 65 MB, and the other 23,754 versions (99.98%) render.
 */
export const MAX_XML_BYTES = 6 * 1024 * 1024

/** Why a text version can't be rendered. Its message says what is wrong with the file, for the log. */
export class BillXmlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BillXmlError'
  }
}

/** What a render saw: how many of each element, and the names of those it doesn't know. */
export interface RenderReport {
  elements: Record<string, number>
  unknown: string[]
}

type Content = (string | XmlNode)[]

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, c => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'))
const BLANK = /^[ \t\r\n]*$/
/** A class suffix made from an element name, which the parser already limits to letters, digits, and `_.:-`. */
const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9-]+/g, '-')

// ---- What each element is

/** A numbered part of a bill: its number, heading, and text are one line, and the parts under it follow. */
const LEVELS = new Set([
  'section', 'subsection', 'paragraph', 'subparagraph', 'clause', 'subclause', 'item', 'subitem', 'subsubitem',
  'constitution-article', 'quoted-block-level', 'committee-appointment-paragraph', 'rules-clause',
  'rules-paragraph', 'rules-subparagraph', 'rules-subdivision', 'rules-item',
])
/** A division of a bill, which a heading opens: the heading level it takes. */
const HEADED = new Map<string, number>([
  ['division', 2], ['title', 2], ['subtitle', 3], ['part', 3], ['subpart', 4], ['chapter', 3], ['subchapter', 4],
  ['appropriations-major', 2], ['appropriations-intermediate', 3], ['appropriations-small', 4], ['appropriations-large', 4],
])
/** Holds blocks, and any bare text between them becomes a paragraph. */
const CONTAINERS = new Set([
  'bill', 'resolution', 'amendment-doc', 'engrossed-amendment', 'legis-body', 'resolution-body', 'engrossed-amendment-body',
  'amendment-body', 'amendment', 'amendment-block', 'preamble', 'attestation', 'attestation-group', 'action', 'endorsement',
  'amendment-form', 'amendment-doc-form', 'dublinCore', 'toc-group', 'committee-report-body', 'subsection-group',
  'title-amends', 'toc-quoted-entry',
])
/** One line or paragraph of running text. */
const LINES = new Set([
  'official-title', 'whereas', 'action-desc', 'continuation-text', 'quoted-block-continuation-text', 'amendment-instruction',
  'legis-type', 'congress', 'session', 'current-chamber', 'distribution-code', 'action-date',
  'attestation-date', 'attestor', 'role', 'enrolled-dateline', 'legis-day', 'resolving-clause', 'preamble-text',
  'amendment-text', 'amendment-doc-title', 'committee-name-line', 'calendar', 'associated-doc', 'action-instruction',
  'official-title-amendment', 'ttitle',
])
/** The title block at the top of a document. */
const HEADERS = new Set(['form', 'engrossed-amendment-form'])
/** A part of the text with no wrapper of its own: it reads as the words it holds. */
const TRANSPARENT = new Set([
  'external-xref', 'internal-xref', 'act-name', 'short-title', 'committee-name', 'sponsor', 'cosponsor', 'role-in-text',
  'enum-in-text', 'inline-comment', 'target', 'editorial', 'quote-block-name', 'toc-enum', 'level-header', 'legis-num-in-text', 'paragraph-text',
])
/** Inline elements that are marked up: element name to HTML tag and class. */
const INLINE = new Map<string, [string, string | null]>([
  ['italic', ['i', null]], ['bold', ['b', null]], ['superscript', ['sup', null]],
  ['subscript', ['sub', null]], ['header-in-text', ['span', 'fv-header-in-text']],
  ['enum-in-header', ['span', 'fv-enum-in-header']], ['fraction', ['span', 'fv-fraction']], ['proviso', ['span', 'fv-proviso']],
  ['small-caps', ['span', 'fv-small-caps']], ['underline', ['u', null]],
  ['added-phrase', ['ins', 'fv-added-phrase']], ['deleted-phrase', ['del', 'fv-deleted-phrase']],
  ['list-item', ['li', 'fv-list-item']], ['rules-clause-header', ['span', 'fv-header']],
  ['legis-comment', ['span', 'fv-legis-comment']],
])
/** Elements with no text of their own: known, and rendered as nothing. */
/** Inline elements whose quotation marks the print has and the XML doesn't (see `Renderer.quoteMarks`). */
const QUOTING = new Set(['quote', 'term'])
const SILENT = new Set(['colspec', 'pagebreak', 'spanspec'])
const TABLE_PARTS = new Set(['table', 'tgroup', 'thead', 'tbody', 'tfoot', 'row', 'entry', 'colspec', 'spanspec'])
const SPECIAL_BLOCKS = new Set(['list', 'quoted-block', 'toc', 'toc-entry', 'multi-column-toc-entry', 'table', 'metadata', 'legis-num', 'text', 'enum', 'header', 'linebreak', 'br'])

const isBlock = (n: XmlNode): boolean =>
  LEVELS.has(n.name) || HEADED.has(n.name) || CONTAINERS.has(n.name) || LINES.has(n.name) || HEADERS.has(n.name)
  || n.name === 'quoted-block' || n.name === 'after-quoted-block' || n.name === 'list' || n.name === 'toc' || n.name === 'toc-entry' || n.name === 'multi-column-toc-entry'
  || n.name === 'table' || n.name === 'metadata' || n.name === 'legis-num' || n.name === 'text' || n.name.startsWith('dc:')

const KNOWN = new Set([
  ...LEVELS, ...HEADED.keys(), ...CONTAINERS, ...LINES, ...HEADERS, ...TRANSPARENT, ...INLINE.keys(), ...SILENT,
  ...TABLE_PARTS, ...SPECIAL_BLOCKS, ...QUOTING, 'after-quoted-block',
])
const isKnown = (name: string): boolean => KNOWN.has(name) || name.startsWith('dc:')

// ---- The renderer

class Renderer {
  constructor(private readonly report: RenderReport | undefined) {}

  // ---- Quotation marks. The XML leaves them to the stylesheet; GPO's billres.xsl prints them, and so does this. They are
  // text in marks (shared/renderMarks.ts is the one place a mark is defined, and the one to add one), which the text-preservation check ignores, so it still sees every word of the XML and nothing else.

  /** How many quoted blocks, inline quotes, and continuation texts enclose the element being rendered. */
  private blocks = 0
  private quotes = 0
  private continuations = 0
  /** Each open quoted block's closing mark, spent by its first after-quoted-block, else after its last part. */
  private closers: { mark: string; used: boolean }[] = []
  /** Whether each open quoted block's text is quoted into the U.S. Code, whose sections the printed bill opens with a section sign. */
  private codes: boolean[] = []

  /** A mark's span. The marks are defined in shared/renderMarks.ts, the one place to add one. */
  private mark(c: string, kind: MarkName = 'quote'): string {
    return renderMark(kind, c)
  }

  /** The opening and closing marks of an inline quote or term: single inside a quoted block or another quote, else double. */
  private quoteMarks(node: XmlNode): [string, string] {
    const single = this.blocks > 0 || this.quotes > 0 || this.continuations > 0
    return single ? ['\u2018', '\u2019'] : ['\u201c', '\u201d']
  }

  see(name: string): void {
    this.seen(name)
  }

  private seen(name: string): void {
    const r = this.report
    if (!r) return
    r.elements[name] = (r.elements[name] ?? 0) + 1
    if (!isKnown(name) && !r.unknown.includes(name)) r.unknown.push(name)
  }

  /** A child's text spaced out when it is only whitespace, as one space. */
  private blank(s: string): string {
    return s.includes('\n') || s.length > 1 ? ' ' : s
  }

  /**
   * Content that may hold blocks and runs of text: each run of inline content is wrapped (`wrap`) or left as it is
   * (null), and each block is rendered as itself between them. A run of only whitespace is kept as a space inside a
   * wrapper's run and dropped between blocks. A `prefix` opens the first run, which it makes even when there are no words.
   */
  flow(content: Content, wrap: [string, string] | null, textInline = false, prefix = ''): string {
    const out: string[] = []
    let run: string[] = prefix ? [prefix] : []
    let hasWords = prefix !== ''
    const flush = () => {
      if (run.length > 0 && (hasWords || wrap === null)) out.push(wrap ? wrap[0] + run.join('').trim() + wrap[1] : run.join(''))
      run = []
      hasWords = false
    }
    for (const c of content) {
      if (typeof c === 'string') {
        if (BLANK.test(c)) { if (run.length > 0) run.push(this.blank(c)) } else { run.push(escapeHtml(c)); hasWords = true }
        continue
      }
      if (isBlock(c) && !(textInline && c.name === 'text')) {
        flush()
        out.push(this.block(c))
      } else {
        const html = this.inline(c)
        if (html !== '') {
          run.push(html)
          if (/[^\s]/.test(html.replace(/<[^>]*>/g, ''))) hasWords = true
        } else {
          this.seen(c.name)
        }
      }
    }
    flush()
    return out.join('')
  }

  /** The words of an inline element, marked up when the element is known to be worth it. */
  inline(node: XmlNode): string {
    this.seen(node.name)
    const mark = INLINE.get(node.name)
    const content = node.content ?? []
    if (node.name === 'linebreak' || node.name === 'br') return '<br>'
    if (SILENT.has(node.name)) return ''
    if (node.name === 'enum' || node.name === 'header') {
      return `<span class="fv-${node.name}">${this.flow(content, null)}</span>`
    }
    if (node.name === 'text') return this.flow(content, null)
    if (QUOTING.has(node.name)) {
      const [open, close] = this.quoteMarks(node)
      this.quotes++
      const words = this.flow(content, null, true)
      this.quotes--
      const cls = node.name === 'quote' ? 'fv-quote' : 'fv-term'
      return `<span class="${cls}">${this.mark(open)}${words}${this.mark(close)}</span>`
    }
    const inner = this.flow(content, null, true)
    if (mark) return `<${mark[0]}${mark[1] ? ` class="${mark[1]}"` : ''}>${inner}</${mark[0]}>`
    // A transparent or unknown element: its words in place.
    return inner
  }

  block(node: XmlNode): string {
    const name = node.name
    const content = node.content ?? []
    this.seen(name)
    if (name === 'metadata') {
      return `<details class="fv-metadata"><summary></summary>${this.flow(content, ['<p class="fv-p">', '</p>'])}</details>`
    }
    if (name.startsWith('dc:')) return `<p class="fv-dc fv-${slug(name.slice(3))}">${this.flow(content, null)}</p>`
    if (name === 'legis-num') return `<h1 class="fv-legis-num">${this.flow(content, null)}</h1>`
    if (name === 'quoted-block') return this.quotedBlock(node)
    if (name === 'after-quoted-block') {
      const frame = this.closers.at(-1)
      const close = frame && !frame.used ? this.mark(frame.mark) : ''
      if (frame && close) frame.used = true
      return `<p class="fv-after-quoted-block">${close}${this.flow(content, null, true)}</p>`
    }
    if (name === 'list') return `<ul class="fv-list">${this.flow(content, null)}</ul>`
    if (name === 'toc') return `<div class="fv-toc">${this.flow(content, P)}</div>`
    if (name === 'toc-entry' || name === 'multi-column-toc-entry') {
      const level = node.attrs.level ? ` fv-toc-level-${slug(node.attrs.level)}` : ''
      return `<div class="fv-${name}${level}">${this.flow(content, null, true)}</div>`
    }
    if (name === 'table') return this.table(node)
    if (name === 'text') return this.flow(content, ['<p class="fv-text">', '</p>'], true)
    if (name === 'enum' || name === 'header') return this.inline(node)
    if (HEADERS.has(name)) return `<header class="fv-form">${this.flow(content, P)}</header>`
    if (HEADED.has(name)) return this.headed(node, HEADED.get(name)!)
    if (LEVELS.has(name)) return this.level(node)
    if (LINES.has(name)) {
      if (name !== 'continuation-text') return this.flow(content, [`<p class="fv-${slug(name)}">`, '</p>'], true)
      this.continuations++
      const html = this.flow(content, [`<p class="fv-${slug(name)}">`, '</p>'], true)
      this.continuations--
      return html
    }
    if (CONTAINERS.has(name)) return `<div class="fv-${slug(name)}">${this.flow(content, P)}</div>`
    // Not reached for an unknown element, which is never a block.
    return this.flow(content, null, true)
  }

  /**
   * A block of text a bill inserts into existing law. Printed, each of its numbered parts opens a quotation mark (a block
   * whose first part runs into the text before it, or that has none, opens one itself), and one mark closes it, before
   * the punctuation that follows it. Marks are double, and single in a block inside a block.
   */
  private quotedBlock(node: XmlNode): string {
    const content = node.content ?? []
    const depth = ++this.blocks
    const frame = { mark: depth === 1 ? '\u201d' : '\u2019', used: false }
    this.closers.push(frame)
    this.codes.push(node.attrs.style === 'USC' || (node.attrs.style === 'other' && node.attrs['other-style'] === 'codification-quoted'))
    const first = content.find((c): c is XmlNode => typeof c !== 'string')
    const opensItself = !(first && LEVELS.has(first.name) && first.attrs['display-inline'] !== 'yes-display-inline')
    const open = opensItself ? this.mark(depth === 1 ? '\u201c' : '\u2018', 'open') : ''
    const inner = this.flow(content, P)
    this.closers.pop()
    this.codes.pop()
    this.blocks--
    const close = frame.used ? '' : this.mark(frame.mark, 'close')
    return `<blockquote class="fv-quoted-block">${open}${inner}${close}</blockquote>`
  }

  /**
   * A numbered part: its number, heading, and text are one line, and everything after is the parts under it. The heading
   * ends in the punctuation the printed bill has, as text in a mark span: a period and an em dash with the text running on
   * below a section, and a period with the text on a line of its own after a section's.
   */
  private level(node: XmlNode): string {
    const { label, text, rest } = this.lead(node.content ?? [], true)
    const open = this.blocks > 0 && node.attrs['display-inline'] !== 'yes-display-inline' ? this.mark(this.blocks === 1 ? '\u201c' : '\u2018') : ''
    const section = node.name === 'section'
    // A section with a number: one the XML leaves empty (a resolution's operative section) has no label in print.
    const enumNode = section ? label.find((c) => c.name === 'enum') : undefined
    const numbered = enumNode !== undefined && textOf(enumNode).trim() !== '' && node.attrs['section-type'] !== 'undesignated-section'
    const code = numbered && this.codes[this.codes.length - 1] === true
    const parts = `<div class="fv-level fv-${slug(node.name)}${code ? ' fv-section-usc' : ''}">`
    if (label.length === 0) {
      const line = text.length > 0 ? this.flow(text, [`<p class="fv-line">${open}`, '</p>'], true) : ''
      return `${parts}${line}${this.flow(rest, P)}</div>`
    }
    const header = [...label].reverse().find((c) => c.name === 'header')
    const heading = header ? textOf(header).trim() : ''
    // A section quoted into the U.S. Code has no period after its heading.
    const sep = header && !code ? separator(heading, section) : ''
    const labelHtml = label.map((c) => (numbered && c === enumNode ? sectionLabel(node, header !== undefined, code) + ' ' : '') + this.inline(c) + (c === header && sep ? this.mark(sep, 'sep') : '')).join(' ')
    if (section) {
      const line = `<p class="fv-line">${open}${labelHtml}</p>`
      return `${parts}${line}${this.flow(text, ['<p class="fv-text">', '</p>'], true)}${this.flow(rest, P)}</div>`
    }
    const joiner = (sep || heading).endsWith('\u2014') ? '' : ' '
    const line = this.flow(text, ['<p class="fv-line">', '</p>'], true, `${open}${labelHtml}${joiner}`)
    return `${parts}${line}${this.flow(rest, P)}</div>`
  }

  private headed(node: XmlNode, level: number): string {
    const { label, rest } = this.lead(node.content ?? [], false)
    const heading = label.length > 0 ? `<h${level} class="fv-heading">${label.map((c) => this.inline(c)).join(' ')}</h${level}>` : ''
    return `<div class="fv-level fv-${slug(node.name)}">${heading}${this.flow(rest, P)}</div>`
  }

  /**
   * The number and heading an element opens with (`label`, without the whitespace between them), with `withText` the
   * content of the first text after them, if it comes next, and what follows. A division's heading takes no text: its
   * text is a paragraph of its own.
   */
  private lead(content: Content, withText: boolean): { label: XmlNode[]; text: Content; rest: Content } {
    const label: XmlNode[] = []
    let text: Content = []
    let i = 0
    for (; i < content.length; i++) {
      const c = content[i]
      if (typeof c === 'string') {
        if (BLANK.test(c)) continue
        break
      }
      if (c.name === 'enum' || c.name === 'header' || c.name === 'rules-clause-header') { label.push(c); continue }
      if (withText && c.name === 'text') {
        text = c.content ?? []
        this.seen('text')
        i++
      }
      break
    }
    return { label, text, rest: content.slice(i) }
  }

  // ---- Tables

  private table(node: XmlNode): string {
    return `<table class="fv-table">${this.tableParts(node, null, new Map())}</table>`
  }

  private tableParts(node: XmlNode, section: string | null, cols: Map<string, number>): string {
    const out: string[] = []
    for (const c of node.content ?? []) {
      if (typeof c === 'string') {
        // Whitespace between a table's parts means nothing. Any words there are kept, in place.
        if (!BLANK.test(c)) out.push(escapeHtml(c))
        continue
      }
      this.seen(c.name)
      switch (c.name) {
        case 'tgroup': {
          const names = new Map<string, number>()
          let n = 0
          for (const k of c.children) if (k.name === 'colspec') { n++; names.set(k.attrs.colname ?? `\u0000${n}`, n) }
          out.push(this.tableParts(c, section, names))
          break
        }
        case 'thead': case 'tbody': case 'tfoot':
          out.push(`<${c.name}>${this.tableParts(c, c.name, cols)}</${c.name}>`)
          break
        case 'row':
          out.push(`<tr>${this.tableParts(c, section, cols)}</tr>`)
          break
        case 'colspec': case 'spanspec':
          break
        case 'entry': {
          const tag = section === 'thead' ? 'th' : 'td'
          out.push(`<${tag}${this.cellAttrs(c, cols)}>${this.flow(c.content ?? [], null)}</${tag}>`)
          break
        }
        default:
          out.push(isBlock(c) ? this.block(c) : this.inline(c))
      }
    }
    return out.join('')
  }

  /** A cell's spans, from the columns it names and the rows it says it covers, and its alignment: a class from a short list. */
  private cellAttrs(entry: XmlNode, cols: Map<string, number>): string {
    const a = entry.attrs
    const attrs: string[] = []
    const from = a.namest ? cols.get(a.namest) : undefined
    const to = a.nameend ? cols.get(a.nameend) : undefined
    if (from !== undefined && to !== undefined && to > from) attrs.push(`colspan="${to - from + 1}"`)
    const more = /^[0-9]{1,3}$/.test(a.morerows ?? '') ? Number(a.morerows) : 0
    if (more > 0) attrs.push(`rowspan="${more + 1}"`)
    if (a.align === 'left' || a.align === 'right' || a.align === 'center' || a.align === 'justify') attrs.push(`class="fv-align-${a.align}"`)
    return attrs.length > 0 ? ` ${attrs.join(' ')}` : ''
  }
}

const P: [string, string] = ['<p class="fv-p">', '</p>']

/**
 * What the printed bill puts before a numbered section's number, as a mark, with the space after it a real one. The
 * bill's first section, which the XML marks, is "SECTION"; the others are "SEC."; both are capitals when the section has a
 * heading, and "Section" and "Sec." (set in small capitals) when it has none.
 */
function sectionLabel(node: XmlNode, headed: boolean, code: boolean): string {
  if (code) return renderMark('usc', '\u00a7')
  const first = node.attrs['section-type'] === 'section-one'
  return headed ? renderMark('section', first ? 'SECTION' : 'SEC.') : renderMark('sectionRun', first ? 'Section' : 'Sec.')
}

/**
 * What the printed bill puts after a heading: a period after a section's, and a period and an em dash after a lower
 * part's. A heading that already ends in a period takes only the dash, and one that ends in other punctuation, nothing.
 */
function separator(heading: string, section: boolean): string {
  if (/[:;,?!\u2013\u2014-]$/.test(heading)) return ''
  if (heading.endsWith('.')) return section ? '' : '\u2014'
  return section ? '.' : '.\u2014'
}

const STYLE = `
html{background:#fff;color:#1a1a1a}
body{font:16px/1.55 Georgia,"Times New Roman",serif;max-width:46rem;margin:1.5rem auto;padding:0 1rem}
.fv-form{text-align:center;margin:0 0 1.5rem}
.fv-form p{margin:.15rem 0}
.fv-legis-num{font-size:1.5rem;margin:.4rem 0}
.fv-legis-type{font-weight:700;letter-spacing:.05em}
.fv-official-title{font-style:italic}
.fv-p,.fv-text,.fv-line{margin:.45rem 0}
.fv-level{margin:.6rem 0}
.fv-level .fv-level{margin-left:1.4rem}
.fv-line .fv-header{font-weight:600;font-variant:small-caps}
.fv-section-usc>.fv-line .fv-header{font-variant:normal}
${markSelector('sectionRun')}{font-variant:small-caps}
.fv-heading{text-align:center;font-size:1.1rem;margin:1.2rem 0 .5rem}
h2.fv-heading,.fv-part>.fv-heading,.fv-chapter>.fv-heading{font-variant:small-caps}
.fv-heading .fv-header{display:block;font-weight:600}
.fv-quoted-block{margin:.5rem 0 .5rem 1.2rem;padding-left:.8rem;border-left:3px solid #ccc;color:#333}
.fv-term,.fv-proviso{font-style:italic}
${markSelector('open')}{float:left;margin-left:-.5em}
.fv-quoted-block>${markSelector('close')}{display:block;margin-top:-.4rem}
.fv-header-in-text{font-weight:600}
.fv-toc{margin:.6rem 0 .6rem 1rem}
.fv-toc-entry{margin:.1rem 0}
.fv-toc-level-title,.fv-toc-level-division{font-weight:600;margin-top:.5rem}
.fv-table{border-collapse:collapse;margin:.8rem 0;font-size:.95rem}
.fv-table th,.fv-table td{padding:.25rem .6rem;vertical-align:top;border-bottom:1px solid #ddd}
.fv-table th{font-weight:600;text-align:left}
.fv-align-right{text-align:right!important}
.fv-align-center{text-align:center!important}
.fv-continuation-text,.fv-after-quoted-block{margin:.45rem 0}
.fv-preamble .fv-whereas{margin:.5rem 0}
.fv-attestation{margin-top:1.5rem;font-size:.95rem}
.fv-list{margin:.4rem 0 .4rem 1.4rem;padding:0;list-style:none}
.fv-added-phrase{font-style:italic;text-decoration:none}
.fv-deleted-phrase{color:#555}
.fv-calendar,.fv-associated-doc,.fv-action-instruction,.fv-ttitle{margin:.15rem 0}
.fv-legis-comment{color:#555;font-size:.85em;margin-left:.4em}
.fv-metadata{margin:0 0 1rem;font-size:.8rem;color:#555}
.fv-metadata summary{cursor:pointer}
.fv-metadata summary::before{content:"Document information"}
.fv-metadata p{margin:.15rem 0}
`.replace(/\n/g, '')

/** The text of a parsed document, in order, as the XML holds it. */
function textOf(root: XmlNode): string {
  const parts: string[] = []
  const walk = (n: XmlNode) => {
    for (const c of n.content ?? []) {
      if (typeof c === 'string') parts.push(c)
      else walk(c)
    }
  }
  walk(root)
  return parts.join('')
}

/** The root elements of the bill schema's text versions: every one of the 119th Congress's 23,759 versions with XML is one of the first three. */
const BILL_ROOTS = new Set(['bill', 'resolution', 'amendment-doc', 'engrossed-amendment'])

function parseBill(xml: string): XmlNode {
  if (xml.length > MAX_XML_BYTES) {
    throw new BillXmlError(`the XML is too large to render (${xml.length.toLocaleString('en-US')} characters; the limit is ${MAX_XML_BYTES.toLocaleString('en-US')})`)
  }
  try {
    const root = parseXml(xml, { ordered: true, doctype: 'skip' }).root
    // A well-formed answer that isn't a bill (an XHTML error page served with a 200) must not pass for a text version.
    if (!BILL_ROOTS.has(root.name)) throw new BillXmlError(`the XML is not a bill: its root element is <${root.name.slice(0, 40)}>`)
    return root
  } catch (err) {
    if (err instanceof XmlError) throw new BillXmlError(`the XML can't be read: ${err.message}`)
    throw err
  }
}

/**
 * The HTML page for one text version's XML. Throws a `BillXmlError` for a file that isn't a bill's well-formed XML,
 * has no text, or is too large. `report`, when given, is filled with what the file held.
 */
export function renderBillXml(xml: string, report?: RenderReport): string {
  const root = parseBill(xml)
  if (BLANK.test(textOf(root))) throw new BillXmlError('the XML has no text')
  const renderer = new Renderer(report)
  renderer.see(root.name)
  const body = `<div class="fv-doc fv-${slug(root.name)}">${renderer.flow(root.content ?? [], P)}</div>`
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${STYLE}</style></head><body>${body}</body></html>`
}

// ---- The text-preservation check

const squash = (s: string): string => s.replace(/\s+/g, '')

/** The text a reader of a page we render sees: the style block and the markup out, entities decoded. */
function pageText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/g, '')
    // The marks the renderer adds, which the XML doesn't have (shared/renderMarks.ts). Text from the XML can't forge one: its `<` is escaped.
    .replace(anyMarkPattern, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, '\'')
    .replace(/&amp;/g, '&')
}

/** `text` around the `at`th non-whitespace character, with its original spacing. */
function around(text: string, at: number, width: number): string {
  let seen = 0
  let i = 0
  for (; i < text.length; i++) {
    if (/\S/.test(text[i])) { if (seen === at) break; seen++ }
  }
  const start = Math.max(0, i - width)
  return text.slice(start, i + width).replace(/\s+/g, ' ').trim()
}

/**
 * Null when a rendered page has every word of the XML it came from, in order and no others, with no regard to spacing
 * or markup. Otherwise what differs, for the log: where in the text the two first part, and what each has there. Compares
 * the pages' text end to end, so a word dropped from one place can't be found again somewhere later.
 */
export function checkTextPreserved(xml: string, html: string): string | null {
  const want = textOf(parseBill(xml))
  const have = pageText(html)
  const a = squash(want)
  const b = squash(have)
  if (a === b) return null
  let i = 0
  const n = Math.min(a.length, b.length)
  while (i < n && a[i] === b[i]) i++
  return `the rendered text differs from the XML's after character ${i.toLocaleString('en-US')} of ${a.length.toLocaleString('en-US')}: the XML has "${around(want, i, 40)}" and the page has "${around(have, i, 40)}"`
}
