import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const demoState = vi.hoisted(() => ({
  demoMode: true, demoLocked: true, settled: true, demoResetAt: 'epoch-1' as string | undefined,
}))
vi.mock('./DemoContext', () => ({ useDemo: () => ({ ...demoState }) }))

vi.mock('../lib/api', () => ({
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(public status: number, message: string) { super(message) }
  },
}))

import { apiFetch } from '../lib/api'
const mockFetch = vi.mocked(apiFetch)

import { AuthProvider } from './AuthContext'
import { FeedUnreadProvider, useFeedUnread } from './FeedUnreadContext'
import { readFeedSeenAt } from '../lib/demoReadState'
import { displayNow, feedTsToEpoch, setDemoOffsetDays } from '../lib/time'

// This row's last_seen_feed is earlier than the latest event, so a fresh browser starts with a lit dot.
const USER = {
  id: 'demo-user', email: 'demo@example.com', name: 'Demo', role: 'admin',
  title: null, canVote: true, emailDigestEnabled: true,
  lastSeenFeed: '2020-01-01 00:00:00',
}
const LATEST_EVENT_AT = '2020-06-01 00:00:00'

function Probe() {
  const { hasUnread, lastSeenFeed, initialized, markSeen } = useFeedUnread()
  return (
    <div>
      <span data-testid="initialized">{String(initialized)}</span>
      <span data-testid="hasUnread">{String(hasUnread)}</span>
      <span data-testid="lastSeen">{String(lastSeenFeed)}</span>
      <button onClick={() => { void markSeen() }}>seen</button>
    </div>
  )
}

function Browser() {
  return (
    <AuthProvider>
      <FeedUnreadProvider>
        <Probe />
      </FeedUnreadProvider>
    </AuthProvider>
  )
}

const posts = () => mockFetch.mock.calls.filter(([p]) => p === '/feed/seen')
const unread = () => screen.getByTestId('hasUnread').textContent

beforeEach(() => {
  localStorage.clear()
  demoState.demoMode = true
  demoState.settled = true
  demoState.demoResetAt = 'epoch-1'
  vi.resetAllMocks()
  mockFetch.mockImplementation(async (path: string) => {
    if (path === '/auth/me') return { ...USER }
    if (path.startsWith('/feed?')) return { latestEventAt: LATEST_EVENT_AT, lastSeenFeed: USER.lastSeenFeed, events: [], total: 0 }
    if (path === '/feed/seen') return null
    throw new Error('unexpected path: ' + path)
  })
})

describe('FeedUnreadContext on a demo: seen marker is per browser', () => {
  it('stamps the marker with the demo clock on a dated demo, so a later demo-time event relights the dot', async () => {
    setDemoOffsetDays(272)
    try {
      render(<Browser />)
      await waitFor(() => expect(unread()).toBe('true'))
      await userEvent.click(screen.getByText('seen'))
      await waitFor(() => expect(unread()).toBe('false'))
      const stored = readFeedSeenAt('epoch-1')
      expect(stored).not.toBeNull()
      expect(Math.abs(feedTsToEpoch(stored!) - displayNow())).toBeLessThan(60_000)
    } finally {
      setDemoOffsetDays(undefined)
    }
  })

  it('marking seen in one browser leaves a second fresh browser with the seeded dot', async () => {
    const first = render(<Browser />)
    await waitFor(() => expect(unread()).toBe('true'))
    await userEvent.click(screen.getByText('seen'))
    await waitFor(() => expect(unread()).toBe('false'))
    first.unmount()

    // A second visitor: same shared demo-user row, empty localStorage.
    localStorage.clear()
    render(<Browser />)
    await waitFor(() => expect(screen.getByTestId('initialized').textContent).toBe('true'))
    await waitFor(() => expect(unread()).toBe('true'))
    expect(screen.getByTestId('lastSeen').textContent).toBe(USER.lastSeenFeed)
  })

  it('keeps the dot cleared for the same browser across a remount', async () => {
    const first = render(<Browser />)
    await waitFor(() => expect(unread()).toBe('true'))
    await userEvent.click(screen.getByText('seen'))
    await waitFor(() => expect(unread()).toBe('false'))
    first.unmount()

    render(<Browser />)
    await waitFor(() => expect(screen.getByTestId('initialized').textContent).toBe('true'))
    await waitFor(() => expect(unread()).toBe('false'))
  })

  it('ignores a marker stored under an earlier reset epoch', async () => {
    const first = render(<Browser />)
    await waitFor(() => expect(unread()).toBe('true'))
    await userEvent.click(screen.getByText('seen'))
    await waitFor(() => expect(unread()).toBe('false'))
    first.unmount()

    demoState.demoResetAt = 'epoch-2'
    render(<Browser />)
    await waitFor(() => expect(screen.getByTestId('initialized').textContent).toBe('true'))
    await waitFor(() => expect(unread()).toBe('true'))
  })

  it('works under the sentinel when the instance has no epoch yet', async () => {
    demoState.demoResetAt = undefined
    render(<Browser />)
    await waitFor(() => expect(unread()).toBe('true'))
    await userEvent.click(screen.getByText('seen'))
    await waitFor(() => expect(unread()).toBe('false'))
  })

  it('does not ask the server to mark the shared row seen', async () => {
    render(<Browser />)
    await waitFor(() => expect(unread()).toBe('true'))
    await userEvent.click(screen.getByText('seen'))
    await waitFor(() => expect(unread()).toBe('false'))
    expect(posts()).toHaveLength(0)
  })

  it('does not let the poll adopt a newer server value over this browser', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/auth/me') return { ...USER }
      if (path.startsWith('/feed?')) return { latestEventAt: LATEST_EVENT_AT, lastSeenFeed: '2020-07-01 00:00:00', events: [], total: 0 }
      throw new Error('unexpected path: ' + path)
    })
    render(<Browser />)
    await waitFor(() => expect(screen.getByTestId('initialized').textContent).toBe('true'))
    await waitFor(() => expect(mockFetch.mock.calls.some(([p]) => String(p).startsWith('/feed?'))).toBe(true))
    await new Promise((r) => setTimeout(r, 50))
    expect(unread()).toBe('true')
  })

  it('waits for /config before it is initialized, so Feed cannot mark seen on the server first', async () => {
    demoState.settled = false
    render(<Browser />)
    await waitFor(() => expect(mockFetch.mock.calls.some(([p]) => p === '/auth/me')).toBe(true))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByTestId('initialized').textContent).toBe('false')
  })
})

describe('FeedUnreadContext off a demo: server path unchanged', () => {
  it('still posts /feed/seen and ignores any stored demo marker', async () => {
    demoState.demoMode = false
    localStorage.setItem('floorvote:demo:feedSeenAt', JSON.stringify({ epoch: 'epoch-1', at: '2030-01-01T00:00:00.000Z' }))
    render(<Browser />)
    await waitFor(() => expect(unread()).toBe('true'))
    await userEvent.click(screen.getByText('seen'))
    await waitFor(() => expect(unread()).toBe('false'))
    expect(posts()).toHaveLength(1)
    expect(localStorage.getItem('floorvote:demo:feedSeenAt')).toContain('2030-01-01')
  })
})
