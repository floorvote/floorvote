import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { arrow, autoUpdate, flip, offset, shift, useFloating } from '@floating-ui/react'
import { TOUR_ANCHOR_FALLBACK } from '../../../shared/demoGuide'
import type { DemoTourStop } from '../../../shared/demoGuide'
import { color, fontSize, fontWeight, radius, shadow, BRAND_FONT } from '../styles/tokens'
import { useIsBreakpoint } from '../hooks/use-is-breakpoint'

// The demo tour (#1284): coach marks the demo welcome offers, one per stop. Each spotlights one
// thing in the app (a `data-tour` anchor, named by the stop) and says why it matters to the
// visitor's fictional organization. A stop can live on another page: the tour navigates there,
// waits for the anchor to render, and skips the stop when it never does (the visitor may have
// changed the data). Nothing starts it but the welcome's "Show me around".
//
// Built on @floating-ui/react for placement, flipping, and the arrow. No tour library: the stops
// cross routes, which those handle poorly, and their styling would fight the tokens.

/** How long a stop waits for its anchor to render before the tour skips it. */
export const ANCHOR_WAIT_MS = 4000

/** The dim over everything outside the spotlight. Black at 55% reads on the light and the dark page alike. */
const SCRIM = 'rgba(0, 0, 0, 0.55)'

/** Space between the spotlight's edge and the anchor. */
const SPOT_PAD = 4
/** The coach mark's gap from the spotlight, and its margin from the viewport edge. */
const GAP = 18
const MARGIN = 16

type Rect = { left: number; top: number; width: number; height: number }

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** What Tab visits, in order: the coach mark's own controls, then whatever the spotlighted part of the page offers. */
function focusRing(coach: HTMLElement | null, anchor: Element | null): HTMLElement[] {
  const inside = (root: Element | null) => (root ? [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.closest('[hidden]')) : [])
  return [...inside(coach), ...(anchor instanceof HTMLElement && anchor.matches(FOCUSABLE) ? [anchor] : []), ...inside(anchor)]
}

const pathnameOf = (path: string) => new URL(path, 'http://tour.invalid').pathname

/** The anchor's box, cut to the app area (what the page scrolls in, below the demo marker), so a tall anchor spotlights what the visitor sees and the ring never covers the marker. */
function visibleRect(el: Element): Rect {
  const r = el.getBoundingClientRect()
  const area = document.querySelector('main')?.getBoundingClientRect()
  // Inset by the ring's width, so the ring itself stays inside the area too.
  const left = Math.max(r.left, area ? area.left + SPOT_PAD : 0, 0)
  const top = Math.max(r.top, area ? area.top + SPOT_PAD : 0, 0)
  const right = Math.min(r.right, area ? area.right - SPOT_PAD : Infinity, window.innerWidth)
  const bottom = Math.min(r.bottom, area ? area.bottom - SPOT_PAD : Infinity, window.innerHeight)
  return { left, top, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) }
}

