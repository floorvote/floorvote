/**
 * Bill text. A version's web page has the site's menus around it, so this
 * takes out the text and sets it on a page of its own.
 *
 * Only plain elements are kept, with no attributes from the page except a
 * table cell's spans. Dropped with them are the line numbers and the line
 * breaks that only match the printed page. Law a bill strikes or adds keeps
 * its marks, and also the words the Revisor puts around it for screen readers
 * ("deleted text begin"), hidden on the page: a reader of the bare text,
 * such as the AI analysis, couldn't tell struck law from standing law without them.
 */
const KEPT = new Set([
  'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'ul', 'ol', 'li',
  'ins', 'del', 'b', 'i', 'u', 'strong', 'em', 'sup', 'sub', 'blockquote', 'br',
])
const BLOCK = /^(p|h\d|li|td|th)$/
/** Elements with no closing tag. */
const VOID = new Set(['br', 'hr', 'img', 'input', 'col', 'wbr', 'meta', 'link'])
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g

const STYLE = `
html{background:#fff;color:#1a1a1a}
body{font:16px/1.55 Georgia,"Times New Roman",serif;max-width:46rem;margin:1.5rem auto;padding:0 1rem}
h1,h2,h3,h4{font-size:1rem;margin:.9rem 0 .3rem}
p{margin:.5rem 0}
table{border-collapse:collapse;margin:.6rem 0;width:100%}
td,th{padding:.15rem .4rem;vertical-align:top;text-align:left}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
`

/** A version page's text as a page of its own, or null when the page doesn't hold one. */
export function mnTextPage(html: string): string | null {
  const start = html.search(/<div\b[^>]*\bid="document"/)
  if (start < 0) return null
  const out: string[] = []
  /** What each open element was written as, or '' for one that is left out. `hide` leaves out its words too. */
  const open: { name: string; as: string; hide: boolean }[] = []
  let at = start
  TAG.lastIndex = start
  for (let m; (m = TAG.exec(html));) {
    if (m.index > at && !open.some(o => o.hide)) out.push(html.slice(at, m.index))
    at = TAG.lastIndex
    const [, closing, raw, attributes, selfClosing] = m
    if (!raw) continue
    const name = raw.toLowerCase()
    if (closing) {
      // No space is wanted at the end of a block, where the printed line ended.
      if (BLOCK.test(name) && out[out.length - 1] === ' ') out.pop()
      const top = open.pop()
      // Tags that don't match up mean the page isn't what this reads.
      if (!top || top.name !== name) return null
      if (top.as) out.push(`</${top.as}>`)
      if (open.length === 0) return page(out.join(''))
      continue
    }
    const cls = /\bclass="([^"]*)"/.exec(attributes)?.[1].split(/\s+/) ?? []
    if (selfClosing || VOID.has(name)) {
      // The end of a printed line, where the page may have no space.
      if (name === 'br') out.push(cls.includes('d-none') ? ' ' : '<br>')
      continue
    }
    const hide = name === 'script' || name === 'style' || cls.includes('pl') || cls.includes('ln')
    const as = hide ? '' : name === 'span' && cls.includes('del') ? 'del' : name === 'span' && cls.includes('sr-only') ? 'span' : KEPT.has(name) ? name : ''
    if (as) {
      const spans = as === 'td' || as === 'th' ? [...attributes.matchAll(/\b(colspan|rowspan)="(\d{1,3})"/g)].map(([, k, n]) => ` ${k}="${n}"`).join('') : ''
      out.push(`<${as}${as === 'span' ? ' class="sr"' : ''}${spans}>`)
    }
    open.push({ name, as, hide })
  }
  return null
}

function page(body: string): string | null {
  if (body.replace(/<[^>]*>/g, '').trim() === '') return null
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Bill text</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`
}
