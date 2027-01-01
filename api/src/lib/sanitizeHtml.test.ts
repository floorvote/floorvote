import { describe, it, expect } from 'vitest'
import { sanitizeCommentHtml } from './sanitizeHtml'

describe('sanitizeCommentHtml', () => {
  describe('strips dangerous content', () => {
    it('removes <script> tags and their contents', () => {
      const out = sanitizeCommentHtml('<p>Hi</p><script>alert(1)</script>')
      expect(out).not.toMatch(/<script/i)
      expect(out).not.toContain('alert(1)')
      expect(out).toContain('<p>Hi</p>')
    })

    it('removes <img> tags entirely (not on allowlist), including onerror', () => {
      const out = sanitizeCommentHtml('<p>x</p><img src=x onerror="alert(1)">')
      expect(out).not.toMatch(/<img/i)
      expect(out).not.toMatch(/onerror/i)
      expect(out).not.toContain('alert(1)')
      expect(out).toContain('<p>x</p>')
    })

    it('strips event-handler attributes from allowed tags', () => {
      const out = sanitizeCommentHtml('<p onclick="alert(1)">hi</p>')
      expect(out).not.toMatch(/onclick/i)
      expect(out).not.toContain('alert(1)')
      expect(out).toContain('hi')
      expect(out).toMatch(/<p\b[^>]*>hi<\/p>/i)
    })

    it('strips style attributes (not on the attribute allowlist)', () => {
      const out = sanitizeCommentHtml('<p style="position:fixed">hi</p>')
      expect(out).not.toMatch(/style=/i)
      expect(out).toContain('hi')
    })

    it('neutralizes javascript: hrefs on anchors', () => {
      const out = sanitizeCommentHtml('<a href="javascript:alert(1)">click</a>')
      expect(out).not.toMatch(/javascript:/i)
      expect(out).toContain('click')
    })

    it('removes disallowed tags (e.g. iframe, object) but keeps inner text', () => {
      const out = sanitizeCommentHtml('<p>before</p><iframe src="evil"></iframe><p>after</p>')
      expect(out).not.toMatch(/<iframe/i)
      expect(out).toContain('<p>before</p>')
      expect(out).toContain('<p>after</p>')
    })

    it('removes <style> tags and their contents', () => {
      const out = sanitizeCommentHtml('<p>hi</p><style>body{display:none}</style>')
      expect(out).not.toMatch(/<style/i)
      expect(out).not.toContain('display:none')
    })
  })

  describe('preserves legitimate tiptap output', () => {
    it('keeps formatting tags', () => {
      const out = sanitizeCommentHtml('<p>A <strong>bold</strong> and <em>italic</em> and <s>strike</s>.</p>')
      expect(out).toContain('<strong>bold</strong>')
      expect(out).toContain('<em>italic</em>')
      expect(out).toContain('<s>strike</s>')
    })

    it('keeps lists', () => {
      const out = sanitizeCommentHtml('<ul><li>one</li><li>two</li></ul>')
      expect(out).toContain('<ul>')
      expect(out).toContain('<li>one</li>')
      expect(out).toContain('<li>two</li>')
      expect(out).toContain('</ul>')
    })

    it('keeps blockquote and br', () => {
      const out = sanitizeCommentHtml('<blockquote>quote</blockquote><p>line<br>break</p>')
      expect(out).toContain('<blockquote>quote</blockquote>')
      expect(out).toMatch(/<br\s*\/?>/)
    })

    it('keeps safe anchors with href/target/rel', () => {
      const out = sanitizeCommentHtml('<a href="https://example.com" target="_blank" rel="noopener">link</a>')
      expect(out).toContain('href="https://example.com"')
      expect(out).toContain('target="_blank"')
      expect(out).toContain('rel="noopener"')
      expect(out).toContain('>link</a>')
    })

    it('keeps mention spans with their data attributes', () => {
      const input = '<span data-type="mention" data-id="user:abc-123" data-label="Jane Smith">@Jane Smith</span>'
      const out = sanitizeCommentHtml(input)
      expect(out).toContain('data-type="mention"')
      expect(out).toContain('data-id="user:abc-123"')
      expect(out).toContain('data-label="Jane Smith"')
      expect(out).toContain('@Jane Smith')
    })

    it('keeps a realistic mixed comment intact', () => {
      const input = '<p>Hey <span data-type="mention" data-id="role:r1" data-label="Finance">@Finance</span>, see <a href="https://x.com">this</a>:</p><ul><li><strong>point</strong></li></ul>'
      const out = sanitizeCommentHtml(input)
      expect(out).toContain('data-type="mention"')
      expect(out).toContain('href="https://x.com"')
      expect(out).toContain('<strong>point</strong>')
      expect(out).toContain('<li>')
    })
  })

  it('returns empty string for empty input', () => {
    expect(sanitizeCommentHtml('')).toBe('')
  })
  describe('entities (editor HTML is already entity-escaped)', () => {
    // What a browser does with an href value: decode its entities once. The
    // sanitizer escapes every '&' it emits, so the only entities left in its
    // output are the five it writes itself; anything else means a browser
    // could decode the value into something the scheme check never saw.
    function browserHref(out: string): string | null {
      const m = out.match(/href="([^"]*)"/)
      if (!m) return null
      const stray = m[1].match(/&(?!amp;|lt;|gt;|quot;|nbsp;)/)
      if (stray) throw new Error(`href keeps an entity the browser would decode: ${m[1]}`)
      return m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&')
    }
    function schemeOf(href: string): string {
      return href.replace(/[\u0000- \u00a0]+/g, '').toLowerCase()
    }

    it('keeps an escaped ampersand escaped once in text', () => {
      expect(sanitizeCommentHtml('<p>R&amp;D</p>')).toBe('<p>R&amp;D</p>')
    })

    it('keeps escaped angle brackets escaped once, so typed script text stays inert', () => {
      expect(sanitizeCommentHtml('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>'))
        .toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')
    })

    it('stores an escaped quote in text as a plain quote', () => {
      expect(sanitizeCommentHtml('<p>She said &quot;no&quot;</p>')).toBe('<p>She said "no"</p>')
    })

    it('keeps a non-breaking space as &nbsp;', () => {
      expect(sanitizeCommentHtml('<p>two&nbsp; spaces</p>')).toBe('<p>two&nbsp; spaces</p>')
    })

    it('escapes a raw ampersand and angle bracket once', () => {
      expect(sanitizeCommentHtml('<p>R&D 5 < 6</p>')).toBe('<p>R&amp;D 5 &lt; 6</p>')
    })

    it('keeps a link with more than one query parameter intact', () => {
      const out = sanitizeCommentHtml('<p><a href="https://example.org/?a=1&amp;b=2" target="_blank">x</a></p>')
      expect(out).toContain('href="https://example.org/?a=1&amp;b=2"')
      expect(browserHref(out)).toBe('https://example.org/?a=1&b=2')
    })

    it('keeps escaped quotes and brackets in an attribute escaped once', () => {
      const out = sanitizeCommentHtml('<span data-type="mention" data-id="u1" data-label="A &quot;B&quot; &lt;C&gt; &amp; D">@x</span>')
      expect(out).toContain('data-label="A &quot;B&quot; &lt;C&gt; &amp; D"')
    })

    it.each([
      ['decimal entity', '&#106;avascript:alert(1)'],
      ['hex entity', '&#x6A;avascript:alert(1)'],
      ['upper-case hex entity', '&#X6a;avascript:alert(1)'],
      ['padded decimal entity', '&#0000106;avascript:alert(1)'],
      ['encoded colon', 'javascript&#58;alert(1)'],
      ['named colon', 'javascript&colon;alert(1)'],
      ['encoded tab', 'java&#x09;script:alert(1)'],
      ['named tab', 'java&Tab;script:alert(1)'],
      ['encoded newline', 'java&#10;script:alert(1)'],
      ['leading encoded space', '&#32;javascript:alert(1)'],
      ['leading whitespace and mixed case', '  \tJaVaScRiPt:alert(1)'],
      ['double-escaped entity', '&amp;#106;avascript:alert(1)'],
      ['entity-encoded data URL', '&#100;ata:text/html,x'],
      ['entity-encoded vbscript', '&#118;bscript:msgbox(1)'],
    ])('never stores an href a browser reads as a script URL (%s)', (_label, href) => {
      const out = sanitizeCommentHtml(`<a href="${href}">click</a>`)
      expect(out).toContain('click')
      const decoded = browserHref(out)
      if (decoded !== null) {
        expect(schemeOf(decoded)).not.toMatch(/^(javascript|data|vbscript):/)
      }
    })

    it.each([
      '<p>R&amp;D</p>',
      '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
      '<p>R&D 5 < 6&nbsp;x &amp;amp; &quot;q&quot;</p>',
      '<p><a href="https://example.org/?a=1&amp;b=2">x</a></p>',
      '<a href="&amp;#106;avascript:alert(1)">x</a>',
      '<a href="java&Tab;script:alert(1)">x</a>',
      '<span data-type="mention" data-label="A &quot;B&quot; &amp; C">@A</span>',
    ])('is idempotent: sanitizing its own output changes nothing (%s)', (html) => {
      const once = sanitizeCommentHtml(html)
      expect(sanitizeCommentHtml(once)).toBe(once)
    })
  })
  describe('reply quotes (data-comment-id on a blockquote)', () => {
    const id = '0b6f2f0e-6c1d-4c53-9a53-0d3f4f6f9a11'

    it('keeps data-comment-id on a blockquote', () => {
      const out = sanitizeCommentHtml(`<blockquote data-comment-id="${id}"><p>quoted</p></blockquote>`)
      expect(out).toBe(`<blockquote data-comment-id="${id}"><p>quoted</p></blockquote>`)
    })

    it('still strips every other attribute on the blockquote', () => {
      const out = sanitizeCommentHtml(
        `<blockquote data-comment-id="${id}" onclick="alert(1)" style="position:fixed" class="x" data-foo="bar" id="y"><p>q</p></blockquote>`,
      )
      expect(out).toBe(`<blockquote data-comment-id="${id}"><p>q</p></blockquote>`)
    })

    it('drops a data-comment-id value carrying markup or a script payload', () => {
      for (const bad of ['"><script>alert(1)</script>', 'javascript:alert(1)', '<img src=x onerror=alert(1)>', 'a b', '']) {
        const out = sanitizeCommentHtml(`<blockquote data-comment-id='${bad.replace(/'/g, '')}'><p>q</p></blockquote>`)
        expect(out).not.toMatch(/data-comment-id/)
        expect(out).not.toMatch(/<script|<img|javascript:/i)
        expect(out).toContain('<p>q</p>')
      }
    })

    it('drops data-comment-id on any tag but a blockquote', () => {
      const out = sanitizeCommentHtml(`<p data-comment-id="${id}">x</p><span data-comment-id="${id}">y</span>`)
      expect(out).not.toMatch(/data-comment-id/)
      expect(out).toContain('x')
      expect(out).toContain('y')
    })

    it('is idempotent on a quote', () => {
      const once = sanitizeCommentHtml(`<blockquote data-comment-id="${id}"><p><span data-type="mention" data-id="user:u1" data-label="Jo">@Jo</span></p></blockquote>`)
      expect(sanitizeCommentHtml(once)).toBe(once)
    })
  })

  describe('bill quotes (#1347)', () => {
    it('keeps only the first of a repeated attribute', () => {
      expect(sanitizeCommentHtml('<a href="https://a.example" href="https://b.example">x</a>')).toBe('<a href="https://a.example">x</a>')
    })

    it('judges a repeated quote attribute by its first copy, so a bad first copy keeps neither', () => {
      expect(sanitizeCommentHtml('<blockquote data-comment-id="bad<" data-comment-id="ok"><p>q</p></blockquote>')).toBe('<blockquote><p>q</p></blockquote>')
    })

    const quote = '<blockquote data-doc-id="9001" data-start="120" data-end="188" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced</p><p>Each county shall have a drop box.</p></blockquote>'

    it('keeps a bill quote\'s attributes on a blockquote', () => {
      expect(sanitizeCommentHtml(quote)).toBe(quote)
    })

    it('still strips every other attribute on the blockquote', () => {
      const out = sanitizeCommentHtml('<blockquote data-doc-id="9001" data-start="1" data-end="9" data-bill="HB 204" data-version="Introduced" onclick="alert(1)" style="x" class="y" data-foo="bar" title="t" id="i"><p>q</p></blockquote>')
      expect(out).toBe('<blockquote data-doc-id="9001" data-start="1" data-end="9" data-bill="HB 204" data-version="Introduced"><p>q</p></blockquote>')
    })

    it('drops all of a bill quote\'s attributes when its doc id or offsets are not valid', () => {
      const bad = [
        'data-doc-id="90 01" data-start="1" data-end="9" data-bill="HB 204"',
        'data-doc-id="javascript:alert(1)" data-start="1" data-end="9" data-bill="HB 204"',
        'data-doc-id="9001" data-start="9" data-end="1" data-bill="HB 204"',
        'data-doc-id="9001" data-start="4" data-end="4" data-bill="HB 204"',
        'data-doc-id="9001" data-start="-1" data-end="9" data-bill="HB 204"',
        'data-doc-id="9001" data-start="1.5" data-end="9" data-bill="HB 204"',
        'data-doc-id="9001" data-start="01" data-end="9" data-bill="HB 204"',
        'data-doc-id="9001" data-start="1" data-bill="HB 204"',
        'data-doc-id="9001" data-start="1" data-end="9"',
        'data-doc-id="9001" data-start="1" data-end="9" data-bill="&lt;b&gt;HB"',
        'data-start="1" data-end="9" data-bill="HB 204"',
      ]
      for (const attrs of bad) {
        const out = sanitizeCommentHtml(`<blockquote ${attrs} data-version="Introduced"><p>q</p></blockquote>`)
        expect(out).toBe('<blockquote><p>q</p></blockquote>')
      }
    })

    it('drops a version label carrying markup or a scheme, and keeps the rest of the quote', () => {
      for (const bad of ['javascript:alert(1)', '"><script>alert(1)</script>', '&lt;img src=x onerror=alert(1)&gt;', '']) {
        const out = sanitizeCommentHtml(`<blockquote data-doc-id="9001" data-start="1" data-end="9" data-bill="HB 204" data-version='${bad}'><p>q</p></blockquote>`)
        expect(out).toBe('<blockquote data-doc-id="9001" data-start="1" data-end="9" data-bill="HB 204"><p>q</p></blockquote>')
      }
    })

    it('drops a bill quote\'s attributes on any tag but a blockquote', () => {
      const out = sanitizeCommentHtml('<p data-doc-id="9001" data-start="1" data-end="9" data-bill="HB 204" data-version="Introduced">x</p>')
      expect(out).toBe('<p>x</p>')
    })

    it('is idempotent on a bill quote', () => {
      expect(sanitizeCommentHtml(sanitizeCommentHtml(quote))).toBe(quote)
    })

    const pdfQuote = '<blockquote data-doc-id="9002" data-page="3" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced, p. 3</p><p>Each county shall have a drop box.</p></blockquote>'

    it('keeps a PDF bill quote\'s page, and is idempotent on it (#1348)', () => {
      expect(sanitizeCommentHtml(pdfQuote)).toBe(pdfQuote)
      expect(sanitizeCommentHtml(sanitizeCommentHtml(pdfQuote))).toBe(pdfQuote)
    })

    it('drops a PDF bill quote\'s attributes when the page is not a positive integer, or comes with offsets', () => {
      for (const page of ['0', '-2', '1.5', 'x', 'javascript:alert(1)', '&lt;b&gt;1&lt;/b&gt;', '3&quot;&gt;&lt;script&gt;']) {
        const out = sanitizeCommentHtml(`<blockquote data-doc-id="9002" data-page="${page}" data-bill="HB 204"><p>q</p></blockquote>`)
        expect(out).toBe('<blockquote><p>q</p></blockquote>')
      }
      expect(sanitizeCommentHtml('<blockquote data-doc-id="9002" data-page="3" data-start="1" data-end="9" data-bill="HB 204"><p>q</p></blockquote>')).toBe('<blockquote><p>q</p></blockquote>')
    })

    it('drops data-page on any tag but a blockquote', () => {
      expect(sanitizeCommentHtml('<p data-page="3">x</p>')).toBe('<p>x</p>')
    })
  })
})
