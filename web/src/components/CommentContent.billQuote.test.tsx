// Posted bill quotes (#1347): a blockquote carrying the passage's document and
// offsets keeps those attributes through the client's allow-list (mirroring the
// server's), wears the Honey citation styling, and a plain click opens the bill
// text panel at the passage through its hash, #text-{docId}:{start}-{end}. Inside
// a reply quote it shows as a small chip. Invented bill and text.
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { CommentContent, sanitize } from './CommentContent'
import { color } from '../styles/tokens'

const BILL_QUOTE = '<blockquote data-doc-id="9001" data-start="120" data-end="188" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced</p><p>Each county shall have at least one drop box for ballots.</p></blockquote>'
const COMMENT = `${BILL_QUOTE}<p>This is the part I worry about.</p>`
const pill = '<span data-type="mention" data-id="user:u1" data-label="Aaron Greer">@Aaron Greer</span>'
const REPLY_ID = '0b6f2f0e-6c1d-4c53-9a53-0d3f4f6f9a11'
const REPLY = `<blockquote data-comment-id="${REPLY_ID}"><p>${pill}</p>${BILL_QUOTE}<p>This is the part I worry about.</p></blockquote><p>Agreed.</p>`

function Where() {
  const loc = useLocation()
  return <><output data-testid="where">{`${loc.pathname}${loc.hash}`}</output><output data-testid="state">{JSON.stringify(loc.state)}</output></>
}

