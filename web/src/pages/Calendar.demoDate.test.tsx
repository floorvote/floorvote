import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

// The Demo date (#1132): on a dated demo the calendar page treats that day as today. The agenda
// heads it "TODAY", a hearing after it reads as upcoming and one before it as past, and the month
// view opens on its month. With no demo date the page follows the real clock.
vi.mock('../lib/api', () => ({
  apiFetch: async (path: string) => (path === '/config' ? { states: ['MI'] } : []),
  ApiError: class extends Error {},
}))
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1', role: 'member' } }) }))

import { Calendar } from './Calendar'
import { setDemoDate } from '../lib/calendarGrid'
import { color } from '../styles/tokens'

const event = (id: string, date: string, description: string) => ({
  id, uid: `uid-${id}`, source: 'custom', description, date, time: null, location: null,
  details: null, url: null, billId: null, bills: [], status: 'confirmed' as const,
})
const EVENTS = [event('past', '2026-02-17', 'February briefing'), event('ahead', '2026-03-11', 'March hearing')]

function renderCalendar() {
  const router = createMemoryRouter(
    [{ path: '/calendar', element: <Calendar />, loader: () => EVENTS }],
    { initialEntries: ['/calendar'] },
  )
  return render(<RouterProvider router={router} />)
}

// A past event's agenda card wears the muted surface (EventItem).
const muted = (id: string) =>
  (document.querySelector(`#agenda-event-${id}`) as HTMLElement).style.background.includes(color.surfaceMuted)

// The agenda scrolls the shared container to today; jsdom has no scrollTo.
let originalScrollTo: typeof Element.prototype.scrollTo

describe('the calendar page and the demo date', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 3, 12))
    originalScrollTo = Element.prototype.scrollTo
    Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo
  })
  afterEach(() => { vi.useRealTimers(); setDemoDate(undefined); Element.prototype.scrollTo = originalScrollTo })

  it('heads the demo date as today in the agenda, with the hearing after it upcoming and the one before it past', async () => {
    setDemoDate('2026-03-06')
    renderCalendar()
    expect(await screen.findByText('March hearing')).toBeInTheDocument()
    expect(screen.getByText('TODAY, MAR 6')).toBeInTheDocument()
    expect(muted('ahead')).toBe(false)
    expect(muted('past')).toBe(true)
  })

  // The demo tour's last stop (#1284) points at the calendar's events.
  it('marks its events as the demo tour anchor in both views', async () => {
    renderCalendar()
    expect(await screen.findByText('March hearing')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-tour="calendar"]')).toHaveLength(1)
    expect(document.querySelector('[data-tour="calendar"]')).toHaveTextContent('March hearing')
    fireEvent.click(screen.getByRole('button', { name: 'Month' }))
    expect(document.querySelectorAll('[data-tour="calendar"]')).toHaveLength(1)
  })

  it('keeps the agenda\'s trailing spacer out of the tour anchor, so the spotlight ends at the last event (#1284)', async () => {
    renderCalendar()
    expect(await screen.findByText('March hearing')).toBeInTheDocument()
    const anchor = document.querySelector('[data-tour="calendar"]')!
    const spacer = screen.getByTestId('agenda-spacer')
    expect(anchor.contains(spacer)).toBe(false)
    // The footer under the last day is still in it.
    expect(anchor.lastElementChild).not.toBe(spacer)
  })

  it('opens the month view on the demo date month', async () => {
    setDemoDate('2026-03-06')
    renderCalendar()
    fireEvent.click(await screen.findByRole('button', { name: 'Month' }))
    expect(screen.getByText('March 2026')).toBeInTheDocument()
  })

  it('heads the real today in the agenda with no demo date, with both events past', async () => {
    renderCalendar()
    expect(await screen.findByText('March hearing')).toBeInTheDocument()
    expect(screen.getByText('TODAY, DEC 3')).toBeInTheDocument()
    expect(muted('ahead')).toBe(true)
    expect(muted('past')).toBe(true)
  })

  it('opens the month view on the real month with no demo date', async () => {
    renderCalendar()
    fireEvent.click(await screen.findByRole('button', { name: 'Month' }))
    expect(screen.getByText('December 2026')).toBeInTheDocument()
  })
})
