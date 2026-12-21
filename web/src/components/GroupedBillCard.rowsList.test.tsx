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
/** Every observer made, what it watches, and whether it was disconnected. */
type Obs = { cb: () => void; targets: Set<Element>; live: boolean }
let made: Obs[] = []
/** Runs the callbacks of the live observers that watch `el`, as a browser would when it resizes. */
const resized = (el: Element) => act(() => { made.filter(o => o.live && o.targets.has(el)).forEach(o => o.cb()) })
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
  made = []
  vi.stubGlobal('ResizeObserver', class {
    o: Obs
    constructor(cb: () => void) { this.o = { cb, targets: new Set(), live: true }; made.push(this.o); observers.push(() => { if (this.o.live) cb() }) }
    observe(el: Element) { this.o.targets.add(el) }
    unobserve(el: Element) { this.o.targets.delete(el) }
    disconnect() { this.o.live = false; this.o.targets.clear() }
  })
})
afterEach(() => { spies.forEach(s => s.mockRestore()); vi.unstubAllGlobals() })

const ev = (i: number): FeedEvent => ({
  id: `e${i}`, type: 'bill_updated', billId: 'h1', billNumber: 'H 101', billSessionSlug: '2026rs', billState: 'RI',
  billTitle: 'Permit Renewal Act', billSummary: null, billPriority: 'high', billMatchType: 'keyword', billGroupKey: 'h1',
  userId: 'u', userName: 'Ada', userTitle: null, metadata: { changes: [{ changeType: 'action_added', newValue: `Action ${i}` }] },
  createdAt: `2026-01-01T${String(10 + i).padStart(2, '0')}:00:00Z`,
})

function card(n = 6, from = 0) {
  const [group] = groupEventsByBillAndDay(Array.from({ length: n }, (_, i) => ev(i + from)))
  const value = { config: { states: ['RI'] } as AppConfig, multiState: false, loading: false }
  return (
    <MemoryRouter initialEntries={['/feed']}>
      <ConfigContext.Provider value={value}>
        <GroupedBillCard group={group} />
      </ConfigContext.Provider>
    </MemoryRouter>
  )
}
const renderCard = (n = 6) => render(card(n))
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

  it('keeps the height a reader dragged it to, even when the rows would now fit whole', () => {
    rowsHeight = 600
    const { container } = renderCard()
    const h = handle(container)!
    // Drag the handle up 40px: the list is 260 tall, and the reader chose it.
    h.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientY: 500 }))
    act(() => { document.dispatchEvent(new MouseEvent('pointermove', { clientY: 460 })) })
    act(() => { document.dispatchEvent(new MouseEvent('pointerup', {})) })
    expect(list(container).style.maxHeight).toBe('260px')
    // The rows shrink to within a row of the cap: they would show whole, but the reader's height holds.
    rowsHeight = 300
    resized(list(container))
    expect(list(container).style.maxHeight).toBe('260px')
    expect(list(container).style.overflowY).toBe('auto')
  })

  it('watches the new rows when a row is swapped for another, with the count unchanged', () => {
    rowsHeight = 280
    const { container, rerender } = render(card(6, 0))
    expect(list(container).style.maxHeight).toBe('')
    // The same number of rows, one of them new: it wraps to more lines, and the list runs past the cap.
    rerender(card(6, 1))
    rowsHeight = 520
    const newest = [...list(container).children].find(r => r.textContent?.includes('Action 6'))!
    expect(newest).toBeDefined()
    resized(newest)
    expect(list(container).style.maxHeight).toBe('300px')
  })

  it('stops watching the rows when the card goes away', () => {
    rowsHeight = 280
    const { unmount } = renderCard()
    expect(made.some(o => o.live)).toBe(true)
    unmount()
    expect(made.every(o => !o.live)).toBe(true)
  })
})
