import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { AuthProvider } from '../context/AuthContext'
import { ConfigProvider } from '../context/ConfigContext'
import { SidebarRefreshProvider } from '../context/SidebarRefreshContext'
import { NotificationsProvider } from '../context/NotificationsContext'
import { FeedUnreadProvider } from '../context/FeedUnreadContext'

const hoisted = vi.hoisted(() => ({
  role: 'member' as 'member' | 'admin',
  links: [] as { label: string; url: string }[],
}))

vi.mock('../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false }),
}))

vi.mock('../lib/api', () => ({
  apiFetch: vi.fn(async (path: string) => {
    if (path === '/auth/me') {
      return {
        id: 'u1', email: 'a@b.c', name: 'A', role: hoisted.role, title: null,
        canVote: true, emailDigestEnabled: false, emailWeekAheadEnabled: false,
        lastSeenFeed: null, isLastOwner: false,
      }
    }
    if (path === '/config') {
      return { states: ['NJ'], modules: {}, sidebarLinks: hoisted.links }
    }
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

function renderSidebar() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <AuthProvider>
        <ConfigProvider>
          <SidebarRefreshProvider>
            <NotificationsProvider>
              <FeedUnreadProvider>
                <Sidebar isOpen={false} onClose={() => {}} />
              </FeedUnreadProvider>
            </NotificationsProvider>
          </SidebarRefreshProvider>
        </ConfigProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
}

const two = [
  { label: 'Team guide', url: 'https://example.org/guide' },
  { label: 'Shared folder', url: 'https://example.org/folder' },
]

beforeEach(() => {
  hoisted.role = 'member'
  hoisted.links = []
})

describe('Sidebar links', () => {
  it('renders each link in order, opening in a new tab without an opener', async () => {
    hoisted.links = two
    hoisted.role = 'admin'
    renderSidebar()
    const list = await screen.findByRole('list', { name: 'Team links' })
    const links = within(list).getAllByRole('link')
    expect(links.map(a => a.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Team guide'), expect.stringContaining('Shared folder')]))
    expect(links[0]).toHaveTextContent('Team guide')
    expect(links[1]).toHaveTextContent('Shared folder')
    for (const [i, a] of links.entries()) {
      expect(a).toHaveAttribute('href', two[i].url)
      expect(a).toHaveAttribute('target', '_blank')
      expect(a.getAttribute('rel')).toContain('noopener')
    }
  })

  it('sits after the widget region and "Customize widgets"', async () => {
    hoisted.links = two
    hoisted.role = 'admin'
    renderSidebar()
    const list = await screen.findByRole('list', { name: 'Team links' })
    const customize = await screen.findByRole('button', { name: /customize widgets/i })
    expect(customize.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const guide = within(list).getAllByRole('link')[0]
    const stats = await screen.findByText(/members?$/)
    expect(guide.compareDocumentPosition(stats) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows a member the links above their own section', async () => {
    hoisted.links = two
    renderSidebar()
    const list = await screen.findByRole('list', { name: 'Team links' })
    expect(screen.queryByRole('button', { name: /customize widgets/i })).not.toBeInTheDocument()
    const logout = await screen.findByRole('button', { name: /log out/i })
    expect(list.compareDocumentPosition(logout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('puts a full-width rule above each link, in the profile border color', async () => {
    hoisted.links = two
    renderSidebar()
    const list = await screen.findByRole('list', { name: 'Team links' })
    const rules = screen.getAllByTestId('sidebar-link-rule')
    expect(rules).toHaveLength(2)
    for (const [i, rule] of rules.entries()) {
      expect(list.children[i]).toContainElement(rule)
      expect(rule.style.borderTop).toContain('var(--fv-border-default)')
      expect(rule.style.margin || '0').not.toMatch(/[1-9]/)
      expect(list.parentElement!.style.margin).not.toMatch(/[1-9]/)
    }
  })

  it('renders no list and no rule with no links', async () => {
    renderSidebar()
    await screen.findByRole('button', { name: /log out/i })
    expect(screen.queryByRole('list', { name: 'Team links' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-link-rule')).not.toBeInTheDocument()
  })
})
