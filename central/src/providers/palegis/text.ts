import { parseXml, readZip, type XmlNode } from '../sdk'

/**
 * Bill text. The General Assembly gives every printed version as a PDF and as
 * a word processor file, an OpenDocument one whatever its address says. This
 * sets that file's text on a web page, because it says which words are struck
 * and which are added, and a PDF only draws a line through them.
 *
 * Struck law becomes `<strike>` and added law `<u>`, from the styles the file
 * gives them. Everything else about its look is left behind.
 */

/** The largest seen is under 1 MB. */
const MAX_PART_BYTES = 16 * 1024 * 1024

const PAGE_STYLE = `
html{background:#fff;color:#1a1a1a}
body{font:16px/1.55 Georgia,"Times New Roman",serif;max-width:46rem;margin:1.5rem auto;padding:0 1rem}
p{margin:.5rem 0;white-space:pre-wrap}
table{border-collapse:collapse;margin:.6rem 0;width:100%}
td{padding:.15rem .4rem;vertical-align:top}
`

/** The version's word processor file, from its PDF's address, or null for an address of another form. */
export const paDocumentUrl = (pdfUrl: string): string | null =>
  /\/bills\/text\/PDF\//.test(pdfUrl) ? pdfUrl.replace('/bills/text/PDF/', '/bills/text/DOC/') : null

interface Marks { struck?: boolean; added?: boolean; hidden?: boolean }

/** The file's text as a page of its own, or null when it isn't a document this reads. */
export async function paTextPage(file: ArrayBuffer): Promise<string | null> {
  const parts = new Map<string, string>()
  await readZip(new Response(file), (name, data) => {
    if (name === 'content.xml' || name === 'styles.xml') parts.set(name, new TextDecoder('utf-8', { fatal: true }).decode(data))
  }, { maxEntryBytes: MAX_PART_BYTES })
  const content = parts.get('content.xml')
  if (!content) return null
  const root = parseXml(content, { ordered: true }).root
  const styles = new Styles([...(parts.has('styles.xml') ? [parseXml(parts.get('styles.xml')!).root] : []), root])
  const body = root.children.find(c => c.name === 'office:body')?.children.find(c => c.name === 'office:text')
  if (!body) return null
  const html = render(body, {}, styles)
  if (html.replace(/<[^>]*>/g, '').trim() === '') return null
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Bill text</title><style>${PAGE_STYLE}</style></head><body><main>${html}</main></body></html>`
}

/** What each named style says of its words. A style that is silent takes its parent's word for it. */
class Styles {
  private readonly own = new Map<string, Marks & { parent?: string }>()

  constructor(roots: readonly XmlNode[]) {
    const read = (n: XmlNode) => {
      if (n.name === 'style:style' && n.attrs['style:name']) {
        const t = n.children.find(c => c.name === 'style:text-properties')?.attrs ?? {}
        const line = (kind: string) => t[`style:text-${kind}-style`] === undefined ? undefined : t[`style:text-${kind}-style`] !== 'none'
        this.own.set(`${n.attrs['style:family']}/${n.attrs['style:name']}`, {
          struck: line('line-through'), added: line('underline'),
          hidden: t['text:display'] === undefined ? undefined : t['text:display'] === 'none',
          parent: n.attrs['style:parent-style-name'],
        })
      } else n.children.forEach(read)
    }
    roots.forEach(read)
  }

  of(family: string, name: string | undefined, around: Marks): Marks {
    const chain: Marks[] = []
    const seen = new Set<string>()
    for (let at = name; at && !seen.has(at);) {
      seen.add(at)
      const style = this.own.get(`${family}/${at}`)
      if (!style) break
      chain.push(style)
      at = style.parent
    }
    const said = (key: keyof Marks) => chain.find(s => s[key] !== undefined)?.[key] ?? around[key]
    return { struck: said('struck'), added: said('added'), hidden: said('hidden') }
  }
}

/** Parts with no words of the bill's: the record of edits, settings, and what is fixed to the page. */
const SKIPPED = new Set(['text:tracked-changes', 'text:sequence-decls', 'office:annotation', 'text:note-citation'])
/** Elements written as another. A table's cells keep their spans. */
const AS: Readonly<Record<string, string>> = { 'table:table': 'table', 'table:table-row': 'tr', 'table:table-cell': 'td', 'text:list': 'ul', 'text:list-item': 'li' }

const escaped = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function words(s: string, marks: Marks): string {
  if (!s || marks.hidden) return ''
  const plain = escaped(s)
  if (plain.trim() === '') return plain
  const added = marks.added ? `<u>${plain}</u>` : plain
  return marks.struck ? `<strike>${added}</strike>` : added
}

function render(node: XmlNode, marks: Marks, styles: Styles): string {
  return (node.content ?? []).map(c => {
    if (typeof c === 'string') return words(c, marks)
    if (SKIPPED.has(c.name) || c.attrs['text:display'] === 'none') return ''
    if (c.name === 'text:s') return words(' '.repeat(Number(c.attrs['text:c'] ?? 1)), marks)
    if (c.name === 'text:tab') return ' '
    if (c.name === 'text:line-break') return '<br>'
    if (c.name === 'text:p' || c.name === 'text:h') return `<p>${render(c, styles.of('paragraph', c.attrs['text:style-name'], marks), styles)}</p>`
    if (c.name === 'text:span') return render(c, styles.of('text', c.attrs['text:style-name'], marks), styles)
    const as = AS[c.name]
    const inner = render(c, marks, styles)
    if (!as) return inner
    const span = (from: string, to: string) => (/^\d{1,3}$/.test(c.attrs[from] ?? '') ? ` ${to}="${c.attrs[from]}"` : '')
    return `<${as}${span('table:number-columns-spanned', 'colspan')}${span('table:number-rows-spanned', 'rowspan')}>${inner}</${as}>`
  }).join('')
}
