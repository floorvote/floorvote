import { describe, it, expect } from 'vitest'
import { clampBox, fitLine, placeCoach, scrollTopFor, COACH_WIDTH, GAP, MARGIN, MIN_BESIDE_WIDTH, SCROLL_MARGIN, SHEET_BELOW, SPOT_PAD, type Box, type CoachPlacement } from './demoTourGeometry'

// The demo tour's geometry (#1284, round 6), as pure functions over rects: where the coach mark goes
// for a spotlight, how far a scroller scrolls to show a stop, and how a spotlight is kept inside what
// can show it so its outline is a whole line.

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top))

/** The coach mark's height at a width: a fixed part (the count, the buttons, padding) and text that wraps. */
const heightAt = (w: number) => 96 + Math.ceil(120 * (COACH_WIDTH - 40) / (w - 40))

function coachBox(p: CoachPlacement): Box {
  if (p.kind === 'sheet') throw new Error('a sheet has no box')
  return { left: p.left, top: p.top, width: p.width, height: heightAt(p.width) }
}

/** A desktop layout: a 240px sidebar, and the app area beside it. Each stop's spotlight as the app draws it, cut to the screen. */
function stops(vw: number, vh: number): Record<string, Box> {
  const side = vw >= 768 ? 240 : 0
  const mainW = vw - side
  const col = Math.min(680, mainW)
  const colLeft = side + (mainW - col) / 2
  const wide = Math.min(mainW - 48, 1052)
  const cut = (b: Box): Box => ({ ...b, height: Math.min(b.top + b.height, vh) - b.top })
  return {
    feed: cut({ left: colLeft + 16, top: 110, width: col - 32, height: 236 }),
    summary: cut({ left: side + 20, top: 136, width: wide + 8, height: 388 }),
    discussion: cut({ left: side + 20, top: 52, width: wide + 8, height: 1400 }),
    // The bar and the first two rows (round 6c), not the whole list.
    bills: cut({ left: side + 12, top: 32, width: mainW - 24, height: 318 }),
    calendar: cut({ left: colLeft + 16, top: 126, width: col - 32, height: 528 }),
    tallerThanScreen: cut({ left: side + 20, top: 36, width: Math.min(mainW - 40, 700), height: 3000 }),
  }
}

const DESKTOPS: Array<[number, number]> = [[1024, 768], [1280, 800], [1366, 768], [1440, 900], [1920, 1080]]

