// A bill quote (#1347, #1348) inside the collapsing reply quote (#1345): the
// two features share one component, so these pin the seams between them.
// jsdom does no layout, so overflow is stubbed on the prototype. Invented bill.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { CommentContent } from './CommentContent'

const HERE = '/XX/2027-regular-session/HB204'
const ID = '0b6f2f0e-6c1d-4c53-9a53-0d3f4f6f9a11'
const pill = '<span data-type="mention" data-id="user:u1" data-label="Aaron Greer">@Aaron Greer</span>'
const HTML_QUOTE = '<blockquote data-doc-id="9001" data-start="120" data-end="188" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced</p><p>Each county shall have at least one drop box for ballots.</p></blockquote>'
const PDF_QUOTE = '<blockquote data-doc-id="9002" data-page="3" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced, p. 3</p><p>Ballots are due by the close of polls.</p></blockquote>'
const reply = (quote: string) => `<blockquote data-comment-id="${ID}"><p>${pill}</p><p>I read this differently than you do, and here is why at some length.</p>${quote}</blockquote><p>Agreed.</p>`

function Where() {
  const loc = useLocation()
  return <><output data-testid="where">{`${loc.pathname}${loc.hash}`}</output><output data-testid="state">{JSON.stringify(loc.state)}</output></>
}
function renderComment(content: string) {
  return render(
    <MemoryRouter initialEntries={[HERE]}>
      <Routes><Route path="*" element={<><CommentContent content={content} /><Where /></>} /></Routes>
    </MemoryRouter>,
  )
}
const where = () => screen.getByTestId('where').textContent

function stubLayout(overflowing: boolean) {
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => (overflowing ? 90 : 24) })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 24 })
}
function media(hoverNone: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('hover: none') ? hoverNone : false,
    media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}
const baseMatchMedia = window.matchMedia

beforeEach(() => {
  window.history.replaceState(null, '', HERE)
  stubLayout(true)
  media(false)
})
afterEach(() => {
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight
  window.matchMedia = baseMatchMedia
})

describe('a bill quote with no reply quote', () => {
  it('is still a keyboard link: focusable, role link, titled, and Enter opens the passage', async () => {
    const { container } = renderComment(`${HTML_QUOTE}<p>My worry.</p>`)
    const q = container.querySelector('blockquote[data-doc-id]') as HTMLElement
    expect(q.tabIndex).toBe(0)
    expect(q.getAttribute('role')).toBe('link')
    expect(q.title).toBe('Open this passage in the bill text')
    await userEvent.tab()
    expect(document.activeElement).toBe(q)
    await userEvent.keyboard('{Enter}')
    expect(where()).toBe(`${HERE}#text-9001:120-188`)
  })

  it('keeps a PDF quote keyboard-reachable too, and hands over its text', async () => {
    const { container } = renderComment(`${PDF_QUOTE}<p>My worry.</p>`)
    const q = container.querySelector('blockquote[data-doc-id]') as HTMLElement
    expect(q.tabIndex).toBe(0)
    await userEvent.tab()
    await userEvent.keyboard('{Enter}')
    expect(where()).toBe(`${HERE}#text-9002:p3`)
    expect(screen.getByTestId('state').textContent).toContain('Ballots are due by the close of polls.')
  })
})

