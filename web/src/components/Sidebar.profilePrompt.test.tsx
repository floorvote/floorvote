import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { AuthProvider } from '../context/AuthContext'
import { ConfigProvider } from '../context/ConfigContext'
import { SidebarRefreshProvider } from '../context/SidebarRefreshContext'
import { NotificationsProvider } from '../context/NotificationsContext'
import { FeedUnreadProvider } from '../context/FeedUnreadContext'

const hoisted = vi.hoisted(() => ({
  me: {} as Record<string, unknown>,
  patches: [] as unknown[],
}))

vi.mock('../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false }),
}))

vi.mock('../lib/api', () => ({
  apiFetch: vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/auth/me') {
      return {
        id: 'u1', email: 'a@b.c', name: '', role: 'member', title: null,
        canVote: true, emailDigestEnabled: false, emailWeekAheadEnabled: false,
        lastSeenFeed: null, isLastOwner: false, profilePromptDismissed: false,
        ...hoisted.me,
      }
    }
    if (path === '/users/me' && init?.method === 'PATCH') {
      hoisted.patches.push(JSON.parse(String(init.body)))
      return {}
    }
    if (path === '/config') return { states: ['NJ'], modules: {}, sidebarLinks: [] }
    if (path === '/notifications') return { unreadCount: 0, notifications: [] }
    if (path === '/stats') return { billCount: 10, memberCount: 3, calendarUpcomingCount: 0, calendarUpcomingDays: 30 }
    if (path === '/stats/sidebar') return { priorityBillCount: 0, unvotedPriorityCount: 0, upcomingHearings: [], priorityBills: [] }
    if (path.startsWith('/feed')) return { latestEventAt: null, lastSeenFeed: null }
    return {}
  }),
  ApiError: class ApiError extends Error {
    status: number
    constructor(status: number, message: string) { super(message); this.status = status }
  },
}))

function Where() {
  const loc = useLocation()
  return <div data-testid="where">{loc.pathname}|{JSON.stringify(loc.state)}</div>
}

function renderSidebar() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <AuthProvider>
        <ConfigProvider>
          <SidebarRefreshProvider>
            <NotificationsProvider>
              <FeedUnreadProvider>
                <Sidebar onOpen={() => {}} isOpen={false} onClose={() => {}} />
                <Routes><Route path="*" element={<Where />} /></Routes>
              </FeedUnreadProvider>
            </NotificationsProvider>
          </SidebarRefreshProvider>
        </ConfigProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  hoisted.me = {}
  hoisted.patches = []
})

describe('Sidebar profile prompt', () => {
  it('asks for both when the member has no name and no title', async () => {
    renderSidebar()
    expect(await screen.findByText('Add your name and title')).toBeInTheDocument()
  })

  it('asks only for the title when the name is set', async () => {
    hoisted.me = { name: 'Ada' }
    renderSidebar()
    expect(await screen.findByText('Add your title')).toBeInTheDocument()
  })

  it('asks only for the name when the title is set', async () => {
    hoisted.me = { title: 'Clerk' }
    renderSidebar()
    expect(await screen.findByText('Add your name')).toBeInTheDocument()
  })

  it('shows nothing when both are set', async () => {
    hoisted.me = { name: 'Ada', title: 'Clerk' }
    renderSidebar()
    await screen.findByText(/3 members/)
    expect(screen.queryByRole('button', { name: /Add name and title/ })).toBeNull()
  })

  it('shows nothing to a superadmin with both missing', async () => {
    hoisted.me = { isSuperadmin: true }
    renderSidebar()
    await screen.findByText(/3 members/)
    expect(screen.queryByRole('button', { name: /Add name and title/ })).toBeNull()
  })

  it('shows nothing once dismissed', async () => {
    hoisted.me = { profilePromptDismissed: true }
    renderSidebar()
    await screen.findByText(/3 members/)
    expect(screen.queryByRole('button', { name: /Add name and title/ })).toBeNull()
  })

  it('opens the Account page focused on the first empty field', async () => {
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add name and title…' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/account|{"focusField":"name"}'))
  })

  it('focuses the title when only the title is missing', async () => {
    hoisted.me = { name: 'Ada' }
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add name and title…' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/account|{"focusField":"title"}'))
  })

  it('sends the dismissal and hides the card on Dismiss', async () => {
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText('Add your name and title')).toBeNull())
    expect(hoisted.patches).toEqual([{ profilePromptDismissed: true }])
  })
})
