// Reply quotes collapse to a preview, open on hover or focus, and take a second
// tap on touch (#1345). jsdom does no layout, so the overflow check reads
// scrollHeight and clientHeight, which these tests define on the prototype.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { CommentContent } from './CommentContent'
import { color } from '../styles/tokens'

const ID = '0b6f2f0e-6c1d-4c53-9a53-0d3f4f6f9a11'
const HERE = '/XX/2027-regular-session/HB12'
const GO = `${HERE}#comment-${ID}`
const pill = '<span data-type="mention" data-id="user:u1" data-label="Aaron Greer">@Aaron Greer</span>'
const LONG = `<blockquote data-comment-id="${ID}"><p>${pill}</p><p>Notice should be thirty days, and the agency should publish each notice online before any hearing is held.</p></blockquote><p>My answer.</p>`

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{`${loc.pathname}${loc.hash}`}</output>
}

function renderComment(content: string, extra: { knownCommentIds?: ReadonlySet<string> } = {}) {
  return render(
    <MemoryRouter initialEntries={[HERE]}>
      <Routes>
        <Route path="*" element={<><CommentContent content={content} {...extra} /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  )
}
const quoteIn = (c: HTMLElement) => c.querySelector('blockquote') as HTMLElement
const where = () => screen.getByTestId('where').textContent

/** Make every element measure as holding more than its box shows (or not). */
function stubLayout(overflowing: boolean) {
  const proto = HTMLElement.prototype
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: () => (overflowing ? 60 : 24) })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => 24 })
}
function unstubLayout() {
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight
}
function media(opts: { hoverNone?: boolean; reduced?: boolean }) {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('hover: none') ? !!opts.hoverNone : q.includes('prefers-reduced-motion') ? !!opts.reduced : false,
    media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}
const baseMatchMedia = window.matchMedia

beforeEach(() => {
  window.history.replaceState(null, '', HERE)
  stubLayout(true)
  media({})
})
afterEach(() => {
  unstubLayout()
  window.matchMedia = baseMatchMedia
})

describe('collapsed by default', () => {
  it('collapses a reply quote and leaves a plain blockquote in full', () => {
    const { container } = renderComment(`${LONG}<blockquote><p>Typed quote that is long.</p></blockquote>`)
    const [reply, plain] = Array.from(container.querySelectorAll('blockquote')) as HTMLElement[]
    expect(reply.classList.contains('reply-quote')).toBe(true)
    expect(reply.getAttribute('data-expanded')).toBe('false')
    expect(plain.classList.contains('reply-quote')).toBe(false)
    expect(plain.hasAttribute('data-expanded')).toBe(false)
    expect(plain.hasAttribute('tabindex')).toBe(false)
    expect(plain.hasAttribute('role')).toBe(false)
    expect(plain.style.maxHeight).toBe('')
  })

  it('shows the fade hook only on a quote that overflows its one line', () => {
    const { container } = renderComment(LONG)
    expect(quoteIn(container).getAttribute('data-overflow')).toBe('true')
  })

  it('styles the fade and the collapsed height in CSS keyed on those attributes', () => {
    const { container } = renderComment(LONG)
    const css = container.querySelector('style')!.textContent!
    expect(css).toMatch(/\.reply-quote\[data-overflow="true"\]\[data-expanded="false"\]::after\s*{[^}]*linear-gradient/)
    expect(css).toMatch(/\.reply-quote\[data-expanded="false"\]\s*{[^}]*max-height/)
  })
})

