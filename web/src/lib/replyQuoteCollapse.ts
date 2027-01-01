// The collapsed preview of a posted reply quote (#1345). A reply quote is a
// blockquote with data-comment-id inside a comment's HTML, so these work on the
// DOM element, with state kept in data attributes the stylesheet also reads:
//   data-overflow  "true" when the quoted text is taller than the collapsed box
//   data-expanded  "true" while open, "false" while collapsed
//   data-hover / data-focus / data-tapped  what is holding it open
// The quote is open while any of the three holds, so leaving with the pointer
// does not close a quote the keyboard still has.

export const REPLY_QUOTE = 'blockquote[data-comment-id]'
const EASE = 'max-height 250ms ease'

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
 * its accessible name (short, naming the author, not the quoted text), and, when
 * the caller knows which comments are loaded and this one's original is not,
 * the "original deleted" note and no way to navigate.
 */
export function prepareReplyQuote(quote: HTMLElement, opts: { deleted: boolean }): void {
  const pill = quote.querySelector<HTMLElement>('span[data-type="mention"]')
  const author = pill?.getAttribute('data-label') || null
  quote.classList.add('reply-quote')
  quote.removeAttribute('title')
  quote.removeAttribute('tabindex')
  quote.toggleAttribute('data-has-header', !!pill)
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
  // Under reduced motion the height changes at once, in this style and in the stylesheet's media query.
  quote.style.transition = prefersReducedMotion() ? 'none' : EASE
  quote.setAttribute('data-expanded', String(open))
  setExpandedState(quote, open)
  quote.style.maxHeight = open ? `${quote.scrollHeight}px` : ''
}