describe('placeCoach: every stop at every size', () => {
  for (const [vw, vh] of DESKTOPS) {
    for (const [name, spot] of Object.entries(stops(vw, vh))) {
      it(`${vw}x${vh}, ${name}: whole on screen, and clear of the spotlight unless nothing is`, () => {
        const p = placeCoach({ viewport: { width: vw, height: vh }, spot, heightAt })
        const c = coachBox(p)
        // At least MARGIN (16px) from every edge of the screen.
        expect(c.left, 'left edge').toBeGreaterThanOrEqual(MARGIN)
        expect(c.top, 'top edge').toBeGreaterThanOrEqual(MARGIN)
        expect(c.left + c.width, 'right edge').toBeLessThanOrEqual(vw - MARGIN)
        expect(c.top + c.height, 'bottom edge').toBeLessThanOrEqual(vh - MARGIN)
        if (p.kind === 'beside') expect(overlap(c, spot), 'covers the spotlight').toBe(0)
        if (p.kind === 'dock') {
          // Docked only when no side had room; then in the corner that covers the least of it.
          for (const corner of [
            { left: 16, top: 16 }, { left: vw - 16 - c.width, top: 16 },
            { left: 16, top: vh - 16 - c.height }, { left: vw - 16 - c.width, top: vh - 16 - c.height },
          ]) expect(overlap(c, spot)).toBeLessThanOrEqual(overlap({ ...c, ...corner }, spot))
        }
      })
    }
  }

  it('puts the feed card\'s coach mark below the card at every desktop size', () => {
    for (const [vw, vh] of DESKTOPS) {
      const p = placeCoach({ viewport: { width: vw, height: vh }, spot: stops(vw, vh).feed, heightAt })
      expect(p.kind === 'beside' && p.side, `${vw}x${vh}`).toBe('bottom')
    }
  })

  it('keeps stop 3\'s coach mark off the comments at 1024x768, where the discussion has no room beside it', () => {
    const spot = stops(1024, 768).discussion
    const c = coachBox(placeCoach({ viewport: { width: 1024, height: 768 }, spot, heightAt }))
    // The old placement sat over the comments' left 130px.
    expect(overlap(c, { ...spot, width: 130 })).toBe(0)
    // Docked low, so the top of the discussion (where the comments start) shows.
    expect(c.top).toBeGreaterThan(768 / 2)
  })

  it('goes beside a tall spotlight, over the sidebar, when there is room on the left', () => {
    const spot = { left: 560, top: 40, width: 700, height: 728 }
    const p = placeCoach({ viewport: { width: 1440, height: 768 }, spot, heightAt })
    expect(p.kind === 'beside' && p.side).toBe('left')
    const c = coachBox(p)
    expect(c.left + c.width).toBeLessThanOrEqual(spot.left)
  })

  it('narrows the card to fit beside the spotlight, but never below the minimum', () => {
    const spot = { left: 16 + 18 + 300, top: 40, width: 900, height: 728 }
    const p = placeCoach({ viewport: { width: 1440, height: 768 }, spot, heightAt })
    expect(p.kind === 'beside' && p.side).toBe('left')
    expect(coachBox(p).width).toBe(300)
    const tight = { ...spot, left: 16 + 18 + MIN_BESIDE_WIDTH - 1 }
    expect(placeCoach({ viewport: { width: 1440, height: 768 }, spot: tight, heightAt }).kind).not.toBe('beside')
  })

  it('docks, narrower, in a free strip beside a spotlight that fills the middle of the screen', () => {
    const spot = { left: 200, top: 150, width: 560, height: 500 }
    const p = placeCoach({ viewport: { width: 1024, height: 768 }, spot, heightAt })
    expect(p.kind).toBe('dock')
    const c = coachBox(p)
    expect(overlap(c, spot)).toBe(0)
    expect(c.width).toBeLessThan(COACH_WIDTH)
  })

  it('docks at the bottom when the spotlight covers the whole screen, so the top of the stop shows', () => {
    const p = placeCoach({ viewport: { width: 1024, height: 768 }, spot: { left: 0, top: 0, width: 1024, height: 768 }, heightAt })
    expect(p.kind).toBe('dock')
    expect(coachBox(p).top + coachBox(p).height).toBe(768 - 16)
  })

  it('places a coach mark with no spotlight on screen in the bottom corner', () => {
    const p = placeCoach({ viewport: { width: 1280, height: 800 }, spot: null, heightAt })
    expect(p.kind).toBe('dock')
  })

  it('is a bottom sheet on a tablet and anything narrower than 1024, where a tall stop leaves no side free', () => {
    expect(SHEET_BELOW).toBe(1024)
    for (const [vw, vh] of [[768, 1024], [820, 1180], [1023, 768]] as const) {
      expect(placeCoach({ viewport: { width: vw, height: vh }, spot: { left: 8, top: 88, width: vw - 23, height: 1281 }, heightAt }).kind, `${vw}x${vh}`).toBe('sheet')
    }
    expect(placeCoach({ viewport: { width: 1024, height: 768 }, spot: stops(1024, 768).feed, heightAt }).kind).not.toBe('sheet')
  })

  it('is a bottom sheet on a phone', () => {
    expect(placeCoach({ viewport: { width: 375, height: 812 }, spot: { left: 16, top: 120, width: 343, height: 240 }, heightAt })).toEqual({ kind: 'sheet' })
    expect(placeCoach({ viewport: { width: 767, height: 1024 }, spot: null, heightAt }).kind).toBe('sheet')
  })
})

describe('placeCoach: steady while the page moves under it', () => {
  const vp = { width: 1440, height: 900 }
  const spot = { left: 300, top: 300, width: 600, height: 200 }

  it('keeps the side it has when that side still fits, even if another is first in order', () => {
    const p = placeCoach({ viewport: vp, spot, heightAt, prefer: 'top' })
    expect(p.kind === 'beside' && p.side).toBe('top')
  })

  it('gives a side up only when it no longer fits', () => {
    const p = placeCoach({ viewport: vp, spot: { ...spot, top: 60 }, heightAt, prefer: 'top' })
    expect(p.kind === 'beside' && p.side).toBe('bottom')
  })

  it('gives the same answer for the same rects, so repeated calls never alternate', () => {
    let side: 'top' | 'bottom' | 'left' | 'right' | undefined
    const seen = new Set<string>()
    for (let i = 0; i < 6; i++) {
      const p = placeCoach({ viewport: vp, spot: { ...spot, top: 470 }, heightAt, prefer: side })
      side = p.kind === 'beside' ? p.side : undefined
      seen.add(JSON.stringify(p))
    }
    expect(seen.size).toBe(1)
  })

  it('points its arrow at the spotlight\'s middle, kept off the card\'s corners', () => {
    const p = placeCoach({ viewport: vp, spot, heightAt })
    expect(p.kind).toBe('beside')
    if (p.kind !== 'beside') return
    expect(p.left + p.arrow).toBe(spot.left + spot.width / 2)
    const off = placeCoach({ viewport: vp, spot: { left: 1300, top: 300, width: 40, height: 40 }, heightAt })
    if (off.kind === 'beside') expect(off.arrow).toBeLessThanOrEqual(COACH_WIDTH - 24)
  })
})

