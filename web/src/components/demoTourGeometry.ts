// The demo tour's geometry (#1284), as pure functions over rects so each is tested at every screen
// size without a browser: where the coach mark goes for a spotlight, how far a scroller scrolls to
// show a stop, and how a spotlight is kept inside what shows it.

export type Box = { left: number; top: number; width: number; height: number }
export type Side = 'top' | 'bottom' | 'left' | 'right'
export type CoachPlacement =
  | { kind: 'sheet' }
  /** Next to the spotlight, its arrow `arrow` px along the side that faces it. */
  | { kind: 'beside'; side: Side; left: number; top: number; width: number; arrow: number }
  /** In a corner of the screen, a little narrower, with no arrow: where no side of the spotlight has room. */
  | { kind: 'dock'; left: number; top: number; width: number }

/** The coach mark's usual width, the narrowest it may go beside a spotlight, and its width when docked. */
export const COACH_WIDTH = 380
export const MIN_BESIDE_WIDTH = 260
export const DOCK_WIDTH = 320
/** The narrowest a docked card may be, in a free strip of the screen beside the spotlight. */
export const MIN_DOCK_WIDTH = 220
/**
 * Below this width the coach mark is a bottom sheet. A tablet's tall stops (the discussion, the Bills list)
 * leave no side free, and a card docked in a corner would cover them; a sheet sits below the stop's top instead.
 */
export const SHEET_BELOW = 1024
/** The coach mark's gap from the spotlight (room for the arrow), and its margin from the screen's edge. */
export const GAP = 18
export const MARGIN = 16
/** The arrow keeps this far from the card's corners. */
const ARROW_INSET = 24
/** Space between the spotlight's edge and the anchor: with the outline inside it, text stays 5px clear of the line. */
export const SPOT_PAD = 8
/** A stop scrolled into view lands this far below whatever sticks at the top of its scroller, so its outline (8px of padding out) clears it by 16px. */
export const SCROLL_MARGIN = 24

const ORDER: Side[] = ['bottom', 'top', 'right', 'left']
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi))
const area = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top))

/**
 * Where the coach mark goes. In order: below the spotlight, above it, right of it, left of it (over the
 * sidebar, narrowed down to MIN_BESIDE_WIDTH); else docked at the bottom of a free strip of the screen
 * beside the spotlight (narrowed down to MIN_DOCK_WIDTH, with no arrow); else docked in the corner that
 * covers the least of the spotlight, bottom corners first, so the top of a stop taller than the screen shows.
 * With no spotlight it docks the same way, in the corner that covers the least of `avoid`.
 * `heightAt` gives the card's height at a width (its text wraps). `prefer`, the side it is on now, is
 * tried first: the card keeps its side while that side fits, so it never alternates between two.
 */
export function placeCoach(o: {
  viewport: { width: number; height: number }
  spot: Box | null
  heightAt: (width: number) => number
  prefer?: Side
  /**
   * With no spotlight (a stop about a whole page): what the docked card should keep clear of, such as a page's
   * search bar and first rows. It docks in the corner that covers the least of it.
   */
  avoid?: Box | null
}): CoachPlacement {
  const { width: vw, height: vh } = o.viewport
  if (vw < SHEET_BELOW) return { kind: 'sheet' }
  const spot = o.spot && o.spot.width > 0 && o.spot.height > 0 ? o.spot : null
  if (spot) {
    const sides = o.prefer ? [o.prefer, ...ORDER.filter((s) => s !== o.prefer)] : ORDER
    for (const side of sides) {
      const p = beside(side, spot, vw, vh, o.heightAt)
      if (p) return p
    }
  }
  if (spot) {
    // A free strip left or right of the spotlight, the wider first: the card goes at its bottom.
    const strips = [
      { left: spot.left + spot.width + GAP / 2, right: vw - MARGIN },
      { left: MARGIN, right: spot.left - GAP / 2 },
    ].sort((a, b) => (b.right - b.left) - (a.right - a.left))
    for (const s of strips) {
      const width = Math.min(DOCK_WIDTH, s.right - s.left)
      if (width < MIN_DOCK_WIDTH) continue
      const h = o.heightAt(width)
      if (h > vh - 2 * MARGIN) continue
      const left = s.left === MARGIN ? s.right - width : s.left
      return { kind: 'dock', left, top: vh - MARGIN - h, width }
    }
  }
  const width = Math.min(DOCK_WIDTH, vw - 2 * MARGIN)
  const h = o.heightAt(width)
  const corners = [
    { left: vw - MARGIN - width, top: vh - MARGIN - h },
    { left: MARGIN, top: vh - MARGIN - h },
    { left: vw - MARGIN - width, top: MARGIN },
    { left: MARGIN, top: MARGIN },
  ]
  let best = corners[0]
  const shun = spot ?? o.avoid ?? null
  if (shun) {
    let least = Infinity
    for (const c of corners) {
      const covered = area({ ...c, width, height: h }, shun)
      if (covered < least) { least = covered; best = c }
    }
  }
  return { kind: 'dock', left: best.left, top: Math.max(MARGIN, best.top), width }
}

