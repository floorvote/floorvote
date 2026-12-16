// Out-of-range numbers (&#99999999;) become U+FFFD rather than throwing.
export function fromCodePoint(n: number): string {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\uFFFD'
}

/**
 * Decodes the HTML entities our own markup and the comment editor emit (named, decimal, and hex).
 * `&nbsp;` becomes an ordinary space for text output; pass `keepNbsp` to keep it a
 * non-breaking space (U+00A0) when the result goes back into HTML.
 */
export function decodeEntities(s: string, { keepNbsp = false }: { keepNbsp?: boolean } = {}): string {
  return s
    .replace(/&nbsp;/g, keepNbsp ? '\u00a0' : ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&hellip;/g, '…')
    .replace(/&lsquo;/g, '‘')
    .replace(/&rsquo;/g, '’')
    .replace(/&ldquo;/g, '“')
    .replace(/&rdquo;/g, '”')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    // Numeric entities (decimal + hex) — covers &#39; and typographic chars like
    // &#8212; / &#x2019; emitted by hand-authored templates.
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&') // last, so we don't double-decode entities like &amp;lt;
}
