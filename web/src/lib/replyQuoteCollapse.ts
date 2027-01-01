// The collapsed preview of a posted reply quote (#1345). A reply quote is a
// blockquote with data-comment-id inside a comment's HTML, so these work on the
// DOM element, with state kept in data attributes the stylesheet also reads:
//   data-overflow  "true" when the quoted text is taller than the collapsed box
//   data-expanded  "true" while open, "false" while collapsed
//   data-hover / data-focus / data-tapped  what is holding it open
// The quote is open while any of the three holds, so leaving with the pointer
// does not close a quote the keyboard still has.

import { plainDate } from './time'

export const REPLY_QUOTE = 'blockquote[data-comment-id]'
/** How long a quote's height eases. The fade eases over the same time (CommentContent's stylesheet). */
export const EASE_MS = 250
const EASE = `max-height ${EASE_MS}ms ease`
/**
 * Set on the scroll container while a quote opens or closes; the stylesheet turns scroll anchoring off there.
 * Otherwise, when the browser's anchor node sits below a growing quote (the quote's top is scrolled past),
 * it moves the page to keep that node still, and the quote looks as if it grew upward.
 */
export const MOVING_ATTR = 'data-reply-quote-moving'
/** Per scroll container: the pending restore, and the quotes whose move it is waiting out. */
const holds = new Map<Element, { timer: ReturnType<typeof setTimeout>; quotes: Set<HTMLElement> }>()

type Holder = 'hover' | 'focus' | 'tapped'

const matches = (query: string): boolean => typeof window.matchMedia === 'function' && window.matchMedia(query).matches

/** A pointer that can hover. False on a phone or tablet, where a first tap opens and a second follows. */
export const canHover = (): boolean => !matches('(hover: none)')
export const prefersReducedMotion = (): boolean => matches('(prefers-reduced-motion: reduce)')

/** Whether the quoted text is taller than the box it is collapsed to. Measured while collapsed. */
export function quoteOverflows(quote: HTMLElement): boolean {
  return quote.scrollHeight > quote.clientHeight + 1
}

export const isOpen = (quote: HTMLElement): boolean => quote.getAttribute('data-expanded') === 'true'
export const isCollapsible = (quote: HTMLElement): boolean => quote.getAttribute('data-overflow') === 'true'
export const isDeleted = (quote: HTMLElement): boolean => quote.getAttribute('data-deleted') === 'true'

/**
 * Turn a posted reply quote into the preview: the class the stylesheet keys on,
 * its accessible name (short, naming the author, not the quoted text), the header
 * "@Name said on Dec 30:" (the date when the original is loaded, else "said:"), and,
 * when the caller knows which comments are loaded and this one's original is not,
 * the "original deleted" note and no way to navigate. The stored HTML is not changed.
 */
export function prepareReplyQuote(quote: HTMLElement, opts: { deleted: boolean; postedAt?: string | null }): void {
  const pill = quote.querySelector<HTMLElement>('span[data-type="mention"]')
  const author = pill?.getAttribute('data-label') || null
  quote.classList.add('reply-quote')
  quote.removeAttribute('title')
  quote.removeAttribute('tabindex')
  quote.toggleAttribute('data-has-header', !!pill)
  if (pill) {
    let said = quote.querySelector<HTMLElement>('.reply-quote-said')
    if (!said) {
      said = document.createElement('span')
      said.className = 'reply-quote-said'
      pill.after(said)
    }
    said.textContent = !opts.deleted && opts.postedAt ? ` said on ${plainDate(opts.postedAt)}:` : ' said:'
  }
  // This runs again whenever the set of loaded comments changes. A quote something is holding open stays open.
  const held = quote.hasAttribute('data-hover') || quote.hasAttribute('data-focus') || quote.hasAttribute('data-tapped')
  if (!held) {
    quote.setAttribute('data-expanded', 'false')
    quote.style.maxHeight = ''
  }
  quote.setAttribute('role', 'group')
  const go = quote.querySelector<HTMLElement>(':scope > .reply-quote-go')
  if (opts.deleted) {
    quote.setAttribute('data-deleted', 'true')
    quote.setAttribute('aria-label', author ? `Quoted comment from ${author}, original deleted` : 'Quoted comment, original deleted')
    go?.remove()
    if (!quote.querySelector('.reply-quote-note')) {
      const note = document.createElement('span')
      note.className = 'reply-quote-note'
      note.textContent = ' original deleted'
      const header = pill?.closest('p')
      if (header) header.appendChild(note)
      else {
        const p = document.createElement('p')
        p.appendChild(note)
        quote.insertBefore(p, quote.firstChild)
      }
      quote.setAttribute('data-has-header', 'true')
    }
  } else {
    quote.removeAttribute('data-deleted')
    quote.setAttribute('aria-label', author ? `Quoted comment from ${author}` : 'Quoted comment')
    // The quote is a group, so its text stays readable; this is the one control that goes to the original.
    const button = go ?? document.createElement('button')
    button.className = 'reply-quote-go'
    button.setAttribute('type', 'button')
    button.textContent = 'Go to comment'
    button.setAttribute('aria-label', author ? `Go to comment by ${author}` : 'Go to comment')
    if (!go) quote.appendChild(button)
  }
  measureReplyQuote(quote)
}

