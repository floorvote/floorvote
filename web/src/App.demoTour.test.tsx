import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { color, radius } from './styles/tokens'
import { contrast, resolveColor } from './test/colorTokens'

// The dated demo's welcome copy and its opt-in tour (#1284). Names and dates are unlike the real
// seed's, so a literal in the component fails.
const { demo, auth } = vi.hoisted(() => ({
  demo: { demoMode: true, demoLocked: true, settled: true },
  auth: { user: { name: 'Ada Quill', title: 'Research Lead' } as { name: string; title: string | null } | null },
}))
vi.mock('./context/DemoContext', () => ({ useDemo: () => demo }))
vi.mock('./hooks/useAuth', () => ({ useAuth: () => auth }))

import { DemoBanner } from './App'
import { ConfigContext, type AppConfig } from './context/ConfigContext'
import { ANCHOR_WAIT_MS } from './components/DemoTour'
import { SCROLL_MARGIN, SPOT_PAD } from './components/demoTourGeometry'
import { DemoTourStopProvider } from './context/DemoTourStopContext'
import { AgendaView } from './components/calendar/AgendaView'
import { setDemoDate, type CalendarEvent } from './lib/calendarGrid'
import type { ReactNode } from 'react'

const SEEN_KEY = 'floorvote:demo:welcomeSeen'
const SNAPSHOT = '2025-11-20|Demo — Great Plains Compact'
const NOW = Date.parse('2026-12-03T15:00:00Z')

const STOPS = [
  { anchor: 'feed-card', heading: 'First heading', body: 'First body.', path: '/' },
  { anchor: 'bill-summary', heading: 'Second heading', body: 'Second body.', path: '/bills/b1' },
  { anchor: 'bills-list', heading: 'Third heading', body: 'Third body.', path: '/bills' },
  { anchor: 'calendar', heading: 'Fourth heading', body: 'Fourth body.', path: '/calendar' },
]
const BASE = { associationName: 'Demo — Great Plains Compact', orgNoun: 'compact', demoBanner: 'This is a demo.', demoDate: '2025-11-20' }
const WITH_TOUR = { ...BASE, demoWelcome: { orgDescription: 'a compact that tracks river bills' }, demoTour: STOPS }

/** An anchor that renders after `after` ms, as a page does once its data has loaded. */
function Anchor({ name, after = 0 }: { name: string; after?: number }) {
  const [on, setOn] = useState(after === 0)
  useEffect(() => { if (after > 0) { const t = setTimeout(() => setOn(true), after); return () => clearTimeout(t) } }, [after])
  return on ? <div data-tour={name}>{name} <button type="button">inside {name}</button></div> : null
}

let router: ReturnType<typeof createMemoryRouter>
function renderApp(config: Record<string, unknown> | null, opts: { at?: string; missing?: string[]; late?: Record<string, number> } = {}) {
  const has = (n: string) => !(opts.missing ?? []).includes(n)
  const page = (name: string) => has(name) ? <Anchor key={name} name={name} after={opts.late?.[name]} /> : <p>no {name}</p>
  router = createMemoryRouter([{
    element: <><DemoBanner /><Outlet /></>,
    children: [
      { path: '/', element: page('feed-card') },
      { path: '/bills', element: page('bills-list') },
      { path: '/bills/:id', element: <>{page('bill-summary')}</> },
      { path: '/calendar', element: page('calendar') },
      { path: '/account', element: <p>account</p> },
    ],
  }], { initialEntries: [opts.at ?? '/'] })
  const value = { config: config as AppConfig | null, multiState: false, loading: false }
  return render(<ConfigContext.Provider value={value}><RouterProvider router={router} /></ConfigContext.Provider>)
}

// In steps, so React flushes the effects each timer's update schedules before the next one fires.
const settle = async (ms = 50) => {
  for (let left = ms; left > 0; left -= 100) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(100, left)) })
}
const dialog = () => screen.getByRole('dialog')
/** The coach mark on screen: it stays mounted but hidden while a stop waits for its anchor. */
const coach = () => {
  const c = screen.queryByTestId('demo-tour-coach')
  return c && !c.hidden ? c : null
}
const here = () => router.state.location.pathname
const stored = () => JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null')
const narrowScreen = (run: () => Promise<void>) => async () => {
  const wide = window.matchMedia
  window.matchMedia = ((q: string) => ({ ...wide(q), matches: true })) as typeof window.matchMedia
  try { await run() } finally { window.matchMedia = wide }
}
async function startTour(config: Record<string, unknown> = WITH_TOUR, opts: Parameters<typeof renderApp>[1] = {}) {
  renderApp(config, opts)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: /Show me around/ }))
  await settle()
}
const next = async () => { fireEvent.click(screen.getByRole('button', { name: /^(Next|Done)/ })); await settle() }

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  localStorage.clear()
  sessionStorage.clear()
  demo.demoMode = true
  auth.user = { name: 'Ada Quill', title: 'Research Lead' }
  // jsdom measures nothing: every anchor is 300 x 120 at (40, 60).
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const on = this.hasAttribute('data-tour')
    return { x: 40, y: 60, left: 40, top: 60, width: on ? 300 : 0, height: on ? 120 : 0, right: on ? 340 : 40, bottom: on ? 180 : 60, toJSON() {} } as DOMRect
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  cleanup()
  document.getElementById('root')?.remove()
})

describe('demo welcome: the new copy', () => {
  it('opens with the heading and the lead that say what FloorVote is for', async () => {
    renderApp(BASE)
    await settle()
    expect(dialog()).toHaveAccessibleName("Welcome to FloorVote, your team's platform for legislative action.")
    expect(within(dialog()).getByRole('heading', { level: 2 })).toHaveTextContent("Welcome to FloorVote, your team's platform for legislative action.")
    expect(dialog()).toHaveTextContent('FloorVote watches state legislatures and Congress for advocacy groups, associations, and government-affairs teams. It finds the bills that matter to you, summarizes them in plain English, and gives your team a place to discuss and prioritize them.')
  })

  it("adds the seed's organization description after the organization's name", async () => {
    renderApp(WITH_TOUR)
    await settle()
    const items = within(dialog()).getAllByRole('listitem').map((li) => li.lastElementChild!.textContent)
    expect(items).toEqual([
      "You're Ada Quill, Research Lead at the fictional Great Plains Compact, a compact that tracks river bills.",
      'The bills are real, frozen at November 20, 2025.',
      'Click anything. Changes reset every few hours.',
    ])
  })

  it('reads whole without a description or a title', async () => {
    auth.user = { name: 'Ada Quill', title: null }
    renderApp(BASE)
    await settle()
    expect(within(dialog()).getAllByRole('listitem')[0]).toHaveTextContent("You're Ada Quill at the fictional Great Plains Compact.")
  })

  it('ignores a blank description', async () => {
    renderApp({ ...BASE, demoWelcome: { orgDescription: '  ' } })
    await settle()
    expect(within(dialog()).getAllByRole('listitem')[0]).toHaveTextContent(/Great Plains Compact\.$/)
  })

  it("is whole in the first paint from the page's own tag, before /config answers", async () => {
    const tags: Record<string, string> = {
      'fv-demo-date': '2025-11-20', 'fv-demo-offset-days': '378', 'fv-demo-org': 'Demo — Great Plains Compact',
      'fv-demo-guide': JSON.stringify({ welcome: { orgDescription: 'a compact that tracks river bills' }, tour: STOPS }),
    }
    for (const [name, content] of Object.entries(tags)) {
      const m = document.createElement('meta'); m.name = name; m.content = content; document.head.append(m)
    }
    try {
      renderApp(null)
      await settle()
      expect(within(dialog()).getAllByRole('listitem')[0]).toHaveTextContent('a compact that tracks river bills.')
      expect(screen.getByRole('button', { name: /Show me around/ })).toBeInTheDocument()
    } finally {
      document.head.querySelectorAll('meta[name^="fv-demo"]').forEach((m) => m.remove())
    }
  })
})

describe('demo welcome: its buttons', () => {
  it('offers "Explore on my own" and "Show me around" with a "5 stops" subtitle derived from the tour', async () => {
    renderApp({ ...WITH_TOUR, demoTour: [...STOPS, { ...STOPS[0], heading: 'Fifth heading' }] })
    await settle()
    const buttons = within(dialog()).getAllByRole('button')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]).toHaveAccessibleName('Explore on my own')
    expect(buttons[1]).toHaveAccessibleName('Show me around 5 stops')
    expect(screen.getByRole('button', { name: /Show me around/ })).toHaveTextContent('5 stops')
    expect(screen.queryByRole('button', { name: 'Start exploring' })).toBeNull()
  })

  it('says "1 stop" for a one-stop tour', async () => {
    renderApp({ ...WITH_TOUR, demoTour: [STOPS[0]] })
    await settle()
    expect(screen.getByRole('button', { name: /Show me around/ })).toHaveTextContent('1 stop')
    expect(screen.getByRole('button', { name: /Show me around/ })).not.toHaveTextContent('1 stops')
  })

  it('makes "Show me around" primary and "Explore on my own" secondary, with focus on the primary', async () => {
    renderApp(WITH_TOUR)
    await settle()
    const show = screen.getByRole('button', { name: /Show me around/ })
    const own = screen.getByRole('button', { name: 'Explore on my own' })
    expect(show.style.background).toBe(color.billBadgeNavy)
    expect(show.style.color).toBe(color.textOnFill)
    expect(own.style.background).not.toBe(color.billBadgeNavy)
    expect(show).toHaveFocus()
    for (const mode of ['light', 'dark'] as const) {
      expect(contrast(resolveColor(show.style.color, mode), resolveColor(show.style.background, mode)), mode).toBeGreaterThanOrEqual(4.5)
      expect(contrast(resolveColor(own.style.color, mode), resolveColor(color.white, mode)), mode).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('"Explore on my own" closes the welcome as "Start exploring" does, and starts no tour', async () => {
    renderApp(WITH_TOUR)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Explore on my own' }))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(coach()).toBeNull()
    expect(stored()).toEqual({ snapshot: SNAPSHOT, closedAt: expect.any(Number) })
  })

  it('keeps today\'s single "Start exploring" button when the seed has no tour', async () => {
    renderApp({ ...BASE, demoWelcome: { orgDescription: 'a compact' }, demoTour: [] })
    await settle()
    expect(within(dialog()).getAllByRole('button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Start exploring' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Show me around/ })).toBeNull()
  })

  it('drops a stop the build does not know, and offers no tour when none is left', async () => {
    renderApp({ ...WITH_TOUR, demoTour: [{ anchor: 'nowhere', heading: 'h', body: 'b' }] })
    await settle()
    expect(screen.queryByRole('button', { name: /Show me around/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Start exploring' })).toBeInTheDocument()
  })

  it('stacks full width on a phone', narrowScreen(async () => {
    renderApp(WITH_TOUR)
    await settle()
    expect(screen.getByRole('button', { name: /Show me around/ }).style.width).toBe('100%')
    expect(screen.getByRole('button', { name: 'Explore on my own' }).style.width).toBe('100%')
  }))

  it('starts no tour by itself', async () => {
    renderApp(WITH_TOUR)
    await settle(ANCHOR_WAIT_MS * 2)
    expect(coach()).toBeNull()
    expect(dialog()).toBeInTheDocument()
  })

  it('offers the tour again when the demo marker reopens the welcome', async () => {
    localStorage.setItem(SEEN_KEY, JSON.stringify({ snapshot: SNAPSHOT, closedAt: Date.now() }))
    renderApp(WITH_TOUR)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByTestId('demo-marker-about'))
    expect(screen.getByRole('button', { name: /Show me around/ })).toBeInTheDocument()
  })
})

describe('demo tour: the stops', () => {
  it('shows the first stop on its page, with its count, heading, text, dots, and buttons', async () => {
    await startTour()
    expect(screen.queryByText('Welcome to FloorVote, your team\'s platform for legislative action.')).toBeNull()
    const c = screen.getByTestId('demo-tour-coach')
    expect(c).toHaveTextContent('Stop 1 of 4')
    expect(within(c).getByRole('heading')).toHaveTextContent('First heading')
    expect(c).toHaveTextContent('First body.')
    expect(within(c).getByRole('button', { name: 'Skip tour' })).toBeInTheDocument()
    expect(within(c).getByRole('button', { name: /^Next/ })).toBeInTheDocument()
    const dots = within(screen.getByTestId('demo-tour-dots')).getAllByTestId('demo-tour-dot')
    expect(dots).toHaveLength(4)
    expect(dots.map((d) => d.getAttribute('data-current'))).toEqual(['true', 'false', 'false', 'false'])
  })

  it('draws a spotlight on the anchor and keeps the anchor itself in the page', async () => {
    await startTour()
    const spot = screen.getByTestId('demo-tour-spotlight')
    expect(spot.style.left).toBe('32px')
    expect(spot.style.top).toBe('52px')
    expect(spot.style.width).toBe('316px')
    expect(spot.style.height).toBe('136px')
    expect(spot.style.border).toContain(color.accentAmber)
    expect(document.querySelector('[data-tour="feed-card"]')).not.toBeNull()
  })

  it('advances with Next, across pages, and ends on Done after the last stop', async () => {
    await startTour()
    await next()
    expect(here()).toBe('/bills/b1')
    expect(screen.getByTestId('demo-tour-coach')).toHaveTextContent('Stop 2 of 4')
    expect(screen.getByTestId('demo-tour-coach')).toHaveTextContent('Second heading')
    await next()
    expect(here()).toBe('/bills')
    expect(coach()).toHaveTextContent('Third heading')
    await next()
    expect(here()).toBe('/calendar')
    expect(coach()).toHaveTextContent('Stop 4 of 4')
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Next/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await settle()
    expect(coach()).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(stored()).toEqual({ snapshot: SNAPSHOT, closedAt: expect.any(Number) })
  })

  it('moves the dots along with the stops', async () => {
    await startTour()
    await next()
    const dots = within(screen.getByTestId('demo-tour-dots')).getAllByTestId('demo-tour-dot')
    expect(dots.map((d) => d.getAttribute('data-current'))).toEqual(['false', 'true', 'false', 'false'])
  })

  it('stays on the page for a stop with no path', async () => {
    await startTour({ ...WITH_TOUR, demoTour: [{ anchor: 'feed-card', heading: 'Here', body: 'Here.' }, { anchor: 'feed-card', heading: 'Still here', body: 'Still.' }] })
    await next()
    // A stop on the same page glides there, and shows once the move has ended.
    await settle(800)
    expect(here()).toBe('/')
    expect(coach()).toHaveTextContent('Still here')
  })

  it('goes to the first stop\'s page when the welcome was opened elsewhere', async () => {
    await startTour(WITH_TOUR, { at: '/account' })
    expect(here()).toBe('/')
    expect(coach()).toHaveTextContent('First heading')
  })

  it('waits for the anchor of a stop on another page to render after the navigation', async () => {
    await startTour(WITH_TOUR, { late: { 'bill-summary': 1500 } })
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(300)
    expect(here()).toBe('/bills/b1')
    // Navigated
    expect(coach()).toBeNull()
    expect(screen.queryByTestId('demo-tour-spotlight')).toBeNull()
    await settle(1500)
    expect(coach()).toHaveTextContent('Second heading')
    expect(screen.getByTestId('demo-tour-spotlight')).toBeInTheDocument()
  })

  it('skips a stop whose anchor never appears, after a bounded wait, and shows the next', async () => {
    await startTour(WITH_TOUR, { missing: ['bill-summary'] })
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(ANCHOR_WAIT_MS - 100)
    expect(coach()).toBeNull()
    await settle(200)
    expect(coach()).toHaveTextContent('Stop 3 of 4')
    expect(coach()).toHaveTextContent('Third heading')
    expect(here()).toBe('/bills')
  })

  it('ends the tour when the stops left all have no anchor, as a finish', async () => {
    await startTour(WITH_TOUR, { missing: ['bill-summary', 'bills-list', 'calendar'] })
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(ANCHOR_WAIT_MS * 4)
    expect(coach()).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(stored().snapshot).toBe(SNAPSHOT)
  })

  it('skips a first stop whose anchor never appears', async () => {
    await startTour(WITH_TOUR, { missing: ['feed-card'] })
    await settle(ANCHOR_WAIT_MS + 100)
    expect(coach()).toHaveTextContent('Second heading')
  })

  it('follows its anchor when the page resizes', async () => {
    await startTour()
    ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
      const on = this.hasAttribute('data-tour')
      return { x: 10, y: 20, left: 10, top: 20, width: on ? 200 : 0, height: on ? 90 : 0, right: 210, bottom: 110, toJSON() {} } as DOMRect
    })
    act(() => { window.dispatchEvent(new Event('resize')) })
    await settle(100)
    const spot = screen.getByTestId('demo-tour-spotlight')
    expect(spot.style.left).toBe('2px')
    expect(spot.style.top).toBe('12px')
    expect(spot.style.width).toBe('216px')
  })

  it('follows its anchor when the page scrolls', async () => {
    await startTour()
    ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
      const on = this.hasAttribute('data-tour')
      return { x: 40, y: 10, left: 40, top: 10, width: on ? 300 : 0, height: on ? 120 : 0, right: 340, bottom: 130, toJSON() {} } as DOMRect
    })
    act(() => { document.dispatchEvent(new Event('scroll', { bubbles: true })) })
    await settle(100)
    expect(screen.getByTestId('demo-tour-spotlight').style.top).toBe('2px')
  })
})

