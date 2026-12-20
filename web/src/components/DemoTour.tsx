import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { arrow, autoUpdate, flip, offset, shift, useFloating } from '@floating-ui/react'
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

/** The smooth scroll between two stops on one page: the longest the tour waits for it to end when the browser sends no `scrollend`. */
export const SCROLL_FALLBACK_MS = 1000
/** No scroll event this soon after asking for one means nothing is scrolling (the anchor was already in place). */
const SCROLL_IDLE_MS = 150
/** How long the spotlight and the dim take to move to a new place. */
const GLIDE_MS = 400
/** The click before a page change: the cursor's trip from the Next button to the link, and the ripple that follows. */
const CURSOR_MS = 700
const RIPPLE_MS = 300
/** The cursor starts a moment after the sequence does, so it is drawn at the Next button first. */
const CURSOR_LAG_MS = 30

/** Space between the spotlight's edge and the anchor. */
const SPOT_PAD = 4
/** The coach mark's gap from the spotlight, and its margin from the viewport edge. */
const GAP = 18
const MARGIN = 16

type Rect = { left: number; top: number; width: number; height: number }
type Point = { x: number; y: number }

const prefersReducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** The elements an anchor names: every one whose `data-tour` token list has the name. */
const anchorElements = (anchor: string): Element[] => [...document.querySelectorAll(`[data-tour~="${anchor}"]`)]

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** What Tab visits, in order: the coach mark's own controls, then whatever the spotlighted part of the page offers. */
function focusRing(coach: HTMLElement | null, anchors: Element[]): HTMLElement[] {
  const inside = (root: Element | null) => (root ? [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.closest('[hidden]')) : [])
  return [...inside(coach), ...anchors.flatMap((a) => [...(a instanceof HTMLElement && a.matches(FOCUSABLE) ? [a] : []), ...inside(a)])]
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

/** What a stop spotlights: the union of its elements' visible boxes. An element with nothing visible (off screen, no size) adds nothing. */
function unionRect(els: Element[]): Rect {
  const seen = els.map(visibleRect).filter((r) => r.width > 0 && r.height > 0)
  if (seen.length === 0) return { left: 0, top: 0, width: 0, height: 0 }
  const left = Math.min(...seen.map((r) => r.left))
  const top = Math.min(...seen.map((r) => r.top))
  const right = Math.max(...seen.map((r) => r.left + r.width))
  const bottom = Math.max(...seen.map((r) => r.top + r.height))
  return { left, top, width: right - left, height: bottom - top }
}

const centerOf = (r: Rect): Point => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })

/** A link to the stop's page the visitor could click right now: in the viewport, with a size, and not part of the tour. */
function visibleLinkTo(path: string): { rect: Rect; point: Point } | null {
  const wanted = pathnameOf(path)
  for (const el of document.querySelectorAll<HTMLElement>('a[href], [data-tour-href]')) {
    if (el.closest('[data-testid="demo-tour-layer"]')) continue
    const href = el.getAttribute('data-tour-href') ?? el.getAttribute('href') ?? ''
    let url: URL
    try { url = new URL(href, window.location.href) } catch { continue }
    if (url.origin !== window.location.origin || url.pathname !== wanted) continue
    const r = visibleRect(el)
    if (r.width <= 0 || r.height <= 0) continue
    // The viewport clip in visibleRect also cuts a link that is wholly outside it to nothing, so a link here is on screen.
    return { rect: r, point: centerOf(r) }
  }
  return null
}

/** The visitor's pointer: a plain arrow. Its colors are tokens, set in `style` so both color modes read. */
function GhostCursor({ at, glide }: { at: Point; glide: boolean }) {
  return (
    <div
      data-testid="demo-tour-cursor"
      aria-hidden="true"
      style={{
        position: 'fixed', left: at.x, top: at.y, width: 0, height: 0, pointerEvents: 'none',
        transition: glide ? `left ${CURSOR_MS}ms cubic-bezier(0.45, 0, 0.2, 1), top ${CURSOR_MS}ms cubic-bezier(0.45, 0, 0.2, 1)` : undefined,
      }}
    >
      <svg width="22" height="26" viewBox="0 0 22 26" style={{ display: 'block', overflow: 'visible' }}>
        <path d="M1 1 L1 20 L6 15.5 L9.5 23.5 L13 22 L9.6 14.2 L16.5 14 Z" style={{ fill: color.textPrimary, stroke: color.white, strokeWidth: 1.5, strokeLinejoin: 'round' }} />
      </svg>
    </div>
  )
}

