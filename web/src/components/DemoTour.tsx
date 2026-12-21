import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { autoUpdate } from '@floating-ui/react'
import type { DemoTourStop } from '../../../shared/demoGuide'
import { color, fontSize, fontWeight, radius, shadow, BRAND_FONT } from '../styles/tokens'
import { useIsBreakpoint } from '../hooks/use-is-breakpoint'
import { useSetDemoTourStop } from '../context/DemoTourStopContext'
import { clampBox, fitLine, placeCoach, scrollTopFor, COACH_WIDTH, GAP, MARGIN, SCROLL_MARGIN, SHEET_BELOW, SPOT_PAD, type Box, type CoachPlacement, type Side } from './demoTourGeometry'

// The demo tour (#1284): coach marks the demo welcome offers, one per stop. Each spotlights one
// thing in the app (a `data-tour` anchor, named by the stop) and says why it matters to the
// visitor's fictional organization. A stop can live on another page: the tour navigates there,
// waits for the anchor to render, and skips the stop when it never does (the visitor may have
// changed the data). Nothing starts it but the welcome's "Show me around".
//
// The spotlight is drawn inside the page's own scroll container (the app's <main>), in its content
// coordinates, so the browser scrolls it with the page: it never lags, and it bounces with the page
// on an elastic overscroll. It is one element: a Honey outline drawn inside its box, and a spread
// shadow that dims everything around it, so the hole has exactly the outline's rounded shape. What
// lies outside the scroll container (the sidebar, the demo marker) is dimmed by fixed panels, which
// never move while the page scrolls. The coach mark is placed by a pure function (demoTourGeometry.ts):
// beside the spotlight in the same content, or docked and fixed to the screen. A stop about a whole page
// (`spotlight: false`) draws no spotlight and no dim, and blocks the page with clear panels.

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
/** Bringing a link the visitor scrolled away back into view, before the cursor moves to it. */
const LINK_SCROLL_MS = 350

/** The Honey outline's width, drawn inside the spotlight's box so it is never cut by an edge. */
const STROKE = 3
/** The spotlight's corners: a card's (radius.lg) seen 8px out reads as the same curve, and the anchor's corners stay inside. */
const SPOT_RADIUS = radius.lg

type Rect = Box
type Point = { x: number; y: number }
/** Where a spotlight is drawn: in a scroll container's content, on the page (the document scrolls it), or fixed to the screen. */
type Host = { kind: 'scroll'; el: HTMLElement } | { kind: 'page' } | { kind: 'fixed' }
/** A spotlight: its box in its host's coordinates, the extent it may cover there, and the host's frame on screen. */
type Spot = { host: Host; box: Rect; bounds: { width: number; height: number }; frame: Rect }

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
const viewport = () => ({ width: window.innerWidth, height: window.innerHeight })
const pad = (r: Rect): Rect => ({ left: r.left - SPOT_PAD, top: r.top - SPOT_PAD, width: r.width + 2 * SPOT_PAD, height: r.height + 2 * SPOT_PAD })
const intersect = (a: Rect, b: Rect): Rect => {
  const left = Math.max(a.left, b.left)
  const top = Math.max(a.top, b.top)
  return { left, top, width: Math.max(Math.min(a.left + a.width, b.left + b.width) - left, 0), height: Math.max(Math.min(a.top + a.height, b.top + b.height) - top, 0) }
}
const sameBox = (a: Rect, b: Rect) => a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height

type Edges = { left: number; top: number; right: number; bottom: number; width: number; height: number }
/** Boxes as they are, off screen or not, joined into one. A box with no size adds nothing. */
function boundsOf(rects: Edges[]): Rect | null {
  const all = rects.filter((r) => r.width > 0 && r.height > 0)
  if (all.length === 0) return null
  const left = Math.min(...all.map((r) => r.left))
  const top = Math.min(...all.map((r) => r.top))
  return { left, top, width: Math.max(...all.map((r) => r.right)) - left, height: Math.max(...all.map((r) => r.bottom)) - top }
}

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const lerpBox = (a: Rect, b: Rect, t: number): Rect => ({ left: lerp(a.left, b.left, t), top: lerp(a.top, b.top, t), width: lerp(a.width, b.width, t), height: lerp(a.height, b.height, t) })

const scrolls = (n: Element) => { const o = getComputedStyle(n).overflowY; return o === 'auto' || o === 'scroll' || o === 'overlay' }

/**
 * An element's box where it sits in the page's flow. A sticky header (the Bills bar) is measured as if it did
 * not stick, so a spotlight measured after a scroll stays where the bar is in the content, not where it is stuck.
 */
function flowRect(e: Element): DOMRect {
  if (!(e instanceof HTMLElement) || getComputedStyle(e).position !== 'sticky') return e.getBoundingClientRect()
  const was = e.style.position
  e.style.position = 'static'
  const r = e.getBoundingClientRect()
  e.style.position = was
  return r
}

/** What the tour draws inside a scroll container: the spotlight and its blockers. Never counted as the page's content. */
const OWN = 'data-tour-own'