describe('demo tour: ending it', () => {
  it('ends on "Skip tour", records the welcome as closed, and leaves the page where it is', async () => {
    await startTour()
    await next()
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    await settle()
    expect(coach()).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(here()).toBe('/bills/b1')
    expect(stored()).toEqual({ snapshot: SNAPSHOT, closedAt: expect.any(Number) })
    expect(screen.getByTestId('demo-marker')).toBeInTheDocument()
  })

  it('ends on Escape', async () => {
    await startTour()
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    expect(coach()).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(stored()).toEqual({ snapshot: SNAPSHOT, closedAt: expect.any(Number) })
  })

  it('ends when the visitor navigates by hand, and does not pull them back', async () => {
    await startTour()
    await next()
    expect(coach()).toBeInTheDocument()
    await act(async () => { await router.navigate('/account') })
    await settle()
    expect(coach()).toBeNull()
    expect(here()).toBe('/account')
    expect(stored().snapshot).toBe(SNAPSHOT)
  })

  it('ends when the visitor navigates by hand while a stop is still waiting for its anchor', async () => {
    await startTour(WITH_TOUR, { late: { 'bill-summary': 3000 } })
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(200)
    await act(async () => { await router.navigate('/account') })
    await settle(ANCHOR_WAIT_MS * 2)
    expect(coach()).toBeNull()
    expect(here()).toBe('/account')
  })

  it('does not come back after the visitor reloads the page, for a week', async () => {
    await startTour()
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    await settle()
    cleanup()
    renderApp(WITH_TOUR)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(coach()).toBeNull()
  })
})

const CLOSING = {
  heading: 'Now try it yourself.',
  body: 'Open a thing, then change a thing. Nothing you do here sticks.',
  button: 'Explore the Feed',
  learnMore: { label: 'Learn more about the product', url: 'https://example.test/' },
  contact: { label: 'Contact the team to begin', url: 'https://example.test/#contact' },
}
const WITH_CLOSING = { ...WITH_TOUR, demoTourClosing: CLOSING }

describe('demo tour: the closing card', () => {
  /** Walks the whole tour and presses Done. */
  async function finish(config: Record<string, unknown> = WITH_CLOSING) {
    await startTour(config)
    for (let i = 0; i < STOPS.length; i++) await next()
  }
  const card = () => screen.getByRole('dialog', { name: CLOSING.heading })
  const addMain = () => { const m = document.createElement('main'); m.id = 'main-content'; document.body.append(m); return m }

  it('lands on the Feed after Done and shows one card over the tour\'s dim, with no stop count or dots', async () => {
    await finish()
    expect(here()).toBe('/')
    expect(card()).toHaveAttribute('aria-modal', 'true')
    expect(card()).toHaveAccessibleName('Now try it yourself.')
    expect(card()).toHaveTextContent(CLOSING.body)
    expect(within(card()).getByRole('button', { name: 'Explore the Feed' })).toBeInTheDocument()
    expect(card()).not.toHaveTextContent(/Stop \d/)
    expect(screen.queryByTestId('demo-tour-dot')).toBeNull()
    expect(coach()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Skip tour' })).toBeNull()
    expect(screen.getByTestId('demo-tour-closing-scrim')).toHaveStyle({ background: 'rgba(0, 0, 0, 0.55)' })
  })

  it('still ends on Done where the seed has no closing card', async () => {
    await finish(WITH_TOUR)
    expect(here()).toBe('/calendar')
    expect(screen.queryByTestId('demo-tour-closing-scrim')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows no card when the closing block is malformed', async () => {
    await finish({ ...WITH_TOUR, demoTourClosing: { ...CLOSING, contact: { label: 'x', url: 'javascript:alert(1)' } } })
    expect(here()).toBe('/calendar')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('records the welcome as closed as soon as the tour is finished, so a reload with the card open does not offer the tour again', async () => {
    await finish()
    expect(stored()).toEqual({ snapshot: SNAPSHOT, closedAt: expect.any(Number) })
    cleanup()
    renderApp(WITH_CLOSING)
    await settle()
    expect(screen.queryByRole('button', { name: /Show me around/ })).toBeNull()
    expect(screen.queryByTestId('demo-tour-closing-scrim')).toBeNull()
  })

  describe.each([
    ['"Explore the Feed"', () => fireEvent.click(screen.getByRole('button', { name: 'Explore the Feed' }))],
    ['a click on the dimmed area', () => { const scrim = screen.getByTestId('demo-tour-closing-scrim'); fireEvent.mouseDown(scrim); fireEvent.click(scrim) }],
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ])('dismissed with %s', (_name, dismiss) => {
    it('closes the card, ends the tour, and leaves the Feed interactive', async () => {
      const root = document.createElement('div'); root.id = 'root'; document.body.append(root)
      try {
        await finish()
        expect(root).toHaveAttribute('inert')
        dismiss()
        await settle()
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(screen.queryByTestId('demo-tour-closing-scrim')).toBeNull()
        expect(screen.queryByTestId('demo-tour-layer')).toBeNull()
        expect(screen.queryByTestId('demo-tour-blocker')).toBeNull()
        expect(here()).toBe('/')
        expect(root).not.toHaveAttribute('inert')
        expect(stored()).toEqual({ snapshot: SNAPSHOT, closedAt: expect.any(Number) })
        // The Feed answers: its own button is there and nothing covers it.
        expect(screen.getByRole('button', { name: 'inside feed-card' })).toBeInTheDocument()
      } finally { root.remove() }
    })
  })

  it('does not close on a click inside the card', async () => {
    await finish()
    fireEvent.click(card())
    fireEvent.click(within(card()).getByRole('heading'))
    await settle()
    expect(card()).toBeInTheDocument()
  })

  it('links to the two addresses in new tabs, and a link click leaves the card open', async () => {
    await finish()
    const learn = within(card()).getByRole('link', { name: CLOSING.learnMore.label })
    const contact = within(card()).getByRole('link', { name: CLOSING.contact.label })
    for (const [a, url] of [[learn, CLOSING.learnMore.url], [contact, CLOSING.contact.url]] as const) {
      expect(a).toHaveAttribute('href', url)
      expect(a).toHaveAttribute('target', '_blank')
      expect(a.getAttribute('rel')).toMatch(/\bnoopener\b/)
      // jsdom does not navigate on a link click.
      fireEvent.click(a)
    }
    await settle()
    expect(card()).toBeInTheDocument()
  })

  it('shows no card when the visitor skips the tour', async () => {
    await startTour(WITH_CLOSING)
    await next()
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('demo-tour-closing-scrim')).toBeNull()
    expect(here()).toBe('/bills/b1')
  })

  it('shows no card on Escape at a stop', async () => {
    await startTour(WITH_CLOSING)
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    expect(screen.queryByTestId('demo-tour-closing-scrim')).toBeNull()
  })

  it('puts focus on "Explore the Feed" and keeps Tab and Shift+Tab inside the card', async () => {
    await finish()
    const button = screen.getByRole('button', { name: 'Explore the Feed' })
    const learn = screen.getByRole('link', { name: CLOSING.learnMore.label })
    const contact = screen.getByRole('link', { name: CLOSING.contact.label })
    expect(button).toHaveFocus()
    fireEvent.keyDown(button, { key: 'Tab' })
    expect(learn).toHaveFocus()
    fireEvent.keyDown(learn, { key: 'Tab' })
    expect(contact).toHaveFocus()
    fireEvent.keyDown(contact, { key: 'Tab' })
    expect(button).toHaveFocus()
    fireEvent.keyDown(button, { key: 'Tab', shiftKey: true })
    expect(contact).toHaveFocus()
  })

  it('pulls focus back into the card if it lands elsewhere', async () => {
    const outside = document.createElement('button'); document.body.append(outside)
    await finish()
    outside.focus()
    await settle()
    expect(card().contains(document.activeElement)).toBe(true)
    outside.remove()
  })

  it('moves focus to the main content once the card closes', async () => {
    const main = addMain()
    await finish()
    fireEvent.click(screen.getByRole('button', { name: 'Explore the Feed' }))
    await settle()
    expect(main).toHaveFocus()
    main.remove()
  })

  it('does not bring the tour or the card back after a reload', async () => {
    await finish()
    fireEvent.click(screen.getByRole('button', { name: 'Explore the Feed' }))
    await settle()
    cleanup()
    renderApp(WITH_CLOSING)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('demo-tour-closing-scrim')).toBeNull()
    expect(coach()).toBeNull()
  })

  it('is a centered card on a desktop', async () => {
    await finish()
    expect(card()).not.toHaveClass('demo-tour-sheet')
    expect(card().parentElement).toHaveStyle({ alignItems: 'center' })
  })

  it('is a bottom sheet below 1024px, like the coach marks', narrowScreen(async () => {
    await finish()
    expect(card()).toHaveClass('demo-tour-sheet')
    expect(card().parentElement).toHaveStyle({ alignItems: 'flex-end' })
    expect(card()).toHaveStyle({ width: '100%' })
  }))

  it('uses tokens for its colors, so both modes read', async () => {
    await finish()
    expect(card()).toHaveStyle({ background: color.white, color: color.textPrimary })
    expect(screen.getByRole('button', { name: 'Explore the Feed' })).toHaveStyle({ background: color.billBadgeNavy, color: color.textOnFill })
  })

  it('does not close when a drag starts in the card and is released on the dimmed area', async () => {
    await finish()
    const scrim = screen.getByTestId('demo-tour-closing-scrim')
    fireEvent.mouseDown(within(card()).getByRole('heading'))
    fireEvent.mouseUp(scrim)
    // Browsers report the click on the common ancestor of the press and the release: the scrim.
    fireEvent.click(scrim)
    await settle()
    expect(card()).toBeInTheDocument()
    // A press and release on the dim still closes it.
    fireEvent.mouseDown(scrim)
    fireEvent.mouseUp(scrim)
    fireEvent.click(scrim)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes when the visitor leaves the Feed with the Back button', async () => {
    await finish()
    expect(here()).toBe('/')
    await act(async () => { await router.navigate(-1) })
    await settle()
    expect(here()).toBe('/calendar')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('demo-tour-closing-scrim')).toBeNull()
  })

  it('shows the card too when the last stop\'s anchor never appears and the tour gives up on it', async () => {
    await startTour(WITH_CLOSING, { missing: ['calendar'] })
    for (let i = 0; i < STOPS.length - 1; i++) await next()
    await settle(ANCHOR_WAIT_MS + 500)
    expect(here()).toBe('/')
    expect(card()).toBeInTheDocument()
    expect(coach()).toBeNull()
  })

  it('has no motion of its own to turn off: no transition or animation on the scrim, card, or button', async () => {
    await finish()
    for (const el of [screen.getByTestId('demo-tour-closing-scrim'), card(), screen.getByRole('button', { name: 'Explore the Feed' })]) {
      expect(el.style.transition).toBe('')
      expect(el.style.animation).toBe('')
    }
    expect(screen.queryByTestId('demo-tour-cursor')).toBeNull()
  })
})

describe('demo tour: keyboard and screen readers', () => {
  it('moves focus into each coach mark, named by its heading and described by its text', async () => {
    await startTour()
    const c = screen.getByTestId('demo-tour-coach')
    expect(c).toHaveAttribute('role', 'dialog')
    // Not modal: the spotlighted part of the page stays reachable, so a screen reader can read it.
    expect(c).not.toHaveAttribute('aria-modal', 'true')
    expect(c).toHaveAccessibleName('First heading')
    expect(c).toHaveAccessibleDescription('First body.')
    expect(c).toHaveFocus()
    await next()
    const c2 = screen.getByTestId('demo-tour-coach')
    expect(c2).toHaveAccessibleName('Second heading')
    expect(c2).toHaveAccessibleDescription('Second body.')
    expect(c2).toHaveFocus()
  })

  it('keeps the page reachable instead of inert, and frees nothing when it ends because it held nothing', async () => {
    const root = document.createElement('div')
    root.id = 'root'
    document.body.appendChild(root)
    const value = { config: WITH_TOUR as unknown as AppConfig, multiState: false, loading: false }
    router = createMemoryRouter([{ element: <DemoBanner />, path: '/' }, { path: '/bills', element: <p /> }])
    render(<ConfigContext.Provider value={value}><RouterProvider router={router} /></ConfigContext.Provider>, { container: root })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: /Show me around/ }))
    await settle()
    expect(root).not.toHaveAttribute('inert')
    expect(root).not.toContainElement(screen.getByTestId('demo-tour-layer'))
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    expect(screen.queryByTestId('demo-tour-layer')).toBeNull()
  })

  it('wraps Tab and Shift+Tab around the coach mark and the spotlighted part of the page', async () => {
    await startTour()
    const skip = screen.getByRole('button', { name: 'Skip tour' })
    const inside = screen.getByRole('button', { name: 'inside feed-card' })
    const nextButton = screen.getByRole('button', { name: /^Next/ })
    // Order: the coach mark's buttons, then what the stop points at.
    nextButton.focus()
    fireEvent.keyDown(nextButton, { key: 'Tab' })
    expect(inside).toHaveFocus()
    fireEvent.keyDown(inside, { key: 'Tab' })
    expect(skip).toHaveFocus()
    fireEvent.keyDown(skip, { key: 'Tab', shiftKey: true })
    expect(inside).toHaveFocus()
  })

  it('brings focus back to the coach mark when it lands somewhere else on the page', async () => {
    await startTour()
    const outside = document.createElement('button')
    document.body.append(outside)
    try {
      act(() => { outside.focus() })
      await settle()
      expect(screen.getByTestId('demo-tour-coach')).toHaveFocus()
    } finally {
      outside.remove()
    }
  })

  it('leaves focus on the spotlighted part of the page alone', async () => {
    await startTour()
    const inside = screen.getByRole('button', { name: 'inside feed-card' })
    act(() => { inside.focus() })
    await settle()
    expect(inside).toHaveFocus()
  })
})