/** The pulse where the cursor clicks: a Honey ring that grows and fades. */
function Ripple({ at }: { at: Point }) {
  return (
    <div
      data-testid="demo-tour-ripple"
      aria-hidden="true"
      style={{
        position: 'fixed', left: at.x, top: at.y, width: 0, height: 0, pointerEvents: 'none',
      }}
    >
      <span style={{
        position: 'absolute', left: -18, top: -18, width: 36, height: 36, boxSizing: 'border-box', borderRadius: '50%',
        border: `3px solid ${color.accentAmber}`, animation: `demo-tour-ripple ${RIPPLE_MS}ms ease-out forwards`,
      }} />
    </div>
  )
}

export function DemoTour({ stops, onEnd }: { stops: DemoTourStop[]; onEnd: () => void }) {
  const navigate = useNavigate()
  const location = useLocation()
  const sheet = useIsBreakpoint('max', 768)
  const [index, setIndex] = useState(0)
  // The elements the stop spotlights (the anchor's elements, found once the page has them), and their union's box.
  const [held, setHeld] = useState<{ els: Element[]; index: number } | null>(null)
  const [rect, setRect] = useState<Rect | null>(null)
  // Between two stops on one page the page scrolls smoothly: the dim closes, the coach mark waits, and both come back at the new stop.
  const [moving, setMoving] = useState(false)
  const movingRef = useRef(false)
  // The click before a page change: where the cursor starts and ends, and how far along it is.
  const [click, setClick] = useState<{ from: Point; to: Point; nextIndex: number } | null>(null)
  const [clickPhase, setClickPhase] = useState<'start' | 'glide' | 'ripple'>('start')
  const clickRef = useRef(false)
  clickRef.current = click !== null
  // Whether the spotlight and the dim ease to their next place. Only around a move: while the page scrolls under the visitor's hand they must keep up.
  const [glide, setGlide] = useState(false)
  const nextButtonRef = useRef<HTMLButtonElement>(null)
  const reducedMotion = prefersReducedMotion()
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

  const targetsRef = useRef<Element[]>([])
  targetsRef.current = held?.els ?? []
  // Only the current stop's elements: while the tour moves to a stop on the same page, `held` still has the last stop's.
  const targets = held && held.index === index ? held.els : null

  // The page behind the tour is blocked from the pointer by panels around the spotlight (below), not
  // made inert: inert would also block the spotlighted part, which the visitor is invited to use (a
  // claim in the summary shows its passage on hover). Focus is kept in the coach mark and the
  // spotlighted part by hand, and Escape ends the tour.
  useEffect(() => {
    const before = document.activeElement
    const layer = layerRef.current
    layer?.focus({ preventScroll: true })
    const inSpot = (n: EventTarget | null) => n instanceof Node && (!!coachRef.current?.contains(n) || !!layerRef.current?.contains(n) || targetsRef.current.some((t) => t.contains(n)))
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onEndRef.current(); return }
      if (e.key !== 'Tab') return
      const ring = focusRing(coachRef.current, targetsRef.current)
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
    if (last) { onEnd(); return }
    if (clickRef.current) return
    const next = stops[index + 1]
    const samePage = !next.path || pathnameOf(next.path) === location.pathname
    // Another page: if the visitor could click a link there, show the click first.
    const link = !samePage && !reducedMotion && next.path ? visibleLinkTo(next.path) : null
    const nextBox = nextButtonRef.current?.getBoundingClientRect()
    if (link) {
      movingRef.current = false
      setMoving(false)
      const from = nextBox && nextBox.width > 0 ? { x: nextBox.left + nextBox.width / 2, y: nextBox.top + nextBox.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight / 2 }
      setGlide(true)
      setRect(link.rect)
      setClickPhase('start')
      setClick({ from, to: link.point, nextIndex: index + 1 })
      return
    }
    // The same page: scroll there smoothly, the dim closing while it goes.
    movingRef.current = samePage && !reducedMotion
    if (!movingRef.current) setMoving(false)
    else {
      setGlide(true)
      setMoving(true)
      setRect((r) => (r ? { left: centerOf(r).x, top: centerOf(r).y, width: 0, height: 0 } : r))
    }
    setIndex(index + 1)
  }

  // The click: the cursor leaves the Next button for the link, a ripple pulses there, and the tour goes on to the next stop.
  useEffect(() => {
    if (!click) return
    const timers = [
      setTimeout(() => setClickPhase('glide'), CURSOR_LAG_MS),
      setTimeout(() => setClickPhase('ripple'), CURSOR_LAG_MS + CURSOR_MS),
      setTimeout(() => { setGlide(false); setClick(null); setIndex(click.nextIndex) }, CURSOR_LAG_MS + CURSOR_MS + RIPPLE_MS),
    ]
    return () => timers.forEach(clearTimeout)
  }, [click])

  // The spotlight stops easing a moment after the move that needed it.
  useEffect(() => {
    if (!glide || moving || click) return
    const t = setTimeout(() => setGlide(false), GLIDE_MS + 50)
    return () => clearTimeout(t)
  }, [glide, moving, click])

  // A navigation the tour did not make ends it.
  useEffect(() => {
    if (location.pathname !== ownPath.current) onEndRef.current()
  }, [location.pathname])

  // Go to the stop's page.
  useEffect(() => {
    // A stop on the page the tour is already on keeps the old spotlight until the page has scrolled to the new one.
    if (!movingRef.current) { setHeld(null); setRect(null) }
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
    const found = anchorElements(stop.anchor)
    if (found.length > 0) { setHeld({ els: found, index }); return }
    const watcher = new MutationObserver(() => {
      const els = anchorElements(stop.anchor)
      if (els.length > 0) { watcher.disconnect(); clearTimeout(giveUp); setHeld({ els, index }) }
    })
    watcher.observe(document.body, { childList: true, subtree: true })
    const giveUp = setTimeout(() => { watcher.disconnect(); advance() }, ANCHOR_WAIT_MS)
    return () => { watcher.disconnect(); clearTimeout(giveUp) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, location.pathname])

  // Bring the anchor on screen, then follow it as the page scrolls or resizes.
  useEffect(() => {
    if (!targets || !coachRef.current) return
    // The part of the anchor that comes into view is its top edge, below any sticky header the page keeps at the top of the app area.
    const first = targets.reduce((a, b) => (b.getBoundingClientRect().top < a.getBoundingClientRect().top ? b : a))
    const sticky = document.querySelector<HTMLElement>('.agenda-sticky-header, .bill-list-sticky-header')
    const htmlTarget = first as HTMLElement
    const before = htmlTarget.style?.scrollMarginTop
    if (htmlTarget.style) htmlTarget.style.scrollMarginTop = `${(sticky?.offsetHeight ?? 48) + 12}px`
    const smooth = movingRef.current
    first.scrollIntoView?.({ block: 'start', behavior: smooth ? 'smooth' : 'auto' })
    if (htmlTarget.style) htmlTarget.style.scrollMarginTop = before ?? ''
    // The spotlight is the union of what the anchor names now, so an element the page adds or drops is followed.
    const update = () => {
      if (movingRef.current || clickRef.current) return
      const els = anchorElements(stop.anchor)
      setRect(unionRect(els.length > 0 ? els : targets))
    }
    const watchers: Array<() => void> = []
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(update)
      targets.forEach((t) => ro.observe(t))
      watchers.push(() => ro.disconnect())
    }
    if (!smooth) {
      update()
    } else {
      // Wait for the scroll to end: `scrollend` where the browser has it, else when scrolling has stopped for a moment, else after a fixed wait.
      let done = false
      let idle: ReturnType<typeof setTimeout> | undefined
      const finish = () => {
        if (done) return
        done = true
        movingRef.current = false
        setMoving(false)
        setRect(unionRect(anchorElements(stop.anchor).length > 0 ? anchorElements(stop.anchor) : targets))
      }
      const onScroll = () => { clearTimeout(idle); idle = setTimeout(finish, SCROLL_FALLBACK_MS) }
      document.addEventListener('scrollend', finish, true)
      document.addEventListener('scroll', onScroll, true)
      const hard = setTimeout(finish, SCROLL_FALLBACK_MS)
      idle = setTimeout(finish, SCROLL_IDLE_MS)
      watchers.push(() => {
        document.removeEventListener('scrollend', finish, true)
        document.removeEventListener('scroll', onScroll, true)
        clearTimeout(idle)
        clearTimeout(hard)
      })
    }
    const stopFollowing = autoUpdate(first, coachRef.current, update)
    return () => { stopFollowing(); watchers.forEach((w) => w()) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets, index])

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

  const busy = moving || click !== null
  const showing = held !== null && rect !== null

  // Focus moves into each coach mark once it is on screen (a hidden element cannot take focus).
  useEffect(() => {
    if (showing && !busy) coachRef.current?.focus({ preventScroll: true })
  }, [showing, busy, index])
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
  const live = showing && !moving && rect.width > 0 && rect.height > 0
  // While the page scrolls to the next stop the hole closes to a point, so the whole page is dimmed and blocked; the next stop opens it again.
  const hole = rect && (live || (moving && showing))
    ? (() => {
        const pad = moving ? 0 : SPOT_PAD
        return {
          l: Math.min(Math.max(rect.left - pad, 0), vw), t: Math.min(Math.max(rect.top - pad, 0), vh),
          r: Math.max(Math.min(rect.left + rect.width + pad, vw), 0), b: Math.max(Math.min(rect.top + rect.height + pad, vh), 0),
        }
      })()
    : null
  const panels: Rect[] = hole
    ? [
        { left: 0, top: 0, width: vw, height: hole.t },
        { left: 0, top: hole.b, width: vw, height: vh - hole.b },
        { left: 0, top: hole.t, width: hole.l, height: hole.b - hole.t },
        { left: hole.r, top: hole.t, width: vw - hole.r, height: hole.b - hole.t },
      ]
    : held === null ? [{ left: 0, top: 0, width: vw, height: vh }] : []
  // The spotlight and the dim ease to a new place only around a move, and never under reduced motion.
  const ease = glide && !reducedMotion
  const easeIn = (props: string[]) => (ease ? props.map((p) => `${p} ${GLIDE_MS}ms ease`).join(', ') : undefined)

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
          style={{ position: 'fixed', left: p.left, top: p.top, width: p.width, height: p.height, pointerEvents: 'auto', background: SCRIM, transition: easeIn(['left', 'top', 'width', 'height']) }}
        />
      ))}
      {(live || (moving && showing)) && (
        <div
          data-testid="demo-tour-spotlight"
          aria-hidden="true"
          style={{
            position: 'fixed', pointerEvents: 'none',
            left: rect.left - (moving ? 0 : SPOT_PAD), top: rect.top - (moving ? 0 : SPOT_PAD),
            width: rect.width + (moving ? 0 : 2 * SPOT_PAD), height: rect.height + (moving ? 0 : 2 * SPOT_PAD),
            borderRadius: radius.xl, opacity: moving ? 0 : 1,
            transition: easeIn(['left', 'top', 'width', 'height', 'opacity']),
            // The ring is Honey. The dim around it is the blocker panels'.
            boxShadow: `0 0 0 4px ${color.accentAmber}`,
          }}
        />
      )}
      {busy && <div data-testid="demo-tour-motion-shield" aria-hidden="true" style={{ position: 'fixed', left: 0, top: 0, width: '100%', height: '100%', pointerEvents: 'auto' }} />}
      {click && (
        <>
          <style>{`@keyframes demo-tour-ripple { from { transform: scale(0.3); opacity: 1; } to { transform: scale(1.6); opacity: 0; } }`}</style>
          <GhostCursor at={clickPhase === 'start' ? click.from : click.to} glide={clickPhase === 'glide'} />
          {clickPhase === 'ripple' && <Ripple at={click.to} />}
        </>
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
        hidden={!showing || busy}
        style={{
          ...card,
          display: showing && !busy ? undefined : 'none',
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
                ref={nextButtonRef}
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
