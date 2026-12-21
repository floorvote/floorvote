import { describe, it, expect, beforeEach } from 'vitest'
import { parseDemoGuide } from './demoGuide'
import { demoBootstrap } from './demoBootstrap'
import { TOUR_ANCHORS } from '../../../shared/demoGuide'

// What the welcome and tour read (#1284) comes from /config or the page's tags, so it is
// validated here: a bad stop is dropped rather than breaking the welcome.
const stop = (over: Record<string, unknown> = {}) => ({ anchor: 'feed-card', heading: 'Heading', body: 'Body', path: '/', ...over })

describe('parseDemoGuide', () => {
  it('reads a welcome line and every stop, in order', () => {
    const g = parseDemoGuide({ welcome: { orgDescription: 'a compact' }, tour: [stop(), stop({ anchor: 'calendar', path: undefined })] })
    expect(g.welcome).toEqual({ orgDescription: 'a compact' })
    expect(g.tour.map(s => s.anchor)).toEqual(['feed-card', 'calendar'])
    expect(g.tour[1]).not.toHaveProperty('path')
  })
  it.each([[undefined], [null], ['x'], [42], [{}]])('reads %j as no welcome line and no stops', (raw) => {
    expect(parseDemoGuide(raw)).toEqual({ welcome: {}, tour: [] })
  })
  it('ignores a blank or non-string organization description', () => {
    expect(parseDemoGuide({ welcome: { orgDescription: '   ' } }).welcome).toEqual({})
    expect(parseDemoGuide({ welcome: { orgDescription: 7 } }).welcome).toEqual({})
  })
  it('drops a stop with an unknown anchor, a missing heading or body, or a path that is not a path', () => {
    const tour = parseDemoGuide({ tour: [stop({ anchor: 'nope' }), stop({ heading: '' }), stop({ body: 3 }), stop({ path: 'bills' }), stop({ path: 5 }), stop({ heading: 'Kept' }), null, 'x'] }).tour
    expect(tour.map(s => s.heading)).toEqual(['Kept'])
  })
  it('keeps a stop\'s hover and touch notes, and drops one that is blank or not text', () => {
    const [a, b, c] = parseDemoGuide({ tour: [stop({ hoverNote: 'Hover.', touchNote: 'Tap.' }), stop({ hoverNote: ' ', touchNote: 5 }), stop()] }).tour
    expect(a).toMatchObject({ hoverNote: 'Hover.', touchNote: 'Tap.' })
    expect(b).not.toHaveProperty('hoverNote')
    expect(b).not.toHaveProperty('touchNote')
    expect(c).not.toHaveProperty('hoverNote')
  })
  it('keeps a stop that spotlights nothing (spotlight: false), and reads anything else there as the usual spotlight', () => {
    const [a, b, c, d] = parseDemoGuide({ tour: [stop({ spotlight: false }), stop({ spotlight: true }), stop({ spotlight: 'no' }), stop()] }).tour
    expect(a.spotlight).toBe(false)
    for (const s of [b, c, d]) expect(s).not.toHaveProperty('spotlight')
  })
  it('accepts every anchor the shared list names', () => {
    expect(parseDemoGuide({ tour: TOUR_ANCHORS.map(anchor => stop({ anchor })) }).tour).toHaveLength(TOUR_ANCHORS.length)
  })
})

describe('the page\'s guide tag', () => {
  beforeEach(() => { document.head.innerHTML = '' })
  const tags = (guide?: string) => {
    for (const [n, c] of [['fv-demo-date', '2026-03-06'], ['fv-demo-offset-days', '10'], ['fv-demo-org', 'Demo — Org']]) {
      const m = document.createElement('meta'); m.name = n; m.content = c; document.head.append(m)
    }
    if (guide !== undefined) { const m = document.createElement('meta'); m.name = 'fv-demo-guide'; m.content = guide; document.head.append(m) }
  }
  it('is read into the bootstrap', () => {
    tags(JSON.stringify({ welcome: { orgDescription: 'a compact' }, tour: [stop()] }))
    expect(demoBootstrap()!.guide.welcome).toEqual({ orgDescription: 'a compact' })
    expect(demoBootstrap()!.guide.tour).toHaveLength(1)
  })
  it('is empty when the tag is missing or broken', () => {
    tags()
    expect(demoBootstrap()!.guide).toEqual({ welcome: {}, tour: [] })
    document.head.innerHTML = ''
    tags('{not json')
    expect(demoBootstrap()!.guide).toEqual({ welcome: {}, tour: [] })
  })
})
