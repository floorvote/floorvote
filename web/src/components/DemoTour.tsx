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

/** The move between two stops on one page: how long the page takes to scroll and the spotlight to glide from one to the other. */
export const MOVE_MS = 550
/** How long the spotlight and the dim take to glide to a link before the cursor clicks it. */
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

/** A box cut to the app area (what the page scrolls in, below the demo marker), so a tall anchor spotlights what the visitor sees and the ring never covers the marker. */
function clipToApp(r: { left: number; top: number; right: number; bottom: number }): Rect {
  const area = document.querySelector('main')?.getBoundingClientRect()
  // Inset by the ring's width, so the ring itself stays inside the area too.
  const left = Math.max(r.left, area ? area.left + SPOT_PAD : 0, 0)
  const top = Math.max(r.top, area ? area.top + SPOT_PAD : 0, 0)
  const right = Math.min(r.right, area ? area.right - SPOT_PAD : Infinity, window.innerWidth)
  const bottom = Math.min(r.bottom, area ? area.bottom - SPOT_PAD : Infinity, window.innerHeight)
  return { left, top, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) }
}
const visibleRect = (el: Element): Rect => clipToApp(el.getBoundingClientRect())

/** A box cut to the viewport only: what is on screen, wherever on the screen it is (the sidebar lies outside <main>). */
function onScreenRect(el: Element): Rect {
  const r = el.getBoundingClientRect()
  const left = Math.max(r.left, 0)
  const top = Math.max(r.top, 0)
  const right = Math.min(r.right, window.innerWidth)
  const bottom = Math.min(r.bottom, window.innerHeight)
  return { left, top, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) }
}

/** The elements' boxes as they are, off screen or not, joined into one. */
function boundsOf(els: Element[]): Rect | null {
  const all = els.map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
  if (all.length === 0) return null
  const left = Math.min(...all.map((r) => r.left))
  const top = Math.min(...all.map((r) => r.top))
  return { left, top, width: Math.max(...all.map((r) => r.right)) - left, height: Math.max(...all.map((r) => r.bottom)) - top }
}

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** What scrolls the page around an element: its nearest ancestor that scrolls, else the window. */
function scrollerOf(el: Element): HTMLElement | null {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const overflow = getComputedStyle(n).overflowY
    if ((overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') && n.scrollHeight > n.clientHeight) return n
  }
  return null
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
    const r = onScreenRect(el)
    if (r.width <= 0 || r.height <= 0) continue
    // Cut to the viewport only, so a link that is wholly outside it has nothing left.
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
  // Between two stops on one page the tour scrolls the page itself and glides the spotlight from the old stop to the new, the coach mark waiting.
  const [moving, setMoving] = useState(false)
  const movingRef = useRef(false)
  // Where the spotlight was when the move began.
  const rectRef = useRef<Rect | null>(null)
  rectRef.current = rect
  const moveFrom = useRef<Rect | null>(null)
  // The click before a page change: where the cursor starts and ends, and how far along it is.
  const [click, setClick] = useState<{ from: Point; to: Point; nextIndex: number } | null>(null)
  const [clickPhase, setClickPhase] = useState<'start' | 'glide' | 'ripple'>('start')
  const clickRef = useRef(false)
  clickRef.current = click !== null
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
      setRect(link.rect)
      setClickPhase('start')
      setClick({ from, to: link.point, nextIndex: index + 1 })
      return
    }
    // The same page: the tour scrolls there itself, the spotlight gliding along.
    movingRef.current = samePage && !reducedMotion
    moveFrom.current = rectRef.current
    setMoving(movingRef.current)
    setIndex(index + 1)
  }

  // The click: the cursor leaves the Next button for the link, a ripple pulses there, and the tour goes on to the next stop.
  useEffect(() => {
    if (!click) return
    const timers = [
      setTimeout(() => setClickPhase('glide'), CURSOR_LAG_MS),
      setTimeout(() => setClickPhase('ripple'), CURSOR_LAG_MS + CURSOR_MS),
      setTimeout(() => { setClick(null); setIndex(click.nextIndex) }, CURSOR_LAG_MS + CURSOR_MS + RIPPLE_MS),
    ]
    return () => timers.forEach(clearTimeout)
  }, [click])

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
    const margin = (sticky?.offsetHeight ?? 48) + 12
    // The spotlight is the union of what the anchor names now, so an element the page adds or drops is followed.
    const live = () => {
      const els = anchorElements(stop.anchor)
      return unionRect(els.length > 0 ? els : targets)
    }
    const update = () => {
      if (movingRef.current || clickRef.current) return
      setRect(live())
    }
    const cleanups: Array<() => void> = []
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(update)
      targets.forEach((t) => ro.observe(t))
      cleanups.push(() => ro.disconnect())
    }
    const from = moveFrom.current
    if (!movingRef.current || !from) {
      movingRef.current = false
      setMoving(false)
      const htmlTarget = first as HTMLElement
      const before = htmlTarget.style?.scrollMarginTop
      if (htmlTarget.style) htmlTarget.style.scrollMarginTop = `${margin}px`
      first.scrollIntoView?.({ block: 'start', behavior: 'auto' })
      if (htmlTarget.style) htmlTarget.style.scrollMarginTop = before ?? ''
      update()
    } else {
      // The move: scroll the page ourselves to where scrollIntoView({ block: 'start' }) would leave the anchor, easing over MOVE_MS, and
      // on every frame put the spotlight between where it was and where the new anchor is at that moment. The last frame lands on the anchor.
      const scroller = scrollerOf(first)
      const startTop = scroller ? scroller.scrollTop : window.scrollY
      const areaTop = scroller ? scroller.getBoundingClientRect().top : 0
      const room = scroller ? scroller.scrollHeight - scroller.clientHeight : Infinity
      const endTop = Math.max(0, Math.min(startTop + first.getBoundingClientRect().top - (areaTop + margin), room))
      let began: number | null = null
      let frame = 0
      const step = (now: number) => {
        began ??= now
        const t = Math.min((now - began) / MOVE_MS, 1)
        const top = lerp(startTop, endTop, easeInOutCubic(t))
        if (scroller) scroller.scrollTop = top
        else window.scrollTo(0, top)
        if (t >= 1) {
          movingRef.current = false
          setMoving(false)
          setRect(live())
          return
        }
        const to = boundsOf(anchorElements(stop.anchor))
        if (to) {
          const e = easeInOutCubic(t)
          const cut = clipToApp({
            left: lerp(from.left, to.left, e), top: lerp(from.top, to.top, e),
            right: lerp(from.left + from.width, to.left + to.width, e), bottom: lerp(from.top + from.height, to.top + to.height, e),
          })
          if (cut.width > 0 && cut.height > 0) setRect(cut)
        }
        frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
      cleanups.push(() => cancelAnimationFrame(frame))
    }
    const stopFollowing = autoUpdate(first, coachRef.current, update)
    return () => { stopFollowing(); cleanups.forEach((c) => c()) }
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
    : held === null ? [{ left: 0, top: 0, width: vw, height: vh }] : []
  // The spotlight and the dim ease to the link before the click, and never under reduced motion. A move sets them every frame itself.
  const ease = click !== null && !reducedMotion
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
      {live && (
        <div
          data-testid="demo-tour-spotlight"
          aria-hidden="true"
          style={{
            position: 'fixed', pointerEvents: 'none',
            left: rect.left - SPOT_PAD, top: rect.top - SPOT_PAD, width: rect.width + 2 * SPOT_PAD, height: rect.height + 2 * SPOT_PAD,
            borderRadius: radius.xl,
            transition: easeIn(['left', 'top', 'width', 'height']),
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