describe('hover and focus', () => {
  it('opens on hover to its full height and closes on leave', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    expect(q.getAttribute('data-expanded')).toBe('true')
    expect(q.getAttribute('aria-expanded')).toBe('true')
    expect(q.style.maxHeight).toBe('60px')
    fireEvent.mouseOut(q, { relatedTarget: document.body })
    expect(q.getAttribute('data-expanded')).toBe('false')
    expect(q.getAttribute('aria-expanded')).toBe('false')
    expect(q.style.maxHeight).toBe('')
  })

  it('stays open while the pointer moves between parts of the quote', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    fireEvent.mouseOut(q.querySelector('p')!, { relatedTarget: q.querySelector('p:last-child') })
    expect(q.getAttribute('data-expanded')).toBe('true')
  })

  it('opens on focus and closes on blur', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.focus(q)
    expect(q.getAttribute('data-expanded')).toBe('true')
    fireEvent.blur(q, { relatedTarget: document.body })
    expect(q.getAttribute('data-expanded')).toBe('false')
  })

  it('stays open when the pointer leaves but the quote still has focus, and the reverse', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.focus(q)
    fireEvent.mouseOver(q)
    fireEvent.mouseOut(q, { relatedTarget: document.body })
    expect(q.getAttribute('data-expanded')).toBe('true')
    fireEvent.mouseOver(q)
    fireEvent.blur(q, { relatedTarget: document.body })
    expect(q.getAttribute('data-expanded')).toBe('true')
    fireEvent.mouseOut(q, { relatedTarget: document.body })
    expect(q.getAttribute('data-expanded')).toBe('false')
  })

  it('does nothing on hover for a plain blockquote', () => {
    const { container } = renderComment('<blockquote><p>Typed.</p></blockquote>')
    fireEvent.mouseOver(quoteIn(container))
    expect(quoteIn(container).hasAttribute('data-expanded')).toBe(false)
  })
})

describe('motion', () => {
  it('eases the height over about a quarter second', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    expect(q.style.transition).toMatch(/max-height 250ms/)
  })

  it('applies no transition under prefers-reduced-motion', () => {
    media({ reduced: true })
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    expect(q.getAttribute('data-expanded')).toBe('true')
    expect(q.style.transition).toBe('none')
    fireEvent.mouseOut(q, { relatedTarget: document.body })
    expect(q.style.transition).toBe('none')
  })

  it('also turns the transition off in CSS under prefers-reduced-motion', () => {
    const { container } = renderComment(LONG)
    expect(container.querySelector('style')!.textContent).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*{[^}]*\.reply-quote[^}]*transition:\s*none/)
  })
})

describe('without hover (touch)', () => {
  beforeEach(() => media({ hoverNone: true }))

  it('expands on the first tap and navigates on the second', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.click(q.querySelector('p:last-child')!)
    expect(q.getAttribute('data-expanded')).toBe('true')
    expect(where()).toBe(HERE)
    fireEvent.click(q.querySelector('p:last-child')!)
    expect(where()).toBe(GO)
  })

  it('takes a tap on the mention pill as a tap on the quote', () => {
    const { container } = renderComment(LONG)
    fireEvent.click(screen.getByText('@Aaron Greer'))
    expect(quoteIn(container).getAttribute('data-expanded')).toBe('true')
    expect(where()).toBe(HERE)
    fireEvent.click(screen.getByText('@Aaron Greer'))
    expect(where()).toBe(GO)
  })

  it('does not expand on the hover and focus a tap emulates', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    fireEvent.focus(q)
    expect(q.getAttribute('data-expanded')).toBe('false')
    fireEvent.click(q)
    expect(q.getAttribute('data-expanded')).toBe('true')
    expect(where()).toBe(HERE)
  })

  it('collapses again when the reader taps elsewhere', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.click(q)
    expect(q.getAttribute('data-expanded')).toBe('true')
    fireEvent.click(screen.getByText('My answer.'))
    expect(q.getAttribute('data-expanded')).toBe('false')
    fireEvent.click(q)
    expect(where()).toBe(HERE)
  })

  it('navigates on the first tap of a quote that fits on one line', () => {
    stubLayout(false)
    const { container } = renderComment(LONG)
    fireEvent.click(quoteIn(container))
    expect(where()).toBe(GO)
  })

  it('also takes Enter as first expand, then navigate', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.keyDown(q, { key: 'Enter' })
    expect(q.getAttribute('data-expanded')).toBe('true')
    expect(where()).toBe(HERE)
    fireEvent.keyDown(q, { key: 'Enter' })
    expect(where()).toBe(GO)
  })
})

describe('with hover', () => {
  it('navigates on the first click, the quote being open already', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    fireEvent.click(q.querySelector('p:last-child')!)
    expect(where()).toBe(GO)
  })

  it('reaches the quote from the keyboard, and Enter navigates', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    expect(q.getAttribute('tabindex')).toBe('0')
    fireEvent.focus(q)
    expect(q.getAttribute('data-expanded')).toBe('true')
    fireEvent.keyDown(q, { key: 'Enter' })
    expect(where()).toBe(GO)
  })
})