describe('demo tour: the spotlighted part of the page is live, the rest is blocked', () => {
  type Box = { left: number; top: number; width: number; height: number }
  const box = (el: HTMLElement): Box => ({ left: parseFloat(el.style.left), top: parseFloat(el.style.top), width: parseFloat(el.style.width), height: parseFloat(el.style.height) })
  const overlap = (a: Box, b: Box) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height
  const blockers = () => screen.queryAllByTestId('demo-tour-blocker')

  it('lets pointer events through the layer and the spotlight, so a hover or a click reaches the anchor', async () => {
    await startTour()
    expect(screen.getByTestId('demo-tour-layer').style.pointerEvents).toBe('none')
    expect(screen.getByTestId('demo-tour-spotlight').style.pointerEvents).toBe('none')
  })

  it('takes pointer events on the coach mark, so its buttons are clickable above the panels', async () => {
    await startTour()
    // jsdom does no hit-testing: find the pointer-events the Next button inherits, from the nearest element that sets it.
    const effective = (el: HTMLElement | null): string => {
      for (let n = el; n; n = n.parentElement) if (n.style.pointerEvents) return n.style.pointerEvents
      return 'auto'
    }
    const next = within(screen.getByTestId('demo-tour-coach')).getByRole('button', { name: /^Next/ })
    expect(effective(next)).toBe('auto')
    expect(effective(within(screen.getByTestId('demo-tour-coach')).getByRole('button', { name: 'Skip tour' }))).toBe('auto')
  })

  it('sits under the claim quote preview (z-index 9000), so a hovered claim\'s passage shows above the scrim', async () => {
    await startTour()
    expect(Number(screen.getByTestId('demo-tour-layer').style.zIndex)).toBeLessThan(9000)
  })

  it('blocks pointer events everywhere outside the spotlight with four panels that leave a hole exactly the spotlight\'s size', async () => {
    await startTour()
    const hole = box(screen.getByTestId('demo-tour-spotlight'))
    const panels = blockers()
    expect(panels).toHaveLength(4)
    for (const p of panels) {
      expect(p.style.pointerEvents).toBe('auto')
      expect(overlap(box(p), hole), 'a panel covers the spotlight').toBe(false)
    }
    // Together with the hole they cover the viewport: the areas add up to it.
    const area = (b: Box) => b.width * b.height
    expect(panels.map((p) => area(box(p))).reduce((a, b) => a + b, 0) + area(hole)).toBe(window.innerWidth * window.innerHeight)
  })

  it('dims everything outside the spotlight with the spotlight\'s own spread, so the hole has the outline\'s shape', async () => {
    await startTour()
    const spot = screen.getByTestId('demo-tour-spotlight')
    const m = /^0(?:px)? 0(?:px)? 0(?:px)? (\d+)px (rgba\(0, 0, 0, 0\.\d+\))$/.exec(spot.style.boxShadow)
    expect(m, spot.style.boxShadow).not.toBeNull()
    // Wide enough to reach every corner of what it dims, from anywhere in it.
    expect(Number(m![1])).toBeGreaterThanOrEqual(Math.max(window.innerWidth, window.innerHeight))
    // The panels only take the pointer: a dim of theirs would double the spotlight's.
    for (const p of blockers()) expect(p.style.background, 'a panel with its own dim').toBe('')
  })

  it('dims the whole screen while a stop is waiting for its anchor', async () => {
    await startTour(WITH_TOUR, { late: { 'bill-summary': 1500 } })
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(300)
    expect(blockers()[0].style.background).toMatch(/^rgba\(0, 0, 0, 0\.\d+\)$/)
  })

  it('blocks the whole screen while a stop is waiting for its anchor', async () => {
    await startTour(WITH_TOUR, { late: { 'bill-summary': 1500 } })
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(300)
    expect(coach()).toBeNull()
    const panels = blockers()
    expect(panels).toHaveLength(1)
    expect(box(panels[0])).toEqual({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight })
  })
})

describe('demo tour: what a stop says on a device with and without hover', () => {
  const withNotes = (over: Record<string, unknown>) => ({ ...WITH_TOUR, demoTour: [{ ...STOPS[0], ...over }, ...STOPS.slice(1)] })
  const hoverMedia = (hover: boolean, run: () => Promise<void>) => async () => {
    const was = window.matchMedia
    window.matchMedia = ((q: string) => ({ ...was(q), matches: q.includes('hover: none') ? !hover : q.includes('hover: hover') ? hover : false })) as typeof window.matchMedia
    try { await run() } finally { window.matchMedia = was }
  }

  it('adds the hover note after the body on a device that can hover', hoverMedia(true, async () => {
    await startTour(withNotes({ hoverNote: 'Hover it.', touchNote: 'Tap it.' }))
    expect(screen.getByTestId('demo-tour-coach')).toHaveAccessibleDescription('First body. Hover it.')
  }))

  it('adds the touch note instead on a device that cannot', hoverMedia(false, async () => {
    await startTour(withNotes({ hoverNote: 'Hover it.', touchNote: 'Tap it.' }))
    expect(screen.getByTestId('demo-tour-coach')).toHaveAccessibleDescription('First body. Tap it.')
  }))

  it('adds nothing on a device that cannot hover when the stop has only a hover note', hoverMedia(false, async () => {
    await startTour(withNotes({ hoverNote: 'Hover it.' }))
    expect(screen.getByTestId('demo-tour-coach')).toHaveAccessibleDescription('First body.')
  }))

  it('adds nothing on a device that can hover when the stop has only a touch note', hoverMedia(true, async () => {
    await startTour(withNotes({ touchNote: 'Tap it.' }))
    expect(screen.getByTestId('demo-tour-coach')).toHaveAccessibleDescription('First body.')
  }))
})

describe('demo tour: the coach mark stays on screen', () => {
  const COACH_W = 380
  const COACH_H = 220
  const VIEW = { w: window.innerWidth, h: window.innerHeight }

  /** Every anchor is the given box (the viewport's own size is jsdom's 1024 x 768); the coach mark is 380 x 220. */
  function geometry(anchor: { top: number; height: number; left?: number; width?: number }) {
    const left = anchor.left ?? 40
    const width = anchor.width ?? 700
    ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
      if (this.getAttribute('data-testid') === 'demo-tour-coach') return { x: 0, y: 0, left: 0, top: 0, width: COACH_W, height: COACH_H, right: COACH_W, bottom: COACH_H, toJSON() {} } as DOMRect
      const on = this.hasAttribute('data-tour')
      return on
        ? { x: left, y: anchor.top, left, top: anchor.top, width, height: anchor.height, right: left + width, bottom: anchor.top + anchor.height, toJSON() {} } as DOMRect
        : { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON() {} } as DOMRect
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-testid') === 'demo-tour-coach' ? widthOf(this) : 0 })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-testid') === 'demo-tour-coach' ? heightAt(widthOf(this)) : 0 })
  }
  const widthOf = (el: HTMLElement) => parseFloat(el.style.width) || COACH_W
  /** Its text wraps: narrower, it is taller, a line (24px) for every 40px it loses. */
  const heightAt = (w: number) => COACH_H + 24 * Math.ceil(Math.max(0, COACH_W - w) / 40)
  /** Where the coach mark sits: fixed to the screen, at its left and top. */
  function place() {
    const c = screen.getByTestId('demo-tour-coach')
    // Beside its spotlight it is in the page (the document is not scrolled here), else fixed: the same numbers.
    expect(['fixed', 'absolute']).toContain(c.style.position)
    expect(c.style.left, `a left on "${c.getAttribute('style')}"`).toMatch(/px$/)
    return { x: parseFloat(c.style.left), y: parseFloat(c.style.top) }
  }
  function expectOnScreen() {
    const { x, y } = place()
    // Its width is its own: narrower when it docks beside a spotlight with little room.
    const w = parseFloat(screen.getByTestId('demo-tour-coach').style.width)
    expect(w).toBeLessThanOrEqual(COACH_W)
    // At least 16px from every edge of the screen, at the height it has at its width.
    expect(x, 'left edge').toBeGreaterThanOrEqual(16)
    expect(y, 'top edge').toBeGreaterThanOrEqual(16)
    expect(x + w, 'right edge').toBeLessThanOrEqual(VIEW.w - 16)
    expect(y + heightAt(w), 'bottom edge (the buttons)').toBeLessThanOrEqual(VIEW.h - 16)
  }
  async function showAt(anchor: Parameters<typeof geometry>[0]) {
    geometry(anchor)
    await startTour()
    await settle(100)
  }

  it('with room below the anchor', async () => {
    await showAt({ top: 100, height: 120 })
    expectOnScreen()
  })
  it('for an anchor taller than the viewport', async () => {
    await showAt({ top: 0, height: 1500 })
    expectOnScreen()
  })
  it('for an anchor scrolled above the viewport', async () => {
    await showAt({ top: -500, height: 300 })
    expectOnScreen()
  })
  it('for an anchor near the bottom of the viewport', async () => {
    await showAt({ top: 700, height: 60 })
    expectOnScreen()
  })
  it('for an anchor at the right edge', async () => {
    await showAt({ top: 300, height: 100, left: 900, width: 124 })
    expectOnScreen()
  })

  it('keeps the coach mark clear of the spotlight when there is room beside it', async () => {
    await showAt({ top: 100, height: 120 })
    const { x, y } = place()
    const spot = spotBox()
    const covers = x < spot.left + spot.width && spot.left < x + COACH_W && y < spot.top + spot.height && spot.top < y + COACH_H
    expect(covers).toBe(false)
  })
})

describe('demo tour: an anchor that leaves the screen', () => {
  const rectAt = (top: number, height: number) => ({ x: 40, y: top, left: 40, top, width: 300, height: height, right: 340, bottom: top + height, toJSON() {} }) as DOMRect
  const setAnchor = (top: number, height: number) => {
    ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
      return this.hasAttribute('data-tour') ? rectAt(top, height) : ({ x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON() {} } as DOMRect)
    })
  }

  it('drops the blockers once a scroll takes the anchor off screen, so the page can be scrolled again, and keeps the coach mark', async () => {
    await startTour()
    expect(screen.getAllByTestId('demo-tour-blocker')).toHaveLength(4)
    setAnchor(-900, 120)
    act(() => { document.dispatchEvent(new Event('scroll', { bubbles: true })) })
    await settle(100)
    expect(screen.queryAllByTestId('demo-tour-blocker')).toHaveLength(0)
    expect(screen.queryByTestId('demo-tour-spotlight')).toBeNull()
    expect(coach()).toHaveTextContent('First heading')
    expect(coach()).not.toBeNull()
  })

  it('puts the blockers and the spotlight back when the anchor scrolls into view again', async () => {
    await startTour()
    setAnchor(-900, 120)
    act(() => { document.dispatchEvent(new Event('scroll', { bubbles: true })) })
    await settle(100)
    setAnchor(200, 120)
    act(() => { document.dispatchEvent(new Event('scroll', { bubbles: true })) })
    await settle(100)
    expect(screen.getAllByTestId('demo-tour-blocker')).toHaveLength(4)
    expect(screen.getByTestId('demo-tour-spotlight')).toBeInTheDocument()
  })

  it('lets Next carry on from a stop whose anchor is off screen', async () => {
    await startTour()
    setAnchor(-900, 120)
    act(() => { document.dispatchEvent(new Event('scroll', { bubbles: true })) })
    await settle(100)
    setAnchor(100, 120)
    await next()
    expect(coach()).toHaveTextContent('Second heading')
  })

  it('drops the blockers when the anchor is zero-size', async () => {
    await startTour()
    setAnchor(100, 0)
    act(() => { window.dispatchEvent(new Event('resize')) })
    await settle(100)
    expect(screen.queryAllByTestId('demo-tour-blocker')).toHaveLength(0)
  })
})

describe('demo tour: look', () => {
  it('is a floating card on a desktop, not a sheet, with an arrow', async () => {
    await startTour()
    const c = screen.getByTestId('demo-tour-coach')
    expect(c).not.toHaveClass('demo-tour-sheet')
    // In the page beside its spotlight, so it scrolls with it.
    expect(c.style.position).toBe('absolute')
    expect(within(c).getByTestId('demo-tour-arrow')).toBeInTheDocument()
  })

  it('docks to the bottom as a sheet on a phone, and the spotlight still marks the target', narrowScreen(async () => {
    await startTour()
    const c = screen.getByTestId('demo-tour-coach')
    expect(c).toHaveClass('demo-tour-sheet')
    expect(c.style.position).toBe('fixed')
    expect(c.style.bottom).toBe('0px')
    expect(c.style.width).toBe('100%')
    expect(c.style.borderRadius).toBe('20px 20px 0 0')
    expect(within(c).queryByTestId('demo-tour-arrow')).toBeNull()
    expect(screen.getByTestId('demo-tour-spotlight').style.width).toBe('316px')
  }))

  it('keeps the sheet clear of a phone\'s home indicator', () => {
    const css = readFileSync(resolve(__dirname, 'styles/mobile.css'), 'utf8')
    expect(css).toMatch(/\.demo-tour-sheet\s*\{[^}]*env\(safe-area-inset-bottom\)/)
  })

  it('uses tokens only and reads at contrast in both color modes', async () => {
    await startTour()
    const c = screen.getByTestId('demo-tour-coach')
    const next = within(c).getByRole('button', { name: /^Next/ })
    const skip = within(c).getByRole('button', { name: 'Skip tour' })
    const count = within(c).getByText('Stop 1 of 4')
    for (const mode of ['light', 'dark'] as const) {
      expect(contrast(resolveColor(next.style.color, mode), resolveColor(next.style.background, mode)), `${mode} next`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(resolveColor(skip.style.color, mode), resolveColor(c.style.background, mode)), `${mode} skip`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(resolveColor(count.style.color, mode), resolveColor(c.style.background, mode)), `${mode} count`).toBeGreaterThanOrEqual(4.5)
    }
    expect(c.style.background).toBe(color.white)
  })
})

describe('demo tour: nothing changes elsewhere', () => {
  it('an undated demo shows its dismissible banner and no welcome or tour, even with tour fields in its config', async () => {
    const { demoDate: _d, ...undated } = WITH_TOUR
    renderApp(undated)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('demo-marker')).toBeNull()
    expect(screen.getByText('This is a demo.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Show me around/ })).toBeNull()
  })

  it('an instance that is not a demo shows nothing', async () => {
    demo.demoMode = false
    renderApp(WITH_TOUR)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('demo-marker')).toBeNull()
    expect(screen.queryByText('This is a demo.')).toBeNull()
  })
})


// ── Several elements, one anchor (#1284, round 5) ────────────────────────────────────────────────────
// A stop can spotlight more than one element: they share a `data-tour` token, and the spotlight is the
// union of their visible boxes.
const ZERO = { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON() {} } as DOMRect
const box = (left: number, top: number, width: number, height: number) =>
  ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() {} }) as DOMRect
/** Stubs every element's box by a lookup on its `data-testid` (or its `data-tour` token list); anything else has none. */
function stubBoxes(boxes: Record<string, DOMRect>) {
  ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
    return boxes[this.getAttribute('data-testid') ?? ''] ?? ZERO
  })
}
/** A router with the given pages, under the demo banner, and a tour of the given stops. */
function renderPages(stops: Array<Record<string, unknown>>, pages: Record<string, ReactNode>, at: string) {
  router = createMemoryRouter([{
    element: <><DemoBanner /><Outlet /></>,
    children: Object.entries(pages).map(([path, element]) => ({ path, element })),
  }], { initialEntries: [at] })
  const value = { config: { ...BASE, demoWelcome: {}, demoTour: stops } as unknown as AppConfig, multiState: false, loading: false }
  // As in App: the tour and the pages share the tour's current stop.
  return render(<ConfigContext.Provider value={value}><DemoTourStopProvider><RouterProvider router={router} /></DemoTourStopProvider></ConfigContext.Provider>)
}
async function startPagesTour() {
  await settle()
  fireEvent.click(screen.getByRole('button', { name: /Show me around/ }))
  await settle()
}
const spotBox = () => {
  const s = screen.getByTestId('demo-tour-spotlight')
  return { left: parseFloat(s.style.left), top: parseFloat(s.style.top), width: parseFloat(s.style.width), height: parseFloat(s.style.height) }
}
const DISCUSSION = [{ anchor: 'bill-discussion', heading: 'Discuss', body: 'Talk.', path: '/bills/b1' }]
const discussionPage = (parts: Array<{ id: string; token: string }>) => (
  <>{parts.map((p) => <div key={p.id} data-testid={p.id} data-tour={p.token}>{p.id}</div>)}<div data-testid="custom-fields">custom fields</div></>
)

