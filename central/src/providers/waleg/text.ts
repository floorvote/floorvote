/**
 * Bill text. A document's page marks the law it strikes and adds only with
 * inline styles, which a reader of the bare text, such as the AI analysis,
 * never sees. This says the same with elements, and changes nothing else.
 */
const SPAN = /<(\/?)span\b([^>]*)>/gi

export function waTextPage(html: string): string | null {
  const body = html.replace(/^\uFEFF/, '')
  if (!/<body\b/i.test(body) || body.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '').trim() === '') return null
  /** What closes each open span. */
  const open: string[] = []
  const marked = body.replace(SPAN, (tag, closing: string, attributes: string) => {
    if (closing) return open.pop() ?? tag
    const as = /line-through/i.test(attributes) ? 'strike' : /underline/i.test(attributes) ? 'u' : 'span'
    open.push(`</${as}>`)
    return `<${as}${attributes}>`
  })
  // Some pages have a head and some don't, and neither kind names its encoding there.
  return /<head\b/i.test(marked) ? marked.replace(/<head\b[^>]*>/i, '$&<meta charset="utf-8">') : marked.replace(/<html\b[^>]*>/i, '$&<head><meta charset="utf-8"><title>Bill text</title></head>')
}