describe('a bill quote inside a reply quote', () => {
  it('is a keyboard link while the reply quote gets no tab stop of its own', () => {
    const { container } = renderComment(reply(HTML_QUOTE))
    const outer = container.querySelector('blockquote[data-comment-id]') as HTMLElement
    const chip = outer.querySelector('blockquote[data-doc-id]') as HTMLElement
    expect(chip.tabIndex).toBe(0)
    expect(chip.getAttribute('role')).toBe('link')
    expect(outer.hasAttribute('tabindex')).toBe(false)
    expect(outer.getAttribute('role')).toBe('group')
  })

  it('puts the go-to button on the reply quote only, never inside a bill quote', () => {
    const { container } = renderComment(reply(HTML_QUOTE + PDF_QUOTE))
    expect(container.querySelectorAll('button.reply-quote-go')).toHaveLength(1)
    expect(container.querySelectorAll('blockquote[data-doc-id] button')).toHaveLength(0)
    expect(container.querySelector('blockquote[data-comment-id] > button.reply-quote-go')).not.toBeNull()
  })

  it('leaves a lone bill quote with no go-to button and no reply-quote class', () => {
    const { container } = renderComment(HTML_QUOTE)
    expect(container.querySelector('button')).toBeNull()
    expect(container.querySelector('.reply-quote')).toBeNull()
  })

  it('renders a PDF bill quote as a chip that opens its page and hands over its text', () => {
    const { container } = renderComment(reply(PDF_QUOTE))
    const chip = container.querySelector('blockquote[data-comment-id] blockquote[data-page]') as HTMLElement
    expect(chip).not.toBeNull()
    const [label, passage] = Array.from(chip.querySelectorAll(':scope > p'))
    expect(getComputedStyle(chip).display).toBe('inline-block')
    expect(getComputedStyle(passage).display).toBe('none')
    expect(getComputedStyle(label).display).not.toBe('none')
    fireEvent.click(label)
    expect(where()).toBe(`${HERE}#text-9002:p3`)
    expect(screen.getByTestId('state').textContent).toContain('Ballots are due by the close of polls.')
  })

  it('opens the passage on Enter from the chip, not the quoted comment', async () => {
    renderComment(reply(HTML_QUOTE))
    const chip = screen.getByRole('link', { name: /HB 204, Introduced/ })
    chip.focus()
    await userEvent.keyboard('{Enter}')
    expect(where()).toBe(`${HERE}#text-9001:120-188`)
  })

  it('counts toward the reply quote overflowing, so a collapsed quote can hide it', () => {
    stubLayout(true)
    const { container } = renderComment(reply(HTML_QUOTE))
    const outer = container.querySelector('blockquote[data-comment-id]') as HTMLElement
    expect(outer.getAttribute('data-overflow')).toBe('true')
    expect(outer.getAttribute('data-expanded')).toBe('false')
  })
})

describe('a chip inside a collapsed reply quote, without hover (touch)', () => {
  beforeEach(() => media(true))

  it('opens the reply quote on the first tap and the passage on the second', () => {
    const { container } = renderComment(reply(HTML_QUOTE))
    const outer = container.querySelector('blockquote[data-comment-id]') as HTMLElement
    const label = screen.getByText('HB 204, Introduced')
    fireEvent.click(label)
    expect(outer.getAttribute('data-expanded')).toBe('true')
    expect(where()).toBe(HERE)
    fireEvent.click(label)
    expect(where()).toBe(`${HERE}#text-9001:120-188`)
  })

  it('does the same for a PDF chip, handing over the text only on the second tap', () => {
    renderComment(reply(PDF_QUOTE))
    const label = screen.getByText('HB 204, Introduced, p. 3')
    fireEvent.click(label)
    expect(where()).toBe(HERE)
    expect(screen.getByTestId('state').textContent).toBe('null')
    fireEvent.click(label)
    expect(where()).toBe(`${HERE}#text-9002:p3`)
    expect(screen.getByTestId('state').textContent).toContain('Ballots are due')
  })

  it('opens the passage on the first tap when the reply quote fits and is not collapsible', () => {
    stubLayout(false)
    renderComment(reply(HTML_QUOTE))
    fireEvent.click(screen.getByText('HB 204, Introduced'))
    expect(where()).toBe(`${HERE}#text-9001:120-188`)
  })

  it('closes the reply quote again when the reader taps elsewhere', () => {
    const { container } = renderComment(reply(HTML_QUOTE))
    const outer = container.querySelector('blockquote[data-comment-id]') as HTMLElement
    fireEvent.click(screen.getByText('HB 204, Introduced'))
    expect(outer.getAttribute('data-expanded')).toBe('true')
    fireEvent.click(screen.getByText('Agreed.'))
    expect(outer.getAttribute('data-expanded')).toBe('false')
  })

  it('still takes two taps on the rest of the reply quote and goes to the comment', () => {
    renderComment(reply(HTML_QUOTE))
    const text = screen.getByText(/I read this differently/)
    fireEvent.click(text)
    expect(where()).toBe(HERE)
    fireEvent.click(text)
    expect(where()).toBe(`${HERE}#comment-${ID}`)
  })
})

describe('a chip inside a reply quote, with hover', () => {
  it('opens the passage on the first click', () => {
    renderComment(reply(HTML_QUOTE))
    fireEvent.click(screen.getByText('HB 204, Introduced'))
    expect(where()).toBe(`${HERE}#text-9001:120-188`)
  })
})