describe('demo tour: a stop that spotlights several elements', () => {
  const PARTS = [
    { id: 'comments', token: 'bill-comments bill-discussion' },
    { id: 'position', token: 'bill-position bill-discussion' },
    { id: 'votes', token: 'bill-discussion' },
    { id: 'note', token: 'bill-discussion' },
  ]

  it('spotlights the union of the boxes that share the anchor', async () => {
    stubBoxes({ comments: box(40, 60, 500, 600), position: box(560, 60, 240, 90), votes: box(560, 166, 240, 150), note: box(560, 332, 240, 120) })
    renderPages(DISCUSSION, { '/bills/b1': discussionPage(PARTS) }, '/bills/b1')
    await startPagesTour()
    // 40..800 across, 60..660 down, plus the 8px ring on every side.
    expect(spotBox()).toEqual({ left: 32, top: 52, width: 776, height: 616 })
  })

  it('leaves out an element the page lacks, and one that has no size, and spotlights the rest', async () => {
    stubBoxes({ comments: box(40, 60, 500, 600), position: box(560, 60, 240, 90), note: ZERO })
    renderPages(DISCUSSION, { '/bills/b1': discussionPage([PARTS[0], PARTS[1], PARTS[3]]) }, '/bills/b1')
    await startPagesTour()
    expect(spotBox()).toEqual({ left: 32, top: 52, width: 776, height: 616 })
  })

  it('counts the stop as found with a single element, without skipping it', async () => {
    stubBoxes({ comments: box(40, 60, 500, 300) })
    renderPages(DISCUSSION, { '/bills/b1': discussionPage([PARTS[0]]) }, '/bills/b1')
    await startPagesTour()
    await settle(ANCHOR_WAIT_MS + 500)
    expect(coach()).toHaveTextContent('Discuss')
    expect(spotBox()).toEqual({ left: 32, top: 52, width: 516, height: 316 })
  })

  it('keeps the custom fields card out when it is not marked, however big it is', async () => {
    stubBoxes({ comments: box(40, 60, 500, 1369), position: box(560, 60, 240, 426), 'custom-fields': box(40, 1500, 500, 242) })
    renderPages(DISCUSSION, { '/bills/b1': discussionPage([PARTS[0], PARTS[1]]) }, '/bills/b1')
    await startPagesTour()
    const spot = spotBox()
    // The comments end at 1429 and the position at 486: nowhere near the custom fields at 1500.
    expect(spot.top + spot.height).toBeLessThan(1500)
    expect(spot.left + spot.width).toBe(808)
  })

  it('matches a name as a whole token, not a prefix of another', async () => {
    stubBoxes({ other: box(40, 60, 300, 120) })
    renderPages(DISCUSSION, { '/bills/b1': <div data-testid="other" data-tour="bill-discussion-extra">x</div>, '/bills': <p>list</p> }, '/bills/b1')
    await startPagesTour()
    await settle(ANCHOR_WAIT_MS + 500)
    // Nothing matched, so the only stop was skipped and the tour ended.
    expect(screen.queryByTestId('demo-tour-coach')).toBeNull()
  })

  it('follows the union as the page scrolls', async () => {
    stubBoxes({ comments: box(40, 60, 500, 600), position: box(560, 60, 240, 90) })
    renderPages(DISCUSSION, { '/bills/b1': discussionPage(PARTS.slice(0, 2)) }, '/bills/b1')
    await startPagesTour()
    stubBoxes({ comments: box(40, 20, 500, 600), position: box(560, 20, 240, 90) })
    act(() => { document.dispatchEvent(new Event('scroll', { bubbles: true })) })
    await settle(100)
    expect(spotBox()).toEqual({ left: 32, top: 12, width: 776, height: 616 })
  })

  it('drops the panels when every part is off screen', async () => {
    stubBoxes({ comments: box(40, 60, 500, 600), position: box(560, 60, 240, 90) })
    renderPages(DISCUSSION, { '/bills/b1': discussionPage(PARTS.slice(0, 2)) }, '/bills/b1')
    await startPagesTour()
    stubBoxes({ comments: box(40, -900, 500, 600), position: box(560, -900, 240, 90) })
    act(() => { document.dispatchEvent(new Event('scroll', { bubbles: true })) })
    await settle(100)
    expect(screen.queryAllByTestId('demo-tour-blocker')).toHaveLength(0)
    expect(screen.queryByTestId('demo-tour-spotlight')).toBeNull()
  })
})

// ── Scrolling between stops on one page ──────────────────────────────────────────────────────────────
const reducedMotion = (on: boolean, run: () => Promise<void>) => async () => {
  const was = window.matchMedia
  window.matchMedia = ((q: string) => ({ ...was(q), matches: q.includes('prefers-reduced-motion') ? on : was(q).matches })) as typeof window.matchMedia
  try { await run() } finally { window.matchMedia = was }
}
const SAME_PAGE = [
  { anchor: 'bill-summary', heading: 'Summary stop', body: 'Summary.', path: '/bills/b1' },
  { anchor: 'bill-discussion', heading: 'Discussion stop', body: 'Discussion.', path: '/bills/b1' },
  { anchor: 'bills-list', heading: 'List stop', body: 'List.', path: '/bills' },
]
/** Both stops' anchors sit in a scroll container (positioned, as the app's <main> is) 40px from the top, 700 x 700, with 1500px of content; an anchor's top is its place in the content less the scroll. */
const SCROLLER = { top: 40, client: 700, content: 1500 }
const SAME_PAGES = {
  '/bills/b1': (
    <div data-testid="scroller" style={{ overflowY: 'auto', position: 'relative' }}>
      <div data-testid="summary" data-tour="bill-summary">s</div>
      <div data-testid="discussion" data-tour="bill-discussion">d</div>
    </div>
  ),
  '/bills': <div data-testid="list" data-tour="bills-list">l</div>,
}
let scrollTop = 0
const scrollTops: number[] = []
function stubScroller() {
  scrollTop = 0
  scrollTops.length = 0
  const scrollerOf = (el: Element) => el.getAttribute('data-testid') === 'scroller'
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return scrollerOf(this) ? SCROLLER.content : 0 })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return scrollerOf(this) ? SCROLLER.client : 0 })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return scrollerOf(this) ? 700 : 0 })
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { return scrollerOf(this) ? scrollTop : 0 },
    set(this: HTMLElement, v: number) { if (scrollerOf(this)) { scrollTop = v; scrollTops.push(v) } },
  })
  ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
    switch (this.getAttribute('data-testid')) {
      case 'scroller': return box(0, SCROLLER.top, 700, SCROLLER.client)
      case 'summary': return box(40, 80 - scrollTop, 600, 200)
      case 'discussion': return box(40, 400 - scrollTop, 600, 400)
      case 'list': return box(40, 80, 600, 200)
      default: return ZERO
    }
  })
}
/** requestAnimationFrame held in a queue, so a test steps the move one frame at a time. */
function frames() {
  const queue = new Map<number, FrameRequestCallback>()
  let id = 0
  const raf = vi.fn((cb: FrameRequestCallback) => { queue.set(++id, cb); return id })
  const cancel = vi.fn((h: number) => { queue.delete(h) })
  vi.stubGlobal('requestAnimationFrame', raf)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  return {
    pending: () => queue.size,
    step: (t: number) => act(() => { const due = [...queue.values()]; queue.clear(); due.forEach((cb) => cb(t)) }),
  }
}
const MOVE = 550
/** In the scroller's content: the summary at (40, 40), 600 x 200, and the discussion at (40, 360), 600 x 400, each 8px out on every side. */
const SPOT_OLD = { left: 32, top: 32, width: 616, height: 216 }
const SPOT_NEW = { left: 32, top: 352, width: 616, height: 416 }
/** Where the move scrolls to: the discussion's top (360 in the content) SCROLL_MARGIN below the scroller's top. */
const END_TOP = 360 - SCROLL_MARGIN

describe('demo tour: Next to a stop on the same page scrolls the page itself, frame by frame', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    delete (HTMLElement.prototype as { scrollTop?: unknown }).scrollTop
  })

  async function atSecondStop() {
    stubScroller()
    const f = frames()
    renderPages(SAME_PAGE, SAME_PAGES, '/bills/b1')
    await startPagesTour()
    scrollTops.length = 0
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(0)
    return f
  }

  it('scrolls the anchor\'s own scroll container, easing monotonically to where scrollIntoView would put the anchor, and ends there', async () => {
    const f = await atSecondStop()
    await f.step(1000)
    for (const t of [1050, 1100, 1200, 1300, 1400, 1500, 1600]) await f.step(t)
    expect(scrollTops.length).toBeGreaterThan(3)
    for (let i = 1; i < scrollTops.length; i++) expect(scrollTops[i]).toBeGreaterThanOrEqual(scrollTops[i - 1])
    expect(scrollTop).toBe(END_TOP)
  })

  it('eases: slower at both ends than in the middle', async () => {
    const f = await atSecondStop()
    await f.step(1000)
    await f.step(1000 + MOVE * 0.1)
    const early = scrollTop
    await f.step(1000 + MOVE * 0.5)
    expect(early).toBeLessThan(END_TOP * 0.1)
    expect(scrollTop).toBeCloseTo(END_TOP / 2, 0)
  })

  it('has no smooth scroll of the browser\'s own: it never calls scrollIntoView for the move', async () => {
    const spy = vi.fn()
    Element.prototype.scrollIntoView = spy as unknown as typeof Element.prototype.scrollIntoView
    try {
      const f = await atSecondStop()
      await f.step(1000)
      await f.step(1000 + MOVE)
      expect(spy.mock.calls.filter((c) => (c[0] as ScrollIntoViewOptions).behavior === 'smooth')).toEqual([])
    } finally { delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView }
  })

  it('moves the spotlight between the old box and the new one each frame, in the content, with no collapse', async () => {
    const f = await atSecondStop()
    await f.step(1000)
    expect(spotBox()).toEqual(SPOT_OLD)
    await f.step(1000 + MOVE * 0.5)
    // Halfway in time is halfway eased: the box is halfway from the summary's to the discussion's, whatever the scroll.
    const mid = spotBox()
    expect(mid.top).toBeCloseTo((SPOT_OLD.top + SPOT_NEW.top) / 2, 0)
    expect(mid.height).toBeCloseTo((SPOT_OLD.height + SPOT_NEW.height) / 2, 0)
    expect(mid.width).toBe(616)
    expect(screen.queryByTestId('demo-tour-spotlight')!.style.transition).toBe('')
  })

  it('ends exactly on the new anchor\'s box, and the page is whole again there', async () => {
    const f = await atSecondStop()
    await f.step(1000)
    await f.step(1000 + MOVE)
    expect(spotBox()).toEqual(SPOT_NEW)
    expect(f.pending()).toBe(0)
  })

  it('hides the coach mark until the last frame, then shows it at the new stop', async () => {
    const f = await atSecondStop()
    expect(coach()).toBeNull()
    await f.step(1000)
    await f.step(1000 + MOVE * 0.6)
    expect(coach()).toBeNull()
    await f.step(1000 + MOVE)
    expect(coach()).toHaveTextContent('Discussion stop')
  })

  it('keeps the page blocked from the pointer for the whole move', async () => {
    const f = await atSecondStop()
    await f.step(1000)
    await f.step(1000 + MOVE * 0.3)
    expect(screen.getByTestId('demo-tour-motion-shield').style.pointerEvents).toBe('auto')
    await f.step(1000 + MOVE)
    expect(screen.queryByTestId('demo-tour-motion-shield')).toBeNull()
  })

  it('does not depend on scrollend or scroll events: none arrive and the move still ends', async () => {
    const f = await atSecondStop()
    await f.step(1000)
    await f.step(1000 + MOVE)
    expect(coach()).toHaveTextContent('Discussion stop')
  })

  it('jumps, with no frames and no easing, under reduced motion', reducedMotion(true, async () => {
    const f = await atSecondStop()
    expect(f.pending()).toBe(0)
    expect(coach()).toHaveTextContent('Discussion stop')
    expect(screen.getByTestId('demo-tour-spotlight').style.transition).toBe('')
    expect(spotBox()).toEqual(SPOT_NEW)
    expect(scrollTop).toBe(END_TOP)
  }))

  it('opens a stop on another page with an instant scroll, not a move', async () => {
    stubScroller()
    const f = frames()
    renderPages([SAME_PAGE[2], SAME_PAGE[1]], SAME_PAGES, '/bills')
    await startPagesTour()
    scrollTops.length = 0
    await next()
    expect(here()).toBe('/bills/b1')
    // One jump, straight to the discussion, with no frames.
    expect(scrollTops).toEqual([END_TOP])
    expect(f.pending()).toBe(0)
    expect(coach()).toHaveTextContent('Discussion stop')
  })

  it('opens the first stop with an instant scroll, not a move', async () => {
    stubScroller()
    const f = frames()
    renderPages([SAME_PAGE[1]], SAME_PAGES, '/bills/b1')
    await startPagesTour()
    expect(scrollTops).toEqual([END_TOP])
    expect(f.pending()).toBe(0)
  })

  it('stops the loop on Escape in the middle of the move: no more frames, no more scrolling', async () => {
    const f = await atSecondStop()
    await f.step(1000)
    await f.step(1000 + MOVE * 0.4)
    const at = scrollTop
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle(100)
    expect(screen.queryByTestId('demo-tour-layer')).toBeNull()
    expect(f.pending()).toBe(0)
    await f.step(1000 + MOVE)
    expect(scrollTop).toBe(at)
  })

  it('scrolls the window when no ancestor scrolls', async () => {
    stubScroller()
    const f = frames()
    const to = vi.fn()
    vi.stubGlobal('scrollTo', to)
    window.scrollTo = to as unknown as typeof window.scrollTo
    renderPages(SAME_PAGE, { ...SAME_PAGES, '/bills/b1': <><div data-testid="summary" data-tour="bill-summary">s</div><div data-testid="discussion" data-tour="bill-discussion">d</div></> }, '/bills/b1')
    await startPagesTour()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(0)
    await f.step(1000)
    await f.step(1000 + MOVE)
    expect(to).toHaveBeenCalled()
  })
})

// ── A visible click before the page changes ──────────────────────────────────────────────────────────
const CLICK_STOPS = [
  { anchor: 'feed-card', heading: 'Feed stop', body: 'Feed.', path: '/' },
  { anchor: 'bills-list', heading: 'Bills stop', body: 'Bills.', path: '/bills' },
  { anchor: 'calendar', heading: 'Calendar stop', body: 'Calendar.', path: '/calendar' },
]
const clickPages = (links: ReactNode) => ({
  '/': <><div data-testid="card" data-tour="feed-card">card</div>{links}</>,
  '/bills': <><div data-testid="list" data-tour="bills-list">list</div><a href="/calendar" data-testid="cal-link">Calendar</a></>,
  '/calendar': <div data-testid="cal" data-tour="calendar">cal</div>,
})
const CLICK_BOXES = {
  card: box(40, 80, 600, 200), list: box(40, 80, 600, 200), cal: box(40, 80, 600, 200),
  'bills-link': box(20, 300, 120, 40), 'cal-link': box(20, 360, 120, 40),
}
const center = (el: HTMLElement) => ({ x: parseFloat(el.style.left), y: parseFloat(el.style.top) })
/** The Next button sits at (800, 600), 100 x 40. */
function stubClickBoxes(extra: Record<string, DOMRect> = {}) {
  ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
    if (this.tagName === 'BUTTON' && /^Next/.test(this.textContent ?? '')) return box(750, 580, 100, 40)
    return { ...CLICK_BOXES, ...extra }[this.getAttribute('data-testid') ?? ''] ?? ZERO
  })
}
const sidebarLink = <a href="/bills" data-testid="bills-link">Bills</a>

