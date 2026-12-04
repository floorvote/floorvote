import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../lib/api', () => ({
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(public status: number, message: string) { super(message) }
  },
}))

import { apiFetch } from '../lib/api'
const mockFetch = vi.mocked(apiFetch)

import { AuthProvider } from './AuthContext'
import { ConfigProvider } from './ConfigContext'
import { DemoProvider } from './DemoContext'
import { FeedUnreadProvider, useFeedUnread } from './FeedUnreadContext'
import { readFeedSeenAt } from '../lib/demoReadState'
import { feedTsToEpoch, setDemoOffsetDays } from '../lib/time'

// Real providers, so the order the two /config answers and the poll land in is the app's own.
const OFFSET_DAYS = 272
const USER = {
  id: 'demo-user', email: 'demo@example.com', name: 'Demo', role: 'admin',
  title: null, canVote: true, emailDigestEnabled: true,
  lastSeenFeed: '2020-01-01 00:00:00',
}

function Probe() {
  const { hasUnread, initialized, markSeen } = useFeedUnread()
  return (
    <div>
      <span data-testid="initialized">{String(initialized)}</span>
      <span data-testid="hasUnread">{String(hasUnread)}</span>
      <button onClick={() => { void markSeen() }}>seen</button>
    </div>
  )
}

function App() {
  return (
    <AuthProvider>
      <ConfigProvider>
        <DemoProvider>
          <FeedUnreadProvider>
            <Probe />
          </FeedUnreadProvider>
        </DemoProvider>
      </ConfigProvider>
    </AuthProvider>
  )
}

const unread = () => screen.getByTestId('hasUnread').textContent
const configBody = { demoMode: true, demoLocked: true, demoResetAt: 'epoch-1', demoOffsetDays: OFFSET_DAYS }

type Gate = { promise: Promise<void>; open: () => void }
function gate(): Gate {
  let open!: () => void
  const promise = new Promise<void>((r) => { open = r })
  return { promise, open }
}

beforeEach(() => {
  localStorage.clear()
  vi.resetAllMocks()
  setDemoOffsetDays(undefined)
})
afterEach(() => setDemoOffsetDays(undefined))

describe('FeedUnreadContext on a dated demo, real providers', () => {
  it('stamps the demo clock even when DemoProvider hears /config before ConfigProvider does', async () => {
    // React runs the child's effect first, so DemoProvider's /config is call 1 and ConfigProvider's
    // is call 2. Hold the second: DemoProvider hears first, as it does in the app.
    const first = gate()
    let configCalls = 0
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/auth/me') return { ...USER }
      if (path === '/config') {
        configCalls += 1
        if (configCalls === 2) await first.promise // ConfigProvider's request
        return { ...configBody }
      }
      if (path.startsWith('/feed?')) return { latestEventAt: '2020-06-01 00:00:00', lastSeenFeed: USER.lastSeenFeed, events: [], total: 0 }
      throw new Error('unexpected path: ' + path)
    })
    render(<App />)
    await waitFor(() => expect(screen.getByTestId('initialized').textContent).toBe('true'))
    await userEvent.click(screen.getByText('seen'))
    const stored = readFeedSeenAt('epoch-1')
    expect(stored).not.toBeNull()
    // The real clock is 272 days later than the demo's now.
    expect(Math.abs(feedTsToEpoch(stored!) - (Date.now() - OFFSET_DAYS * 86400_000))).toBeLessThan(60_000)
    await act(async () => { first.open() })
  })

  it('keeps the dot dark on the first Feed visit when the poll lands after markSeen and a row is later than the clock', async () => {
    const later = new Date(Date.now() - OFFSET_DAYS * 86400_000 + 3 * 3600_000).toISOString()
    const poll = gate()
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/auth/me') return { ...USER }
      if (path === '/config') return { ...configBody }
      if (path.startsWith('/feed?')) {
        await poll.promise
        return { latestEventAt: later, lastSeenFeed: USER.lastSeenFeed, events: [], total: 0 }
      }
      throw new Error('unexpected path: ' + path)
    })
    render(<App />)
    await waitFor(() => expect(screen.getByTestId('initialized').textContent).toBe('true'))
    await userEvent.click(screen.getByText('seen'))
    await act(async () => { poll.open() })
    await waitFor(() => expect(mockFetch.mock.calls.filter(([p]) => String(p).startsWith('/feed?')).length).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 50))
    expect(unread()).toBe('false')
  })
})
