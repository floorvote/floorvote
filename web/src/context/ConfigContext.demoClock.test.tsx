import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../lib/api', () => ({ apiFetch }))

import { ConfigProvider } from './ConfigContext'
import { displayNow, setDemoOffsetDays } from '../lib/time'

// GET /config carries the demo date's offset only on a dated demo (#1132). The provider hands it
// to the one place the web asks what now is for display.
describe('ConfigProvider and the demo clock', () => {
  afterEach(() => { vi.useRealTimers(); setDemoOffsetDays(undefined); apiFetch.mockReset() })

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
})