describe('demo tour: a visible click before it changes pages', () => {
  async function toFirstNext(links: ReactNode = sidebarLink, extra: Record<string, DOMRect> = {}) {
    stubClickBoxes(extra)
    renderPages(CLICK_STOPS, clickPages(links), '/')
    await startPagesTour()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
  }

  it('moves a cursor from the Next button to the link, pulses a ripple there, then navigates', async () => {
    await toFirstNext()
    await act(async () => {})
    expect(here()).toBe('/')
    const cursor = screen.getByTestId('demo-tour-cursor')
    expect(center(cursor)).toEqual({ x: 800, y: 600 })
    await settle(100)
    expect(center(cursor)).toEqual({ x: 80, y: 320 })
    expect(screen.queryByTestId('demo-tour-ripple')).toBeNull()
    await settle(700)
    const ripple = screen.getByTestId('demo-tour-ripple')
    expect(center(ripple)).toEqual({ x: 80, y: 320 })
    expect((ripple.firstElementChild as HTMLElement).style.border).toContain(color.accentAmber)
    expect(here()).toBe('/')
    await settle(400)
    expect(here()).toBe('/bills')
    expect(screen.queryByTestId('demo-tour-cursor')).toBeNull()
    expect(screen.queryByTestId('demo-tour-ripple')).toBeNull()
    // The tour carried on: the navigation was its own.
    expect(coach()).toHaveTextContent('Bills stop')
  })

  it('finishes the whole sequence in under 1.3 seconds', async () => {
    await toFirstNext()
    await settle(1300)
    expect(here()).toBe('/bills')
  })

  it('glides the spotlight to the link, so it shows undimmed, and hides the coach mark', async () => {
    await toFirstNext()
    await settle(100)
    expect(coach()).toBeNull()
    expect(spotBox()).toEqual({ left: 12, top: 292, width: 136, height: 56 })
  })

  it('blocks the pointer over the link and the page for the whole motion', async () => {
    await toFirstNext()
    await settle(100)
    const shield = screen.getByTestId('demo-tour-motion-shield')
    expect(shield.style.pointerEvents).toBe('auto')
    expect(shield.style.width).toBe('100%')
    expect(shield.style.height).toBe('100%')
  })

  it('hides the cursor and the ripple from assistive technology, and sets their colors by token, not by attribute', async () => {
    await toFirstNext()
    await settle(100)
    const cursor = screen.getByTestId('demo-tour-cursor')
    expect(cursor).toHaveAttribute('aria-hidden', 'true')
    expect(cursor.querySelector('svg')).not.toBeNull()
    expect(cursor.querySelector('[fill], [stroke]')).toBeNull()
    expect(cursor.querySelector('path')!.style.fill).toBe(color.textPrimary)
    expect(cursor.querySelector('path')!.style.stroke).toBe(color.white)
    await settle(700)
    expect(screen.getByTestId('demo-tour-ripple')).toHaveAttribute('aria-hidden', 'true')
  })

  it('goes to the link by its address, even with a query or hash, and passes over links to other pages and other sites', async () => {
    const links = <><a href="/calendar" data-testid="cal-link">Calendar</a><a href="https://elsewhere.example/bills" data-testid="ext-link">x</a><a href="/bills?tab=1#top" data-testid="bills-link">Bills</a></>
    await toFirstNext(links, { 'ext-link': box(500, 500, 50, 20) })
    await settle(900)
    expect(center(screen.getByTestId('demo-tour-ripple'))).toEqual({ x: 80, y: 320 })
  })

  it('clicks a bill card that opens its page without a link, when it says where it goes', async () => {
    const stops = [CLICK_STOPS[0], { ...CLICK_STOPS[1], path: '/bills/b1' }]
    stubClickBoxes()
    renderPages(stops, { '/': <div data-testid="bills-link" data-tour="feed-card" data-tour-href="/bills/b1">card</div>, '/bills/b1': <div data-tour="bills-list">l</div> }, '/')
    await startPagesTour()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(900)
    expect(center(screen.getByTestId('demo-tour-ripple'))).toEqual({ x: 20 + 60, y: 300 + 20 })
    await settle(500)
    expect(here()).toBe('/bills/b1')
  })

  it('clicks a sidebar link that lies outside <main>, as on a real desktop', async () => {
    const main = document.createElement('main')
    document.body.append(main)
    try {
      await toFirstNext(sidebarLink, {})
      const real = Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>
      const was = real.getMockImplementation()!
      real.mockImplementation(function (this: Element) {
        if (this === main) return box(240, 40, 784, 728)
        return (was as (this: Element) => DOMRect).call(this)
      })
      await settle(900)
      // The link is at x 20..140, wholly left of <main> (starts at 240): it still gets its click, ring and all, in viewport coordinates.
      expect(center(screen.getByTestId('demo-tour-ripple'))).toEqual({ x: 80, y: 320 })
      expect(spotBox()).toEqual({ left: 12, top: 292, width: 136, height: 56 })
      await settle(400)
      expect(here()).toBe('/bills')
    } finally { main.remove() }
  })

  it('navigates at once, with no cursor, when no link to the page is there', async () => {
    await toFirstNext(null)
    await settle(50)
    expect(here()).toBe('/bills')
    expect(screen.queryByTestId('demo-tour-cursor')).toBeNull()
    expect(coach()).toHaveTextContent('Bills stop')
  })

  it('navigates at once when the link is below the viewport, to the right of it, or has no size', async () => {
    for (const where of [box(20, 2000, 120, 40), box(2000, 300, 120, 40), ZERO]) {
      cleanup()
      localStorage.clear()
      await toFirstNext(sidebarLink, { 'bills-link': where })
      await settle(50)
      expect(here(), JSON.stringify(where)).toBe('/bills')
      expect(screen.queryByTestId('demo-tour-cursor')).toBeNull()
    }
  })

  it('navigates at once, with no cursor, under reduced motion', reducedMotion(true, async () => {
    await toFirstNext()
    await settle(50)
    expect(here()).toBe('/bills')
    expect(screen.queryByTestId('demo-tour-cursor')).toBeNull()
    expect(screen.queryByTestId('demo-tour-motion-shield')).toBeNull()
  }))

  it('ends the tour on Escape in the middle of the motion, and never navigates after', async () => {
    await toFirstNext()
    await settle(300)
    expect(screen.getByTestId('demo-tour-cursor')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle(2000)
    expect(here()).toBe('/')
    expect(screen.queryByTestId('demo-tour-layer')).toBeNull()
    expect(screen.queryByTestId('demo-tour-cursor')).toBeNull()
    expect(stored()).not.toBeNull()
  })

  it('does the same between the Bills page and the calendar, on the sidebar\'s own links', async () => {
    stubClickBoxes()
    renderPages(CLICK_STOPS, clickPages(sidebarLink), '/bills')
    await settle()
    // Start on the Bills page: the first stop's own page is the feed, so go there by the tour, then step on.
    fireEvent.click(screen.getByRole('button', { name: /Show me around/ }))
    await settle(50)
    expect(here()).toBe('/')
    await next()
    await settle(1400)
    expect(here()).toBe('/bills')
    await next()
    await settle(200)
    expect(screen.getByTestId('demo-tour-cursor')).toBeInTheDocument()
    await settle(1400)
    expect(here()).toBe('/calendar')
    expect(coach()).toHaveTextContent('Calendar stop')
  })
})

// ── Round 6: locked to the page, a rounded hole, sticky headers, a steady coach mark ─────────────────
/** A page whose anchors sit in a scroll container like the app's <main>: positioned, 40px from the top, 240px from the left (a sidebar beside it). */
const MAIN = { left: 240, top: 40, width: 784, height: 728, content: 3000 }
let mainScroll = 0
const mainScrolls: number[] = []
function stubMain(boxes: (scroll: number) => Record<string, DOMRect>) {
  mainScroll = 0
  mainScrolls.length = 0
  const isMain = (el: Element) => el.getAttribute('data-testid') === 'main'
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return isMain(this) ? MAIN.content : 0 })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return isMain(this) ? MAIN.height : 0 })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return isMain(this) ? MAIN.width : 0 })
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { return isMain(this) ? mainScroll : 0 },
    set(this: HTMLElement, v: number) { if (isMain(this)) { mainScroll = v; mainScrolls.push(v) } },
  })
  ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
    if (isMain(this)) return box(MAIN.left, MAIN.top, MAIN.width, MAIN.height)
    if (this.tagName === 'BUTTON' && /^Next/.test(this.textContent ?? '')) return box(750, 580, 100, 40)
    return boxes(mainScroll)[this.getAttribute('data-testid') ?? this.id] ?? ZERO
  })
}
const inMain = (children: ReactNode) => <main data-testid="main" style={{ overflowY: 'auto', position: 'relative' }}>{children}</main>
/** Scrolls the stubbed <main> as a visitor would, and tells the page. */
const scrollMain = (to: number) => act(() => { mainScroll = to; screen.getByTestId('main').dispatchEvent(new Event('scroll')) })
const ONE_STOP = [{ anchor: 'feed-card', heading: 'Feed stop', body: 'Feed.', path: '/' }]

describe('demo tour: the spotlight\'s shape', () => {
  it('draws its outline inside the hole, so the hole and the outline are one shape', async () => {
    await startTour()
    const spot = screen.getByTestId('demo-tour-spotlight')
    expect(spot.style.border).toMatch(/^\d+px solid /)
    expect(spot.style.border).toContain(color.accentAmber)
    expect(spot.style.boxSizing).toBe('border-box')
    // The dim is the same element's spread: it starts at the outline's outer edge and follows its corners.
    expect(spot.style.boxShadow).not.toContain(color.accentAmber)
    expect(spot.style.boxShadow).toMatch(/rgba\(0, 0, 0, 0\.\d+\)/)
  })

  it('has smaller corners than the cards it surrounds plus its gap: a token, at most radius.lg', async () => {
    await startTour()
    const r = parseFloat(screen.getByTestId('demo-tour-spotlight').style.borderRadius)
    expect([radius.sm, radius.md, radius.lg]).toContain(r)
  })
})

afterEach(() => { delete (HTMLElement.prototype as { scrollTop?: unknown }).scrollTop })

describe('demo tour: locked to the page as it scrolls', () => {
  const card = (scroll: number) => ({ card: box(300, 200 - scroll, 600, 200) })
  async function open() {
    stubMain(card)
    renderPages(ONE_STOP, { '/': inMain(<div data-testid="card" data-tour="feed-card">card</div>) }, '/')
    await startPagesTour()
  }

  it('draws the spotlight inside the page\'s scroll container, in its content, so the browser scrolls it with the page', async () => {
    await open()
    const spot = screen.getByTestId('demo-tour-spotlight')
    expect(screen.getByTestId('main')).toContainElement(spot)
    expect(spot.style.position).toBe('absolute')
    // The card is at (300, 200) on screen: (60, 160) in <main>'s content, 8px out on every side.
    expect(spotBox()).toEqual({ left: 52, top: 152, width: 616, height: 216 })
  })

  it('does not move the spotlight when the page scrolls: it is already where the content is', async () => {
    await open()
    const before = screen.getByTestId('demo-tour-spotlight').getAttribute('style')
    scrollMain(150)
    await settle(50)
    expect(screen.getByTestId('demo-tour-spotlight').getAttribute('style')).toBe(before)
    expect(screen.getByTestId('main')).toContainElement(screen.getByTestId('demo-tour-spotlight'))
  })

  it('blocks the pointer in the scroll container with panels inside it, so a wheel over them still scrolls the page', async () => {
    await open()
    const main = screen.getByTestId('main')
    const panels = screen.getAllByTestId('demo-tour-blocker')
    expect(panels).toHaveLength(4)
    const hole = spotBox()
    let sum = 0
    for (const p of panels) {
      expect(main).toContainElement(p)
      expect(p.style.pointerEvents).toBe('auto')
      const b = { left: parseFloat(p.style.left), top: parseFloat(p.style.top), width: parseFloat(p.style.width), height: parseFloat(p.style.height) }
      // Never past the content, so they add no scrolling of their own.
      expect(b.left).toBeGreaterThanOrEqual(0)
      expect(b.top).toBeGreaterThanOrEqual(0)
      expect(b.left + b.width).toBeLessThanOrEqual(MAIN.width)
      expect(b.top + b.height).toBeLessThanOrEqual(MAIN.content)
      sum += b.width * b.height
    }
    expect(sum + hole.width * hole.height).toBe(MAIN.width * MAIN.content)
  })

  it('dims and blocks what lies outside the scroll container (the sidebar, the demo marker) with fixed panels', async () => {
    await open()
    const outside = screen.getAllByTestId('demo-tour-outside')
    let sum = 0
    for (const p of outside) {
      expect(screen.getByTestId('main')).not.toContainElement(p)
      expect(p.style.position).toBe('fixed')
      expect(p.style.pointerEvents).toBe('auto')
      expect(p.style.background).toMatch(/^rgba\(0, 0, 0, 0\.\d+\)$/)
      const b = { left: parseFloat(p.style.left), top: parseFloat(p.style.top), width: parseFloat(p.style.width), height: parseFloat(p.style.height) }
      const inside = b.left < MAIN.left + MAIN.width && MAIN.left < b.left + b.width && b.top < MAIN.top + MAIN.height && MAIN.top < b.top + b.height
      expect(inside, 'a fixed panel over the scroll container').toBe(false)
      sum += b.width * b.height
    }
    expect(sum).toBe(window.innerWidth * window.innerHeight - MAIN.width * MAIN.height)
  })

  it('keeps a spotlight that runs past the end of the content inside it, so its outline shows whole at the bottom', async () => {
    stubMain((scroll) => ({ card: box(300, 2900 - scroll, 600, 300) }))
    renderPages(ONE_STOP, { '/': inMain(<div data-testid="card" data-tour="feed-card">card</div>) }, '/')
    await startPagesTour()
    const s = spotBox()
    expect(s.top + s.height).toBe(MAIN.content)
  })
})

describe('demo tour: sticky headers', () => {
  // The feed: a page header (60 tall) sticks at the top, and each day's header (40 tall) sticks below it, over that day's cards.
  const feed = (cardTop: number) => inMain(
    <div>
      <div data-testid="page-header" style={{ position: 'sticky', top: 0 }}>Feed</div>
      <div>
        <div data-testid="day-header" style={{ position: 'sticky', top: 60 }}>Today</div>
        <div data-testid="card" data-tour="feed-card" data-top={cardTop}>card</div>
      </div>
    </div>,
  )
  const boxes = (cardTop: number) => (scroll: number) => ({
    'page-header': box(240, 40, 784, 60), 'day-header': box(240, 100, 784, 40), card: box(300, MAIN.top + cardTop - scroll, 600, 220),
  })

  it('brings a card lower on the page up to just below the headers that stick over it', async () => {
    stubMain(boxes(1200))
    renderPages(ONE_STOP, { '/': feed(1200) }, '/')
    await startPagesTour()
    // 1200 in the content, less the page header (60) and the day header (40), less SCROLL_MARGIN.
    expect(mainScroll).toBe(1200 - 100 - SCROLL_MARGIN)
  })

  it('leaves the first card at the top of the page, with its chips clear of the headers', async () => {
    stubMain(boxes(130))
    renderPages(ONE_STOP, { '/': feed(130) }, '/')
    await startPagesTour()
    expect(mainScrolls.filter((v) => v !== 0)).toEqual([])
    expect(mainScroll).toBe(0)
  })

  it('takes a page scrolled down back to the top for the first card', async () => {
    stubMain(boxes(130))
    mainScroll = 300
    renderPages(ONE_STOP, { '/': feed(130) }, '/')
    mainScroll = 300
    await startPagesTour()
    expect(mainScroll).toBe(0)
  })
})

