// Reply quotes collapse to a preview, open on hover or focus, and take a second
// tap on touch (#1345). jsdom does no layout, so the overflow check reads
// scrollHeight and clientHeight, which these tests define on the prototype.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { CommentContent } from './CommentContent'
import { color } from '../styles/tokens'
import { FOLD_FADE_HEIGHT } from './Fold'

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const ID = '0b6f2f0e-6c1d-4c53-9a53-0d3f4f6f9a11'
const HERE = '/XX/2027-regular-session/HB12'
const GO = `${HERE}#comment-${ID}`
const pill = '<span data-type="mention" data-id="user:u1" data-label="Aaron Greer">@Aaron Greer</span>'
const LONG = `<blockquote data-comment-id="${ID}"><p>${pill}</p><p>Notice should be thirty days, and the agency should publish each notice online before any hearing is held.</p></blockquote><p>My answer.</p>`

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{`${loc.pathname}${loc.hash}`}</output>
}

/** The loaded comments BillDetail hands a comment: each id with when it was posted. */
const known = (ids: string[], createdAt = '2026-12-30 15:00:00') => new Map(ids.map(id => [id, { createdAt }]))

function renderComment(content: string, extra: { knownComments?: ReadonlyMap<string, { createdAt: string }> } = {}) {
  return render(
    <MemoryRouter initialEntries={[HERE]}>
      <Routes>
        <Route path="*" element={<><CommentContent content={content} {...extra} /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  )
}
const quoteIn = (c: HTMLElement) => c.querySelector('blockquote') as HTMLElement
const goIn = (c: HTMLElement) => c.querySelector('button.reply-quote-go') as HTMLElement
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

  it('shows the fade hook only on a quote that overflows its three lines', () => {
    const { container } = renderComment(LONG)
    expect(quoteIn(container).getAttribute('data-overflow')).toBe('true')
  })

  it('styles the fade and the collapsed height in CSS keyed on those attributes', () => {
    const { container } = renderComment(LONG)
    const css = container.querySelector('style')!.textContent!
    // The bill summary's fade, over the last lines of text only: an overlay in the box's own color, as tall as
    // Fold's fade plus the bottom padding, so the box's edge, background, and border stay crisp.
    const overlay = css.match(/\.reply-quote\[data-overflow="true"\]::after\s*{([^}]*)}/)
    expect(overlay).not.toBeNull()
    expect(overlay![1]).toMatch(new RegExp(`background:\\s*linear-gradient\\(to bottom, transparent, ${escapeRe(color.surfaceMuted)}\\)`))
    expect(overlay![1]).toMatch(new RegExp(`height:\\s*calc\\(${escapeRe(FOLD_FADE_HEIGHT)} \\+ 6px\\)`))
    expect(overlay![1]).toMatch(/left:\s*0;[\s\S]*right:\s*0;[\s\S]*bottom:\s*0;/)
    expect(overlay![1]).toMatch(/pointer-events:\s*none/)
    // Nothing masks or fades the quote box itself.
    expect(css).not.toMatch(/mask-image/)
    expect(css).toMatch(/\.reply-quote\[data-expanded="false"\]\s*{[^}]*max-height/)
  })
})

describe('hover and focus', () => {
  it('opens on hover to its full height and closes on leave', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    expect(q.getAttribute('data-expanded')).toBe('true')
    expect(goIn(container).getAttribute('aria-expanded')).toBe('true')
    expect(q.hasAttribute('aria-expanded')).toBe(false)
    expect(q.style.maxHeight).toBe('60px')
    fireEvent.mouseOut(q, { relatedTarget: document.body })
    expect(q.getAttribute('data-expanded')).toBe('false')
    expect(goIn(container).getAttribute('aria-expanded')).toBe('false')
    expect(q.style.maxHeight).toBe('')
  })

  it('stays open while the pointer moves between parts of the quote', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    fireEvent.mouseOut(q.querySelector('p')!, { relatedTarget: q.querySelector('p:last-of-type') })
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
    fireEvent.click(q.querySelector('p:last-of-type')!)
    expect(q.getAttribute('data-expanded')).toBe('true')
    expect(where()).toBe(HERE)
    fireEvent.click(q.querySelector('p:last-of-type')!)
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

  it('navigates on the first tap of a quote that fits in three lines', () => {
    stubLayout(false)
    const { container } = renderComment(LONG)
    fireEvent.click(quoteIn(container))
    expect(where()).toBe(GO)
  })

  it('goes straight to the original from the go-to control, with no first-tap expand', () => {
    const { container } = renderComment(LONG)
    fireEvent.click(container.querySelector('button.reply-quote-go')!)
    expect(where()).toBe(GO)
  })
})

