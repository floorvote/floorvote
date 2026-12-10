// A bill-less Feed row ("3 new bills matched your keywords") a week or more old reads as a
// relative age in weeks, months or years (#1187), never a plain date that repeats its day header.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ConfigContext, type AppConfig } from '../context/ConfigContext'
import { FeedActivityRow } from './FeedActivityRow'
import type { FeedEvent } from '../lib/feedUtils'

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 3, 12, 0, 0)) })
afterEach(() => { vi.useRealTimers() })

function renderRow(createdAt: string) {
  const event: FeedEvent = {
    id: 'evt-1', type: 'priority_set', billId: null, billNumber: '', billSessionSlug: null, billState: null,
    billTitle: '', billSummary: null, billPriority: null, billMatchType: null,
    userId: 'admin-1', userName: 'Ada Admin', userTitle: null,
    metadata: { priority: 'high', count: 34, billIds: ['b1'] }, createdAt,
  }
  const value = { config: { states: ['RI'] } as AppConfig, multiState: false, loading: false }
  return render(
    <MemoryRouter initialEntries={['/feed']}>
      <ConfigContext.Provider value={value}><FeedActivityRow event={event} /></ConfigContext.Provider>
    </MemoryRouter>,
  )
}

describe('FeedActivityRow time label', () => {
  it('reads as months on a row months old, not as a plain date', () => {
    const { container } = renderRow(new Date(2026, 4, 21, 14, 15).toISOString())
    expect(container.querySelector('span[title]')?.textContent).toBe('6mo ago')
    expect(container.textContent).not.toContain('May 21')
  })

  it('still reads as a relative time on a recent row', () => {
    const { container } = renderRow(new Date(2026, 11, 1, 12, 0).toISOString())
    expect(container.querySelector('span[title]')?.textContent).toBe('2d ago')
  })
})