describe('demo tour: a stop keeps its place while the page settles', () => {
  // On a phone the page above a stop can change height after the stop has scrolled into place (a font or an
  // icon arriving, a section loading): the stop's top would slide under the headers. Until the visitor scrolls,
  // the tour keeps the stop where it landed.
  const page = inMain(
    <div>
      <div data-testid="page-header" style={{ position: 'sticky', top: 0 }}>Bill</div>
      <div data-testid="card" data-tour="feed-card">card</div>
    </div>,
  )
  let shift = 0
  const boxes = (scroll: number) => ({ 'page-header': box(240, 40, 784, 60), card: box(300, MAIN.top + 1200 + shift - scroll, 600, 220) })
  let callbacks: Set<() => void>
  beforeEach(() => {
    shift = 0
    callbacks = new Set()
    vi.stubGlobal('ResizeObserver', class {
      private run: () => void
      constructor(cb: ResizeObserverCallback) { this.run = () => cb([], this as unknown as ResizeObserver); callbacks.add(this.run) }
      observe() {}
      unobserve() {}
      disconnect() { callbacks.delete(this.run) }
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const relayout = async (by: number) => { shift = by; act(() => { [...callbacks].forEach((run) => run()) }); await settle() }

  it('follows the stop up when the page above it gets shorter, so its top stays below the header', async () => {
    stubMain(boxes)
    renderPages(ONE_STOP, { '/': page }, '/')
    await startPagesTour()
    expect(mainScroll).toBe(1200 - 60 - SCROLL_MARGIN)
    await relayout(-40)
    expect(mainScroll).toBe(1160 - 60 - SCROLL_MARGIN)
    // The spotlight is measured again in the content, where the card now is.
    expect(spotBox().top).toBe(1160 - 8)
  })

  it('follows the stop down when the page above it gets taller', async () => {
    stubMain(boxes)
    renderPages(ONE_STOP, { '/': page }, '/')
    await startPagesTour()
    await relayout(30)
    expect(mainScroll).toBe(1230 - 60 - SCROLL_MARGIN)
  })

  it('leaves the page alone once the visitor has scrolled it', async () => {
    stubMain(boxes)
    renderPages(ONE_STOP, { '/': page }, '/')
    await startPagesTour()
    scrollMain(900)
    await settle()
    await relayout(-40)
    expect(mainScroll).toBe(900)
    // And for good: a later change does not pull the page back either.
    await relayout(-80)
    expect(mainScroll).toBe(900)
  })
})

describe('demo tour: a coach mark attached to the page', () => {
  const card = (scroll: number) => ({ card: box(300, 200 - scroll, 600, 200) })
  function coachSize(w = 380, h = 220) {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-testid') === 'demo-tour-coach' ? w : 0 })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-testid') === 'demo-tour-coach' ? h : 0 })
  }
  async function open(boxes: (scroll: number) => Record<string, DOMRect> = card, stops: Array<Record<string, unknown>> = ONE_STOP, pages?: Record<string, ReactNode>) {
    stubMain(boxes)
    coachSize()
    renderPages(stops, pages ?? { '/': inMain(<div data-testid="card" data-tour="feed-card">card</div>) }, '/')
    await startPagesTour()
  }
  const c = () => screen.getByTestId('demo-tour-coach')
  /** What the coach mark is drawn in: <main>'s content, or the fixed layer. */
  const where = () => (screen.getByTestId('main').contains(c()) ? 'main' : screen.getByTestId('demo-tour-layer').contains(c()) ? 'layer' : 'elsewhere')

  it('is drawn inside <main>, in its content, below the card, so the browser scrolls it with the spotlight', async () => {
    await open()
    expect(where()).toBe('main')
    expect(c().style.position).toBe('absolute')
    // The card is 192..408 on screen with its padding: the coach mark 18 below, at 426 on screen, 386 in the content.
    expect(parseFloat(c().style.top)).toBe(386)
    // Centered under the card (600 on screen), 380 wide: 410 on screen, 170 into <main>.
    expect(parseFloat(c().style.left)).toBe(170)
    expect(screen.getByTestId('demo-tour-arrow')).toBeInTheDocument()
  })

  it('keeps its style while the page scrolls and after it stops: nothing waits to catch up', async () => {
    await open()
    const before = c().getAttribute('style')
    for (const y of [20, 40, 60, 80, 400]) { scrollMain(y); await settle(30) }
    expect(c().getAttribute('style')).toBe(before)
    await settle(500)
    expect(c().getAttribute('style')).toBe(before)
    expect(c().style.transition).toBe('')
  })

  it('places itself again when the window resizes', async () => {
    await open()
    const before = c().getAttribute('style')
    ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
      if (this.getAttribute('data-testid') === 'main') return box(MAIN.left, MAIN.top, MAIN.width, MAIN.height)
      return this.getAttribute('data-testid') === 'card' ? box(300, 100, 600, 200) : ZERO
    })
    act(() => { window.dispatchEvent(new Event('resize')) })
    await settle(100)
    expect(c().getAttribute('style')).not.toBe(before)
    expect(parseFloat(c().style.top)).toBe(286)
  })

  it('places itself again when the page\'s content changes size under the card', async () => {
    const callbacks = new Set<() => void>()
    vi.stubGlobal('ResizeObserver', class {
      private run: () => void
      constructor(cb: ResizeObserverCallback) { this.run = () => cb([], this as unknown as ResizeObserver); callbacks.add(this.run) }
      observe() {}
      unobserve() {}
      disconnect() { callbacks.delete(this.run) }
    })
    try {
      let shift = 0
      await open((scroll) => ({ card: box(300, 200 + shift - scroll, 600, 200) }))
      shift = 100
      act(() => { [...callbacks].forEach((run) => run()) })
      await settle()
      expect(parseFloat(c().style.top)).toBe(486)
    } finally { vi.unstubAllGlobals() }
  })

  it('has no transition under reduced motion either', reducedMotion(true, async () => {
    await open()
    scrollMain(80)
    await settle(400)
    expect(where()).toBe('main')
    expect(c().style.transition).toBe('')
  }))

  it('attaches beside a spotlight taller than the screen when the card lies inside <main>, left of it', async () => {
    // <main> is 240..1024 across. The card at 650..1000, 2000 tall: no room above, below, or right; 380 to its left, inside <main>.
    await open((scroll) => ({ card: box(658, 68 - scroll, 334, 2000) }))
    expect(where()).toBe('main')
    expect(c().style.position).toBe('absolute')
    // Left of the spotlight (650 on screen), 18 off: 252 on screen, 12 into <main>.
    expect(parseFloat(c().style.left)).toBe(12)
    expect(screen.getByTestId('demo-tour-arrow')).toBeInTheDocument()
    const before = c().getAttribute('style')
    scrollMain(150)
    await settle(500)
    expect(c().getAttribute('style')).toBe(before)
  })

  // Beside the spotlight but over the sidebar (or a pane left of <main>), the card cannot be drawn in <main>, which
  // would clip it: it stays fixed with no arrow, like a docked card, and does not follow the spotlight as it scrolls.
  it('stays fixed beside a spotlight when the card would lie partly outside <main> (over a pane left of it)', async () => {
    // The card at 450..1000: the coach mark's 380 to its left starts at 52, left of <main>'s 240.
    await open((scroll) => ({ card: box(458, 68 - scroll, 534, 2000) }))
    expect(where()).toBe('layer')
    expect(c().style.position).toBe('fixed')
    expect(screen.queryByTestId('demo-tour-arrow')).toBeNull()
    const before = c().getAttribute('style')
    scrollMain(150)
    await settle(500)
    expect(c().getAttribute('style')).toBe(before)
  })

  it('stays fixed with no arrow when the card beside the spotlight lies wholly over the sidebar', async () => {
    // A spotlight 680..1000 inside <main> from 300: 340 to its left reaches over the sidebar (0..240).
    await open((scroll) => ({ card: box(308, 68 - scroll, 684, 2000) }))
    const left = parseFloat(c().style.left)
    expect(where()).toBe('layer')
    expect(c().style.position).toBe('fixed')
    expect(left + parseFloat(c().style.width)).toBeLessThanOrEqual(300)
    expect(screen.queryByTestId('demo-tour-arrow')).toBeNull()
  })

  it('is the same element when it moves between <main> and the screen: nothing remounts', async () => {
    let tall = false
    await open((scroll) => ({ card: tall ? box(MAIN.left + 4, 60 - scroll, MAIN.width - 8, 2000) : box(300, 200 - scroll, 600, 200) }))
    const first = c()
    expect(where()).toBe('main')
    tall = true
    act(() => { window.dispatchEvent(new Event('resize')) })
    await settle(100)
    expect(where()).toBe('layer')
    expect(c()).toBe(first)
  })

  it('keeps 16px from every edge of the screen when it is drawn in <main>', async () => {
    for (const top of [100, 200, 420]) {
      cleanup()
      await open((scroll) => ({ card: box(300, top - scroll, 600, 120) }))
      expect(where(), `card at ${top}`).toBe('main')
      const x = parseFloat(c().style.left) + MAIN.left
      const y = parseFloat(c().style.top) + MAIN.top - mainScroll
      expect(x, `card at ${top}: left`).toBeGreaterThanOrEqual(16)
      expect(y, `card at ${top}: top`).toBeGreaterThanOrEqual(16)
      expect(x + parseFloat(c().style.width), `card at ${top}: right`).toBeLessThanOrEqual(window.innerWidth - 16)
      expect(y + 220, `card at ${top}: bottom`).toBeLessThanOrEqual(window.innerHeight - 16)
    }
  })

  it('keeps Tab inside it and ends on Escape while it is drawn in <main>', async () => {
    await open()
    expect(where()).toBe('main')
    expect(document.activeElement).toBe(c())
    const buttons = within(c()).getAllByRole('button')
    for (let i = 0; i < buttons.length + 1; i++) {
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(c().contains(document.activeElement) || document.activeElement?.closest('[data-tour]'), `Tab ${i + 1}`).toBeTruthy()
    }
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    expect(coach()).toBeNull()
  })

  it('never shows at the link\'s place for a frame when the click ends', async () => {
    const stops = [CLICK_STOPS[0], { ...CLICK_STOPS[1], path: '/bills/b1' }]
    await open((scroll) => ({ card: box(300, 200 - scroll, 600, 200), side: box(20, 300, 180, 30), list: box(300, 100 - scroll, 600, 200) }), stops, {
      '/': <><a data-testid="side" href="/bills/b1">Bills</a>{inMain(<div data-testid="card" data-tour="feed-card">card</div>)}</>,
      '/bills/b1': inMain(<div data-testid="list" data-tour="bills-list">l</div>),
    })
    // Every state the coach mark's style goes through, from the click on.
    const seen: string[] = []
    const watch = new MutationObserver((records) => { for (const r of records) if ((r.target as Element).getAttribute?.('data-testid') === 'demo-tour-coach') seen.push(r.oldValue ?? '') })
    watch.observe(document.body, { attributes: true, attributeFilter: ['style'], attributeOldValue: true, subtree: true })
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(2500)
    watch.disconnect()
    expect(here()).toBe('/bills/b1')
    const final = c().getAttribute('style') ?? ''
    const topOf = (st: string) => st.match(/(?:^|; )top: ([-\d.]+)px/)?.[1]
    const afterHide = seen.slice(seen.findIndex((st) => st.includes('display: none')))
    // Shown, that is: not display: none, and not visibility: hidden (placed yet, or measured while hidden).
    const shown = afterHide.filter((st) => !st.includes('display: none') && !st.includes('visibility: hidden'))
    for (const st of shown) expect(topOf(st), st).toBe(topOf(final))
  })

  it('stays fixed to the screen, with no arrow, when it docks because no side of the spotlight has room', async () => {
    // A card taller than <main>, filling its width: nothing fits beside it.
    await open((scroll) => ({ card: box(MAIN.left + 4, 60 - scroll, MAIN.width - 8, 2000) }))
    expect(where()).toBe('layer')
    expect(c().style.position).toBe('fixed')
    expect(screen.queryByTestId('demo-tour-arrow')).toBeNull()
    const before = c().getAttribute('style')
    scrollMain(300)
    await settle(500)
    expect(c().getAttribute('style')).toBe(before)
  })

  it('stays a fixed sheet on a phone', narrowScreen(async () => {
    await open()
    expect(where()).toBe('layer')
    expect(c().style.position).toBe('fixed')
    expect(c().style.bottom).toBe('0px')
  }))

  it('hides during the click before a page change, and never jumps there', async () => {
    const stops = [CLICK_STOPS[0], { ...CLICK_STOPS[1], path: '/bills/b1' }]
    await open((scroll) => ({ card: box(300, 200 - scroll, 600, 200), side: box(20, 300, 180, 30) }), stops, {
      '/': <><a data-testid="side" href="/bills/b1">Bills</a>{inMain(<div data-testid="card" data-tour="feed-card">card</div>)}</>,
      '/bills/b1': <div data-tour="bills-list">l</div>,
    })
    const before = c().getAttribute('style')
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    for (let t = 0; t < 900; t += 100) {
      await settle(100)
      const now = screen.getByTestId('demo-tour-coach')
      if (here() !== '/') break
      expect(now.hidden, `hidden ${t}ms into the click`).toBe(true)
      // Hidden where it was: no move while it is out of sight.
      expect(now.style.top).toBe(parseFloat(before?.match(/top: ([\d.]+)px/)?.[1] ?? 'NaN') + 'px')
    }
    await settle(1000)
    expect(here()).toBe('/bills/b1')
  })
})

describe('demo tour: the click, where a person would click', () => {
  const STOPS2 = [CLICK_STOPS[0], { ...CLICK_STOPS[1], path: '/bills/b1' }]
  const cardPage = <><div data-testid="card" data-tour="feed-card" data-tour-href="/bills/b1"><div data-testid="title" data-tour-click="">A bill</div>rest</div></>
  const pages = { '/': inMain(cardPage), '/bills/b1': <div data-tour="bills-list">l</div> }

  it('clicks the bill\'s title, not the middle of the card', async () => {
    stubMain((scroll) => ({ card: box(300, 200 - scroll, 600, 300), title: box(314, 220 - scroll, 400, 20) }))
    renderPages(STOPS2, pages, '/')
    await startPagesTour()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(900)
    expect(center(screen.getByTestId('demo-tour-ripple'))).toEqual({ x: 514, y: 230 })
  })

  it('scrolls a card the visitor scrolled off screen back into view before the cursor moves', async () => {
    stubMain((scroll) => ({ card: box(300, 200 - scroll, 600, 300), title: box(314, 220 - scroll, 400, 20) }))
    renderPages(STOPS2, pages, '/')
    await startPagesTour()
    // The visitor scrolls the card up and away: its top is above the screen.
    scrollMain(500)
    await settle(300)
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(20)
    expect(screen.queryByTestId('demo-tour-cursor')).toBeNull()
    await settle(500)
    // Scrolled back so the card shows whole, then the cursor goes to its title where it now is.
    const now = mainScroll
    expect(now).toBeLessThan(500)
    expect(200 - now).toBeGreaterThanOrEqual(MAIN.top)
    await settle(900)
    expect(center(screen.getByTestId('demo-tour-ripple'))).toEqual({ x: 514, y: 230 - now })
    await settle(500)
    expect(here()).toBe('/bills/b1')
  })

  it('skips the cursor and navigates when the link cannot be brought into view', async () => {
    stubMain(() => ({ card: box(300, 2000, 600, 900), title: box(314, 2020, 400, 20) }))
    renderPages(STOPS2, pages, '/')
    await startPagesTour()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(50)
    expect(screen.queryByTestId('demo-tour-cursor')).toBeNull()
    expect(here()).toBe('/bills/b1')
  })
})

describe('demo tour: edges', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('ends a move on the new anchor even when the visitor scrolls in the middle of it', async () => {
    stubScroller()
    const f = frames()
    renderPages(SAME_PAGE, SAME_PAGES, '/bills/b1')
    await startPagesTour()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(0)
    await f.step(1000)
    await f.step(1000 + MOVE * 0.4)
    act(() => { scrollTop = 20; screen.getByTestId('scroller').dispatchEvent(new Event('scroll')) })
    await f.step(1000 + MOVE)
    expect(scrollTop).toBe(END_TOP)
    expect(spotBox()).toEqual(SPOT_NEW)
    expect(coach()).toHaveTextContent('Discussion stop')
  })

  it('keeps the spotlight on the anchor in the content when the window resizes mid-stop', async () => {
    stubMain((scroll) => ({ card: box(300, 200 - scroll, 600, 200) }))
    renderPages(ONE_STOP, { '/': inMain(<div data-testid="card" data-tour="feed-card">card</div>) }, '/')
    await startPagesTour()
    stubMain((scroll) => ({ card: box(260, 200 - scroll, 500, 260) }))
    act(() => { window.dispatchEvent(new Event('resize')) })
    await settle(100)
    expect(spotBox()).toEqual({ left: 12, top: 152, width: 516, height: 276 })
  })

  it('on a phone, scrolls a stop up from behind the bottom sheet', narrowScreen(async () => {
    stubMain((scroll) => ({ card: box(260, MAIN.top + 500 - scroll, 500, 200) }))
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-testid') === 'demo-tour-coach' ? 400 : 0 })
    renderPages(ONE_STOP, { '/': inMain(<div data-testid="card" data-tour="feed-card">card</div>) }, '/')
    await startPagesTour()
    // Without the sheet the card (500..700) would show whole in the 728px scroller and stay put.
    expect(mainScroll).toBe(500 - SCROLL_MARGIN)
  }))
})

describe('demo tour: a move with no frames', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('finishes the move on the new anchor when the browser runs no frames (a hidden tab)', async () => {
    stubScroller()
    const f = frames()
    renderPages(SAME_PAGE, SAME_PAGES, '/bills/b1')
    await startPagesTour()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(MOVE + 1200)
    expect(scrollTop).toBe(END_TOP)
    expect(spotBox()).toEqual(SPOT_NEW)
    expect(coach()).toHaveTextContent('Discussion stop')
    expect(f.pending()).toBe(0)
  })

  it('does not scroll again by the clock after a move that ended by its frames', async () => {
    stubScroller()
    const f = frames()
    renderPages(SAME_PAGE, SAME_PAGES, '/bills/b1')
    await startPagesTour()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await settle(0)
    await f.step(1000)
    await f.step(1000 + MOVE)
    scrollTop = 20
    await settle(MOVE + 1500)
    expect(scrollTop).toBe(20)
  })
})

