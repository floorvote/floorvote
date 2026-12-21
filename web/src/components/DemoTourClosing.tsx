import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import type { DemoTourClosing as Closing } from '../../../shared/demoGuide'
import { color, fontSize, fontWeight, radius, shadow, BRAND_FONT } from '../styles/tokens'
import { useIsBreakpoint } from '../hooks/use-is-breakpoint'
import { useFocusTrap } from '../lib/useFocusTrap'
import { SHEET_BELOW } from './demoTourGeometry'

// The card that closes the demo tour (#1284). After Done on the last stop the tour is over: this takes the
// visitor to the Feed, dims it with the tour's own scrim, and shows one card, whose copy and links come from the
// seed. The button, a click or tap on the dim, and Escape all close it and leave the visitor on the Feed with
// nothing blocked. A link opens in a new tab and leaves the card where it is. Below 1024px it is a bottom sheet,
// like the tour's coach marks; above, a centered card. It has no motion, so reduced motion changes nothing.

/** The dim over the Feed: the tour's own, black at 55%, which reads on the light and the dark page alike. */
const SCRIM = 'rgba(0, 0, 0, 0.55)'
/** What Tab visits in the card: its button and links only. Add to this if the card gains another kind of control. */
const FOCUSABLE = 'a[href], button:not([disabled])'
const FEED = '/'

/** Focus goes to the page's main content, which is not a tab stop of its own, so it takes one only until focus leaves. */
function focusMain() {
  const main = document.getElementById('main-content')
  if (!main) return
  if (!main.hasAttribute('tabindex')) {
    main.setAttribute('tabindex', '-1')
    const prevOutline = main.style.outline
    main.style.outline = 'none'
    main.addEventListener('blur', () => { main.removeAttribute('tabindex'); main.style.outline = prevOutline }, { once: true })
  }
  main.focus({ preventScroll: true })
}

export function DemoTourClosing({ closing, onClose }: { closing: Closing; onClose: () => void }) {
  const navigate = useNavigate()
  const location = useLocation()
  const sheet = useIsBreakpoint('max', SHEET_BELOW)
  const cardRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  // A drag that starts in the card (selecting text) and ends on the dim reports its click on the dim: only a press that began there closes.
  const pressedOnScrim = useRef(false)
  const titleId = useId()
  const bodyId = useId()

  // To the Feed, then ends if the visitor leaves it (the browser's Back button, say).
  const arrived = useRef(false)
  useEffect(() => {
    if (location.pathname === FEED) arrived.current = true
    else if (arrived.current) onClose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname])
  useEffect(() => {
    if (location.pathname !== FEED) navigate(FEED)
    // Once, when the card opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Focus in on the primary button, the rest of the app inert behind, Escape closes.
  useFocusTrap({ active: true, containerRef: cardRef, onEscape: onClose, initialFocus: buttonRef })
  // After the trap lets go (cleanups run in order), focus goes to the main content, not back to the removed Done button.
  useEffect(() => () => focusMain(), [])

  // Inert does the work in a browser; this keeps focus in the card where it is not enforced, and wraps Tab by hand.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof Node && !cardRef.current?.contains(e.target)) buttonRef.current?.focus({ preventScroll: true })
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const ring = [...(cardRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
      if (ring.length === 0) return
      e.preventDefault()
      const at = ring.indexOf(document.activeElement as HTMLElement)
      ring[e.shiftKey ? (at <= 0 ? ring.length - 1 : at - 1) : (at === -1 || at === ring.length - 1 ? 0 : at + 1)].focus()
    }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('focusin', onFocusIn); document.removeEventListener('keydown', onKey) }
  }, [])

  const link: React.CSSProperties = { color: color.linkBlue, textDecoration: 'underline', textUnderlineOffset: 3, fontSize: fontSize.base }

  return createPortal(
    <div
      data-testid="demo-tour-closing-scrim"
      role="presentation"
      onMouseDown={(e) => { pressedOnScrim.current = e.target === e.currentTarget }}
      onClick={(e) => { if (pressedOnScrim.current && e.target === e.currentTarget) onClose(); pressedOnScrim.current = false }}
      style={{ position: 'fixed', inset: 0, zIndex: 1100, background: SCRIM, display: 'flex', alignItems: sheet ? 'flex-end' : 'center', justifyContent: 'center' }}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className={sheet ? 'demo-tour-sheet' : undefined}
        style={{
          boxSizing: 'border-box', background: color.white, color: color.textPrimary, boxShadow: shadow.lg, outline: 'none',
          ...(sheet
            ? { width: '100%', borderRadius: '20px 20px 0 0', padding: '20px 20px 20px' }
            : { width: 420, maxWidth: 'calc(100vw - 32px)', borderRadius: radius.xl, padding: '24px 24px 20px' }),
        }}
      >
        <h2 id={titleId} style={{ fontFamily: BRAND_FONT, fontSize: fontSize.xl, fontWeight: fontWeight.bold, lineHeight: 1.25, color: color.textPrimary, margin: '0 0 8px' }}>
          {closing.heading}
        </h2>
        <p id={bodyId} style={{ fontSize: fontSize.base, lineHeight: 1.5, color: color.textPrimary, margin: '0 0 16px' }}>{closing.body}</p>
        <button
          ref={buttonRef}
          type="button"
          onClick={onClose}
          style={{
            display: 'block', width: '100%', background: color.billBadgeNavy, color: color.textOnFill, border: 'none', borderRadius: radius.lg,
            padding: sheet ? '15px 20px' : '12px 20px', fontSize: sheet ? fontSize.lg : fontSize.base, fontWeight: fontWeight.semibold, fontFamily: 'inherit', cursor: 'pointer',
          }}
        >
          {closing.button}
        </button>
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px 14px', marginTop: 16 }}>
          <a href={closing.learnMore.url} target="_blank" rel="noopener noreferrer" style={link}>{closing.learnMore.label}</a>
          <a href={closing.contact.url} target="_blank" rel="noopener noreferrer" style={link}>{closing.contact.label}</a>
        </div>
      </div>
    </div>,
    document.body,
  )
}
