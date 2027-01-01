/**
 * A small, strict XML reader for the files legislatures publish (GovInfo's Bill
 * Status files, Pennsylvania's bill history export), which are
 * machine-written and well-formed. A Worker has no DOM parser, and a
 * dependency would be a lot of code for one file shape, so this reads exactly
 * what those files use: elements, text, attributes, the five predefined
 * entities and numeric references, CDATA, comments, and the declaration.
 * (Bill Status files use no attributes. Pennsylvania's export does. The House Clerk's roll call files name
 * each voter in them, and senate.gov's member list gives a senator's LIS id in
 * one.)
 *
 * It is strict, since a provider fails closed on anything that isn't the
 * file it expects. Anything else throws an `XmlError`: unclosed or mismatched
 * tags, text or a second element outside the root, an entity it doesn't know,
 * a DOCTYPE (so no entity can be declared), a stray `<`, a bare `&`, an
 * unquoted attribute or one named twice, or nesting past `MAX_DEPTH`.
 *
 * Two opt-in modes read a bill's own text (bill.dtd), which is also XML: `ordered` keeps each element's text and
 * children in order, and `doctype: 'skip'` reads past the one DOCTYPE with an external id such a file opens with.
 * An internal subset (`[...]`) is never read, so no entity can be declared even then.
 *
 * It builds the whole tree of one file, which is the most the provider ever
 * holds (the largest 119th Congress file is 2.5 MB of XML).
 */

export interface XmlNode {
  name: string
  /** The element's attributes, entities decoded. An element with none shares one empty set. */
  attrs: Readonly<Record<string, string>>
  /** The element's own text: entities decoded, CDATA included, and any run of only whitespace left out. */
  text: string
  children: XmlNode[]
  /**
   * Only when parsed with `ordered`: the element's text and child elements in document order, whitespace between
   * them kept, for a document whose text runs between its elements (a bill's own text).
   */
  content?: (string | XmlNode)[]
}

export class XmlError extends Error {
  constructor(message: string, at?: number) {
    super(at === undefined ? message : `${message} (at character ${at})`)
    this.name = 'XmlError'
  }
}

/** Real Bill Status files nest 8 levels deep. */
const MAX_DEPTH = 100

