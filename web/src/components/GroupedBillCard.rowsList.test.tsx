/**
 * A Feed card's rows (the actions and comments under the bill's summary) are capped at 300px, with a
 * handle to resize them, so a busy day does not make one card fill the page. A list only a little taller
 * than the cap (six two-line rows on a phone run about 305px) became a scroll box that scrolled a few
 * pixels: a swipe on it scrolled the list, not the page. A list that overflows the cap by less than a row
 * is shown whole, and is no scroll box at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ConfigContext, type AppConfig } from '../context/ConfigContext'
import { GroupedBillCard, NEAR_FIT_PX } from './GroupedBillCard'
import { groupEventsByBillAndDay, type FeedEvent } from '../lib/feedUtils'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))

// jsdom does no layout: the rows list's content height is given here. Other elements measure 0.
const ROWS = '[data-card-rows]'
let rowsHeight = 0
let spies: Array<{ mockRestore: () => void }>
let observers: Array<() => void> = []
beforeEach(() => {
  rowsHeight = 0
  observers = []
  spies = [
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.matches(ROWS) ? rowsHeight : 0
    }),
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (!this.matches(ROWS)) return 0
      const cap = parseFloat(this.style.maxHeight)
      return Number.isNaN(cap) ? rowsHeight : Math.min(cap, rowsHeight)
    }),
  ]
  vi.stubGlobal('ResizeObserver', class {
    cb: () => void
    constructor(cb: () => void) { this.cb = cb; observers.push(() => this.cb()) }
    observe() {}
    unobserve() {}
    disconnect() { observers = observers.filter(() => false) }
  })
})
afterEach(() => { spies.forEach(s => s.mockRestore()); vi.unstubAllGlobals() })

const ev = (i: number): FeedEvent => ({
  id: `e${i}`, type: 'bill_updated', billId: 'h1', billNumber: 'H 101', billSessionSlug: '2026rs', billState: 'RI',
  billTitle: 'Permit Renewal Act', billSummary: null, billPriority: 'high', billMatchType: 'keyword', billGroupKey: 'h1',
  userId: 'u', userName: 'Ada', userTitle: null, metadata: { changes: [{ changeType: 'action_added', newValue: `Action ${i}` }] },
  createdAt: `2026-01-01T1${i}:00:00Z`,
})

function renderCard(n = 6) {
  const [group] = groupEventsByBillAndDay(Array.from({ length: n }, (_, i) => ev(i)))
  const value = { config: { states: ['RI'] } as AppConfig, multiState: false, loading: false }
  return render(
    <MemoryRouter initialEntries={['/feed']}>
      <ConfigContext.Provider value={value}>
        <GroupedBillCard group={group} />
      </ConfigContext.Provider>
    </MemoryRouter>,
  )
}
const list = (c: HTMLElement) => c.querySelector<HTMLElement>(ROWS)!
const handle = (c: HTMLElement) => c.querySelector('[style*="ns-resize"]')

describe('GroupedBillCard: the rows list under the summary', () => {
  it('shows a list a few pixels taller than the cap whole, as no scroll box, so a swipe on it scrolls the page', () => {
    rowsHeight = 304
    const { container } = renderCard()
    expect(list(container).style.maxHeight).toBe('')
    expect(list(container).style.overflowY).not.toBe('auto')
    expect(handle(container)).toBeNull()
  })

  it('shows a list up to a row taller than the cap whole', () => {
    rowsHeight = 300 + NEAR_FIT_PX
    const { container } = renderCard()
    expect(list(container).style.maxHeight).toBe('')
  })

  it('caps a list more than a row taller than the cap, as a scroll box with the resize handle', () => {
    rowsHeight = 300 + NEAR_FIT_PX + 1
    const { container } = renderCard()
    expect(list(container).style.maxHeight).toBe('300px')
    expect(list(container).style.overflowY).toBe('auto')
    expect(handle(container)).not.toBeNull()
  })

  it('caps a list that grows past the cap when its rows wrap (the window narrowed), and frees it when they unwrap', () => {
    rowsHeight = 280
    const { container } = renderCard()
    expect(list(container).style.maxHeight).toBe('')
    rowsHeight = 520
    act(() => observers.forEach(o => o()))
    expect(list(container).style.maxHeight).toBe('300px')
    rowsHeight = 290
    act(() => observers.forEach(o => o()))
    expect(list(container).style.maxHeight).toBe('')
  })
})