/** How tall a scroll container's content is, without what the tour draws in it (which would hold its old height up). */
function contentHeight(host: HTMLElement): number {
  const own = [...host.querySelectorAll<HTMLElement>(`:scope > [${OWN}]`)]
  const was = own.map((o) => o.style.display)
  own.forEach((o) => { o.style.display = 'none' })
  const h = host.scrollHeight
  own.forEach((o, i) => { o.style.display = was[i] })
  return h
}

/** An element's height as it would lay out (at `width`, if given), even while it is hidden: measured for real, never guessed. */
function heightOf(el: HTMLElement, width?: number): number {
  const st = el.style
  const was = { display: st.display, visibility: st.visibility, width: st.width, hidden: el.hidden }
  if (el.hidden || st.display === 'none') { el.hidden = false; st.display = 'block'; st.visibility = 'hidden' }
  if (width !== undefined) st.width = `${width}px`
  const h = el.offsetHeight
  st.display = was.display; st.visibility = was.visibility; st.width = was.width; el.hidden = was.hidden
  return h
}

/** The scroll container a spotlight is drawn in: the nearest ancestor that scrolls and is positioned (the app's <main>), else none. */
function hostScroller(el: Element): HTMLElement | null {
  for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
    if (scrolls(n) && getComputedStyle(n).position !== 'static') return n
  }
  return null
}

/** What scrolls the page around an element: its nearest ancestor that scrolls with room to, else the window. */
function scrollerOf(el: Element): HTMLElement | null {
  for (let n = el.parentElement; n; n = n.parentElement) {
    if (scrolls(n) && n.scrollHeight > n.clientHeight) return n
  }
  return null
}

/**
 * How much of the top of a scroller is covered by headers that stick there while `target` is at the top:
 * a sticky element sticks only inside its parent, so only those whose parent holds the target (and that
 * come before it) count. Their stuck `top` plus their height, the largest of them.
 */
function stickyCover(target: Element, scroller: Element | null): number {
  let cover = 0
  let child: Element = target
  for (let parent = target.parentElement; parent; child = parent, parent = parent.parentElement) {
    for (const s of parent.children) {
      if (s === child) break
      const cs = getComputedStyle(s)
      if (cs.position !== 'sticky') continue
      const top = parseFloat(cs.top)
      if (Number.isNaN(top)) continue
      cover = Math.max(cover, top + s.getBoundingClientRect().height)
    }
    if (parent === scroller || parent === document.body) break
  }
  return cover
}

/** The topmost of the elements: the one a stop is scrolled to. */
const topmost = (els: Element[]) => els.reduce((a, b) => (b.getBoundingClientRect().top < a.getBoundingClientRect().top ? b : a))

/**
 * The spotlight for the elements, in the coordinates of whatever scrolls them, so the browser keeps it on them.
 * An element marked `data-tour-fit` (a long list) counts only its first rows (`data-tour-row`; as many as the
 * attribute's number at most) that end by `fitLimit`, a line in the content set when the stop opens that leaves
 * room for the coach mark below: the top of the list, not all of it.
 */
function measureSpot(els: Element[], fitLimit: number | null = null): Spot | null {
  const host = els.length > 0 ? hostScroller(topmost(els)) : null
  const r = host?.getBoundingClientRect()
  const frame = host && r
    ? { left: r.left + host.clientLeft, top: r.top + host.clientTop, width: host.clientWidth, height: host.clientHeight }
    : { left: 0, top: 0, ...viewport() }
  // Content and screen: content y `scrolled` is at screen y `origin`.
  const scrolled = host ? host.scrollTop : window.scrollY
  const origin = host ? frame.top : 0
  const rects = els.map((e) => {
    const b = flowRect(e)
    let bottom = b.bottom
    if (fitLimit !== null && e.hasAttribute('data-tour-fit')) {
      const most = parseInt(e.getAttribute('data-tour-fit') ?? '', 10)
      const rows = [...e.querySelectorAll('[data-tour-row]')]
        .map((row) => { const rr = row.getBoundingClientRect(); return { top: rr.top - origin + scrolled, bottom: rr.bottom - origin + scrolled } })
        .filter((row) => row.bottom > row.top)
      const line = fitLine({ rows, maxRows: Number.isNaN(most) ? Infinity : most, limit: fitLimit - SPOT_PAD })
      bottom = Math.min(b.bottom, line - scrolled + origin)
    }
    return { left: b.left, top: b.top, right: b.right, bottom, width: b.width, height: bottom - b.top }
  })
  const raw = boundsOf(rects)
  if (!raw) return null
  const box = pad(raw)
  if (host) {
    const bounds = { width: host.clientWidth, height: Math.max(contentHeight(host), host.clientHeight) }
    const inContent = { ...box, left: box.left - frame.left + host.scrollLeft, top: box.top - frame.top + host.scrollTop }
    return { host: { kind: 'scroll', el: host }, box: clampBox(inContent, bounds), bounds, frame }
  }
  const de = document.documentElement
  const bounds = { width: Math.max(de.scrollWidth, window.innerWidth), height: Math.max(de.scrollHeight, window.innerHeight) }
  return { host: { kind: 'page' }, box: clampBox({ ...box, left: box.left + window.scrollX, top: box.top + window.scrollY }, bounds), bounds, frame }
}

