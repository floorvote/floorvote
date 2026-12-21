import { describe, it, expect, vi } from 'vitest'
import { createRef } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { AuthProvider } from '../context/AuthContext'
import { ConfigProvider } from '../context/ConfigContext'
import { SidebarRefreshProvider } from '../context/SidebarRefreshContext'
import { NotificationsProvider } from '../context/NotificationsContext'
import { FeedUnreadProvider } from '../context/FeedUnreadContext'


vi.mock('../lib/api', () => ({
  apiFetch: vi.fn(async (path: string) => {
    if (path === '/auth/me') {
      return {
        id: 'u1', email: 'a@b.c', name: 'A', role: 'admin', title: null,
        canVote: true, emailDigestEnabled: false, emailWeekAheadEnabled: false,
        lastSeenFeed: null, isLastOwner: false,
      }
    }
    if (path === '/config') {
      return { states: ['NJ'], modules: { 'waiting-for-vote': true, 'upcoming-hearings': true } }
    }
    if (path === '/notifications') return { unreadCount: 0 }
    if (path === '/stats') {
      return { billCount: 127, memberCount: 3, calendarUpcomingCount: 0, calendarUpcomingDays: 30, newMatchesCount: 5 }
    }
    if (path === '/stats/sidebar') {
      return {
        priorityBillCount: 3,
        unvotedPriorityCount: 2,
        upcomingHearings: [
          {
            hearingKey: 'h1', eventHash: 'e1', type: 'Hearing', date: '2026-08-01', time: '10:00',
            location: null, description: 'Budget hearing', bills: [],
          },
          {
            hearingKey: 'h2', eventHash: 'e2', type: 'Hearing', date: '2026-08-02', time: '10:00',
            location: null, description: 'Second hearing', bills: [],
          },
        ],
        priorityBills: [],
      }
    }
    if (path.startsWith('/feed')) return { latestEventAt: null, lastSeenFeed: null }
    return {}
  }),
  ApiError: class ApiError extends Error {
    status: number
    constructor(status: number, message: string) { super(message); this.status = status }
  },
}))

function renderSidebar(props: { isOpen: boolean; onOpen?: () => void; onClose?: () => void }) {
  const containerRef = createRef<HTMLElement>()
  const utils = render(
    <MemoryRouter initialEntries={['/']}>
      <AuthProvider>
        <ConfigProvider>
          <SidebarRefreshProvider>
            <NotificationsProvider>
              <FeedUnreadProvider>
                <Sidebar
                  isOpen={props.isOpen}
                  onOpen={props.onOpen ?? (() => {})}
                  onClose={props.onClose ?? (() => {})}
                  containerRef={containerRef}
                />
              </FeedUnreadProvider>
            </NotificationsProvider>
          </SidebarRefreshProvider>
        </ConfigProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
  return { ...utils, containerRef }
}

// The mobile drawer's open/close control is one tab on the drawer's right edge.
// Closed, the drawer is off-screen and the tab sits where the top bar's
// hamburger used to be; open, it slides out with the drawer and becomes the
// close button. It replaces the small × that sat beside the notifications bell.
describe('Sidebar mobile drawer edge tab', () => {
  it('closed: one tab labelled "Open menu", not expanded, that calls onOpen', async () => {
    const onOpen = vi.fn()
    const onClose = vi.fn()
    renderSidebar({ isOpen: false, onOpen, onClose })
    const tab = await screen.findByRole('button', { name: 'Open menu' })
    expect(tab.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(tab)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Close menu' })).toBeNull()
  })

  it('open: the same tab is labelled "Close menu", expanded, and calls onClose', async () => {
    const onOpen = vi.fn()
    const onClose = vi.fn()
    renderSidebar({ isOpen: true, onOpen, onClose })
    const tabs = await screen.findAllByRole('button', { name: 'Close menu' })
    expect(tabs).toHaveLength(1)
    expect(tabs[0].getAttribute('aria-expanded')).toBe('true')
    // Mounting already open fires the close-on-route-change effect once; only
    // the click's call matters here.
    onClose.mockClear()
    fireEvent.click(tabs[0])
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Open menu' })).toBeNull()
  })

  it('the tab controls the sidebar <aside> by id', async () => {
    const { container } = renderSidebar({ isOpen: false })
    const tab = await screen.findByRole('button', { name: 'Open menu' })
    const aside = container.querySelector('aside.sidebar')!
    expect(aside.id).not.toBe('')
    expect(tab.getAttribute('aria-controls')).toBe(aside.id)
  })

  it('the brand strip no longer has its own close button beside the bell', async () => {
    const { container } = renderSidebar({ isOpen: true })
    await screen.findByRole('button', { name: 'Close menu' })
    const brand = container.querySelector('.sidebar-brand')!
    expect(brand.querySelector('[aria-label="Close menu"]')).toBeNull()
    expect(container.querySelector('.sidebar-close-btn')).toBeNull()
  })

  // The tab must sit inside the focus-trap container, so keyboard users can
  // reach it while the drawer traps focus, but outside the <aside>, whose
  // mobile overflow-y: auto would clip anything poking past its right edge.
  it('the tab is inside the focus-trap container but outside the <aside>', async () => {
    const { container, containerRef } = renderSidebar({ isOpen: true })
    const tab = await screen.findByRole('button', { name: 'Close menu' })
    const aside = container.querySelector('aside.sidebar')!
    expect(containerRef.current).not.toBeNull()
    expect(containerRef.current!.contains(tab)).toBe(true)
    expect(containerRef.current!.contains(aside)).toBe(true)
    expect(aside.contains(tab)).toBe(false)
  })

  // Closed, the off-screen <aside> is still in the tab order and the
  // accessibility tree, so the toggle must come before it: otherwise keyboard
  // and screen-reader users reach "Open menu" only after every sidebar link.
  it('the tab comes before the <aside> in document order', async () => {
    const { container } = renderSidebar({ isOpen: false })
    const tab = await screen.findByRole('button', { name: 'Open menu' })
    const aside = container.querySelector('aside.sidebar')!
    expect(tab.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  // The sidebar's 1px light right border used to run down beside the navy
  // brand strip too: a pale seam on desktop, and on mobile a line between the
  // strip and the edge tab. The strip now paints over the border.
  it('the navy brand strip covers the sidebar\'s right border', async () => {
    const { container } = renderSidebar({ isOpen: false })
    await screen.findByRole('button', { name: 'Open menu' })
    const brand = container.querySelector('.sidebar-brand') as HTMLElement
    expect(brand.style.marginRight).toBe('-1px')
    expect(brand.style.position).toBe('relative')
  })
})
