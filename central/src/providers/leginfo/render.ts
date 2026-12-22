import { parseXml, XmlError, type XmlNode } from '../sdk'

/**
 * Renders a California bill version, which the Legislative Counsel publishes as
 * CAML (its own XML, with XHTML for the running text), into a self-contained HTML page:
 * the title block, the digest, and the sections with the law they amend.
 *
 * The rules this holds to:
 *
 * - An element it knows gets structure. Any other is rendered as its words in
 *   place, so none is ever dropped. `SKIPPED` names the ones left out on
 *   purpose, all of which repeat what the page or the bill's record has.
 * - Everything is escaped. No attribute reaches the markup except a table
 *   cell's spans, which are checked to be numbers, and its alignment, which
 *   becomes a class from a short list. There is no script, link, or image.
 * - `checkTextPreserved` is the check a page must pass to be stored: its words
 *   equal the XML's, in order.
 *
 * Insertion and deletion marks are processing instructions, which the parser
 * skips, so an amended version reads as the text it now has.
 */

/** The largest of the 2025-2026 session's 19,437 versions is 5.3 MB (a budget bill), and a tree takes several times its file's size. */
export const MAX_XML_CHARS = 6 * 1024 * 1024

export class BillXmlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BillXmlError'
  }
}

/** The authors are in AuthorText as printed, the subject in the title, and the rest in the bill's record. */
const SKIPPED = new Set([
  'Id', 'VersionNum', 'LegislativeInfo', 'Authors', 'RelatingClause', 'DigestKey', 'MeasureIndicators',
])
/** Elements that stand on their own lines: the HTML tag and class of each. */
const BLOCKS = new Map<string, [tag: string, cls: string]>([
  ['MeasureDoc', ['div', 'doc']], ['Description', ['header', 'description']], ['History', ['div', 'history']], ['Action', ['p', 'action']],
  ['AuthorText', ['p', 'author']], ['Title', ['p', 'title']], ['GeneralSubject', ['p', 'subject']], ['DigestText', ['div', 'digest']],
  ['Bill', ['div', 'bill']], ['Resolution', ['div', 'bill']], ['Preamble', ['p', 'preamble']], ['BillSection', ['div', 'section']],
  ['ActionLine', ['p', 'action-line']], ['Fragment', ['blockquote', 'law']], ['Content', ['div', 'content']],
  ['LawSection', ['div', 'law-section']], ['LawSectionVersion', ['div', 'law-version']], ['LawHeading', ['div', 'law-heading']],
  ['LawHeadingVersion', ['div', 'law-heading-version']], ['LawHeadingText', ['p', 'heading']], ['Whereas', ['div', 'whereas']],
  ['Resolved', ['div', 'resolved']], ['BudgetItem', ['div', 'budget-item']], ['BudgetHeading', ['div', 'budget-heading']],
  ['BudgetHeadingText', ['p', 'heading']], ['Correction', ['p', 'note']], ['JR11', ['p', 'note']], ['Act', ['div', 'act']], ['LawTitle', ['p', 'heading']],
  ['p', ['p', 'p']], ['h1', ['p', 'heading']], ['h2', ['p', 'heading']], ['h3', ['p', 'heading']], ['table', ['table', 'table']],
])
const TABLE_PARTS = new Set(['thead', 'tbody', 'tfoot', 'tr'])
const INLINE = new Set(['i', 'b', 'u', 'sub', 'sup', 'strong', 'em'])
const LAYOUT = new Set(['col', 'colgroup'])
/** Spaces and dotted lines the Legislature sets with an empty span. */
const SPACES: Record<string, string> = { EnSpace: '\u2002', EmSpace: '\u2003', ThinSpace: '\u2009' }

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const local = (name: string) => name.slice(name.indexOf(':') + 1)
const isBlock = (n: XmlNode) => { const l = local(n.name); return BLOCKS.has(l) || TABLE_PARTS.has(l) || l === 'td' || l === 'th' || LAYOUT.has(l) }

function parse(xml: string): XmlNode {
  if (xml.length > MAX_XML_CHARS) throw new BillXmlError(`the XML is too large to render: ${xml.length} characters`)
  let root: XmlNode
  try {
    root = parseXml(xml, { ordered: true }).root
  } catch (err) {
    if (err instanceof XmlError) throw new BillXmlError(`the XML can't be read: ${err.message}`)
    throw err
  }
  if (local(root.name) !== 'MeasureDoc') throw new BillXmlError(`the XML is a ${root.name}, not a measure`)
  return root
}

const textIn = (n: XmlNode): string => (n.content ?? []).map(c => typeof c === 'string' ? c : textIn(c)).join('')

function find(n: XmlNode, name: string): XmlNode | null {
  for (const c of n.children) {
    if (local(c.name) === name) return c
    const deeper = find(c, name)
    if (deeper) return deeper
  }
  return null
}

/** The measure's long title, "Relative to Black History Month." */
export function titleOf(xml: string): string {
  const title = find(parse(xml), 'Title')
  return title ? textIn(title).replace(/\s+/g, ' ').trim() : ''
}

