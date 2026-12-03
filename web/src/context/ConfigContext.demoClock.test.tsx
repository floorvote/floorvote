import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../lib/api', () => ({ apiFetch }))

import { ConfigProvider } from './ConfigContext'
import { displayNow, setDemoOffsetDays } from '../lib/time'
import { setDemoDate, todayIso } from '../lib/calendarGrid'

// GET /config carries the demo date's offset only on a dated demo (#1132). The provider hands it
// to the one place the web asks what now is for display.
describe('ConfigProvider and the demo clock', () => {
  afterEach(() => { vi.useRealTimers(); setDemoOffsetDays(undefined); setDemoDate(undefined); apiFetch.mockReset() })

  const loaded = async () => {
    render(<ConfigProvider><span>ready</span></ConfigProvider>)
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 0))
  }

  it('moves what now is for display back by the offset a dated demo reports', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 3, 12))
    apiFetch.mockResolvedValue({ states: [], demoDate: '2026-03-06', demoOffsetDays: 272 })
    await loaded()
    expect(new Date(displayNow()).toDateString()).toBe(new Date(2026, 2, 6, 12).toDateString())
  })

  it('leaves it on the real clock when config reports none', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 3, 12))
    apiFetch.mockResolvedValue({ states: [] })
    await loaded()
    expect(displayNow()).toBe(new Date(2026, 11, 3, 12).getTime())
  })

  it('makes the demo date today for the calendar on a dated demo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 3, 12))
    apiFetch.mockResolvedValue({ states: [], demoDate: '2026-03-06', demoOffsetDays: 272 })
    await loaded()
    expect(todayIso()).toBe('2026-03-06')
  })

  it('leaves today on the real clock when config reports no demo date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 3, 12))
    setDemoDate('2026-03-06') // a date left from an earlier config must not survive one that reports none
    apiFetch.mockResolvedValue({ states: [] })
    await loaded()
    expect(todayIso()).toBe('2026-12-03')
  })
})