/** A box on screen as a spotlight fixed to the screen, cut to it so its outline shows whole. */
function fixedSpot(onScreen: Rect): Spot {
  const v = viewport()
  return { host: { kind: 'fixed' }, box: clampBox(onScreen, v), bounds: v, frame: { left: 0, top: 0, ...v } }
}

/** Where a spotlight is on screen now, and the part of it that shows (inside its scroll container and the screen). */
function onScreen(s: Spot): { box: Rect; seen: Rect } {
  let box = s.box
  if (s.host.kind === 'scroll') {
    const h = s.host.el
    const r = h.getBoundingClientRect()
    box = { ...box, left: box.left + r.left + h.clientLeft - h.scrollLeft, top: box.top + r.top + h.clientTop - h.scrollTop }
    return { box, seen: intersect(intersect(box, { left: r.left + h.clientLeft, top: r.top + h.clientTop, width: h.clientWidth, height: h.clientHeight }), { left: 0, top: 0, ...viewport() }) }
  }
  if (s.host.kind === 'page') box = { ...box, left: box.left - window.scrollX, top: box.top - window.scrollY }
  return { box, seen: intersect(box, { left: 0, top: 0, ...viewport() }) }
}

const centerOf = (r: Rect): Point => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
const rectOf = (el: Element): Rect => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } }
const inside = (r: Rect, area: Rect) => r.left >= area.left && r.top >= area.top && r.left + r.width <= area.left + area.width && r.top + r.height <= area.top + area.height

/** Where a person would click a link: its `data-tour-click` part (a bill card's title), at the middle of its first line of text. */
function clickPointOf(link: Element): Point {
  const part = link.querySelector('[data-tour-click]') ?? link
  if (typeof document.createRange === 'function') {
    const range = document.createRange()
    range.selectNodeContents(part)
    const first = typeof range.getClientRects === 'function' ? [...range.getClientRects()].find((r) => r.width > 0 && r.height > 0) : undefined
    if (first) return centerOf(first)
  }
  return centerOf(rectOf(part))
}

/**
 * A link to the stop's page the visitor could click: an `a[href]` or a `[data-tour-href]` (a bill card) on this
 * site with that pathname, not part of the tour. One that shows whole is clicked where it is. Failing that,
 * one in a scroll container that fits in it is scrolled into view first (`scrollTo`). Failing both, none.
 */
