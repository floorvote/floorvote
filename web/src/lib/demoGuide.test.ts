import { describe, it, expect, beforeEach } from 'vitest'
import { parseDemoGuide, demoGuideNow } from './demoGuide'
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

const closing = (over: Record<string, unknown> = {}) => ({
  heading: 'Now try it yourself.', body: 'Body.', button: 'Explore the Feed',
  learnMore: { label: 'Learn more', url: 'https://floorvote.org/' },
  contact: { label: 'Contact us', url: 'https://floorvote.org/#contact' },
  ...over,
})

describe('parseDemoGuide: the closing card', () => {
  it('reads the closing copy and both links', () => {
    expect(parseDemoGuide({ tour: [stop()], tourClosing: closing() }).closing).toEqual(closing())
  })
  it('has no closing when none is given, so the guide keeps its old shape', () => {
    expect(parseDemoGuide({ tour: [stop()] })).toEqual({ welcome: {}, tour: [expect.anything()] })
    expect(parseDemoGuide({ tour: [stop()] })).not.toHaveProperty('closing')
  })
  it.each([
    ['not an object', 'x'], ['null', null], ['an array', []],
    ['a missing heading', closing({ heading: undefined })], ['a blank body', closing({ body: '  ' })], ['a non-text button', closing({ button: 3 })],
    ['a missing link', closing({ contact: undefined })], ['a link with no label', closing({ learnMore: { label: '', url: 'https://floorvote.org/' } })],
    ['a link with no url', closing({ learnMore: { label: 'x' } })], ['a relative url', closing({ contact: { label: 'x', url: '/contact' } })],
    ['a javascript: url', closing({ contact: { label: 'x', url: 'javascript:alert(1)' } })], ['an unparseable url', closing({ learnMore: { label: 'x', url: 'https://' } })],
  ])('drops a closing block with %s, leaving the stops alone', (_n, bad) => {
    const g = parseDemoGuide({ tour: [stop()], tourClosing: bad })
    expect(g).not.toHaveProperty('closing')
    expect(g.tour).toHaveLength(1)
  })
  it('is read from the page\'s tag and from config', () => {
    document.head.innerHTML = ''
    for (const [n, c] of [['fv-demo-date', '2026-03-06'], ['fv-demo-offset-days', '10'], ['fv-demo-org', 'Org'], ['fv-demo-guide', JSON.stringify({ tour: [stop()], tourClosing: closing() })]]) {
      const m = document.createElement('meta'); m.name = n; m.content = c; document.head.append(m)
    }
    expect(demoBootstrap()!.guide.closing).toEqual(closing())
    expect(demoGuideNow({ demoTour: [stop()], demoTourClosing: closing() } as never).closing).toEqual(closing())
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