// Stop 4: the Bills page's search, sort, and filter bar and the top of its list. The live list is
// thousands of rows; the spotlight takes the bar and at most the first two rows, fewer where that is
// what leaves room for the coach mark below it.
describe('fitLine: where a long list is cut', () => {
  const rows = (top: number, n: number, h = 76) => Array.from({ length: n }, (_, i) => ({ top: top + i * h, bottom: top + (i + 1) * h }))

  it('ends at the last of the first rows that fit above the limit, whole rows only', () => {
    expect(fitLine({ rows: rows(200, 50), maxRows: 2, limit: 1000 })).toBe(352)
    expect(fitLine({ rows: rows(200, 50), maxRows: 2, limit: 351 })).toBe(276)
    expect(fitLine({ rows: rows(200, 50), maxRows: Infinity, limit: 500 })).toBe(428)
  })
  it('takes no row when the first does not fit: the list is cut at its top', () => {
    expect(fitLine({ rows: rows(200, 50), maxRows: 2, limit: 250 })).toBe(200)
  })
  it('falls back to the limit itself for a list with no rows marked (still loading)', () => {
    expect(fitLine({ rows: [], maxRows: 2, limit: 640 })).toBe(640)
  })
  it('reads rows in any order', () => {
    expect(fitLine({ rows: rows(200, 3).reverse(), maxRows: 2, limit: 1000 })).toBe(352)
  })

  // The Bills page as the live demo draws it: <main> from 40 to the screen's bottom, 240px of sidebar,
  // the bar 150 tall, rows 76 tall. The coach mark as the app measures it.
  for (const [vw, vh] of DESKTOPS) {
    it(`${vw}x${vh}: the bar and at most two rows, the coach mark below them, covering neither`, () => {
      const left = 240 + 20
      const width = vw - 240 - 40
      const bar = { left, top: 40, width, height: 150 }
      const list = rows(bar.top + bar.height, 60)
      const h = heightAt(COACH_WIDTH)
      const PAD = 8
      // What the component asks: whole rows, ending where the padded box leaves room for the coach mark and its gap.
      const limit = Math.min(vh - SCROLL_MARGIN, vh - MARGIN - h - GAP) - PAD
      const cut = fitLine({ rows: list, maxRows: 2, limit })
      const shown = list.filter((r) => r.bottom <= cut).length
      expect(shown, 'rows in the spotlight').toBeGreaterThanOrEqual(1)
      expect(shown, 'rows in the spotlight').toBeLessThanOrEqual(2)
      const spot = { left: left - PAD, top: bar.top - PAD, width: width + 2 * PAD, height: cut - bar.top + 2 * PAD }
      expect(spot.height, 'never taller than the screen').toBeLessThan(vh)
      const p = placeCoach({ viewport: { width: vw, height: vh }, spot, heightAt })
      expect(p.kind === 'beside' && p.side, 'below the box').toBe('bottom')
      const c = coachBox(p)
      expect(overlap(c, spot), 'covers the box').toBe(0)
      expect(c.top + c.height, 'bottom margin').toBeLessThanOrEqual(vh - MARGIN)
    })
  }
})

