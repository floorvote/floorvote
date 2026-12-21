import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { AuthProvider } from '../context/AuthContext'
import { ConfigProvider } from '../context/ConfigContext'
import { SidebarRefreshProvider } from '../context/SidebarRefreshContext'
import { NotificationsProvider } from '../context/NotificationsContext'
import { FeedUnreadProvider } from '../context/FeedUnreadContext'

// Whether the mocked vote endpoint should reject, to exercise the rollback path.
// `role` lets the priority-change test render as an admin (CompactPrioritySelect
// only renders for admins; members see a read-only PriorityChip instead).
const hoisted = vi.hoisted(() => ({ voteShouldFail: false, role: 'admin' as 'member' | 'admin' }))

const priorityBill = {
  id: 'bill-1',
  billNumber: 'SB123',
  sessionSlug: 'session-1',
  state: 'NJ',
  title: 'A test bill',
  summary: null,
  priority: 'high' as const,
  myVote: null,
  isDraft: false,
  yearStart: 2026,
  yearEnd: 2026,
  sessionCurrent: false as boolean | null,
}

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
      return { states: ['NJ'], modules: { 'waiting-for-vote': true } }
    }
    if (path === '/notifications') return { unreadCount: 0 }
    if (path === '/stats') {
      return { billCount: 10, memberCount: 3, calendarUpcomingCount: 0, calendarUpcomingDays: 30 }
    }
    if (path === '/stats/sidebar') {
      return {
        priorityBillCount: 1,
        unvotedPriorityCount: 1,
        upcomingHearings: [],
        priorityBills: [priorityBill],
      }
    }
    if (path.startsWith('/feed')) return { latestEventAt: null, lastSeenFeed: null }
    if (/\/bills\/.*\/votes$/.test(path)) {
      if (hoisted.voteShouldFail) throw new Error('vote failed')
      return {}
    }
    if (/\/bills\/.*\/priority$/.test(path)) {
      return { priority: 'low' }
    }
    return {}
  }),
  ApiError: class ApiError extends Error {
    status: number
    constructor(status: number, message: string) { super(message); this.status = status }
  },
}))

// Renders the Sidebar inside a `#root` div appended to document.body — mirroring
// the real app shell (see main.tsx) — so tests can assert the live region's
// position relative to `#root`, and simulate `#root` being inerted/aria-hidden
// the way useFocusTrap does while an overlay (e.g. a Picker/PopPanel) is open.
function renderSidebar() {
  const root = document.createElement('div')
  root.id = 'root'
  document.body.appendChild(root)
  const rendered = render(
    <MemoryRouter initialEntries={['/']}>
      <AuthProvider>
        <ConfigProvider>
          <SidebarRefreshProvider>
            <NotificationsProvider>
              <FeedUnreadProvider>
                <Sidebar onOpen={() => {}} isOpen={false} onClose={() => {}} />
              </FeedUnreadProvider>
            </NotificationsProvider>
          </SidebarRefreshProvider>
        </ConfigProvider>
      </AuthProvider>
    </MemoryRouter>,
    { container: root },
  )
  return { root, ...rendered }
}

// The sidebar's priority control passes its bill's flag (#1209): the control's own behavior is tested in
// CompactPrioritySelect.test.tsx.
let confirmMock: ReturnType<typeof vi.spyOn>
beforeEach(() => { priorityBill.sessionCurrent = false; confirmMock = vi.spyOn(window, 'confirm').mockReturnValue(false) })
afterEach(() => confirmMock.mockRestore())

describe('Sidebar priority warning (#1209)', () => {
  it('asks before changing the priority of a bill from a session that has ended', async () => {
    const { root } = renderSidebar()
    const select = await screen.findByRole('combobox', { name: /priority/i })
    fireEvent.change(select, { target: { value: 'low' } })
    expect(confirmMock).toHaveBeenCalledWith('This bill is from the 2026 session, which has ended. Set its priority anyway?')
    expect((select as HTMLSelectElement).value).toBe('high')
    root.remove()
  })

  it('does not ask for a bill from a current session', async () => {
    priorityBill.sessionCurrent = true
    const { root } = renderSidebar()
    const select = await screen.findByRole('combobox', { name: /priority/i })
    fireEvent.change(select, { target: { value: 'low' } })
    expect(confirmMock).not.toHaveBeenCalled()
    root.remove()
  })
})
