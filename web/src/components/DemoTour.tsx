import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { arrow, autoUpdate, flip, offset, shift, useFloating } from '@floating-ui/react'
import type { DemoTourStop } from '../../../shared/demoGuide'
import { color, fontSize, fontWeight, radius, shadow, BRAND_FONT } from '../styles/tokens'
import { useIsBreakpoint } from '../hooks/use-is-breakpoint'
import { useFocusTrap } from '../lib/useFocusTrap'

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

/** Space between the spotlight's edge and the anchor. */
const SPOT_PAD = 4
/** The coach mark's gap from the spotlight, and its margin from the viewport edge. */
const GAP = 18
const MARGIN = 16

type Rect = { left: number; top: number; width: number; height: number }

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

  // Focus is trapped for the whole tour, between stops too, so the page stays inert while one loads.
  useFocusTrap({ active: true, containerRef: layerRef, onEscape: () => onEndRef.current(), initialFocus: 'container' })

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
    const find = () => document.querySelector(`[data-tour="${stop.anchor}"]`)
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
      // Transparent and above the page, so a click lands on nothing while the tour runs.
      style={{ position: 'fixed', inset: 0, zIndex: 1100, outline: 'none' }}
    >
      {showing && (
        <div
          data-testid="demo-tour-spotlight"
          aria-hidden="true"
          style={{
            position: 'fixed', pointerEvents: 'none',
            left: rect.left - SPOT_PAD, top: rect.top - SPOT_PAD, width: rect.width + 2 * SPOT_PAD, height: rect.height + 2 * SPOT_PAD,
            borderRadius: radius.xl,
            // The dimmed page is the shadow around the hole, and the ring is Honey.
            boxShadow: `0 0 0 4px ${color.accentAmber}, 0 0 0 9999px rgba(0, 0, 0, 0.55)`,
          }}
        />
      )}
      <div
        ref={(el) => { coachRef.current = el; refs.setFloating(el) }}
        data-testid="demo-tour-coach"
        className={sheet ? 'demo-tour-sheet' : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        // Stays mounted between stops so the trap keeps its place, and hidden until its anchor is found.
        hidden={!showing}
        style={{
          ...card,
          display: showing ? undefined : 'none',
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
          <p id={bodyId} style={{ fontSize: fontSize.base, lineHeight: 1.5, color: color.textPrimary, margin: '0 0 14px' }}>{stop.body}</p>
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