function inline(n: XmlNode): string {
  const name = local(n.name)
  if (name === 'br') return '<br>'
  if (name === 'span') {
    const cls = n.attrs.class ?? ''
    if (SPACES[cls]) return SPACES[cls] + render(n)
    if (/Leaders$/.test(cls)) return ` ${render(n)}`
    return cls === 'SmallCaps' ? `<span class="ca-small-caps">${render(n)}</span>` : render(n)
  }
  // A fraction's parts are two elements, and side by side "2" and "3" would read as 23.
  if (name === 'Numerator') return `${render(n)}/`
  // A number is a line's start, and the text after it a word apart.
  if (name === 'Num' || name === 'NumSpan') return `<b class="ca-num">${render(n)}</b> `
  if (name === 'ActionText') return `${render(n)} `
  return INLINE.has(name) ? `<${name}>${render(n)}</${name}>` : render(n)
}

function cell(n: XmlNode, tag: string): string {
  const span = (['colspan', 'rowspan'] as const)
    .map(a => /^[1-9]\d{0,2}$/.test(n.attrs[a] ?? '') ? ` ${a}="${n.attrs[a]}"` : '').join('')
  const align = n.attrs.align === 'right' || n.attrs.align === 'center' ? ` class="ca-${n.attrs.align}"` : ''
  return `<${tag}${span}${align}>${render(n)}</${tag}>`
}

/** An element's content. Words standing beside blocks get a line of their own, since HTML has no place for them. */
function render(n: XmlNode): string {
  const content = n.content ?? []
  const mixed = content.some(c => typeof c !== 'string' && isBlock(c))
  const out: string[] = []
  let run = ''
  const flush = () => {
    if (/\S/.test(run.replace(/<[^>]*>/g, ''))) out.push(mixed ? `<div class="ca-line">${run.trim()}</div>` : run)
    else if (!mixed) out.push(run)
    run = ''
  }
  for (const c of content) {
    if (typeof c === 'string') { run += escapeHtml(c); continue }
    const name = local(c.name)
    if (SKIPPED.has(name) || LAYOUT.has(name)) continue
    if (!isBlock(c)) { run += inline(c); continue }
    flush()
    if (name === 'td' || name === 'th') { out.push(cell(c, name)); continue }
    if (TABLE_PARTS.has(name)) { out.push(`<${name}>${render(c)}</${name}>`); continue }
    const [tag, cls] = BLOCKS.get(name)!
    // A paragraph can't hold another block, so one that does is a division.
    const holds = tag === 'p' && c.children.some(k => isBlock(k)) ? 'div' : tag
    out.push(`<${holds} class="ca-${cls}">${render(c)}</${holds}>`)
  }
  flush()
  return out.join('')
}

const STYLE = `
html{background:#fff;color:#1a1a1a}
body{font:16px/1.55 Georgia,"Times New Roman",serif;max-width:46rem;margin:1.5rem auto;padding:0 1rem}
h1{font-size:1.5rem;text-align:center;margin:.4rem 0}
.ca-history,.ca-author{text-align:center}
.ca-action{margin:.1rem 0;font-size:.85rem}
.ca-title{margin:1rem 0 .5rem}
.ca-subject{font-weight:600}
.ca-digest{border-bottom:1px solid #ccc;margin-bottom:1rem;padding-bottom:.5rem}
.ca-preamble{font-style:italic}
.ca-p,.ca-line,.ca-action-line{margin:.5rem 0}
.ca-section{margin:1.2rem 0}
.ca-law{margin:.6rem 0 .6rem 1rem;padding-left:.8rem;border-left:3px solid #ccc}
.ca-heading{text-align:center;font-weight:600;margin:.8rem 0}
.ca-note{font-size:.85rem;color:#555}
.ca-small-caps{font-variant:small-caps}
.ca-table{border-collapse:collapse;margin:.6rem 0;width:100%}
.ca-table td,.ca-table th{padding:.15rem .4rem;vertical-align:top;text-align:left}
.ca-table .ca-right{text-align:right}
.ca-table .ca-center{text-align:center}
`

export function renderCaml(xml: string): string {
  const root = parse(xml)
  const info = find(root, 'LegislativeInfo')
  const part = (name: string) => escapeHtml(info ? textIn(find(info, name) ?? info).trim() : '')
  const session = part('SessionNum')
  const heading = info ? `${part('MeasureType')}${session && session !== '0' ? `X${session}` : ''} ${part('MeasureNum')}` : 'Bill'
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${heading}</title><style>${STYLE}</style></head>`
    + `<body><h1>${heading}</h1><main>${render(root)}</main></body></html>`
}

const squash = (s: string) => s.replace(/\s+/g, '')
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' }
const decode = (s: string) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (all, hex: string, dec: string, name: string) =>
  hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITIES[name] ?? all)

/**
 * Null when the page has every word of the XML, in order and no others, with no
 * regard to spacing. It reads the XML as text rather than through the
 * renderer's tree, so a mistake there can't hide itself.
 */
export function checkTextPreserved(xml: string, html: string): string | null {
  let words = xml.replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, '')
  for (const name of SKIPPED) words = words.replace(new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>[\\s\\S]*?</(?:\\w+:)?${name}>`, 'g'), '')
  const want = squash(decode(words.replace(/<\/(?:\w+:)?Numerator>/g, '/').replace(/<[^>]*>/g, '')))
  const start = html.indexOf('<main>')
  const have = squash(decode(html.slice(start + 6, html.lastIndexOf('</main>')).replace(/<[^>]*>/g, '')))
  if (want === have) return null
  let i = 0
  while (i < want.length && want[i] === have[i]) i++
  return `the page differs from the XML after character ${i}: the XML has "${want.slice(Math.max(0, i - 20), i + 40)}" and the page "${have.slice(Math.max(0, i - 20), i + 40)}"`
}