/**
 * Re-read whether the quote needs collapsing. A quote held open keeps its state but
 * takes the height its text has now, so a resize does not leave it stale.
 */
export function measureReplyQuote(quote: HTMLElement): void {
  if (isOpen(quote)) {
    // Clear the old height first: a box held at it cannot report less, so it could never shrink.
    quote.style.maxHeight = ''
    quote.style.maxHeight = `${quote.scrollHeight}px`
    return
  }
  const overflowing = quoteOverflows(quote)
  quote.setAttribute('data-overflow', String(overflowing))
  setExpandedState(quote, overflowing ? false : null)
}

/** aria-expanded lives on the go-to control, not the group (ARIA 1.2 does not support it there). Null removes it. */
function setExpandedState(quote: HTMLElement, open: boolean | null): void {
  quote.removeAttribute('aria-expanded')
  const go = quote.querySelector<HTMLElement>(':scope > .reply-quote-go')
  if (!go) return
  if (open === null) go.removeAttribute('aria-expanded')
  else go.setAttribute('aria-expanded', String(open))
}

/** Set or clear one of the things holding the quote open, then open or close it to match. */
export function holdReplyQuote(quote: HTMLElement, holder: Holder, on: boolean): void {
  if (on) quote.setAttribute(`data-${holder}`, 'true')
  else quote.removeAttribute(`data-${holder}`)
  if (!isCollapsible(quote)) return
  const open = quote.hasAttribute('data-hover') || quote.hasAttribute('data-focus') || quote.hasAttribute('data-tapped')
  if (open === isOpen(quote)) return
  const reduce = prefersReducedMotion()
  holdScrollStill(quote)
  if (open) {
    // Measured while still collapsed. Reading it after the collapsed rule stopped applying would lay the
    // quote out at max-height: none, which cannot be eased, and the quote would pop open.
    const full = quote.scrollHeight
    if (!reduce) {
      // Pin the height it has now in px and flush it, so the ease has a start it can interpolate from.
      quote.style.transition = 'none'
      quote.style.maxHeight = `${quote.clientHeight}px`
      void quote.offsetHeight
    }
    // Under reduced motion the height changes at once, in this style and in the stylesheet's media query.
    quote.style.transition = reduce ? 'none' : EASE
    quote.setAttribute('data-expanded', 'true')
    setExpandedState(quote, true)
    quote.style.maxHeight = `${full}px`
    return
  }
  quote.style.transition = reduce ? 'none' : EASE
  quote.setAttribute('data-expanded', 'false')
  setExpandedState(quote, false)
  quote.style.maxHeight = ''
}

/** Turn scroll anchoring off on the quote's scroll container until its height has settled, so it grows downward. */
function holdScrollStill(quote: HTMLElement): void {
  const scroller = quote.closest('.app-main') ?? document.documentElement
  scroller.setAttribute(MOVING_ATTR, '')
  const hold = holds.get(scroller)
  if (hold) clearTimeout(hold.timer)
  const quotes = hold?.quotes ?? new Set<HTMLElement>()
  quotes.add(quote)
  holds.set(scroller, { quotes, timer: setTimeout(() => endHold(scroller), EASE_MS + 100) })
}

function endHold(scroller: Element): void {
  const hold = holds.get(scroller)
  if (hold) clearTimeout(hold.timer)
  holds.delete(scroller)
  scroller.removeAttribute(MOVING_ATTR)
}

/**
 * For a comment leaving the page: forget its quotes' holds on scroll anchoring. A container none of
 * whose moving quotes remain gets anchoring back now, with no timer left behind; one where another
 * comment's quote is still moving keeps its hold until that settles.
 */
export function releaseScrollHolds(root: Element): void {
  for (const [scroller, hold] of [...holds]) {
    for (const q of hold.quotes) if (root.contains(q)) hold.quotes.delete(q)
    if (hold.quotes.size === 0) endHold(scroller)
  }
}
