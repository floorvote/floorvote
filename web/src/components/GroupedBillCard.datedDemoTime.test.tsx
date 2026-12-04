/**
 * A dated demo's legislative rows read as a calendar day (#1138): real actions are known only
 * by day, so "15h ago" would invent an hour. Member rows, and every row on any other instance,
 * keep the hour count.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ConfigContext, type AppConfig } from '../context/ConfigContext'
import { GroupedBillCard } from './GroupedBillCard'
import { groupEventsByBillAndDay, type FeedEvent } from '../lib/feedUtils'
import { setDemoOffsetDays } from '../lib/time'
import { eventDateLabel } from '../lib/calendarDate'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))

const REAL = new Date(2026, 11, 3, 12, 0, 0) // local noon, December 3, 2026
const OFFSET = 272 // back to March 6, 2026
const at = (m: number, d: number, h: number) => new Date(2026, m, d, h).toISOString()

function ev(over: Partial<FeedEvent>): FeedEvent {
  return {
    id: 'e', type: 'bill_updated', billId: 'h1', billNumber: 'H 101', billSessionSlug: '2026rs', billState: 'RI',
    billTitle: 'Permit Renewal Act', billSummary: null, billPriority: 'high', billMatchType: 'keyword', billGroupKey: 'h1',
    userId: 'u', userName: 'Ada', userTitle: null, metadata: { changes: [{ changeType: 'action_added', newValue: 'Passed' }] },
    createdAt: at(2, 6, 0), ...over,
  }
}

function renderCard(events: FeedEvent[]) {
  const [group] = groupEventsByBillAndDay(events)
  const value = { config: { states: ['RI'] } as AppConfig, multiState: false, loading: false }
  return render(
    <MemoryRouter initialEntries={['/feed']}>
      <ConfigContext.Provider value={value}><GroupedBillCard group={group} /></ConfigContext.Provider>
    </MemoryRouter>,
  )
}

// A seeded team comment stamped 9:20 on the demo date, which is still ahead of a visitor at 7:00.
const morning = ev({ id: 'm', type: 'comment_added', metadata: { preview: 'hi' }, createdAt: new Date(2026, 2, 6, 9, 20).toISOString() })
const comment = ev({ id: 'c', type: 'comment_added', metadata: { preview: 'hi' }, createdAt: at(2, 6, 0) })
const action = ev({ id: 'a', createdAt: at(2, 6, 0) })
const hearing = ev({ id: 'h', type: 'hearing_added', metadata: { date: '2026-03-10', description: 'Committee' }, createdAt: at(2, 5, 0) })

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(REAL) })
afterEach(() => { vi.useRealTimers(); setDemoOffsetDays(undefined) })

describe('GroupedBillCard: row times on a dated demo', () => {
  it('reads a legislative row on the demo date as "Today" and a member row as hours', () => {
    setDemoOffsetDays(OFFSET)
    const { container } = renderCard([comment, action])
    const spans = [...container.querySelectorAll('span[title]')].map(s => s.textContent)
    expect(spans).toContain('Today')
    expect(spans).toContain('12h ago')
  })

  it('reads a legislative row the day before as "Yesterday" with a date-only hover title', () => {
    setDemoOffsetDays(OFFSET)
    renderCard([hearing])
    const el = screen.getByText('Yesterday')
    expect(el.getAttribute('title')).toBe('March 5, 2026')
  })

  it('reads an old row by its time of day, with the full date on hover, on an instance with no demo date (the twin)', () => {
    setDemoOffsetDays(undefined)
    const { container } = renderCard([action])
    const el = container.querySelector('span[title]')!
    expect(el.textContent).toBe('12:00 AM')
    expect(el.getAttribute('title')).toMatch(/March 6, 2026 at/)
  })

  it('reads a member row stamped later today as "Just now" with a day-only title when the demo clock is earlier', () => {
    vi.setSystemTime(new Date(2026, 11, 3, 7, 0, 0))
    setDemoOffsetDays(OFFSET)
    const { container } = renderCard([morning])
    const el = container.querySelector('span[title]')!
    expect(el.textContent).toBe('Just now')
    expect(el.getAttribute('title')).toBe('March 6, 2026')
  })

  it('reads the same row as hours with a clock time once the demo clock passes it', () => {
    vi.setSystemTime(new Date(2026, 11, 3, 11, 20, 0))
    setDemoOffsetDays(OFFSET)
    const { container } = renderCard([morning])
    const el = container.querySelector('span[title]')!
    expect(el.textContent).toBe('2h ago')
    expect(el.getAttribute('title')).toMatch(/March 6, 2026 at 9:20/)
  })

  it('gives a legislative row a week or more old no time label, since its day header says all that is known', () => {
    setDemoOffsetDays(OFFSET)
    const { container } = renderCard([ev({ id: 'old', createdAt: at(1, 10, 0) })])
    expect(container.querySelector('span[title]')).toBeNull()
  })

  it('keeps a row ahead of the demo clock in the Today block, newest first', () => {
    vi.setSystemTime(new Date(2026, 11, 3, 7, 0, 0))
    setDemoOffsetDays(OFFSET)
    const groups = groupEventsByBillAndDay([morning, ev({ id: 'o', billId: 'h2', billGroupKey: 'h2', createdAt: at(2, 6, 6) })])
    expect(groups.map(g => g.date)).toEqual(['2026-03-06', '2026-03-06'])
    expect(eventDateLabel(groups[0].date).isToday).toBe(true)
  })

  it('shows a future clock time on an instance with no demo date (the twin)', () => {
    vi.setSystemTime(new Date(2026, 2, 6, 7, 0, 0))
    setDemoOffsetDays(undefined)
    const { container } = renderCard([morning])
    const el = container.querySelector('span[title]')!
    expect(el.textContent).toBe('Just now')
    expect(el.getAttribute('title')).toMatch(/March 6, 2026 at 9:20/)
  })
})