function beside(side: Side, spot: Box, vw: number, vh: number, heightAt: (w: number) => number): CoachPlacement | null {
  const right = spot.left + spot.width
  const bottom = spot.top + spot.height
  if (side === 'bottom' || side === 'top') {
    const width = Math.min(COACH_WIDTH, vw - 2 * MARGIN)
    const h = heightAt(width)
    const top = side === 'bottom' ? bottom + GAP : spot.top - GAP - h
    if (top < MARGIN || top + h > vh - MARGIN) return null
    const left = clamp(spot.left + spot.width / 2 - width / 2, MARGIN, vw - MARGIN - width)
    const arrow = clamp(spot.left + spot.width / 2 - left, ARROW_INSET, width - ARROW_INSET)
    return { kind: 'beside', side, left, top, width, arrow }
  }
  const room = side === 'right' ? vw - MARGIN - (right + GAP) : spot.left - GAP - MARGIN
  if (room < MIN_BESIDE_WIDTH) return null
  const width = Math.min(COACH_WIDTH, room)
  const h = heightAt(width)
  if (h > vh - 2 * MARGIN) return null
  const left = side === 'right' ? right + GAP : spot.left - GAP - width
  const top = clamp(spot.top + spot.height / 2 - h / 2, MARGIN, vh - MARGIN - h)
  const arrow = clamp(spot.top + spot.height / 2 - top, ARROW_INSET, h - ARROW_INSET)
  return { kind: 'beside', side, left, top, width, arrow }
}

/**
 * The scrollTop that shows a target, all in the scroller's content coordinates. A target near the top of
 * the page is shown from the page's top (the first feed card is never pushed under the headers). A
 * target that already shows (whole, or its top in the upper part of the screen), with its outline clear of the
 * headers, stays where it is.
 * Anything else is brought up to just below whatever sticks at the top (`cover`, measured from the
 * scroller's top), never past the end of the page. `bottomInset` is a bottom sheet's height.
 */
export function scrollTopFor(
  t: { top: number; height: number },
  s: { scrollTop: number; clientHeight: number; scrollHeight: number; cover: number; bottomInset?: number },
): number {
  const seen = s.clientHeight - (s.bottomInset ?? 0)
  const max = Math.max(0, s.scrollHeight - s.clientHeight)
  if (t.top + SCROLL_MARGIN <= seen * 0.4) return 0
  const viewTop = s.scrollTop + s.cover
  const viewBottom = s.scrollTop + seen
  // Shows already only with its outline (SPOT_PAD out) clear of the headers by at least SCROLL_MARGIN - 2 * SPOT_PAD:
  // a top just under a header (or against it) is brought down to where a scrolled stop lands.
  const clearTop = viewTop + SCROLL_MARGIN - SPOT_PAD
  if (t.top >= clearTop && (t.top + t.height <= viewBottom || t.top <= viewTop + (viewBottom - viewTop) * 0.4)) return s.scrollTop
  return clamp(t.top - s.cover - SCROLL_MARGIN, 0, max)
}

/** A box cut to `bounds` (from 0, 0), so an outline drawn inside the box shows whole. */
export function clampBox(b: Box, bounds: { width: number; height: number }): Box {
  const left = clamp(b.left, 0, bounds.width)
  const top = clamp(b.top, 0, bounds.height)
  const right = clamp(b.left + b.width, 0, bounds.width)
  const bottom = clamp(b.top + b.height, 0, bounds.height)
  return { left, top, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) }
}

/**
 * Where a long list (a `data-tour-fit` element) is cut, in any one set of coordinates: at the bottom of the
 * last of its first `maxRows` rows that ends by `limit`, so the spotlight holds whole rows and leaves room
 * below for the coach mark. No row fits: at the first row's top (the list adds nothing). No rows marked
 * yet (still loading): at the limit.
 */
export function fitLine(o: { rows: Array<{ top: number; bottom: number }>; maxRows: number; limit: number }): number {
  if (o.rows.length === 0) return o.limit
  const rows = [...o.rows].sort((a, b) => a.top - b.top)
  let line = rows[0].top
  for (const r of rows.slice(0, o.maxRows)) {
    if (r.bottom > o.limit) break
    line = r.bottom
  }
  return line
}
