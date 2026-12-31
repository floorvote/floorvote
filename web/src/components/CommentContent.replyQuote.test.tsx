// Posted reply quotes (#1344): a blockquote with data-comment-id keeps that
// attribute through the client's allow-list (mirroring the server's), and a plain
// click on the quote navigates in place to the quoted comment's #comment-… anchor.
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { CommentContent, sanitize } from './CommentContent'

const ID = '0b6f2f0e-6c1d-4c53-9a53-0d3f4f6f9a11'
const pill = '<span data-type="mention" data-id="user:u1" data-label="Aaron Greer">@Aaron Greer</span>'
const QUOTE = `<blockquote data-comment-id="${ID}"><p>${pill}</p><p>Notice should be thirty days.</p></blockquote><p>My answer.</p>`

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{`${loc.pathname}${loc.hash}`}</output>
}

function renderComment(content: string) {
  return render(
    <MemoryRouter initialEntries={['/XX/2027-regular-session/HB12']}>
      <Routes>
        <Route path="*" element={<><CommentContent content={content} /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  window.history.replaceState(null, '', '/XX/2027-regular-session/HB12')
})

describe('CommentContent allow-list, reply quotes', () => {
  it('keeps data-comment-id on a blockquote, with the mention pill inside it', () => {
    const { container } = renderComment(QUOTE)
    const quote = container.querySelector('blockquote')!
    expect(quote.getAttribute('data-comment-id')).toBe(ID)
    expect(quote.querySelector('span[data-type="mention"]')?.textContent).toBe('@Aaron Greer')
  })

  it('still strips other attributes on the blockquote', () => {
    const out = sanitize(`<blockquote data-comment-id="${ID}" onclick="alert(1)" style="position:fixed" class="x" data-foo="bar" id="y"><p>q</p></blockquote>`)
    const quote = new DOMParser().parseFromString(out, 'text/html').querySelector('blockquote')!
    expect(quote.getAttributeNames()).toEqual(['data-comment-id'])
  })

  it('drops a data-comment-id value carrying markup or a script payload', () => {
    for (const bad of ['"><script>alert(1)</script>', 'javascript:alert(1)', '<img src=x onerror=alert(1)>', 'a b']) {
      const out = sanitize(`<blockquote data-comment-id='${bad.replace(/'/g, '')}'><p>q</p></blockquote>`)
      expect(out).not.toMatch(/data-comment-id/)
      expect(out).not.toMatch(/<script|<img|javascript:/i)
    }
  })

  it('drops data-comment-id on any tag but a blockquote', () => {
    expect(sanitize(`<p data-comment-id="${ID}">x</p><span data-comment-id="${ID}">y</span>`)).not.toMatch(/data-comment-id/)
  })
})

describe('CommentContent, clicking a posted reply quote', () => {
  it('navigates in place to the quoted comment', () => {
    const { container } = renderComment(QUOTE)
    fireEvent.click(container.querySelector('blockquote p:last-of-type')!)
    expect(screen.getByTestId('where').textContent).toBe(`/XX/2027-regular-session/HB12#comment-${ID}`)
  })

  it('navigates when the click lands on the mention pill in the quote', () => {
    renderComment(QUOTE)
    fireEvent.click(screen.getByText('@Aaron Greer'))
    expect(screen.getByTestId('where').textContent).toBe(`/XX/2027-regular-session/HB12#comment-${ID}`)
  })

  it('navigates from the keyboard: Tab reaches the go-to control and Enter follows it', async () => {
    const user = userEvent.setup()
    renderComment(QUOTE)
    await user.tab()
    expect(document.activeElement?.textContent).toBe('Go to comment')
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('where').textContent).toBe(`/XX/2027-regular-session/HB12#comment-${ID}`)
  })

  it('does nothing for a click outside the quote', () => {
    renderComment(QUOTE)
    fireEvent.click(screen.getByText('My answer.'))
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12')
  })

  it('does nothing for a plain blockquote (no data-comment-id) and keeps it unfocusable', () => {
    const { container } = renderComment('<blockquote><p>Typed quote.</p></blockquote>')
    fireEvent.click(screen.getByText('Typed quote.'))
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12')
    expect(container.querySelector('blockquote')!.hasAttribute('tabindex')).toBe(false)
  })

  it('keeps a modified click (new tab, selection) from navigating', () => {
    const { container } = renderComment(QUOTE)
    const target = container.querySelector('blockquote p:last-of-type')!
    fireEvent.click(target, { metaKey: true })
    fireEvent.click(target, { shiftKey: true })
    fireEvent.click(target, { button: 1 })
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12')
  })

  it('lets a link inside the quote keep its own behavior', () => {
    const { container } = renderComment(`<blockquote data-comment-id="${ID}"><p><a href="https://elsewhere.example/x" target="_blank">a link</a></p></blockquote>`)
    fireEvent.click(container.querySelector('a')!)
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12')
  })

  it('does not navigate when a click selects text in the quote', () => {
    const { container } = renderComment(QUOTE)
    const text = container.querySelector('blockquote p:last-of-type')!.firstChild!
    window.getSelection()!.setBaseAndExtent(text, 0, text, 6)
    fireEvent.click(container.querySelector('blockquote p:last-of-type')!)
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12')
    window.getSelection()!.removeAllRanges()
  })

  it('renders without a router and a click does nothing', () => {
    const { container } = render(<CommentContent content={QUOTE} />)
    expect(() => fireEvent.click(container.querySelector('blockquote')!)).not.toThrow()
  })
})