describe('scrollTopFor: how far a scroller scrolls to show a stop', () => {
  const scroller = { scrollTop: 0, clientHeight: 700, scrollHeight: 4000, cover: 0 }

  it('leaves a scroller at the top for a target near the top of the page, such as the first feed card', () => {
    expect(scrollTopFor({ top: 130, height: 240 }, scroller)).toBe(0)
  })

  it('goes back to the top for the first card when the page was scrolled down', () => {
    expect(scrollTopFor({ top: 130, height: 240 }, { ...scroller, scrollTop: 300 })).toBe(0)
  })

  it('brings a target lower down to the top, below the sticky headers that cover it, with a margin', () => {
    // A page header (60) and a day header (40) stick at the top: the target's top lands SCROLL_MARGIN below them.
    expect(scrollTopFor({ top: 1200, height: 300 }, { ...scroller, cover: 100 })).toBe(1200 - 100 - SCROLL_MARGIN)
  })

  it('does not scroll when the target already shows whole below the headers', () => {
    expect(scrollTopFor({ top: 1200, height: 300 }, { ...scroller, scrollTop: 1000, cover: 100 })).toBe(1000)
  })

  it('scrolls a target that shows, but with its outline (SPOT_PAD out) under or against the sticky header', () => {
    // Its top 4px below a 100px header (as the agenda used to pin today): the outline would sit under the header.
    expect(scrollTopFor({ top: 1104, height: 300 }, { ...scroller, scrollTop: 1000, cover: 100 })).toBe(1104 - 100 - SCROLL_MARGIN)
    // Just short of clearing it by SCROLL_MARGIN - SPOT_PAD.
    const short = 1000 + 100 + SCROLL_MARGIN - SPOT_PAD - 1
    expect(scrollTopFor({ top: short, height: 300 }, { ...scroller, scrollTop: 1000, cover: 100 })).toBe(short - 100 - SCROLL_MARGIN)
  })

  it('leaves a target that shows with its outline clear of the header by SCROLL_MARGIN - SPOT_PAD', () => {
    const clear = 1000 + 100 + SCROLL_MARGIN - SPOT_PAD
    expect(scrollTopFor({ top: clear, height: 300 }, { ...scroller, scrollTop: 1000, cover: 100 })).toBe(1000)
  })

  it('scrolls when the target\'s top is under a sticky header, though it is inside the scroller', () => {
    expect(scrollTopFor({ top: 1050, height: 300 }, { ...scroller, scrollTop: 1000, cover: 100 })).toBe(1050 - 100 - SCROLL_MARGIN)
  })

  it('stops at the end of the page', () => {
    expect(scrollTopFor({ top: 3900, height: 80 }, scroller)).toBe(4000 - 700)
  })

  it('leaves room for a bottom sheet: a target hidden behind it is brought up', () => {
    expect(scrollTopFor({ top: 500, height: 200 }, { ...scroller, clientHeight: 800, bottomInset: 420 })).toBe(500 - SCROLL_MARGIN)
  })
})

describe('clampBox: a spotlight kept inside what shows it', () => {
  it('cuts a box that runs past the edges to them, so the outline drawn inside it is whole', () => {
    expect(clampBox({ left: -4, top: 1200, width: 808, height: 700 }, { width: 800, height: 1500 })).toEqual({ left: 0, top: 1200, width: 800, height: 300 })
  })
  it('leaves a box inside the bounds alone', () => {
    expect(clampBox({ left: 36, top: 56, width: 308, height: 128 }, { width: 1024, height: 768 })).toEqual({ left: 36, top: 56, width: 308, height: 128 })
  })
  it('gives an empty box for one wholly outside', () => {
    const b = clampBox({ left: 10, top: 900, width: 100, height: 50 }, { width: 1024, height: 768 })
    expect(b.width * b.height).toBe(0)
  })
})

// A stop about a whole page (the Bills page, #1284 m1) spotlights nothing: the coach mark docks, clear of
// the part of the page it must not cover (the search and filter bar, and the first rows), passed as `avoid`.
describe('placeCoach: a stop with no spotlight', () => {
  for (const [vw, vh] of DESKTOPS) {
    it(`${vw}x${vh}: docks on screen, clear of the Bills page's bar and first rows`, () => {
      const avoid = stops(vw, vh).bills
      const p = placeCoach({ viewport: { width: vw, height: vh }, spot: null, avoid, heightAt })
      expect(p.kind).toBe('dock')
      const c = coachBox(p)
      expect(c.left).toBeGreaterThanOrEqual(MARGIN)
      expect(c.top).toBeGreaterThanOrEqual(MARGIN)
      expect(c.left + c.width).toBeLessThanOrEqual(vw - MARGIN)
      expect(c.top + c.height).toBeLessThanOrEqual(vh - MARGIN)
      expect(overlap(c, avoid)).toBe(0)
    })
  }

  it('docks in the corner that covers the least of what it avoids', () => {
    // Something to keep clear across the bottom of the screen: the card goes to a top corner.
    const avoid = { left: 0, top: 500, width: 1280, height: 300 }
    const p = placeCoach({ viewport: { width: 1280, height: 800 }, spot: null, avoid, heightAt })
    expect(p.kind).toBe('dock')
    expect(coachBox(p).top).toBe(MARGIN)
    expect(overlap(coachBox(p), avoid)).toBe(0)
  })

  it('docks at the bottom right with nothing to avoid', () => {
    const p = placeCoach({ viewport: { width: 1280, height: 800 }, spot: null, heightAt })
    const c = coachBox(p)
    expect(c.left + c.width).toBe(1280 - MARGIN)
    expect(c.top + c.height).toBe(800 - MARGIN)
  })

  it('is a sheet below 1024 wide, as every stop is', () => {
    for (const [vw, vh] of [[375, 812], [390, 844], [430, 932], [768, 1024]]) {
      expect(placeCoach({ viewport: { width: vw, height: vh }, spot: null, avoid: { left: 0, top: 0, width: vw, height: 300 }, heightAt })).toEqual({ kind: 'sheet' })
    }
  })
})