const NAME = /[A-Za-z_][A-Za-z0-9_.:-]*/y
const CLOSE_TAG = /<\/([A-Za-z_][A-Za-z0-9_.:-]*)[ \t\r\n]*>/y
const ATTRIBUTE = /[ \t\r\n]+([A-Za-z_][A-Za-z0-9_.:-]*)[ \t\r\n]*=[ \t\r\n]*(?:"([^"<]*)"|'([^'<]*)')/y
const NO_ATTRS: Readonly<Record<string, string>> = Object.freeze(Object.create(null))
const SPACE = /[ \t\r\n]*/y
const NOT_AN_ENTITY = /&(?!(?:#x[0-9A-Fa-f]+|#[0-9]+|amp|lt|gt|quot|apos);)/
const ENTITY = /&(#x[0-9A-Fa-f]+|#[0-9]+|amp|lt|gt|quot|apos);/g
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' }
const BLANK = /^[ \t\r\n]*$/

function decode(text: string, at: number): string {
  if (!text.includes('&')) return text
  if (NOT_AN_ENTITY.test(text)) throw new XmlError('an & that isn\'t one of the five entities or a numeric reference', at)
  return text.replace(ENTITY, (_m, body: string) => {
    if (body[0] !== '#') return NAMED[body]
    const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
    if (!(code > 0 && code <= 0x10FFFF) || (code >= 0xD800 && code <= 0xDFFF)) throw new XmlError(`&${body}; isn't a character`, at)
    return String.fromCodePoint(code)
  })
}

/**
 * Parse one XML document. `spans` names elements (at any depth) whose start and
 * end positions in `text` to collect, for leaving them out of a hash: each is
 * `[start, end)`, from the `<` of the start tag to just past the end tag, in
 * the order the elements close.
 */
export function parseXml(
  text: string,
  opts: { spans?: readonly string[]; ordered?: boolean; doctype?: 'skip' } = {},
): { root: XmlNode; spans: [number, number][] } {
  const ordered = opts.ordered === true
  let doctypeSeen = false
  const spanNames = opts.spans && opts.spans.length > 0 ? new Set(opts.spans) : null
  const spans: [number, number][] = []
  const n = text.length
  const stack: XmlNode[] = []
  const starts: number[] = []
  let root: XmlNode | null = null
  let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0

  const closeElement = (node: XmlNode, start: number, end: number) => {
    if (spanNames?.has(node.name)) spans.push([start, end])
  }

  while (i < n) {
    const lt = text.indexOf('<', i)
    const segment = text.slice(i, lt === -1 ? n : lt)
    if (stack.length === 0) {
      if (!BLANK.test(segment)) throw new XmlError(root ? 'text after the root element' : 'text before the root element', i)
    } else if (segment !== '' && (ordered || !BLANK.test(segment))) {
      const decoded = decode(segment, i)
      const top = stack[stack.length - 1]
      if (!BLANK.test(segment)) top.text += decoded
      if (ordered) top.content!.push(decoded)
    }
    if (lt === -1) break
    i = lt

    const next = text.charCodeAt(i + 1)
    if (next === 0x2F /* / */) {
      CLOSE_TAG.lastIndex = i
      const m = CLOSE_TAG.exec(text)
      if (!m) throw new XmlError('a close tag that isn\'t well-formed', i)
      const open = stack[stack.length - 1]
      if (!open) throw new XmlError(`a close tag </${m[1]}> with nothing open`, i)
      if (open.name !== m[1]) throw new XmlError(`expected </${open.name}> but found </${m[1]}>`, i)
      stack.pop()
      closeElement(open, starts.pop()!, i + m[0].length)
      i += m[0].length
    } else if (next === 0x21 /* ! */) {
      if (text.startsWith('<!--', i)) {
        const end = text.indexOf('-->', i + 4)
        if (end === -1) throw new XmlError('a comment that never ends', i)
        i = end + 3
      } else if (text.startsWith('<![CDATA[', i)) {
        if (stack.length === 0) throw new XmlError('CDATA outside the root element', i)
        const end = text.indexOf(']]>', i + 9)
        if (end === -1) throw new XmlError('a CDATA section that never ends', i)
        const cdata = text.slice(i + 9, end)
        stack[stack.length - 1].text += cdata
        if (ordered) stack[stack.length - 1].content!.push(cdata)
        i = end + 3
      } else if (opts.doctype === 'skip' && text.startsWith('<!DOCTYPE', i)) {
        if (root || stack.length > 0) throw new XmlError('a DOCTYPE after the root element starts', i)
        if (doctypeSeen) throw new XmlError('a second DOCTYPE', i)
        doctypeSeen = true
        const end = doctypeEnd(text, i)
        i = end
      } else {
        throw new XmlError('a DOCTYPE or other declaration, which Bill Status files don\'t have', i)
      }
    } else if (next === 0x3F /* ? */) {
      const end = text.indexOf('?>', i + 2)
      if (end === -1) throw new XmlError('a processing instruction that never ends', i)
      i = end + 2
    } else {
      NAME.lastIndex = i + 1
      const m = NAME.exec(text)
      if (!m) throw new XmlError('a < that doesn\'t start a tag', i)
      const node: XmlNode = { name: m[0], attrs: NO_ATTRS, text: '', children: [] }
      if (ordered) node.content = []
      let p = i + 1 + m[0].length
      for (;;) {
        ATTRIBUTE.lastIndex = p
        const a = ATTRIBUTE.exec(text)
        if (!a) break
        if (node.attrs === NO_ATTRS) node.attrs = Object.create(null) as Record<string, string>
        const attrs = node.attrs as Record<string, string>
        if (a[1] in attrs) throw new XmlError(`<${node.name}> names the attribute ${a[1]} twice`, p)
        attrs[a[1]] = decode(a[2] ?? a[3], p)
        p += a[0].length
      }
      SPACE.lastIndex = p
      p += SPACE.exec(text)![0].length
      let selfClosing = false
      if (text.charCodeAt(p) === 0x2F) { selfClosing = true; p++ }
      if (text.charCodeAt(p) !== 0x3E) throw new XmlError(`the start tag <${node.name}> isn't well-formed`, i)
      p++

      if (stack.length === 0) {
        if (root) throw new XmlError('a second root element', i)
        root = node
      } else {
        const parent = stack[stack.length - 1]
        parent.children.push(node)
        if (ordered) parent.content!.push(node)
      }
      if (selfClosing) {
        closeElement(node, i, p)
      } else {
        if (stack.length >= MAX_DEPTH) throw new XmlError(`elements nested more than ${MAX_DEPTH} deep`, i)
        stack.push(node)
        starts.push(i)
      }
      i = p
    }
  }

  if (stack.length > 0) throw new XmlError(`<${stack[stack.length - 1].name}> is never closed`, n)
  if (!root) throw new XmlError('no root element')
  return { root, spans }
}

/**
 * Where a DOCTYPE that starts at `at` ends: past its `>`. Only the form with an external id and no internal subset is
 * read (`<!DOCTYPE bill PUBLIC "-//US Congress//DTDs/bill.dtd//EN" "bill.dtd">`), and a quoted id may hold a `>`.
 * An internal subset (`[`) throws, so a file can declare no entity.
 */
function doctypeEnd(text: string, at: number): number {
  let i = at + '<!DOCTYPE'.length
  while (i < text.length) {
    const c = text[i]
    if (c === '"' || c === '\'') {
      const close = text.indexOf(c, i + 1)
      if (close === -1) throw new XmlError('a DOCTYPE with a quote that never ends', at)
      i = close + 1
    } else if (c === '[') {
      throw new XmlError('a DOCTYPE with an internal subset, which could declare entities', at)
    } else if (c === '>') {
      return i + 1
    } else {
      i++
    }
  }
  throw new XmlError('a DOCTYPE that never ends', at)
}