describe('with hover', () => {
  it('navigates on the first click, the quote being open already', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    fireEvent.click(q.querySelector('p:last-of-type')!)
    expect(where()).toBe(GO)
  })

  it('reaches the go-to control with Tab (which opens the quote), and Enter navigates', async () => {
    const user = userEvent.setup()
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    await user.tab()
    expect(document.activeElement).toBe(container.querySelector('button.reply-quote-go'))
    expect(q.getAttribute('data-expanded')).toBe('true')
    await user.keyboard('{Enter}')
    expect(where()).toBe(GO)
  })

  it('does not make the quote itself a tab stop', () => {
    const { container } = renderComment(LONG)
    expect(quoteIn(container).hasAttribute('tabindex')).toBe(false)
  })
})

describe('a quote that fits in three lines', () => {
  beforeEach(() => stubLayout(false))

  it('shows no fade, does not open and does not animate', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    expect(q.getAttribute('data-overflow')).toBe('false')
    fireEvent.mouseOver(q)
    fireEvent.focus(q)
    expect(q.getAttribute('data-expanded')).toBe('false')
    expect(q.hasAttribute('aria-expanded')).toBe(false)
    expect(goIn(container).hasAttribute('aria-expanded')).toBe(false)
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
    const { container } = renderComment(LONG, { knownComments: known(['someone-else']) })
    const q = quoteIn(container)
    expect(q.textContent).toContain('original deleted')
    expect(q.getAttribute('data-deleted')).toBe('true')
    expect(q.querySelector('button.reply-quote-go')).toBeNull()
    fireEvent.click(q)
    fireEvent.click(q.querySelector('p:last-of-type')!)
    expect(where()).toBe(HERE)
  })

  it('shows the note once however many times the comment re-renders', () => {
    const { container, rerender } = renderComment(LONG, { knownComments: known([]) })
    rerender(
      <MemoryRouter initialEntries={[HERE]}>
        <Routes><Route path="*" element={<CommentContent content={LONG} knownComments={known(['x'])} />} /></Routes>
      </MemoryRouter>,
    )
    expect((container.textContent!.match(/original deleted/g) ?? []).length).toBe(1)
  })

  it('shows no note for a quoted comment that is loaded', () => {
    const { container } = renderComment(LONG, { knownComments: known([ID]) })
    expect(quoteIn(container).textContent).not.toContain('original deleted')
    expect(quoteIn(container).hasAttribute('data-deleted')).toBe(false)
  })

  it('shows no note where the caller does not say which comments are loaded', () => {
    const { container } = renderComment(LONG)
    expect(quoteIn(container).textContent).not.toContain('original deleted')
  })

  it('puts the note on a quote with no mention pill too', () => {
    const { container } = renderComment(`<blockquote data-comment-id="${ID}"><p>Plain quoted words.</p></blockquote>`, { knownComments: known([]) })
    expect(quoteIn(container).textContent).toContain('original deleted')
  })
})

describe('accessible name and state', () => {
  it('is a group named for its author, so the quoted text stays readable, with a go-to control inside', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    expect(q.getAttribute('role')).toBe('group')
    expect(q.getAttribute('aria-label')).toBe('Quoted comment from Aaron Greer')
    expect(q.hasAttribute('title')).toBe(false)
    expect(screen.queryByRole('link')).toBeNull()
    const go = screen.getByRole('button', { name: 'Go to comment by Aaron Greer' })
    expect(q.contains(go)).toBe(true)
    expect(go.textContent).toBe('Go to comment')
    expect(goIn(container).getAttribute('aria-expanded')).toBe('false')
    expect(q.hasAttribute('aria-expanded')).toBe(false)
  })

  it('falls back to generic names with no mention pill', () => {
    const { container } = renderComment(`<blockquote data-comment-id="${ID}"><p>Plain quoted words.</p></blockquote>`)
    expect(quoteIn(container).getAttribute('aria-label')).toBe('Quoted comment')
    expect(screen.getByRole('button', { name: 'Go to comment' })).toBeInTheDocument()
  })

  it('adds the go-to control once however often the comment re-renders', () => {
    const { container, rerender } = renderComment(LONG, { knownComments: known([ID]) })
    rerender(
      <MemoryRouter initialEntries={[HERE]}>
        <Routes><Route path="*" element={<CommentContent content={LONG} knownComments={known([ID, 'x'])} />} /></Routes>
      </MemoryRouter>,
    )
    expect(container.querySelectorAll('button.reply-quote-go')).toHaveLength(1)
  })
})

