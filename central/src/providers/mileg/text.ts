/**
 * Bill text. The Legislature gives every printed version as a PDF and as a web
 * page saved from the word processor. The page marks the law it strikes and
 * adds only with class names, which a reader of the bare text, such as the AI
 * analysis, never sees. This says the same with elements, puts the picture of
 * the sponsors' line in words, and changes nothing else.
 */

/** The version's web page, from its PDF's address, or null for an address of another form. */
export const miPageUrl = (pdfUrl: string): string | null =>
  /\/pdf\/[^/]+\.pdf$/i.test(pdfUrl) ? pdfUrl.replace(/\/pdf\/([^/]+)\.pdf$/i, '/htm/$1.htm') : null

const SPAN = /<(\/?)span\b([^>]*)>/gi

/** The page, as UTF-8 text, or null when it holds no bill text. */
export function miTextPage(file: ArrayBuffer): string | null {
  const page = new TextDecoder('windows-1252').decode(file)
  if (!/<body\b/i.test(page) || !/charset=windows-1252/i.test(page)) return null
  /** What closes each open span. */
  const open: string[] = []
  const marked = page
    .replace('charset=windows-1252', 'charset=utf-8')
    // The sponsors' line is a picture with its words beside it. The page's other pictures are seals and signatures.
    .replace(/<img\b[^>]*>/gi, tag => {
      const words = /\balt="([^"]*)"/i.exec(tag)?.[1] ?? ''
      return /introduced by|offered/i.test(words) ? words : ''
    })
    .replace(SPAN, (tag, closing: string, attributes: string) => {
      if (closing) return open.pop() ?? tag
      const as = /class="?FormattedStrike\b/i.test(attributes) ? 'strike' : /class="?FormattedNew\b/i.test(attributes) ? 'u' : 'span'
      open.push(`</${as}>`)
      return `<${as}${attributes}>`
    })
  const words = marked.slice(marked.search(/<body\b/i)).replace(/<!--[\s\S]*?-->|<[^>]*>|&nbsp;/g, '').trim()
  return words === '' ? null : marked
}