describe('a quote that fits on one line', () => {
  beforeEach(() => stubLayout(false))

  it('shows no fade, does not open and does not animate', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    expect(q.getAttribute('data-overflow')).toBe('false')
    fireEvent.mouseOver(q)
    fireEvent.focus(q)
    expect(q.getAttribute('data-expanded')).toBe('false')
    expect(q.hasAttribute('aria-expanded')).toBe(false)
    expect(q.style.maxHeight).toBe('')
  })

  it('still navigates on click', () => {
    const { container } = renderComment(LONG)
    fireEvent.click(quoteIn(container))
    expect(where()).toBe(GO)
  })
})

describe('a deleted original', () => {
  it('says "original deleted" and does not navigate, for an id no loaded comment has', () => {
    const { container } = renderComment(LONG, { knownCommentIds: new Set(['someone-else']) })
    const q = quoteIn(container)
    expect(q.textContent).toContain('original deleted')
    expect(q.getAttribute('data-deleted')).toBe('true')
    expect(q.hasAttribute('role')).toBe(false)
    fireEvent.click(q)
    fireEvent.click(q.querySelector('p:last-child')!)
    fireEvent.keyDown(q, { key: 'Enter' })
    expect(where()).toBe(HERE)
  })

  it('shows the note once however many times the comment re-renders', () => {
    const { container, rerender } = renderComment(LONG, { knownCommentIds: new Set() })
    rerender(
      <MemoryRouter initialEntries={[HERE]}>
        <Routes><Route path="*" element={<CommentContent content={LONG} knownCommentIds={new Set(['x'])} />} /></Routes>
      </MemoryRouter>,
    )
    expect((container.textContent!.match(/original deleted/g) ?? []).length).toBe(1)
  })

  it('shows no note for a quoted comment that is loaded', () => {
    const { container } = renderComment(LONG, { knownCommentIds: new Set([ID]) })
    expect(quoteIn(container).textContent).not.toContain('original deleted')
    expect(quoteIn(container).hasAttribute('data-deleted')).toBe(false)
  })

  it('shows no note where the caller does not say which comments are loaded', () => {
    const { container } = renderComment(LONG)
    expect(quoteIn(container).textContent).not.toContain('original deleted')
  })

  it('puts the note on a quote with no mention pill too', () => {
    const { container } = renderComment(`<blockquote data-comment-id="${ID}"><p>Plain quoted words.</p></blockquote>`, { knownCommentIds: new Set() })
    expect(quoteIn(container).textContent).toContain('original deleted')
  })
})

describe('accessible name and state', () => {
  it('names the quote by its author, not by the whole quoted text', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    expect(q.getAttribute('role')).toBe('link')
    expect(q.getAttribute('aria-label')).toBe("Go to Aaron Greer's comment")
    expect(q.hasAttribute('title')).toBe(false)
    expect(screen.getByRole('link', { name: "Go to Aaron Greer's comment" })).toBe(q)
  })

  it('falls back to a generic name with no mention pill', () => {
    const { container } = renderComment(`<blockquote data-comment-id="${ID}"><p>Plain quoted words.</p></blockquote>`)
    expect(quoteIn(container).getAttribute('aria-label')).toBe('Go to the quoted comment')
  })
})

describe('colors', () => {
  it('uses gray tokens for the quote and none of the Honey citation colors', () => {
    const { container } = renderComment(LONG)
    const css = container.querySelector('style')!.textContent!
    const rules = css.split('}').filter(r => r.includes('reply-quote')).join('}')
    expect(rules).toContain(color.surfaceMuted)
    expect(rules).toContain(color.borderStrong)
    for (const honey of [color.accentAmber, color.claimGlowBorder, color.claimGlowHalo, color.claimGlowBlur, color.borderAmber]) {
      expect(rules).not.toContain(honey)
    }
  })
})

describe('re-measuring', () => {
  it('re-reads overflow on resize while closed', () => {
    stubLayout(false)
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    expect(q.getAttribute('data-overflow')).toBe('false')
    stubLayout(true)
    window.dispatchEvent(new Event('resize'))
    expect(q.getAttribute('data-overflow')).toBe('true')
  })
})

void vi