describe('re-rendering with a new set of loaded comments', () => {
  const again = (container: HTMLElement, ids: string[]) => {
    // Same content, a new Set: what BillDetail does on each refetch, reaction, or new comment.
    return render(
      <MemoryRouter initialEntries={[HERE]}>
        <Routes><Route path="*" element={<CommentContent content={LONG} knownComments={known(ids)} />} /></Routes>
      </MemoryRouter>,
      { container },
    )
  }

  it('keeps an open quote open, and it still collapses afterwards', () => {
    const { container } = renderComment(LONG, { knownComments: known([ID]) })
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    expect(q.getAttribute('data-expanded')).toBe('true')
    again(container, [ID, 'another'])
    expect(q.getAttribute('data-expanded')).toBe('true')
    expect(q.style.maxHeight).toBe('60px')
    expect(q.getAttribute('data-overflow')).toBe('true')
    fireEvent.mouseOut(q, { relatedTarget: document.body })
    expect(q.getAttribute('data-expanded')).toBe('false')
    expect(q.style.maxHeight).toBe('')
  })

  it('keeps a quote the keyboard holds open, and one a tap opened', () => {
    media({ hoverNone: true })
    const { container } = renderComment(LONG, { knownComments: known([ID]) })
    const q = quoteIn(container)
    fireEvent.click(q)
    again(container, [ID, 'another'])
    expect(q.getAttribute('data-expanded')).toBe('true')
  })

  it('leaves a collapsed quote collapsed, with no stale height', () => {
    const { container } = renderComment(LONG, { knownComments: known([ID]) })
    const q = quoteIn(container)
    again(container, [ID, 'another'])
    expect(q.getAttribute('data-expanded')).toBe('false')
    expect(q.style.maxHeight).toBe('')
  })
})

describe('the go-to control', () => {
  it('is not selectable, so a copy across the quote leaves its label out', () => {
    const { container } = renderComment(LONG)
    expect(container.querySelector('style')!.textContent).toMatch(/\.reply-quote-go\s*{[^}]*user-select:\s*none/)
  })
})

describe('resizing an open quote', () => {
  it('shrinks when the window widens: the old height is cleared before it is read', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    expect(q.style.maxHeight).toBe('60px')
    // A box held at its old max-height cannot report less than it: scrollHeight is the larger of the two.
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) { return this.style.maxHeight ? Math.max(40, parseInt(this.style.maxHeight)) : 40 },
    })
    window.dispatchEvent(new Event('resize'))
    expect(q.style.maxHeight).toBe('40px')
  })

  it('recomputes its height so it does not go stale', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    expect(q.style.maxHeight).toBe('60px')
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 90 })
    window.dispatchEvent(new Event('resize'))
    expect(q.style.maxHeight).toBe('90px')
    expect(q.getAttribute('data-expanded')).toBe('true')
  })
})