function linkTo(path: string): { el: Element; scroller: HTMLElement | null; scrollTo: number | null } | null {
  const wanted = pathnameOf(path)
  let fallback: { el: Element; scroller: HTMLElement; scrollTo: number } | null = null
  for (const el of document.querySelectorAll<HTMLElement>('a[href], [data-tour-href]')) {
    if (el.closest('[data-testid="demo-tour-layer"]')) continue
    const href = el.getAttribute('data-tour-href') ?? el.getAttribute('href') ?? ''
    let url: URL
    try { url = new URL(href, window.location.href) } catch { continue }
    if (url.origin !== window.location.origin || url.pathname !== wanted) continue
    const r = rectOf(el)
    if (r.width <= 0 || r.height <= 0) continue
    const host = hostScroller(el)
    const area = host ? intersect(rectOf(host), { left: 0, top: 0, ...viewport() }) : { left: 0, top: 0, ...viewport() }
    if (inside(r, area)) return { el, scroller: null, scrollTo: null }
    if (fallback || !host) continue
    const cover = stickyCover(el, host)
    const room = area.height - cover - 2 * SCROLL_MARGIN
    if (r.height > room || r.left < area.left || r.left + r.width > area.left + area.width) continue
    // Up: its top just below the headers. Down: its bottom just above the scroller's bottom.
    const delta = r.top < area.top + cover + SCROLL_MARGIN ? r.top - (area.top + cover + SCROLL_MARGIN) : r.top + r.height - (area.top + area.height - SCROLL_MARGIN)
    const max = Math.max(0, host.scrollHeight - host.clientHeight)
    const to = Math.max(0, Math.min(host.scrollTop + delta, max))
    // A link the scroller cannot bring whole into view (past its end) is not clicked.
    if (Math.abs(to - (host.scrollTop + delta)) > 1) continue
    fallback = { el, scroller: host, scrollTo: to }
  }
  return fallback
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

/**
 * A placed coach mark. Beside a spotlight that scrolls with the page, and wholly inside what scrolls it, it is
 * `at` a place in that content (the app's <main>, or the document), so the browser scrolls it with the spotlight
 * and it never trails it. Anywhere else (docked, over the sidebar, a sheet) it is fixed to the screen.
 */
type Placed = { p: CoachPlacement; at: { host: HTMLElement; left: number; top: number } | null }

type Click = { link: Element; from: Point; to: Point | null; nextIndex: number; scroller: HTMLElement | null; scrollTo: number | null; phase: 'scroll' | 'start' | 'glide' | 'ripple' }

export function DemoTour({ stops, onEnd, onDone }: {
  stops: DemoTourStop[]
  onEnd: () => void
  /** Done on the last stop, when the seed gives the tour a closing card. Absent: Done ends the tour like Skip does. */
  onDone?: () => void
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const sheet = useIsBreakpoint('max', SHEET_BELOW)
  const [index, setIndex] = useState(0)
  // The elements the stop spotlights (the anchor's elements, found once the page has them), and its spotlight.
  const [held, setHeld] = useState<{ els: Element[]; index: number } | null>(null)
  const [spot, setSpot] = useState<Spot | null>(null)
  const spotRef = useRef<Spot | null>(null)
  spotRef.current = spot
  // Between two stops on one page the tour scrolls the page itself and glides the spotlight from the old stop to the new, the coach mark waiting.
  const [moving, setMoving] = useState(false)
  const movingRef = useRef(false)
  const moveFrom = useRef<Spot | null>(null)
  // The click before a page change.
  const [click, setClick] = useState<Click | null>(null)
  const clickRef = useRef(false)
  clickRef.current = click !== null
  // Where the coach mark is: its placement, and, beside a spotlight in scrolled content, the content it is drawn in.
  const [place, setPlace] = useState<Placed | null>(null)
  const placeRef = useRef<Placed | null>(null)
  placeRef.current = place
  const nextButtonRef = useRef<HTMLButtonElement>(null)
  const reducedMotion = prefersReducedMotion()
  const layerRef = useRef<HTMLDivElement>(null)
  const coachRef = useRef<HTMLDivElement | null>(null)
  const titleId = useId()
  const bodyId = useId()
  const stop = stops[index]
  const last = index === stops.length - 1

  // The path the tour last put the visitor on. Any other page means the visitor went there.
  const ownPath = useRef(location.pathname)
  const onEndRef = useRef(onEnd)
  onEndRef.current = onEnd

  // The line in the content a `data-tour-fit` element is cut at, set when the stop opens.
  const fitRef = useRef<number | null>(null)
  // A stop about a whole page spotlights nothing (`spotlight: false`): no hole, no dim, only the coach mark.
  const bare = stop.spotlight === false
  const targetsRef = useRef<Element[]>([])
  // Tab visits the spotlighted part of the page: on a bare stop, none of it.
  targetsRef.current = bare ? [] : held?.els ?? []
  const bareRef = useRef(bare)
  bareRef.current = bare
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
    if (last) { (onDone ?? onEnd)(); return }
    if (clickRef.current) return
    const next = stops[index + 1]
    const samePage = !next.path || pathnameOf(next.path) === location.pathname
    // Another page: if the visitor could click a link there, show the click first.
    const link = !samePage && !reducedMotion && next.path ? linkTo(next.path) : null
    if (link) {
      movingRef.current = false
      setMoving(false)
      const nextBox = nextButtonRef.current?.getBoundingClientRect()
      const from = nextBox && nextBox.width > 0 ? { x: nextBox.left + nextBox.width / 2, y: nextBox.top + nextBox.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight / 2 }
      setClick({ link: link.el, from, to: null, nextIndex: index + 1, scroller: link.scroller, scrollTo: link.scrollTo, phase: link.scrollTo === null ? 'start' : 'scroll' })
      return
    }
    // The same page: the tour scrolls there itself, the spotlight gliding along.
    movingRef.current = samePage && !reducedMotion
    moveFrom.current = spotRef.current
    setMoving(movingRef.current)
    setIndex(index + 1)
  }

  // The click: bring the link into view if the visitor scrolled it away, then the cursor leaves the Next
  // button for where a person would click it, a ripple pulses there, and the tour goes on to the next stop.
  useEffect(() => {
    if (!click) return
    if (click.phase === 'scroll') {
      const sc = click.scroller!
      const startTop = sc.scrollTop
      const endTop = click.scrollTo!
      let began: number | null = null
      let frame = 0
      let done = false
      const step = (now: number) => {
        if (done) return
        began ??= now
        const t = Math.min((now - began) / LINK_SCROLL_MS, 1)
        sc.scrollTop = lerp(startTop, endTop, easeInOutCubic(t))
        if (t >= 1) { done = true; clearTimeout(fallback); setClick((c) => c && { ...c, phase: 'start' }); return }
        frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
      // With no frames (a hidden tab), finish by the clock.
      const fallback = setTimeout(() => { cancelAnimationFrame(frame); began ??= 0; step(began + LINK_SCROLL_MS) }, LINK_SCROLL_MS + 1000)
      return () => { cancelAnimationFrame(frame); clearTimeout(fallback) }
    }
    if (click.phase === 'start') {
      // The spotlight leaves the page for the screen, where it is now, so it can glide to a link anywhere (the sidebar lies outside <main>).
      // It starts as the part that shows (inside <main>), so a card half under the top never pops out over the headers.
      // A stop that spotlit nothing has no hole to glide from: it appears at the link.
      const now = spotRef.current
      setSpot(bareRef.current ? fixedSpot(pad(rectOf(click.link))) : now ? fixedSpot(onScreen(now).seen) : null)
      const to = clickPointOf(click.link)
      const timer = setTimeout(() => {
        setSpot(fixedSpot(pad(rectOf(click.link))))
        setClick((c) => c && { ...c, to, phase: 'glide' })
      }, CURSOR_LAG_MS)
      return () => clearTimeout(timer)
    }
    if (click.phase === 'glide') {
      const timer = setTimeout(() => setClick((c) => c && { ...c, phase: 'ripple' }), CURSOR_MS)
      return () => clearTimeout(timer)
    }
    const timer = setTimeout(() => { setClick(null); setIndex(click.nextIndex) }, RIPPLE_MS)
    return () => clearTimeout(timer)
  }, [click])

  // The page can tell which anchor the current stop points at (the agenda lands today where the calendar stop does),
  // from the moment the stop begins, before its page loads, until the tour ends.
  const setTourStop = useSetDemoTourStop()
  useEffect(() => { setTourStop(stop.anchor) }, [stop.anchor, setTourStop])
  useEffect(() => () => setTourStop(null), [setTourStop])

  // A navigation the tour did not make ends it.
  useEffect(() => {
    if (location.pathname !== ownPath.current) onEndRef.current()
  }, [location.pathname])

  // Go to the stop's page.
  useEffect(() => {
    // A stop on the page the tour is already on keeps the old spotlight until the page has scrolled to the new one.
    if (!movingRef.current) { setHeld(null); setSpot(null) }
    setPlace(null)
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

  // Bring the anchor on screen, then keep the spotlight on it as the page resizes or the anchor changes size.
  // Scrolling moves it with no help: the spotlight is in the content that scrolls.
  useEffect(() => {
    if (!targets || !coachRef.current) return
    const first = topmost(targets)
    // The spotlight is what the anchor names now, so an element the page adds or drops is followed.
    const live = () => {
      const els = anchorElements(stop.anchor)
      return measureSpot(els.length > 0 ? els : targets, fitRef.current)
    }
    const update = () => {
      if (movingRef.current || clickRef.current) return
      repin()
      const next = live()
      const was = spotRef.current
      if (next && was && next.host.kind === was.host.kind && sameBox(next.box, was.box) && sameBox(next.frame, was.frame) &&
        next.bounds.width === was.bounds.width && next.bounds.height === was.bounds.height) return
      setSpot(next)
    }
    // Where the stop's top lands: below the headers that stick over it, or the page's top for one near it.
    const sc = scrollerOf(first)
    const r = first.getBoundingClientRect()
    const scTop = sc ? sc.getBoundingClientRect().top + sc.clientTop : 0
    const fromTop = sc ? sc.scrollTop : window.scrollY
    // The coach mark is hidden until the stop shows: measured as it will lay out (a sheet's own height, at most its 60vh).
    const sheetHeight = sheet ? Math.min(heightOf(coachRef.current), window.innerHeight * 0.6) : 0
    const endTop = scrollTopFor(
      { top: r.top - scTop + fromTop, height: r.height },
      {
        scrollTop: fromTop,
        clientHeight: sc ? sc.clientHeight : window.innerHeight,
        scrollHeight: sc ? sc.scrollHeight : document.documentElement.scrollHeight,
        cover: stickyCover(first, sc),
        bottomInset: sheetHeight,
      },
    )
    const scrollTo = (top: number) => { if (sc) sc.scrollTop = top; else window.scrollTo(0, top) }
    const scrolledNow = () => (sc ? sc.scrollTop : window.scrollY)
    // The stop's top in the scroller's content, measured now.
    const contentTop = () => first.getBoundingClientRect().top - (sc ? sc.getBoundingClientRect().top + sc.clientTop : 0) + scrolledNow()
    // Where the stop landed: the scroll the tour set and the stop's top in the content then. The page above a stop can
    // change height after it lands (a font or an icon font arriving, a section loading, slower on a phone), which
    // would slide its top under the headers. Until the visitor scrolls, a change in the page keeps the stop where it
    // landed on screen. Once the scroll is not the tour's (the visitor's, or a page that pins its own place, as the
    // agenda does), it is left alone for the rest of the stop.
    // A stop left at the page's top (the near-top rule) is not pinned: the page's own top stays in view.
    let pin: { scroll: number; top: number } | null = null
    const pinHere = () => { pin = endTop === 0 ? null : { scroll: scrolledNow(), top: contentTop() } }
    const repin = () => {
      if (!pin) return
      if (Math.abs(scrolledNow() - pin.scroll) > 1) { pin = null; return }
      const delta = contentTop() - pin.top
      if (Math.abs(delta) < 1) return
      const max = Math.max(0, (sc ? sc.scrollHeight - sc.clientHeight : document.documentElement.scrollHeight - window.innerHeight))
      scrollTo(Math.max(0, Math.min(pin.scroll + delta, max)))
      pinHere()
    }
    // A long list is spotlit only as far as leaves room, once the stop has scrolled into place: above a sheet, or
    // above the coach mark below it (its gap and the screen's margin), and SCROLL_MARGIN above the scroller's bottom.
    const frameBottom = sc ? scTop + sc.clientHeight : window.innerHeight
    const lowest = sheet
      ? frameBottom - sheetHeight - SCROLL_MARGIN
      : Math.min(frameBottom - SCROLL_MARGIN, window.innerHeight - MARGIN - heightOf(coachRef.current, COACH_WIDTH) - GAP)
    fitRef.current = lowest - scTop + endTop
    const cleanups: Array<() => void> = []
    if (typeof ResizeObserver === 'function') {
      // The anchor's size, and the page's own content in the scroll container: content added below (more of the
      // feed) or taken away changes how far the blockers reach.
      const ro = new ResizeObserver(update)
      targets.forEach((t) => ro.observe(t))
      const host = hostScroller(first)
      if (host) for (const c of host.children) if (!c.hasAttribute(OWN)) ro.observe(c)
      cleanups.push(() => ro.disconnect())
    }
    const from = moveFrom.current
    if (!movingRef.current || !from) {
      movingRef.current = false
      setMoving(false)
      if (endTop !== fromTop) scrollTo(endTop)
      pinHere()
      update()
    } else {
      // The move: scroll the page ourselves, easing over MOVE_MS, and on every frame put the spotlight between where
      // it was and where the new anchor is, both in the content (where neither moves as the page scrolls). The last frame lands on the anchor.
      const to = live()
      let began: number | null = null
      let frame = 0
      let done = false
      const step = (now: number) => {
        if (done) return
        began ??= now
        const t = Math.min((now - began) / MOVE_MS, 1)
        const e = easeInOutCubic(t)
        scrollTo(lerp(fromTop, endTop, e))
        if (t >= 1) {
          done = true
          clearTimeout(fallback)
          movingRef.current = false
          setMoving(false)
          pinHere()
          setSpot(live())
          return
        }
        if (to && from.host.kind === to.host.kind && (from.host.kind !== 'scroll' || (to.host.kind === 'scroll' && from.host.el === to.host.el))) {
          setSpot({ ...to, box: lerpBox(from.box, to.box, e) })
        }
        frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
      // A browser that runs no frames (a hidden tab) would leave the tour mid-move: end it by the clock instead.
      const fallback = setTimeout(() => { cancelAnimationFrame(frame); began ??= 0; step(began + MOVE_MS) }, MOVE_MS + 1000)
      cleanups.push(() => { cancelAnimationFrame(frame); clearTimeout(fallback) })
    }
    // In a scroll container the spotlight is in the content and needs nothing when the page scrolls; measuring
    // then would also drag it after a header that sticks (the Bills bar). On a page the document scrolls, it is measured.
    const stopFollowing = autoUpdate(first, coachRef.current, update, { ancestorScroll: !hostScroller(first) })
    return () => { stopFollowing(); cleanups.forEach((c) => c()) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets, index])

  const busy = moving || click !== null
  const showing = held !== null && spot !== null
  // An anchor with no size leaves nothing to spotlight: no dim, no panels, and the coach mark stays.
  const live = showing && spot.box.width > 0 && spot.box.height > 0
  // What is drawn: a spotlight and its dim, except on a bare stop (until its click, which spotlights the link).
  // While the click only scrolls its link into view, nothing is spotlit yet either.
  const plain = bare && (click === null || click.phase === 'scroll')
  // The coach mark shows, and is placed, only for its own stop's spotlight: when a click ends, the next stop's text
  // is rendered while the spotlight is still the click's (fixed at the link) and the last stop's elements are held,
  // and for that commit the coach mark would show at the last stop's place, or be placed at the link.
  const coachOn = showing && held.index === index && spot.host.kind !== 'fixed' && !busy

  // The coach mark's height at a width, laid out at that width (its text wraps): an estimate ran short, and a card
  // placed by it sat on the screen's bottom edge.
  const heightAt = (w: number) => (coachRef.current ? heightOf(coachRef.current, w) : 0)
  // Placed once per stop, resize, or change in the spotlight's size, never while the page scrolls: beside a
  // spotlight it is drawn in the same content, so the scroll carries both, with no lag and no jitter.
  const placeNow = (prefer?: Side): Placed => {
    const s = spotRef.current
    const seen = s ? onScreen(s).seen : null
    const visible = seen && seen.width > 0 && seen.height > 0 ? seen : null
    // A bare stop docks the card clear of what the anchor names (the Bills page's bar and first rows), fixed, with no arrow.
    const p = placeCoach({
      viewport: viewport(), spot: sheet || bareRef.current ? null : visible, avoid: bareRef.current ? visible : null,
      heightAt, prefer: sheet ? undefined : prefer,
    })
    if (p.kind !== 'beside' || !s || s.host.kind === 'fixed') return { p, at: null }
    const card = { left: p.left, top: p.top, width: p.width, height: heightAt(p.width) }
    if (s.host.kind === 'page') return { p, at: { host: document.body, left: p.left + window.scrollX, top: p.top + window.scrollY } }
    const h = s.host.el
    const r = h.getBoundingClientRect()
    const frame = { left: r.left + h.clientLeft, top: r.top + h.clientTop, width: h.clientWidth, height: h.clientHeight }
    // Beside the spotlight but not wholly inside what scrolls it (over the sidebar, or a pane left of <main>):
    // <main> would clip it, so it stays fixed with no arrow, as a docked card does, and does not follow the
    // spotlight as the page scrolls. A decision (#1284, round 6e), not a fallback to fix.
    if (!inside(card, frame)) return { p, at: null }
    return { p, at: { host: h, left: p.left - frame.left + h.scrollLeft, top: p.top - frame.top + h.scrollTop } }
  }
  const sideOf = (pl: Placed | null): Side | undefined => (pl?.p.kind === 'beside' ? pl.p.side : undefined)

  // The coach mark is always rendered into one element, its home, which moves between the fixed layer and the
  // content it is attached to: the coach mark itself never remounts (its Next button and focus stay). The home is
  // static, so an attached card's `position: absolute` is in <main>'s content, and a fixed card's is the screen's.
  // It is the tour's own, never counted as the page's content.
  const [home] = useState(() => {
    const d = document.createElement('div')
    d.setAttribute(OWN, '')
    return d
  })
  useLayoutEffect(() => {
    const where = place?.at?.host ?? layerRef.current
    if (where && home.parentElement !== where) where.appendChild(home)
  })
  useEffect(() => () => home.remove(), [home])

  // Place the coach mark once its stop shows, before paint, and again when the spotlight changes: its size, the
  // window, or the content around it (the anchor's and <main>'s content ResizeObservers, so a late image or more
  // of the feed loading re-places it as a resize does). Never while the spotlight is still the click's, fixed at
  // the link the last stop clicked (see coachOn).
  useLayoutEffect(() => {
    if (!coachOn) return
    setPlace(placeNow(sideOf(placeRef.current)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coachOn, index, spot, sheet])

  // A resize places it again even where the spotlight has not changed (a sheet, or no spotlight).
  useEffect(() => {
    if (!coachOn) return
    const onResize = () => setPlace(placeNow(sideOf(placeRef.current)))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coachOn, index, sheet])

  // Focus moves into each coach mark once it is on screen (a hidden element cannot take focus), and again when its
  // home moves between the screen and the page's content (moving an element out of the page takes its focus).
  const attachedTo = place?.at?.host ?? null
  useEffect(() => {
    if (coachOn) coachRef.current?.focus({ preventScroll: true })
  }, [coachOn, index, attachedTo])
  // A device that cannot hover (a touch screen) gets the stop's touch note, one that can gets its hover note.
  const noHover = typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches
  const note = noHover ? stop.touchNote : stop.hoverNote
  const bodyText = note ? `${stop.body} ${note}` : stop.body

  const vw = window.innerWidth
  const vh = window.innerHeight
  // The spotlight and the dim ease to the link before the click, and never under reduced motion. A move sets them every frame itself.
  const ease = click !== null && click.phase !== 'start' && click.phase !== 'scroll' && !reducedMotion
  const easeIn = (props: string[]) => (ease ? props.map((p) => `${p} ${GLIDE_MS}ms ease`).join(', ') : undefined)

  // The spotlight: the outline inside its box, and a spread that dims everything around it, out to past the farthest
  // edge of what it is drawn in (and the screen, for an elastic overscroll), so the hole is the outline's own shape.
  const spread = spot ? Math.ceil(Math.max(spot.bounds.width, spot.bounds.height) + Math.max(vw, vh)) : 0
  const spotlight = live && !plain && (
    <div
      data-testid="demo-tour-spotlight"
      {...{ [OWN]: '' }}
      aria-hidden="true"
      style={{
        position: spot.host.kind === 'fixed' ? 'fixed' : 'absolute', pointerEvents: 'none', zIndex: 1100, boxSizing: 'border-box',
        left: spot.box.left, top: spot.box.top, width: spot.box.width, height: spot.box.height,
        border: `${STROKE}px solid ${color.accentAmber}`, borderRadius: SPOT_RADIUS,
        boxShadow: `0 0 0 ${spread}px ${SCRIM}`,
        transition: easeIn(['left', 'top', 'width', 'height']),
      }}
    />
  )
  // Four transparent panels around the hole take the pointer, in the same coordinates as the spotlight and never
  // past what it is drawn in: in a scroll container they scroll with it, and a wheel over them still scrolls it.
  const blockers: Rect[] = live && spot.host.kind !== 'fixed' && plain
    // A bare stop: one panel over all of the content, with no hole.
    ? [{ left: 0, top: 0, width: spot.bounds.width, height: spot.bounds.height }]
    : live && spot.host.kind !== 'fixed'
    ? ((b: Rect, w: number, h: number) => [
        { left: 0, top: 0, width: w, height: b.top },
        { left: 0, top: b.top + b.height, width: w, height: h - (b.top + b.height) },
        { left: 0, top: b.top, width: b.left, height: b.height },
        { left: b.left + b.width, top: b.top, width: w - (b.left + b.width), height: b.height },
      ])(spot.box, spot.bounds.width, spot.bounds.height)
    : []
  const inHost = live && spot.host.kind !== 'fixed' && (
    <>
      {spotlight}
      {blockers.map((p, i) => (
        <div
          key={i}
          data-testid="demo-tour-blocker"
          {...{ [OWN]: '' }}
          aria-hidden="true"
          style={{ position: 'absolute', left: p.left, top: p.top, width: p.width, height: p.height, pointerEvents: 'auto', zIndex: 1100 }}
        />
      ))}
    </>
  )
  // Outside a scroll container (the sidebar, the demo marker): fixed panels that dim and block. They never move while the page scrolls.
  const f = live && spot.host.kind === 'scroll' ? spot.frame : null
  const outside: Rect[] = f
    ? [
        { left: 0, top: 0, width: vw, height: f.top },
        { left: 0, top: f.top + f.height, width: vw, height: vh - (f.top + f.height) },
        { left: 0, top: f.top, width: f.left, height: f.height },
        { left: f.left + f.width, top: f.top, width: vw - (f.left + f.width), height: f.height },
      ].filter((p) => p.width > 0 && p.height > 0)
    : []
  // While a stop waits for its anchor, one panel dims and blocks the whole screen.
  const waiting = held === null

  const arrowStyle = (p: CoachPlacement): React.CSSProperties | null => {
    if (p.kind !== 'beside') return null
    const base: React.CSSProperties = { position: 'absolute', width: 18, height: 18, background: color.white, transform: 'rotate(45deg)' }
    const at = p.arrow - 9
    if (p.side === 'bottom') return { ...base, top: -9, left: at }
    if (p.side === 'top') return { ...base, bottom: -9, left: at }
    if (p.side === 'right') return { ...base, left: -9, top: at }
    return { ...base, right: -9, top: at }
  }

  const pl = place && place.p.kind !== 'sheet' ? place.p : null
  const card: React.CSSProperties = sheet
    ? {
        position: 'fixed', zIndex: 1, left: 0, right: 0, bottom: 0, width: '100%', boxSizing: 'border-box',
        borderRadius: '20px 20px 0 0', padding: '18px 20px 20px',
      }
    : {
        // In the page's content beside its spotlight (above the blockers there), else fixed to the screen.
        // Fixed, it is in the layer with the panels that block the page (some drawn after it): above them.
        position: place?.at ? 'absolute' : 'fixed', zIndex: place?.at ? 1101 : 1,
        boxSizing: 'border-box', borderRadius: radius.xl, padding: '18px 20px 16px',
        left: place?.at ? place.at.left : pl ? pl.left : 0,
        top: place?.at ? place.at.top : pl ? pl.top : 0,
        width: pl ? pl.width : COACH_WIDTH,
        maxWidth: `calc(100vw - 32px)`,
        visibility: place ? undefined : 'hidden',
      }
  // The arrow points at the spotlight only from a card that scrolls with it: a fixed card would point at where it was.
  const arrow = !sheet && place?.at ? arrowStyle(place.p) : null

  const coachEl = (
          <div
            ref={coachRef}
            data-testid="demo-tour-coach"
            className={sheet ? 'demo-tour-sheet' : undefined}
            role="dialog"
            aria-labelledby={titleId}
            aria-describedby={bodyId}
            tabIndex={-1}
            // Stays mounted between stops so the trap keeps its place, and hidden until its anchor is found.
            hidden={!coachOn}
            style={{
              ...card,
              display: coachOn ? undefined : 'none',
              // The layer lets pointer events through, and the coach mark would inherit that: its buttons take them back.
              pointerEvents: 'auto',
              background: color.white, color: color.textPrimary, boxShadow: shadow.lg, outline: 'none',
            }}
          >
            {arrow && <div data-testid="demo-tour-arrow" aria-hidden="true" style={arrow} />}
            <div style={{ position: 'relative' }}>
              <div style={{ fontSize: fontSize.sm, fontWeight: fontWeight.bold, letterSpacing: '0.06em', textTransform: 'uppercase', color: color.textAmberDark, marginBottom: 6 }}>
                Stop {index + 1} of {stops.length}
              </div>
              <div>
                <h2 id={titleId} style={{ fontFamily: BRAND_FONT, fontSize: fontSize.xl, fontWeight: fontWeight.bold, lineHeight: 1.25, color: color.textPrimary, margin: '0 0 6px' }}>
                  {stop.heading}
                </h2>
                <p id={bodyId} style={{ fontSize: fontSize.base, lineHeight: 1.5, color: color.textPrimary, margin: '0 0 14px' }}>{bodyText}</p>
              </div>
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
  )

  return (
    <>
      {inHost && createPortal(inHost, spot.host.kind === 'scroll' ? spot.host.el : document.body)}
      {createPortal(coachEl, home)}
      {createPortal(
        <div
          ref={layerRef}
          data-testid="demo-tour-layer"
          tabIndex={-1}
          // Pointer events pass through it; its panels take them where the page is not spotlighted.
          style={{ position: 'fixed', inset: 0, zIndex: 1100, outline: 'none', pointerEvents: 'none' }}
        >
          {waiting && (
            <div data-testid="demo-tour-blocker" aria-hidden="true" style={{ position: 'fixed', left: 0, top: 0, width: vw, height: vh, pointerEvents: 'auto', background: SCRIM }} />
          )}
          {outside.map((p, i) => (
            <div
              key={i}
              data-testid="demo-tour-outside"
              aria-hidden="true"
              style={{ position: 'fixed', left: p.left, top: p.top, width: p.width, height: p.height, pointerEvents: 'auto', background: plain ? undefined : SCRIM }}
            />
          ))}
          {live && spot.host.kind === 'fixed' && spotlight}
          {busy && <div data-testid="demo-tour-motion-shield" aria-hidden="true" style={{ position: 'fixed', left: 0, top: 0, width: '100%', height: '100%', pointerEvents: 'auto' }} />}
          {click && click.phase !== 'scroll' && (
            <>
              <style>{`@keyframes demo-tour-ripple { from { transform: scale(0.3); opacity: 1; } to { transform: scale(1.6); opacity: 0; } }`}</style>
              <GhostCursor at={click.phase === 'start' || !click.to ? click.from : click.to} glide={click.phase === 'glide'} />
              {click.phase === 'ripple' && click.to && <Ripple at={click.to} />}
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