function renderComment(content: string, currentBill?: string) {
  return render(
    <MemoryRouter initialEntries={['/XX/2027-regular-session/HB204']}>
      <Routes>
        <Route path="*" element={<><CommentContent content={content} currentBill={currentBill} /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  )
}

const where = () => screen.getByTestId('where').textContent

beforeEach(() => {
  window.history.replaceState(null, '', '/XX/2027-regular-session/HB204')
})

describe('CommentContent allow-list, bill quotes', () => {
  it('keeps a bill quote\'s attributes on a blockquote', () => {
    const quote = new DOMParser().parseFromString(sanitize(BILL_QUOTE), 'text/html').querySelector('blockquote')!
    expect(quote.getAttributeNames()).toEqual(['data-doc-id', 'data-start', 'data-end', 'data-bill', 'data-version'])
    expect(quote.getAttribute('data-bill')).toBe('HB 204')
  })

  it('still strips every other attribute on the blockquote', () => {
    const out = sanitize('<blockquote data-doc-id="9001" data-start="1" data-end="9" data-bill="HB 204" data-version="Introduced" onclick="alert(1)" style="position:fixed" class="x" data-foo="bar" id="y"><p>q</p></blockquote>')
    const quote = new DOMParser().parseFromString(out, 'text/html').querySelector('blockquote')!
    expect(quote.getAttributeNames()).toEqual(['data-doc-id', 'data-start', 'data-end', 'data-bill', 'data-version'])
  })

  it('drops all of a bill quote\'s attributes when its doc id or offsets are not valid', () => {
    for (const attrs of [
      'data-doc-id="javascript:alert(1)" data-start="1" data-end="9" data-bill="HB 204"',
      'data-doc-id="9001" data-start="9" data-end="1" data-bill="HB 204"',
      'data-doc-id="9001" data-start="x" data-end="9" data-bill="HB 204"',
      'data-doc-id="9001" data-start="1" data-end="9" data-bill="<b>HB</b>"',
      'data-doc-id="9001" data-end="9" data-bill="HB 204"',
    ]) {
      const out = sanitize(`<blockquote ${attrs} data-version="Introduced"><p>q</p></blockquote>`)
      expect(out).toBe('<blockquote><p>q</p></blockquote>')
    }
  })

  it('drops a version label carrying markup or a scheme', () => {
    for (const bad of ['javascript:alert(1)', '"><script>alert(1)</script>', '<img src=x onerror=alert(1)>']) {
      const out = sanitize(`<blockquote data-doc-id="9001" data-start="1" data-end="9" data-bill="HB 204" data-version='${bad.replace(/'/g, '')}'><p>q</p></blockquote>`)
      expect(out).not.toMatch(/data-version|<script|<img|javascript:/i)
      expect(out).toContain('data-doc-id="9001"')
    }
  })

  it('drops a bill quote\'s attributes on any tag but a blockquote', () => {
    expect(sanitize('<p data-doc-id="9001" data-start="1" data-end="9" data-bill="HB 204">x</p>')).toBe('<p>x</p>')
  })
})

describe('CommentContent allow-list, PDF bill quotes (#1348)', () => {
  const PDF_QUOTE = '<blockquote data-doc-id="9002" data-page="3" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced, p. 3</p><p>Each county shall have a drop box.</p></blockquote>'

  it('keeps data-page', () => {
    const quote = new DOMParser().parseFromString(sanitize(PDF_QUOTE), 'text/html').querySelector('blockquote')!
    expect(quote.getAttributeNames()).toEqual(['data-doc-id', 'data-page', 'data-bill', 'data-version'])
  })

  it('drops a non-integer or non-positive page, a markup or javascript: payload, or a page with offsets', () => {
    for (const page of ['0', '-1', '2.5', 'abc', 'javascript:alert(1)', '<img src=x onerror=alert(1)>', '3"><script>alert(1)</script>']) {
      const out = sanitize(`<blockquote data-doc-id="9002" data-page='${page.replace(/'/g, '')}' data-bill="HB 204"><p>q</p></blockquote>`)
      expect(out, page).toBe('<blockquote><p>q</p></blockquote>')
    }
    expect(sanitize('<blockquote data-doc-id="9002" data-page="3" data-start="1" data-end="9" data-bill="HB 204"><p>q</p></blockquote>')).toBe('<blockquote><p>q</p></blockquote>')
  })

  it('drops data-page on any tag but a blockquote', () => {
    expect(sanitize('<p data-page="3">x</p>')).toBe('<p>x</p>')
  })
})

describe('CommentContent, a posted bill quote', () => {
  it('wears the Honey citation styling, from tokens', () => {
    const { container } = renderComment(COMMENT)
    const css = container.querySelector('style')!.textContent!
    const rule = css.slice(css.indexOf('blockquote[data-doc-id]'))
    expect(rule).toContain(color.claimUnderline)
    expect(rule).toContain(color.claimHoverBg)
    expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  })

  it('opens the bill text at its passage on a plain click', () => {
    renderComment(COMMENT)
    fireEvent.click(screen.getByText('Each county shall have at least one drop box for ballots.'))
    expect(where()).toBe('/XX/2027-regular-session/HB204#text-9001:120-188')
  })

  it('is a link for the keyboard, and Enter opens the passage', () => {
    const { container } = renderComment(COMMENT)
    const quote = container.querySelector('blockquote')!
    expect(quote.getAttribute('tabindex')).toBe('0')
    expect(quote.getAttribute('role')).toBe('link')
    fireEvent.keyDown(quote, { key: 'Enter' })
    expect(where()).toBe('/XX/2027-regular-session/HB204#text-9001:120-188')
  })

  it('does nothing on a modified click, or a click outside it', () => {
    renderComment(COMMENT)
    fireEvent.click(screen.getByText('Each county shall have at least one drop box for ballots.'), { metaKey: true })
    fireEvent.click(screen.getByText('This is the part I worry about.'))
    expect(where()).toBe('/XX/2027-regular-session/HB204')
  })

  it('opens nothing for a blockquote whose bill quote attributes were dropped', () => {
    const { container } = renderComment('<blockquote data-doc-id="9001" data-start="9" data-end="1" data-bill="HB 204"><p>q</p></blockquote>')
    fireEvent.click(screen.getByText('q'))
    expect(where()).toBe('/XX/2027-regular-session/HB204')
    expect(container.querySelector('blockquote')!.hasAttribute('tabindex')).toBe(false)
  })
})

describe('CommentContent, a posted PDF bill quote (#1348)', () => {
  const PDF_QUOTE = '<blockquote data-doc-id="9002" data-page="3" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced, p. 3</p><p>Each county shall have a drop box.</p></blockquote>'
  const state = () => JSON.parse(screen.getByTestId('state').textContent || 'null')

  it('opens the PDF at its page on a plain click, handing the page its quoted text to show above it', () => {
    renderComment(`${PDF_QUOTE}<p>Worrying.</p>`)
    fireEvent.click(screen.getByText('Each county shall have a drop box.'))
    expect(where()).toBe('/XX/2027-regular-session/HB204#text-9002:p3')
    expect(state()).toEqual({ billQuote: { text: 'Each county shall have a drop box.' } })
  })

  it('opens on Enter, from the keyboard, and is a link', () => {
    const { container } = renderComment(PDF_QUOTE)
    const quote = container.querySelector('blockquote')!
    expect(quote.getAttribute('role')).toBe('link')
    fireEvent.keyDown(quote, { key: 'Enter' })
    expect(where()).toBe('/XX/2027-regular-session/HB204#text-9002:p3')
  })

  it('wears the same Honey styling as an HTML bill quote, and its header names the version and the page', () => {
    const { container } = renderComment(PDF_QUOTE, 'HB 204')
    expect(header(container).textContent).toBe('From the bill text (Introduced, p. 3)')
    expect(container.querySelector('[data-bill-chip]')).toBeNull()
  })

  it('shows a PDF quote from another bill with its chip, the version, and the page', () => {
    const { container } = renderComment(PDF_QUOTE, 'SB 88')
    expect(header(container).textContent).toBe('From the bill text of HB 204 (Introduced, p. 3)')
    expect(container.querySelector('[data-bill-chip]')!.textContent).toBe('HB 204')
  })

  it('shows only the page when a PDF quote was stored with no version', () => {
    const { container } = renderComment('<blockquote data-doc-id="9002" data-page="3" data-bill="HB 204"><p>HB 204, p. 3</p><p>q</p></blockquote>', 'HB 204')
    expect(header(container).textContent).toBe('From the bill text (p. 3)')
  })

  it('hands an HTML quote\'s click no text: the panel highlights it itself', () => {
    renderComment(COMMENT)
    fireEvent.click(screen.getByText('Each county shall have at least one drop box for ballots.'))
    expect(state()).toBeNull()
  })

  it('opens nothing for a PDF quote whose page was dropped by the sanitizer', () => {
    renderComment('<blockquote data-doc-id="9002" data-page="0" data-bill="HB 204"><p>q</p></blockquote>')
    fireEvent.click(screen.getByText('q'))
    expect(where()).toBe('/XX/2027-regular-session/HB204')
  })

  it('shows a PDF quote inside a reply quote as a chip that opens its page', () => {
    renderComment(`<blockquote data-comment-id="${REPLY_ID}"><p>${pill}</p>${PDF_QUOTE}<p>Agreed.</p></blockquote>`)
    fireEvent.click(screen.getByText('HB 204, Introduced, p. 3'))
    expect(where()).toBe('/XX/2027-regular-session/HB204#text-9002:p3')
  })
})

describe('CommentContent, a bill quote inside a reply quote', () => {
  it('shows as a chip: its label stays and its passage is hidden', () => {
    const { container } = renderComment(REPLY)
    const chip = container.querySelector('blockquote[data-comment-id] blockquote[data-doc-id]')!
    const [label, passage] = Array.from(chip.querySelectorAll(':scope > p'))
    expect(label.textContent).toBe('HB 204, Introduced')
    expect(getComputedStyle(passage).display).toBe('none')
    expect(getComputedStyle(label).display).not.toBe('none')
    expect(getComputedStyle(chip).display).toBe('inline-block')
  })

  it('opens the passage when the chip is clicked, not the quoted comment', () => {
    renderComment(REPLY)
    fireEvent.click(screen.getByText('HB 204, Introduced'))
    expect(where()).toBe('/XX/2027-regular-session/HB204#text-9001:120-188')
  })

  it('still goes to the quoted comment from the rest of the reply quote', () => {
    renderComment(REPLY)
    fireEvent.click(screen.getAllByText('This is the part I worry about.')[0])
    expect(where()).toBe(`/XX/2027-regular-session/HB204#comment-${REPLY_ID}`)
  })
})

// The header is made when the comment is shown, from data-bill and data-version, so an old stored quote shows it too.
const header = (container: HTMLElement) => container.querySelector('blockquote[data-doc-id] > p:first-child') as HTMLElement

describe('CommentContent, a posted bill quote header', () => {
  it('reads "From the bill text (<version>)", with no bill number, on the quote\'s own bill page', () => {
    const { container } = renderComment(COMMENT, 'HB 204')
    expect(header(container).textContent).toBe('From the bill text (Introduced)')
    expect(container.querySelector('[data-bill-chip]')).toBeNull()
  })

  it('matches the page\'s bill by number, ignoring case and spacing', () => {
    const { container } = renderComment(COMMENT, 'hb  204')
    expect(header(container).textContent).toBe('From the bill text (Introduced)')
  })

  it('shows a bill chip beside the version when the quote is from a different bill', () => {
    const { container } = renderComment(COMMENT, 'SB 88')
    expect(header(container).textContent).toBe('From the bill text of HB 204 (Introduced)')
    expect(container.querySelector('[data-bill-chip]')!.textContent).toBe('HB 204')
  })

  it('shows the chip when no current bill is known', () => {
    const { container } = renderComment(COMMENT)
    expect(container.querySelector('[data-bill-chip]')!.textContent).toBe('HB 204')
  })

  it('leaves out the version, and the parentheses, for an older quote stored without one', () => {
    const old = '<blockquote data-doc-id="9001" data-start="120" data-end="188" data-bill="HB 204"><p>HB 204</p><p>Each county shall have a drop box.</p></blockquote>'
    const { container } = renderComment(old, 'HB 204')
    expect(header(container).textContent).toBe('From the bill text')
  })

  it('still shows the quoted passage, and keeps the stored header out of the page', () => {
    const { container } = renderComment(COMMENT, 'HB 204')
    expect(container.textContent).toContain('Each county shall have at least one drop box for ballots.')
    expect(container.textContent).not.toContain('HB 204, Introduced')
  })

  it('leaves the stored comment as it was (the header is made at render time)', () => {
    expect(sanitize(BILL_QUOTE)).toContain('<p>HB 204, Introduced</p>')
  })

  it('does not touch a blockquote whose bill quote attributes were dropped', () => {
    const { container } = renderComment('<blockquote data-doc-id="9001" data-start="9" data-end="1" data-bill="HB 204"><p>HB 204, Introduced</p><p>q</p></blockquote>', 'HB 204')
    expect(container.querySelector('blockquote > p:first-child')!.textContent).toBe('HB 204, Introduced')
  })

  it('keeps the quote opening its passage on a click of the header', () => {
    const { container } = renderComment(COMMENT, 'HB 204')
    fireEvent.click(header(container))
    expect(where()).toBe('/XX/2027-regular-session/HB204#text-9001:120-188')
  })

  it('keeps a bill quote inside a reply quote as a chip with its stored label', () => {
    const { container } = renderComment(REPLY, 'HB 204')
    const chip = container.querySelector('blockquote[data-comment-id] blockquote[data-doc-id] > p:first-child')!
    expect(chip.textContent).toBe('HB 204, Introduced')
  })

  it('makes the header again when the comment changes', () => {
    const { container, rerender } = renderComment(COMMENT, 'HB 204')
    rerender(
      <MemoryRouter initialEntries={['/XX/2027-regular-session/HB204']}>
        <CommentContent content={COMMENT.replace('Introduced', 'Enrolled').replace('Introduced', 'Enrolled')} currentBill="HB 204" />
      </MemoryRouter>,
    )
    expect(header(container).textContent).toBe('From the bill text (Enrolled)')
  })
})

describe('CommentContent, whether a bill quote is from the page\'s own bill', () => {
  const quoteOf = (bill: string) => `<blockquote data-doc-id="9001" data-start="120" data-end="188" data-bill="${bill}" data-version="Introduced"><p>x</p><p>Words.</p></blockquote>`
  it.each([
    ['HB 0204', 'HB 204'],
    ['HB204', 'HB 204'],
    ['hb  204', 'HB 204'],
    ['SB 100', 'SB 0100'],
    ['HB 1-2', 'hb 0001-2'],
  ])('treats %s and %s as the same bill', (stored, page) => {
    const { container } = renderComment(quoteOf(stored), page)
    expect(header(container).textContent).toBe('From the bill text (Introduced)')
  })
  it('treats a page number with a character a stored label would drop as the same bill', () => {
    const { container } = renderComment(quoteOf('HB 204'), 'HB 204*')
    expect(container.querySelector('[data-bill-chip]')).toBeNull()
  })
  it.each([
    ['HB 1-2', 'HB 12'],
    ['HR 2.1', 'HR 21'],
    ['HB 12', 'HB 1-2'],
    ['HB 204', 'H.B. 204'],
  ])('does not take %s for %s: punctuation between digits and letters counts', (stored, page) => {
    const { container } = renderComment(quoteOf(stored), page)
    expect(container.querySelector('[data-bill-chip]')).not.toBeNull()
  })
  it('still tells HB 204 from HB 2040, SB 204, and HB 24', () => {
    for (const page of ['HB 2040', 'SB 204', 'HB 24']) {
      const { container, unmount } = renderComment(quoteOf('HB 204'), page)
      expect(container.querySelector('[data-bill-chip]')).not.toBeNull()
      unmount()
    }
  })
})