describe('colors', () => {
  it('uses gray tokens for the quote and none of the Honey citation colors', () => {
    const { container } = renderComment(LONG)
    const css = container.querySelector('style')!.textContent!
    const rules = css.split('}').filter(r => r.includes('reply-quote')).join('}')
    expect(rules).toContain(color.surfaceMuted)
    expect(rules).toContain(color.focusRing)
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

// Staging feedback on #1352.
describe('the header: "@Name said on <date>:"', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-31T12:00:00Z')) })
  afterEach(() => vi.useRealTimers())
  const header = (c: HTMLElement) => quoteIn(c).querySelector('p')!.textContent

  it('names when the quoted comment was posted, in the comment date format', () => {
    const { container } = renderComment(LONG, { knownComments: known([ID], '2026-12-30 15:00:00') })
    expect(header(container)).toBe('@Aaron Greer said on Dec 30:')
  })

  it('adds the year for a comment from another year, as comment dates do', () => {
    const { container } = renderComment(LONG, { knownComments: known([ID], '2025-06-14 15:00:00') })
    expect(header(container)).toBe('@Aaron Greer said on Jun 14, 2025:')
  })

  it('says "said:" with no date beside the note when the original is deleted', () => {
    const { container } = renderComment(LONG, { knownComments: known(['someone-else']) })
    expect(header(container)).toBe('@Aaron Greer said: original deleted')
  })

  it('says "said:" with no date where the loaded comments are not known', () => {
    const { container } = renderComment(LONG)
    expect(header(container)).toBe('@Aaron Greer said:')
  })

  it('writes the header once however often the comment re-renders, and follows a new date', () => {
    const { container, rerender } = renderComment(LONG, { knownComments: known([ID], '2026-12-30 15:00:00') })
    rerender(
      <MemoryRouter initialEntries={[HERE]}>
        <Routes><Route path="*" element={<CommentContent content={LONG} knownComments={known([ID, 'x'], '2026-12-29 15:00:00')} />} /></Routes>
      </MemoryRouter>,
    )
    expect(header(container)).toBe('@Aaron Greer said on Dec 29:')
  })

  it('adds nothing to a quote with no mention pill', () => {
    const { container } = renderComment(`<blockquote data-comment-id="${ID}"><p>Plain quoted words.</p></blockquote>`, { knownComments: known([ID]) })
    expect(quoteIn(container).textContent).not.toContain('said')
  })

  it('leaves the stored content alone: the header is added to the page, not the HTML', () => {
    const { container } = renderComment(LONG, { knownComments: known([ID]) })
    expect(container.textContent).toContain('said on')
    expect(LONG).not.toContain('said')
  })
})

describe('the collapsed height: three lines of quoted text under the header', () => {
  it('collapses to the header plus three lines, in border-box so the padding is counted once', () => {
    const { container } = renderComment(LONG)
    const css = container.querySelector('style')!.textContent!
    expect(css).toMatch(/\.reply-quote\[data-has-header\]\[data-expanded="false"\]\s*{\s*max-height:\s*calc\(1\.5em \+ 4px \+ 4\.5em \+ 12px\);/)
    expect(css).toMatch(/\.reply-quote\[data-expanded="false"\]\s*{\s*max-height:\s*calc\(4\.5em \+ 12px\);/)
    expect(css).toMatch(/\.comment-html \.reply-quote\s*{[^}]*box-sizing:\s*border-box/)
  })
})

describe('opening animates like closing', () => {
  // The bug: reading scrollHeight after the collapsed rule stopped applying forced a style flush with
  // max-height: none, which is not animatable, so the quote popped open. Record every layout read.
  function recordReads(q: HTMLElement) {
    const reads: { prop: string; expanded: string | null; maxHeight: string; transition: string }[] = []
    for (const prop of ['scrollHeight', 'clientHeight', 'offsetHeight']) {
      Object.defineProperty(q, prop, {
        configurable: true,
        get() {
          reads.push({ prop, expanded: q.getAttribute('data-expanded'), maxHeight: q.style.maxHeight, transition: q.style.transition })
          return prop === 'scrollHeight' ? 60 : 24
        },
      })
    }
    return reads
  }

  it('never lays the quote out uncollapsed with no explicit height, so the browser has a px start to ease from', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    const reads = recordReads(q)
    fireEvent.mouseOver(q)
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.filter(r => r.expanded === 'true' && r.maxHeight === '')).toEqual([])
    expect(q.style.maxHeight).toBe('60px')
  })

  it('pins the collapsed height in px and flushes it before easing to the full height', () => {
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    const reads = recordReads(q)
    fireEvent.mouseOver(q)
    // A flush happened with the start height pinned and no transition yet, then the target was set with the ease.
    expect(reads.some(r => r.maxHeight === '24px' && r.transition === 'none')).toBe(true)
    expect(q.style.transition).toMatch(/max-height 250ms/)
    expect(q.style.maxHeight).toBe('60px')
  })

  it('stays instant under prefers-reduced-motion', () => {
    media({ reduced: true })
    const { container } = renderComment(LONG)
    const q = quoteIn(container)
    recordReads(q)
    fireEvent.mouseOver(q)
    expect(q.style.transition).toBe('none')
    expect(q.style.maxHeight).toBe('60px')
  })
})

describe('expanding pushes content down, never up', () => {
  afterEach(() => { document.documentElement.removeAttribute('data-reply-quote-moving'); document.querySelector('.app-main')?.remove() })

  it('turns scroll anchoring off on the scroll container while a quote opens or closes', () => {
    vi.useFakeTimers()
    try {
      const { container } = renderComment(LONG)
      const q = quoteIn(container)
      fireEvent.mouseOver(q)
      expect(document.documentElement.hasAttribute('data-reply-quote-moving')).toBe(true)
      const css = container.querySelector('style')!.textContent!
      expect(css).toMatch(/\[data-reply-quote-moving\]\s*{\s*overflow-anchor:\s*none;?\s*}/)
      vi.advanceTimersByTime(400)
      expect(document.documentElement.hasAttribute('data-reply-quote-moving')).toBe(false)
      fireEvent.mouseOut(q, { relatedTarget: document.body })
      expect(document.documentElement.hasAttribute('data-reply-quote-moving')).toBe(true)
      vi.advanceTimersByTime(400)
      expect(document.documentElement.hasAttribute('data-reply-quote-moving')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses the app scroll container when the page has one', () => {
    const main = document.createElement('div')
    main.className = 'app-main'
    document.body.appendChild(main)
    const { container } = render(
      <MemoryRouter initialEntries={[HERE]}><Routes><Route path="*" element={<CommentContent content={LONG} />} /></Routes></MemoryRouter>,
      { container: main.appendChild(document.createElement('div')) },
    )
    fireEvent.mouseOver(quoteIn(container))
    expect(main.hasAttribute('data-reply-quote-moving')).toBe(true)
  })
})

describe('review follow-ups on #1352', () => {
  it('eases the fade out while a quote opens and back in while it closes, in step with the height', () => {
    const { container } = renderComment(LONG)
    const css = container.querySelector('style')!.textContent!
    const overlay = css.match(/\.reply-quote\[data-overflow="true"\]::after\s*{([^}]*)}/)![1]
    expect(overlay).toMatch(/transition:\s*opacity 250ms ease/)
    expect(overlay).not.toMatch(/opacity:\s*0/)
    expect(css).toMatch(/\.reply-quote\[data-expanded="true"\]::after\s*{\s*opacity:\s*0;?\s*}/)
    // The height eases over the same 250ms.
    const q = quoteIn(container)
    fireEvent.mouseOver(q)
    expect(q.style.transition).toBe('max-height 250ms ease')
  })

  it('makes the fade instant under prefers-reduced-motion, like the height', () => {
    const { container } = renderComment(LONG)
    expect(container.querySelector('style')!.textContent).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*{[^}]*\.reply-quote::after[^}]*transition:\s*none !important/)
  })

  it('clears the scroll-anchoring hold and its timer when the comment unmounts mid-move', () => {
    vi.useFakeTimers()
    try {
      const { container, unmount } = renderComment(LONG)
      fireEvent.mouseOver(quoteIn(container))
      expect(document.documentElement.hasAttribute('data-reply-quote-moving')).toBe(true)
      unmount()
      expect(document.documentElement.hasAttribute('data-reply-quote-moving')).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the hold while another comment on the page is still moving', () => {
    vi.useFakeTimers()
    try {
      const a = renderComment(LONG)
      const b = render(<MemoryRouter initialEntries={[HERE]}><CommentContent content={LONG} /></MemoryRouter>)
      fireEvent.mouseOver(quoteIn(a.container))
      fireEvent.mouseOver(quoteIn(b.container))
      a.unmount()
      expect(document.documentElement.hasAttribute('data-reply-quote-moving')).toBe(true)
      vi.advanceTimersByTime(400)
      expect(document.documentElement.hasAttribute('data-reply-quote-moving')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