// ── Round 6b: the Bills bar and the top rows; the calendar and the agenda's own scroll ──────────────
describe('demo tour: the Bills stop, the bar and the first rows', () => {
  const STOP = [{ anchor: 'bills-list', heading: 'Bills stop', body: 'Bills.', path: '/bills' }]
  const BAR = 150
  const ROW = 76
  // The bar (search, sort, filters) sticks at the top of <main>; the list below it runs thousands of rows.
  const page = inMain(
    <div>
      <div data-testid="bar" data-tour="bills-list" style={{ position: 'sticky', top: 0 }}>bar</div>
      <div data-testid="rows" data-tour="bills-list" data-tour-fit="2">
        {Array.from({ length: 8 }, (_, i) => <div key={i} data-testid={`row${i}`} data-tour-row="">row {i}</div>)}
      </div>
    </div>,
  )
  // Stuck, the bar is at <main>'s top whatever the scroll; made static (as the tour measures a sticky element) it is where it sits in the content.
  const boxes = (scroll: number) => {
    const bar = document.querySelector<HTMLElement>('[data-testid="bar"]')
    const top = bar?.style.position === 'static' ? MAIN.top - scroll : MAIN.top + Math.max(0, -scroll)
    const r: Record<string, DOMRect> = { bar: box(260, top, 744, BAR), rows: box(264, MAIN.top + BAR - scroll, 736, 5000) }
    for (let i = 0; i < 8; i++) r[`row${i}`] = box(264, MAIN.top + BAR + i * ROW - scroll, 736, ROW)
    return r
  }
  /** The coach mark, `h` tall wherever it shows; like a browser, a coach mark with display: none measures 0. */
  function coachHeight(h: number) {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-testid') === 'demo-tour-coach' && this.style.display !== 'none' ? 380 : 0 })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-testid') === 'demo-tour-coach' && this.style.display !== 'none' ? h : 0 })
  }
  /** The coach mark on screen: in <main>'s content when it is attached there, else fixed. */
  const coachOnScreen = () => {
    const c = screen.getByTestId('demo-tour-coach')
    const inMainContent = c.style.position === 'absolute'
    return { top: parseFloat(c.style.top) + (inMainContent ? MAIN.top - mainScroll : 0), left: parseFloat(c.style.left) + (inMainContent ? MAIN.left : 0), width: parseFloat(c.style.width) }
  }

  it('spotlights the bar and the first two rows, with the coach mark below them covering neither', async () => {
    stubMain(boxes)
    coachHeight(220)
    renderPages(STOP, { '/bills': page }, '/bills')
    await startPagesTour()
    const s = spotBox()
    // The bar's top is the content's top: the box starts there (cut to it), so its outline shows whole.
    expect(s.top).toBe(0)
    // Two whole rows, 8px out.
    expect(s.top + s.height).toBe(BAR + 2 * ROW + 8)
    // The bar at 260 on screen is 20 into <main>, 8px out.
    expect(s.left).toBe(12)
    const c = coachOnScreen()
    expect(c.top, 'below the box').toBeGreaterThanOrEqual(MAIN.top + s.top + s.height)
    expect(c.top + 220, 'clear of the screen\'s bottom').toBeLessThanOrEqual(window.innerHeight - 16)
  })

  it('takes fewer rows when two would leave the coach mark no room below', async () => {
    stubMain(boxes)
    coachHeight(400)
    renderPages(STOP, { '/bills': page }, '/bills')
    await startPagesTour()
    const s = spotBox()
    expect(s.top + s.height).toBe(BAR + ROW + 8)
    const c = coachOnScreen()
    expect(c.top).toBeGreaterThanOrEqual(MAIN.top + s.top + s.height)
    expect(c.top + 400).toBeLessThanOrEqual(window.innerHeight - 16)
  })

  it('keeps that box in the content once the visitor scrolls, the bar sticking or not', async () => {
    stubMain(boxes)
    coachHeight(220)
    renderPages(STOP, { '/bills': page }, '/bills')
    await startPagesTour()
    const before = screen.getByTestId('demo-tour-spotlight').getAttribute('style')
    scrollMain(400)
    await settle(400)
    expect(screen.getByTestId('demo-tour-spotlight').getAttribute('style')).toBe(before)
  })

  it('measures the stuck bar where it sits in the content when the window resizes after a scroll', async () => {
    stubMain(boxes)
    coachHeight(220)
    renderPages(STOP, { '/bills': page }, '/bills')
    await startPagesTour()
    const before = spotBox()
    scrollMain(400)
    await settle(400)
    act(() => { window.dispatchEvent(new Event('resize')) })
    await settle(400)
    expect(spotBox()).toEqual(before)
  })

  it('cuts the list above a phone\'s bottom sheet, measured as it is, not guessed', narrowScreen(async () => {
    stubMain(boxes)
    // A sheet 450 tall: two rows (to 342 on screen) would run under it, one (to 266) does not.
    coachHeight(450)
    renderPages(STOP, { '/bills': page }, '/bills')
    await startPagesTour()
    const s = spotBox()
    expect(s.top + s.height).toBe(BAR + ROW + 8)
  }))
})

describe('demo tour: the calendar stop and the agenda\'s own scroll to today', () => {
  const STOP = [{ anchor: 'calendar', heading: 'Calendar stop', body: 'Cal.', path: '/calendar' }]
  const HEADER = 80
  const TODAY = 1500
  // Like the agenda: a sticky header, past days, then today's and later days (the anchor), and a footer.
  // On mount it scrolls <main> to put today just below the header, `pinAfter` ms in.
  function Agenda({ pinAfter }: { pinAfter: number }) {
    useEffect(() => {
      const pin = () => { const m = document.querySelector<HTMLElement>('[data-testid="main"]')!; m.scrollTop = TODAY - HEADER - SCROLL_MARGIN; m.dispatchEvent(new Event('scroll')) }
      if (pinAfter === 0) { pin(); return }
      const t = setTimeout(pin, pinAfter)
      return () => clearTimeout(t)
    }, [pinAfter])
    return (
      <div>
        <div data-testid="cal-header" style={{ position: 'sticky', top: 0 }}>Calendar</div>
        <div>
          <div data-testid="past">past</div>
          <div data-testid="today" data-tour="calendar">today</div>
          <div data-testid="footer" data-tour="calendar">End of agenda</div>
        </div>
      </div>
    )
  }
  const boxes = (scroll: number) => ({
    'cal-header': box(240, MAIN.top, 784, HEADER), past: box(264, MAIN.top + HEADER + 20 - scroll, 640, TODAY - HEADER - 20),
    today: box(264, MAIN.top + TODAY - scroll, 640, 400), footer: box(264, MAIN.top + TODAY + 400 - scroll, 640, 40),
  })
  /** The spotlight on screen now, from its place in <main>'s content. */
  const onScreenSpot = () => { const s = spotBox(); return { top: s.top + MAIN.top - mainScroll, bottom: s.top + s.height + MAIN.top - mainScroll } }
  function expectTopEdgeBelowHeader() {
    const s = onScreenSpot()
    expect(s.top, 'the top edge below the sticky header').toBeGreaterThanOrEqual(MAIN.top + HEADER)
    expect(s.top, 'the top edge on screen').toBeLessThan(window.innerHeight)
  }

  for (const [when, pinAfter] of [['before the stop opens', 0], ['after the stop opens', 600], ['long after the tour scrolled', 2500]] as const) {
    it(`agrees with the agenda when it scrolls to today ${when}`, async () => {
      stubMain(boxes)
      renderPages(STOP, { '/calendar': inMain(<Agenda pinAfter={pinAfter} />) }, '/calendar')
      await startPagesTour()
      await settle(3000)
      expect(mainScroll).toBe(TODAY - HEADER - SCROLL_MARGIN)
      expectTopEdgeBelowHeader()
      // No past day in the hole: it starts at today.
      expect(spotBox().top).toBe(TODAY - 8)
    })
  }

  it('starts at today even when the agenda never scrolls itself', async () => {
    stubMain(boxes)
    renderPages(STOP, { '/calendar': inMain(<Agenda pinAfter={999999} />) }, '/calendar')
    await startPagesTour()
    expectTopEdgeBelowHeader()
  })
})

describe('demo tour: the calendar stop with the real agenda', () => {
  const STOP = [{ anchor: 'calendar', heading: 'Calendar stop', body: 'Cal.', path: '/calendar' }]
  const HEADER = 80
  const ev = (id: string, date: string) => ({ id, uid: `uid-${id}`, source: 'custom' as const, description: id, date, time: null, location: null, details: null, url: null, billId: null, bills: [], status: 'confirmed' as const }) as CalendarEvent
  const EVENTS = [ev('past1', '2026-02-10'), ev('past2', '2026-02-17'), ev('today', '2026-03-06'), ev('ahead', '2026-03-11')]
  // Days sit 500 apart in <main>'s content, the first at 100; today is the third.
  const boxes = (scroll: number) => ({
    'cal-header': box(240, MAIN.top, 784, HEADER),
    'agenda-date-2026-02-10': box(264, MAIN.top + 100 - scroll, 640, 480),
    'agenda-date-2026-02-17': box(264, MAIN.top + 600 - scroll, 640, 480),
    'agenda-date-2026-03-06': box(264, MAIN.top + 1100 - scroll, 640, 480),
    'agenda-date-2026-03-11': box(264, MAIN.top + 1600 - scroll, 640, 480),
  })
  const page = inMain(
    <div>
      <div data-testid="cal-header" style={{ position: 'sticky', top: 0 }}>Calendar</div>
      <AgendaView events={EVENTS} loaded headerHeight={HEADER} isAdmin={false} onEdit={() => {}} onDelete={() => {}} onRestore={() => {}} billOptions={[]} editingId={null} onEditSave={() => {}} onEditCancel={() => {}} />
    </div>,
  )
  let wasScrollTo: typeof Element.prototype.scrollTo
  beforeEach(() => {
    setDemoDate('2026-03-06')
    wasScrollTo = Element.prototype.scrollTo
    // The agenda pins today with main.scrollTo({ top }).
    Element.prototype.scrollTo = function (this: Element, o?: ScrollToOptions | number) {
      if (this.getAttribute('data-testid') === 'main' && typeof o === 'object') { mainScroll = o.top ?? mainScroll; this.dispatchEvent(new Event('scroll')) }
    } as typeof Element.prototype.scrollTo
  })
  afterEach(() => { setDemoDate(undefined); Element.prototype.scrollTo = wasScrollTo })

  it('opens with the spotlight\'s top edge on screen, below the sticky header, at today, whoever scrolled last', async () => {
    stubMain(boxes)
    renderPages(STOP, { '/calendar': page }, '/calendar')
    await startPagesTour()
    await settle(1000)
    expect(screen.queryByTestId('demo-tour-spotlight'), 'a spotlight on the agenda').not.toBeNull()
    const s = spotBox()
    const top = s.top + MAIN.top - mainScroll
    expect(top, 'below the sticky header').toBeGreaterThanOrEqual(MAIN.top + HEADER)
    expect(top, 'on screen').toBeLessThan(window.innerHeight)
    // The hole starts at today's day: no past day, and so no sticky header over a past day, shows in it.
    expect(s.top).toBe(1100 - 8)
  })
})


// ── Round 6c: padding, blockers that follow the content, the click's first frame ─────────────────────
describe('demo tour: the spotlight\'s padding', () => {
  it('sits 8px outside its content on every side, so its outline never touches text', async () => {
    // jsdom's anchor: 300 x 120 at (40, 60), on the page.
    await startTour()
    expect(spotBox()).toEqual({ left: 32, top: 52, width: 316, height: 136 })
  })
})