export function DemoTour({ stops, onEnd }: { stops: DemoTourStop[]; onEnd: () => void }) {
  const navigate = useNavigate()
  const location = useLocation()
  const sheet = useIsBreakpoint('max', 768)
  const [index, setIndex] = useState(0)
  const [target, setTarget] = useState<Element | null>(null)
  const [rect, setRect] = useState<Rect | null>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const coachRef = useRef<HTMLDivElement>(null)
  const arrowRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const bodyId = useId()
  const stop = stops[index]
  const last = index === stops.length - 1

  // The path the tour last put the visitor on. Any other page means the visitor went there.
  const ownPath = useRef(location.pathname)
  const onEndRef = useRef(onEnd)
  onEndRef.current = onEnd

  const targetRef = useRef<Element | null>(null)
  targetRef.current = target

  // The page behind the tour is blocked from the pointer by panels around the spotlight (below), not
  // made inert: inert would also block the spotlighted part, which the visitor is invited to use (a
  // claim in the summary shows its passage on hover). Focus is kept in the coach mark and the
  // spotlighted part by hand, and Escape ends the tour.
  useEffect(() => {
    const before = document.activeElement
    const layer = layerRef.current
    layer?.focus({ preventScroll: true })
    const inSpot = (n: EventTarget | null) => n instanceof Node && (!!coachRef.current?.contains(n) || !!layerRef.current?.contains(n) || !!targetRef.current?.contains(n))
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onEndRef.current(); return }
      if (e.key !== 'Tab') return
      const ring = focusRing(coachRef.current, targetRef.current)
      e.preventDefault()
      if (ring.length === 0) { (coachRef.current?.hidden ? layerRef.current : coachRef.current)?.focus(); return }
      const at = ring.indexOf(document.activeElement as HTMLElement)
      ring[e.shiftKey ? (at <= 0 ? ring.length - 1 : at - 1) : (at === -1 || at === ring.length - 1 ? 0 : at + 1)].focus()
    }
    const onFocusIn = (e: FocusEvent) => {
      if (inSpot(e.target)) return
      const home = coachRef.current && !coachRef.current.hidden ? coachRef.current : layerRef.current
      home?.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('focusin', onFocusIn)
      // Back to where the visitor was, if focus has not gone to something else on its own.
      const now = document.activeElement
      if ((!now || now === document.body || layer?.contains(now)) && before instanceof HTMLElement) before.focus?.()
    }
  }, [])

  function advance() {
    if (last) onEnd()
    else setIndex(index + 1)
  }

  // A navigation the tour did not make ends it.
  useEffect(() => {
    if (location.pathname !== ownPath.current) onEndRef.current()
  }, [location.pathname])

  // Go to the stop's page.
  useEffect(() => {
    setTarget(null)
    setRect(null)
    if (!stop.path) return
    const wanted = pathnameOf(stop.path)
    ownPath.current = wanted
    if (wanted !== location.pathname) navigate(stop.path)
    // Only when the stop changes: a later location change is the visitor's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index])

  // Wait for the anchor, on the stop's page, for a bounded time.
  useEffect(() => {
    if (stop.path && location.pathname !== pathnameOf(stop.path)) return
    // An anchor the page may lack (the first comment with an @-mention) falls back to its wider one.
    const fallback = TOUR_ANCHOR_FALLBACK[stop.anchor]
    const find = () => document.querySelector(`[data-tour="${stop.anchor}"]`) ?? (fallback ? document.querySelector(`[data-tour="${fallback}"]`) : null)
    const found = find()
    if (found) { setTarget(found); return }
    const watcher = new MutationObserver(() => {
      const el = find()
      if (el) { watcher.disconnect(); clearTimeout(giveUp); setTarget(el) }
    })
    watcher.observe(document.body, { childList: true, subtree: true })
    const giveUp = setTimeout(() => { watcher.disconnect(); advance() }, ANCHOR_WAIT_MS)
    return () => { watcher.disconnect(); clearTimeout(giveUp) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, location.pathname])

  // Bring the anchor on screen, then follow it as the page scrolls or resizes.
  useEffect(() => {
    if (!target || !coachRef.current) return
    // The anchor's top edge comes into view, below any sticky header the page keeps at the top of the app area.
    const sticky = document.querySelector<HTMLElement>('.agenda-sticky-header, .bill-list-sticky-header')
    const htmlTarget = target as HTMLElement
    const before = htmlTarget.style?.scrollMarginTop
    if (htmlTarget.style) htmlTarget.style.scrollMarginTop = `${(sticky?.offsetHeight ?? 48) + 12}px`
    target.scrollIntoView?.({ block: 'start', behavior: 'auto' })
    if (htmlTarget.style) htmlTarget.style.scrollMarginTop = before ?? ''
    const update = () => setRect(visibleRect(target))
    update()
    return autoUpdate(target, coachRef.current, update)
  }, [target, index])

  const reference = useMemo(() => rect && {
    getBoundingClientRect: () => ({
      x: rect.left - SPOT_PAD, y: rect.top - SPOT_PAD, left: rect.left - SPOT_PAD, top: rect.top - SPOT_PAD,
      width: rect.width + 2 * SPOT_PAD, height: rect.height + 2 * SPOT_PAD,
      right: rect.left + rect.width + SPOT_PAD, bottom: rect.top + rect.height + SPOT_PAD,
    }),
  }, [rect])
  const { floatingStyles, middlewareData, placement, refs } = useFloating({
    placement: 'bottom',
    // Below, else above, else beside. Where nothing fits (an anchor as tall as the screen) the card
    // overlaps it: shift on both axes, with no limiter, so the card is always whole on screen.
    middleware: [
      offset(GAP),
      flip({ padding: MARGIN, fallbackPlacements: ['top', 'right', 'left'], fallbackStrategy: 'bestFit' }),
      shift({ padding: MARGIN, crossAxis: true, limiter: { fn: ({ x, y }) => ({ x, y }) } }),
      arrow({ element: arrowRef }),
    ],
  })

  // The spotlight's box is the reference: a virtual element, since the anchor itself may be taller than the screen.
  useLayoutEffect(() => { refs.setPositionReference(reference) }, [reference, refs])

  const showing = target !== null && rect !== null

  // Focus moves into each coach mark once it is on screen (a hidden element cannot take focus).
  useEffect(() => {
    if (showing) coachRef.current?.focus({ preventScroll: true })
  }, [showing, index])
  // A device that cannot hover (a touch screen) gets the stop's touch note, one that can gets its hover note.
  const noHover = typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches
  const note = noHover ? stop.touchNote : stop.hoverNote
  const bodyText = note ? `${stop.body} ${note}` : stop.body

  // Four panels around the spotlight take the pointer, so only the spotlighted part of the page can
  // be hovered or clicked. While a stop waits for its anchor, one panel covers the screen.
  const vw = window.innerWidth
  const vh = window.innerHeight
  // An anchor that has left the screen (a click opened the bill text and scrolled the page) or has no size leaves
  // nothing to spotlight: the panels go, so the page can be scrolled to it again, and the coach mark stays.
  const live = showing && rect.width > 0 && rect.height > 0
  const hole = rect && live
    ? {
        l: Math.max(rect.left - SPOT_PAD, 0), t: Math.max(rect.top - SPOT_PAD, 0),
        r: Math.min(rect.left + rect.width + SPOT_PAD, vw), b: Math.min(rect.top + rect.height + SPOT_PAD, vh),
      }
    : null
  const panels: Rect[] = hole
    ? [
        { left: 0, top: 0, width: vw, height: hole.t },
        { left: 0, top: hole.b, width: vw, height: vh - hole.b },
        { left: 0, top: hole.t, width: hole.l, height: hole.b - hole.t },
        { left: hole.r, top: hole.t, width: vw - hole.r, height: hole.b - hole.t },
      ]
    : target === null ? [{ left: 0, top: 0, width: vw, height: vh }] : []

  const side = placement.split('-')[0]
  const arrowSide = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }[side] ?? 'top'

  const card: React.CSSProperties = sheet
    ? {
        position: 'fixed', left: 0, right: 0, bottom: 0, width: '100%', boxSizing: 'border-box',
        borderRadius: '20px 20px 0 0', padding: '18px 20px 20px',
      }
    : { ...floatingStyles, position: 'absolute', width: 380, maxWidth: `calc(100vw - ${2 * MARGIN}px)`, boxSizing: 'border-box', borderRadius: radius.xl, padding: '18px 20px 16px' }

  return createPortal(
    <div
      ref={layerRef}
      data-testid="demo-tour-layer"
      tabIndex={-1}
      // Pointer events pass through it; its panels take them where the page is not spotlighted.
      style={{ position: 'fixed', inset: 0, zIndex: 1100, outline: 'none', pointerEvents: 'none' }}
    >
      {panels.map((p, i) => (
        <div
          key={i}
          data-testid="demo-tour-blocker"
          aria-hidden="true"
          // The panels carry the dim, so the backdrop is the panels' own and needs no shadow.
          style={{ position: 'fixed', left: p.left, top: p.top, width: p.width, height: p.height, pointerEvents: 'auto', background: SCRIM }}
        />
      ))}
      {live && (
        <div
          data-testid="demo-tour-spotlight"
          aria-hidden="true"
          style={{
            position: 'fixed', pointerEvents: 'none',
            left: rect.left - SPOT_PAD, top: rect.top - SPOT_PAD, width: rect.width + 2 * SPOT_PAD, height: rect.height + 2 * SPOT_PAD,
            borderRadius: radius.xl,
            // The ring is Honey. The dim around it is the blocker panels'.
            boxShadow: `0 0 0 4px ${color.accentAmber}`,
          }}
        />
      )}
      <div
        ref={(el) => { coachRef.current = el; refs.setFloating(el) }}
        data-testid="demo-tour-coach"
        className={sheet ? 'demo-tour-sheet' : undefined}
        role="dialog"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        // Stays mounted between stops so the trap keeps its place, and hidden until its anchor is found.
        hidden={!showing}
        style={{
          ...card,
          display: showing ? undefined : 'none',
          // The layer lets pointer events through, and the coach mark would inherit that: its buttons take them back.
          pointerEvents: 'auto',
          background: color.white, color: color.textPrimary, boxShadow: shadow.lg, outline: 'none',
        }}
      >
        {!sheet && (
          <div
            ref={arrowRef}
            data-testid="demo-tour-arrow"
            aria-hidden="true"
            style={{
              position: 'absolute', width: 18, height: 18, background: color.white, transform: 'rotate(45deg)',
              left: middlewareData.arrow?.x != null ? middlewareData.arrow.x : undefined,
              top: middlewareData.arrow?.y != null ? middlewareData.arrow.y : undefined,
              [arrowSide]: -9,
            }}
          />
        )}
        <div style={{ position: 'relative' }}>
          <div style={{ fontSize: fontSize.sm, fontWeight: fontWeight.bold, letterSpacing: '0.06em', textTransform: 'uppercase', color: color.textAmberDark, marginBottom: 6 }}>
            Stop {index + 1} of {stops.length}
          </div>
          <h2 id={titleId} style={{ fontFamily: BRAND_FONT, fontSize: fontSize.xl, fontWeight: fontWeight.bold, lineHeight: 1.25, color: color.textPrimary, margin: '0 0 6px' }}>
            {stop.heading}
          </h2>
          <p id={bodyId} style={{ fontSize: fontSize.base, lineHeight: 1.5, color: color.textPrimary, margin: '0 0 14px' }}>{bodyText}</p>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div data-testid="demo-tour-dots" aria-hidden="true" style={{ display: 'flex', gap: 6 }}>
              {stops.map((s, i) => (
                <span
                  key={i}
                  data-testid="demo-tour-dot"
                  data-current={i === index ? 'true' : 'false'}
                  style={{ width: 7, height: 7, borderRadius: '50%', background: i === index ? color.billBadgeNavy : color.borderStrong }}
                />
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                onClick={onEnd}
                style={{ background: 'none', border: 'none', color: color.textSecondary, fontSize: fontSize.sm, fontFamily: 'inherit', cursor: 'pointer', padding: '8px 6px' }}
              >
                Skip tour
              </button>
              <button
                type="button"
                onClick={advance}
                style={{
                  background: color.billBadgeNavy, color: color.textOnFill, border: 'none', borderRadius: radius.lg, padding: '9px 14px',
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  fontSize: fontSize.base, fontWeight: fontWeight.semibold, fontFamily: 'inherit', cursor: 'pointer',
                }}
              >
                {last ? 'Done' : <>Next<span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.xl }}>arrow_forward</span></>}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
