import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { useEffect } from 'react'

// A dated demo's HTML carries its date, offset, and organization as <meta> tags (#1139), so the
// marker and the welcome are in the first paint and the page does not remount when /config
// answers. /config stays the source of truth. No tags is today's behavior exactly.
const state = vi.hoisted(() => ({
  mounts: 0,
  waiting: [] as Array<() => void>,
  config: {} as Record<string, unknown>,
}))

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
// /config answers only when the test releases it; /auth/me answers at once.
vi.mock('./lib/api', () => ({
  apiFetch: async (path: string) => {
    if (path === '/auth/me') {
      return { id: 'u1', email: 'a@b.c', name: 'Ada Quill', role: 'owner', title: 'Research Lead', canVote: true, emailDigestEnabled: false, lastSeenFeed: null }
    }
    if (path === '/config') {
      await new Promise<void>((resolve) => { state.waiting.push(resolve) })
      return state.config
    }
    return {}
  },
  ApiError: class ApiError extends Error {},
}))

import { routes } from './App'
import { AuthProvider } from './context/AuthContext'
import { displayNow, setDemoOffsetDays } from './lib/time'

const DAY = 86_400_000
const NAME = 'Demo — Great Plains Compact'

function setMeta(tags: Record<string, string>) {
  for (const [name, content] of Object.entries(tags)) {
    const m = document.createElement('meta')
    m.name = name
    m.content = content
    document.head.append(m)
  }
}
const FACTS = { 'fv-demo-date': '2025-11-20', 'fv-demo-offset-days': '378', 'fv-demo-org': NAME }
const CONFIG = { states: [], associationName: NAME, demoMode: true, demoLocked: true, demoDate: '2025-11-20', demoOffsetDays: 378 }
const offsetDays = () => Math.round((Date.now() - displayNow()) / DAY)

function mount() {
  const router = createMemoryRouter(routes, { initialEntries: ['/bills'] })
  render(<AuthProvider><RouterProvider router={router} /></AuthProvider>)
}
const answerConfig = () => act(async () => {
  state.waiting.splice(0).forEach((resolve) => resolve())
  await new Promise((r) => setTimeout(r, 20))
})

beforeEach(() => {
  state.mounts = 0
  state.waiting = []
  state.config = CONFIG
  localStorage.clear()
  setDemoOffsetDays(undefined)
})
afterEach(() => {
  cleanup()
  document.head.querySelectorAll('meta[name^="fv-demo-"]').forEach((m) => m.remove())
})

describe('dated demo: first paint from the page\'s own facts', () => {
  it('shows the marker and the welcome with no /config answer yet, and measures from the demo day', async () => {
    setMeta(FACTS)
    mount()
    expect(await screen.findByTestId('demo-marker')).toHaveTextContent('Legislative record as of November 20, 2025.')
    expect(await screen.findByRole('dialog')).toHaveTextContent("You're exploring the demo as Ada Quill, Research Lead at the fictional Great Plains Compact.")
    expect(offsetDays()).toBe(378)
  })

  it('does not remount the page when /config confirms the same offset', async () => {
    setMeta(FACTS)
    mount()
    await screen.findByText('bills page')
    await answerConfig()
    expect(screen.getByTestId('demo-marker')).toBeInTheDocument()
    expect(state.mounts).toBe(1)
  })

  it('lets /config win when it differs', async () => {
    setMeta(FACTS)
    state.config = { ...CONFIG, demoDate: '2026-01-15', demoOffsetDays: 321, associationName: 'Demo — Other Org' }
    mount()
    await screen.findByText('bills page')
    await answerConfig()
    await waitFor(() => expect(screen.getByTestId('demo-marker')).toHaveTextContent('January 15, 2026'))
    expect(screen.getByRole('dialog')).toHaveTextContent('Other Org')
    expect(offsetDays()).toBe(321)
    expect(state.mounts).toBe(2)
  })

  it('ignores tags that are not a real day and a whole offset', async () => {
    setMeta({ 'fv-demo-date': '2025-13-45', 'fv-demo-offset-days': 'x', 'fv-demo-org': NAME })
    mount()
    await screen.findByText('bills page')
    expect(screen.queryByTestId('demo-marker')).toBeNull()
  })
})

describe('no tags: today\'s behavior exactly', () => {
  it('shows no marker or welcome before /config, then the marker when config says dated, remounting once as before', async () => {
    mount()
    await screen.findByText('bills page')
    expect(screen.queryByTestId('demo-marker')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(offsetDays()).toBe(0)
    await answerConfig()
    await waitFor(() => expect(screen.getByTestId('demo-marker')).toBeInTheDocument())
    expect(state.mounts).toBe(2)
  })

  it('never remounts on an instance with no demo date', async () => {
    state.config = { states: [] }
    mount()
    await screen.findByText('bills page')
    await answerConfig()
    expect(state.mounts).toBe(1)
    expect(screen.queryByTestId('demo-marker')).toBeNull()
  })
})
