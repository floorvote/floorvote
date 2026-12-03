import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { useEffect } from 'react'

// A dated demo (#1132) can show page data before GET /config answers, so rows memoized with the
// real clock keep a stale label. The page remounts once when the demo's offset arrives. Every
// other instance has no offset and never remounts.
const state = vi.hoisted(() => ({ mounts: 0, config: {} as Record<string, unknown> }))

vi.mock('./components/Sidebar', () => ({ Sidebar: () => <nav /> }))
vi.mock('./components/MobileTopBar', () => ({ MobileTopBar: () => null }))
vi.mock('./pages/BillList', () => ({
  BillList: function Page() {
    useEffect(() => { state.mounts += 1 }, [])
    return <span>bills page</span>
  },
  billListLoader: () => null,
}))
vi.mock('./pages/Feed', () => ({ Feed: () => null, FeedPane: () => null, feedLoader: () => null }))
vi.mock('./pages/BillDetail', () => ({ BillDetail: () => null, billDetailLoader: () => null }))
vi.mock('./pages/Calendar', () => ({ Calendar: () => null, calendarLoader: () => [] }))
vi.mock('./pages/Profile', () => ({ Profile: () => null }))
vi.mock('./lib/api', () => ({
  apiFetch: async (path: string) => {
    if (path === '/auth/me') {
      return { id: 'u1', email: 'a@b.c', name: 'A', role: 'owner', title: null, canVote: true, emailDigestEnabled: false, lastSeenFeed: null }
    }
    if (path === '/config') return state.config
    return {}
  },
  ApiError: class ApiError extends Error {},
}))

import { routes } from './App'
import { AuthProvider } from './context/AuthContext'

beforeEach(() => { state.mounts = 0 })

async function renderApp() {
  const router = createMemoryRouter(routes, { initialEntries: ['/bills'] })
  render(<AuthProvider><RouterProvider router={router} /></AuthProvider>)
  await screen.findByText('bills page')
  await new Promise((r) => setTimeout(r, 50))
}

describe('the page and the demo clock', () => {
  it('remounts once when a dated demo reports its offset', async () => {
    state.config = { states: [], demoDate: '2026-03-06', demoOffsetDays: 272 }
    await renderApp()
    await waitFor(() => expect(state.mounts).toBe(2))
  })

  it('does not remount on an instance with no demo date', async () => {
    state.config = { states: [] }
    await renderApp()
    expect(state.mounts).toBe(1)
  })
})