describe('demo tour: the blockers follow the content\'s height', () => {
  let content = MAIN.content
  const observed: Element[] = []
  const callbacks = new Set<() => void>()
  beforeEach(() => {
    content = MAIN.content
    observed.length = 0
    callbacks.clear()
    vi.stubGlobal('ResizeObserver', class {
      private run: () => void
      constructor(cb: ResizeObserverCallback) { this.run = () => cb([], this as unknown as ResizeObserver); callbacks.add(this.run) }
      observe(el: Element) { observed.push(el) }
      unobserve() {}
      disconnect() { callbacks.delete(this.run) }
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const resized = () => act(() => { [...callbacks].forEach((run) => run()) })
  /** <main>'s scroll height, like a browser's: its content, or anything drawn in it that reaches lower (a blocker the tour sized). */
  function stubHeights() {
    stubMain((scroll) => ({ card: box(300, 200 - scroll, 600, 200) }))
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('data-testid') !== 'main') return 0
      const ours = [...this.querySelectorAll<HTMLElement>('[data-testid="demo-tour-blocker"]')].filter((b) => b.style.display !== 'none')
      return Math.max(content, ...ours.map((b) => parseFloat(b.style.top) + parseFloat(b.style.height)))
    })
  }
  const lowest = () => Math.max(...screen.getAllByTestId('demo-tour-blocker').map((b) => parseFloat(b.style.top) + parseFloat(b.style.height)))
  const page = { '/': inMain(<div data-testid="content"><div data-testid="card" data-tour="feed-card">card</div></div>) }

  it('end where the content ends, and shrink with it, never holding its old height up', async () => {
    stubHeights()
    renderPages(ONE_STOP, page, '/')
    await startPagesTour()
    expect(lowest()).toBe(3000)
    content = 2000
    resized()
    await settle()
    expect(lowest()).toBe(2000)
  })

  it('grow with content added below (more of the feed loading), so it is blocked too', async () => {
    stubHeights()
    renderPages(ONE_STOP, page, '/')
    await startPagesTour()
    content = 4000
    resized()
    await settle()
    expect(lowest()).toBe(4000)
    // What it watches: the page's own content in <main>, not only the anchor.
    expect(observed).toContain(screen.getByTestId('content'))
  })
})

describe('demo tour: the click\'s first frame', () => {
  const STOPS2 = [CLICK_STOPS[0], { ...CLICK_STOPS[1], path: '/bills/b1' }]
  it('cuts the spotlight to <main> when it leaves for the screen, so a card half under the top never shows past it', async () => {
    stubMain((scroll) => ({ card: box(300, 200 - scroll, 600, 300), side: box(20, 300, 180, 30) }))
    renderPages(STOPS2, {
      '/': <><a data-testid="side" href="/bills/b1">Bills</a>{inMain(<div data-testid="card" data-tour="feed-card">card</div>)}</>,
      '/bills/b1': <div data-tour="bills-list">l</div>,
    }, '/')
    await startPagesTour()
    // The card's top goes 20px above <main>'s top.
    scrollMain(220)
    await settle(300)
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    const s = screen.getByTestId('demo-tour-spotlight')
    expect(s.style.position).toBe('fixed')
    expect(parseFloat(s.style.top), 'not above <main>').toBeGreaterThanOrEqual(MAIN.top)
    expect(parseFloat(s.style.left)).toBe(292)
  })
})

// ── A stop about a whole page (#1284 m1) ──────────────────────────────────────────────────────────────
// The Bills page stop spotlights nothing: no hole, no dim, only the coach mark. The page stays blocked from
// the pointer as at any stop, and the coach mark docks clear of its search bar and first rows.
describe('demo tour: a stop that spotlights nothing', () => {
  const BARE = [
    { anchor: 'bills-list', heading: 'Bills stop', body: 'Every bill.', path: '/', spotlight: false },
    { anchor: 'calendar', heading: 'Calendar stop', body: 'Hearings.', path: '/' },
  ]
  // The bar and the first rows, 300 tall, at the top of <main>; the calendar below them.
  const boxes = (scroll: number) => ({ bills: box(252, 52 - scroll, 760, 300), cal: box(252, 400 - scroll, 760, 200) })
  const page = inMain(
    <>
      <div data-testid="bills" data-tour="bills-list">bills <button type="button">inside bills</button></div>
      <div data-testid="cal" data-tour="calendar">calendar</div>
    </>,
  )
  function coachSize(w = 380, h = 220) {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-testid') === 'demo-tour-coach' ? w : 0 })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('data-testid') === 'demo-tour-coach' ? h : 0 })
  }
  async function open() {
    stubMain(boxes)
    coachSize()
    renderPages(BARE, { '/': page }, '/')
    await startPagesTour()
  }
  const c = () => screen.getByTestId('demo-tour-coach')
  const styleBox = (el: HTMLElement) => ({ left: parseFloat(el.style.left), top: parseFloat(el.style.top), width: parseFloat(el.style.width), height: parseFloat(el.style.height) })

  it('draws no spotlight and dims nothing', async () => {
    await open()
    expect(coach()).not.toBeNull()
    expect(screen.queryByTestId('demo-tour-spotlight')).toBeNull()
    for (const p of [...screen.queryAllByTestId('demo-tour-blocker'), ...screen.queryAllByTestId('demo-tour-outside')]) {
      expect(p.style.background).toBe('')
    }
  })

  it('still blocks the whole page from the pointer, with a panel in <main> over all its content so a wheel still scrolls it', async () => {
    await open()
    const panels = screen.getAllByTestId('demo-tour-blocker')
    expect(panels).toHaveLength(1)
    expect(screen.getByTestId('main')).toContainElement(panels[0])
    expect(panels[0].style.pointerEvents).toBe('auto')
    expect(styleBox(panels[0])).toEqual({ left: 0, top: 0, width: MAIN.width, height: MAIN.content })
    // Outside <main> (the sidebar, the demo marker): fixed, clear panels that block.
    let sum = 0
    for (const p of screen.getAllByTestId('demo-tour-outside')) {
      expect(p.style.pointerEvents).toBe('auto')
      const b = styleBox(p)
      sum += b.width * b.height
    }
    expect(sum).toBe(window.innerWidth * window.innerHeight - MAIN.width * MAIN.height)
  })

  it('docks the coach mark on the screen, with no arrow, clear of the bar and the first rows', async () => {
    await open()
    expect(screen.getByTestId('demo-tour-layer')).toContainElement(c())
    expect(c().style.position).toBe('fixed')
    expect(screen.queryByTestId('demo-tour-arrow')).toBeNull()
    const b = { left: parseFloat(c().style.left), top: parseFloat(c().style.top), width: parseFloat(c().style.width), height: 220 }
    const bills = { left: 252, top: 52, width: 760, height: 300 }
    const overlaps = b.left < bills.left + bills.width && bills.left < b.left + b.width && b.top < bills.top + bills.height && bills.top < b.top + b.height
    expect(overlaps).toBe(false)
    expect(b.left + b.width).toBeLessThanOrEqual(window.innerWidth - 16)
    expect(b.top + b.height).toBeLessThanOrEqual(window.innerHeight - 16)
    // Above the panels that block the page, so its buttons take the pointer.
    expect(Number(c().style.zIndex)).toBeGreaterThan(0)
  })

  it('keeps Tab in the coach mark: the page behind it is not part of the stop', async () => {
    await open()
    const skip = screen.getByRole('button', { name: 'Skip tour' })
    const nextButton = screen.getByRole('button', { name: /^Next/ })
    nextButton.focus()
    fireEvent.keyDown(nextButton, { key: 'Tab' })
    expect(skip).toHaveFocus()
    fireEvent.keyDown(skip, { key: 'Tab' })
    expect(nextButton).toHaveFocus()
    // Focus that lands in the page goes back to the coach mark.
    act(() => { screen.getByRole('button', { name: 'inside bills' }).focus() })
    await settle()
    expect(c()).toHaveFocus()
  })

  it('goes on with Next to a stop that spotlights its anchor again', async () => {
    await open()
    expect(c()).toHaveFocus()
    await next()
    await settle(2000)
    expect(screen.getByRole('heading', { name: 'Calendar stop' })).toBeInTheDocument()
    expect(screen.getByTestId('demo-tour-spotlight')).toBeInTheDocument()
    expect(screen.getAllByTestId('demo-tour-blocker')).toHaveLength(4)
    await next()
    expect(coach()).toBeNull()
  })
})

describe('demo tour: the click that leaves a stop that spotlights nothing', () => {
  it('spotlights the link at once, with nothing to glide from, then goes on to the next page', async () => {
    stubClickBoxes({ 'cal-link': box(20, 360, 120, 40) })
    const stops = CLICK_STOPS.map((s) => (s.anchor === 'bills-list' ? { ...s, spotlight: false } : s))
    renderPages(stops, clickPages(sidebarLink), '/')
    await startPagesTour()
    await next()
    await settle(1300)
    expect(coach()).toHaveTextContent('Bills stop')
    expect(screen.queryByTestId('demo-tour-spotlight')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await act(async () => {})
    // The link, 8px out on every side, from the first frame.
    expect(spotBox()).toEqual({ left: 12, top: 352, width: 136, height: 56 })
    await settle(1300)
    expect(here()).toBe('/calendar')
    expect(coach()).toHaveTextContent('Calendar stop')
  })
})

// ── Round 2 of the review (#1284 m1) ─────────────────────────────────────────────────────────────────
describe('demo tour: a stop left at the page\'s top stays there while the page settles', () => {
  it('keeps the page at its top when the page above the first card grows', async () => {
    const callbacks = new Set<() => void>()
    vi.stubGlobal('ResizeObserver', class {
      private run: () => void
      constructor(cb: ResizeObserverCallback) { this.run = () => cb([], this as unknown as ResizeObserver); callbacks.add(this.run) }
      observe() {}
      unobserve() {}
      disconnect() { callbacks.delete(this.run) }
    })
    try {
      let shift = 0
      stubMain((scroll) => ({ card: box(300, MAIN.top + 130 + shift - scroll, 600, 220) }))
      renderPages(ONE_STOP, { '/': inMain(<div data-testid="card" data-tour="feed-card">card</div>) }, '/')
      await startPagesTour()
      expect(mainScroll).toBe(0)
      shift = 40
      act(() => { [...callbacks].forEach((run) => run()) })
      await settle()
      // Left at the top by the near-top rule, it stays at the top: the page's own top stays in view.
      expect(mainScroll).toBe(0)
    } finally { vi.unstubAllGlobals() }
  })
})

describe('demo tour: the click that leaves a stop that spotlights nothing, from a link it scrolls into view', () => {
  it('draws no spotlight while it brings the link into view', async () => {
    const stops = [
      { anchor: 'bills-list', heading: 'Bills stop', body: 'Every bill.', path: '/', spotlight: false },
      { anchor: 'calendar', heading: 'Calendar stop', body: 'Hearings.', path: '/calendar' },
    ]
    // The link sits below the scroller's bottom (40 + 728): the click scrolls it into view first.
    stubMain((scroll) => ({ bills: box(252, 52 - scroll, 760, 300), 'cal-link': box(260, 900 - scroll, 120, 40) }))
    renderPages(stops, {
      '/': inMain(<><div data-testid="bills" data-tour="bills-list">bills</div><a href="/calendar" data-testid="cal-link">Calendar</a></>),
      '/calendar': inMain(<div data-testid="cal" data-tour="calendar">cal</div>),
    }, '/')
    await startPagesTour()
    expect(screen.queryByTestId('demo-tour-spotlight')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
    await act(async () => {})
    expect(screen.queryByTestId('demo-tour-cursor')).toBeNull()
    expect(screen.queryByTestId('demo-tour-spotlight')).toBeNull()
    for (const p of [...screen.queryAllByTestId('demo-tour-blocker'), ...screen.queryAllByTestId('demo-tour-outside')]) expect(p.style.background).toBe('')
    await settle(3000)
    expect(here()).toBe('/calendar')
  })
})

// ── Round 3 (#1284 m1): the agenda's gap below its header is 12px, and SCROLL_MARGIN only during the tour's calendar stop ──
describe('demo tour: the agenda\'s jump to today, with and without the tour', () => {
  const HEADER = 80
  const TODAY = 1100
  const AT_12 = TODAY - HEADER - 12
  const AT_TOUR = TODAY - HEADER - SCROLL_MARGIN
  const ev = (id: string, date: string) => ({ id, uid: `uid-${id}`, source: 'custom' as const, description: id, date, time: null, location: null, details: null, url: null, billId: null, bills: [], status: 'confirmed' as const }) as CalendarEvent
  const EVENTS = [ev('past1', '2026-02-10'), ev('past2', '2026-02-17'), ev('today', '2026-03-06'), ev('ahead', '2026-03-11')]
  /** Content below the header moved down this far by a late layout shift (a web font arriving). */
  let shift = 0
  const boxes = (scroll: number) => ({
    'cal-header': box(240, MAIN.top, 784, HEADER),
    'agenda-date-2026-02-10': box(264, MAIN.top + 100 + shift - scroll, 640, 480),
    'agenda-date-2026-02-17': box(264, MAIN.top + 600 + shift - scroll, 640, 480),
    'agenda-date-2026-03-06': box(264, MAIN.top + TODAY + shift - scroll, 640, 480),
    'agenda-date-2026-03-11': box(264, MAIN.top + 1600 + shift - scroll, 640, 480),
    card: box(300, MAIN.top + 100 - scroll, 600, 200),
  })
  /** stubMain(boxes), with the agenda's footer (an anchor of the stop, with no id) below the last day. */
  function stubCalendar() {
    stubMain(boxes)
    ;(Element.prototype.getBoundingClientRect as ReturnType<typeof vi.fn>).mockImplementation(function (this: Element) {
      if (this.getAttribute('data-testid') === 'main') return box(MAIN.left, MAIN.top, MAIN.width, MAIN.height)
      if (this.tagName === 'BUTTON' && /^Next/.test(this.textContent ?? '')) return box(750, 580, 100, 40)
      if (this.getAttribute('data-tour') === 'calendar' && !this.id) return box(264, MAIN.top + 2080 + shift - mainScroll, 640, 30)
      return (boxes(mainScroll) as Record<string, DOMRect>)[this.getAttribute('data-testid') ?? this.id] ?? ZERO
    })
  }
  /** The calendar page: the real agenda, its events loaded `loadAfter` ms after it mounts (0: at once). */
  function Calendar({ loadAfter = 0 }: { loadAfter?: number }) {
    const [loaded, setLoaded] = useState(loadAfter === 0)
    useEffect(() => { if (loadAfter > 0) { const t = setTimeout(() => setLoaded(true), loadAfter); return () => clearTimeout(t) } }, [loadAfter])
    return (
      <div>
        <div data-testid="cal-header" style={{ position: 'sticky', top: 0 }}>Calendar</div>
        <AgendaView events={EVENTS} loaded={loaded} headerHeight={HEADER} isAdmin={false} onEdit={() => {}} onDelete={() => {}} onRestore={() => {}} billOptions={[]} editingId={null} onEditSave={() => {}} onEditCancel={() => {}} />
      </div>
    )
  }
  const pages = (loadAfter = 0) => ({
    '/': inMain(<div data-testid="card" data-tour="feed-card">card</div>),
    '/calendar': inMain(<Calendar loadAfter={loadAfter} />),
    '/other': inMain(<p>other</p>),
  })
  const FEED_THEN_CALENDAR = [
    { anchor: 'feed-card', heading: 'Feed stop', body: 'Feed.', path: '/' },
    { anchor: 'calendar', heading: 'Calendar stop', body: 'Cal.', path: '/calendar' },
  ]
  const CALENDAR_ONLY = [FEED_THEN_CALENDAR[1]]
  let wasScrollTo: typeof Element.prototype.scrollTo
  beforeEach(() => {
    setDemoDate('2026-03-06')
    shift = 0
    wasScrollTo = Element.prototype.scrollTo
    Element.prototype.scrollTo = function (this: Element, o?: ScrollToOptions | number) {
      if (this.getAttribute('data-testid') === 'main' && typeof o === 'object') { mainScroll = o.top ?? mainScroll; mainScrolls.push(mainScroll); this.dispatchEvent(new Event('scroll')) }
    } as typeof Element.prototype.scrollTo
  })
  afterEach(() => { setDemoDate(undefined); Element.prototype.scrollTo = wasScrollTo })
  /** The spotlight's top on screen, less the header's bottom. */
  const outlineBelowHeader = () => spotBox().top + MAIN.top - mainScroll - (MAIN.top + HEADER)
  /** Goes to the calendar again, as a later visit does: the agenda mounts and jumps to today. */
  async function revisitCalendar() {
    await act(async () => { await router.navigate('/other') })
    await settle()
    mainScroll = 0
    await act(async () => { await router.navigate('/calendar') })
    await settle(500)
  }

  it('(a) lands today 12px below the header in a demo with no tour', async () => {
    stubCalendar()
    renderPages(CALENDAR_ONLY, pages(), '/calendar')
    await settle()
    fireEvent.click(screen.getByRole('button', { name: /Explore on my own/ }))
    await settle(500)
    expect(mainScroll).toBe(AT_12)
  })

  it('(b) lands today SCROLL_MARGIN below the header during the calendar stop, agenda and tour alike, the outline clear of it', async () => {
    stubCalendar()
    renderPages(FEED_THEN_CALENDAR, pages(), '/')
    await startPagesTour()
    mainScrolls.length = 0
    await next()
    await settle(3000)
    expect(coach()).toHaveTextContent('Calendar stop')
    expect(mainScroll).toBe(AT_TOUR)
    // Every scroll on the way there went to the same place: no tug of war.
    expect(new Set(mainScrolls.filter((v) => v !== 0))).toEqual(new Set([AT_TOUR]))
    expect(outlineBelowHeader()).toBeGreaterThanOrEqual(SCROLL_MARGIN - 2 * SPOT_PAD)
  })

  it('(c) lands at SCROLL_MARGIN when the agenda\'s data arrives after the stop opens, with no second scroll elsewhere', async () => {
    stubCalendar()
    renderPages(FEED_THEN_CALENDAR, pages(1500), '/')
    await startPagesTour()
    mainScrolls.length = 0
    await next()
    await settle(4000)
    expect(mainScroll).toBe(AT_TOUR)
    expect(new Set(mainScrolls.filter((v) => v !== 0))).toEqual(new Set([AT_TOUR]))
  })

  for (const how of ['Done', 'Skip tour'] as const) {
    it(`(d) uses 12px again for a later jump to today after ${how} on the calendar stop`, async () => {
      stubCalendar()
      renderPages(FEED_THEN_CALENDAR, pages(), '/')
      await startPagesTour()
      await next()
      await settle(3000)
      expect(mainScroll).toBe(AT_TOUR)
      fireEvent.click(screen.getByRole('button', { name: how === 'Done' ? /^Done/ : 'Skip tour' }))
      await settle()
      // Ending the tour does not move the page.
      expect(mainScroll).toBe(AT_TOUR)
      await revisitCalendar()
      expect(mainScroll).toBe(AT_12)
    })
  }

  it('(d) uses 12px after the tour is skipped on an earlier stop', async () => {
    stubCalendar()
    renderPages(FEED_THEN_CALENDAR, pages(), '/')
    await startPagesTour()
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    await settle()
    await revisitCalendar()
    expect(mainScroll).toBe(AT_12)
  })

  it('(e) pulls back neither way once the visitor scrolls during the calendar stop', async () => {
    const callbacks = new Set<() => void>()
    vi.stubGlobal('ResizeObserver', class {
      private run: () => void
      constructor(cb: ResizeObserverCallback) { this.run = () => cb([], this as unknown as ResizeObserver); callbacks.add(this.run) }
      observe() {}
      unobserve() {}
      disconnect() { callbacks.delete(this.run) }
    })
    try {
      stubCalendar()
      renderPages(FEED_THEN_CALENDAR, pages(), '/')
      await startPagesTour()
      await next()
      await settle(3000)
      expect(mainScroll).toBe(AT_TOUR)
      // The visitor scrolls the agenda (a wheel, as the agenda listens for) to an earlier day.
      fireEvent.wheel(screen.getByTestId('main'))
      scrollMain(400)
      await settle()
      // The page shifts under them (a late font) and settles: the tour re-measures, and nothing scrolls them back
      // or follows the shift.
      shift = 30
      act(() => { [...callbacks].forEach((run) => run()) })
      await settle(1000)
      expect(mainScroll).toBe(400)
    } finally { vi.unstubAllGlobals() }
  })

  it('(f) uses 12px when the visitor leaves the tour on an earlier stop for the calendar', async () => {
    stubCalendar()
    renderPages(FEED_THEN_CALENDAR, pages(), '/')
    await startPagesTour()
    expect(coach()).toHaveTextContent('Feed stop')
    // By hand, which ends the tour.
    await act(async () => { await router.navigate('/calendar') })
    await settle(500)
    expect(coach()).toBeNull()
    expect(mainScroll).toBe(AT_12)
  })
})
