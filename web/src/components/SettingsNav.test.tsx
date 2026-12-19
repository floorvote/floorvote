import { describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SettingsNav } from './SettingsNav'
import * as AuthContext from '../context/AuthContext'
import { ConfigContext, type AppConfig } from '../context/ConfigContext'

function mockAdminUser() {
  vi.spyOn(AuthContext, 'useAuth').mockReturnValue({
    user: { id: '1', email: 'a@b.com', name: 'Admin', role: 'admin', title: null, canVote: true, emailDigestEnabled: true, emailDigestMatchesEnabled: true, emailWeekAheadEnabled: true, emailRepliesEnabled: true, lastSeenFeed: null, isLastOwner: false, termsAcceptanceRequired: false, termsAcceptanceKind: 'existing_member' as const },
    loading: false,
    authError: false,
    authProgress: { current: null },
    setTitle: vi.fn(),
    setName: vi.fn(),
    setEmailDigestEnabled: vi.fn(), setEmailDigestMatchesEnabled: vi.fn(), setEmailDigestWeeklyDay: vi.fn(), setEmailRepliesEnabled: vi.fn(), setEmailWeekAheadEnabled: vi.fn(),
    setLastSeenFeed: vi.fn(), setProfilePromptDismissed: vi.fn(),
    setTermsAccepted: vi.fn(),
    clearUser: vi.fn(),
  })
}

// jsdom never lays out real scroll metrics (scrollWidth/clientWidth always read
// 0), so scroll-affordance behavior has to be driven by stubbing those
// read-only layout properties directly on the nav element.
function stubScrollMetrics(nav: HTMLElement, { scrollWidth, clientWidth, scrollLeft }: { scrollWidth: number; clientWidth: number; scrollLeft: number }) {
  Object.defineProperty(nav, 'scrollWidth', { value: scrollWidth, configurable: true })
  Object.defineProperty(nav, 'clientWidth', { value: clientWidth, configurable: true })
  Object.defineProperty(nav, 'scrollLeft', { value: scrollLeft, configurable: true, writable: true })
}

describe('SettingsNav', () => {
  it('shows a Notifications tab and no Modules tab', () => {
    vi.spyOn(AuthContext, 'useAuth').mockReturnValue({
      user: { id: '1', email: 'a@b.com', name: 'Admin', role: 'admin', title: null, canVote: true, emailDigestEnabled: true, emailDigestMatchesEnabled: true, emailWeekAheadEnabled: true, emailRepliesEnabled: true, lastSeenFeed: null, isLastOwner: false, termsAcceptanceRequired: false, termsAcceptanceKind: 'existing_member' as const },
      loading: false,
      authError: false,
      authProgress: { current: null },
      setTitle: vi.fn(),
      setName: vi.fn(),
      setEmailDigestEnabled: vi.fn(), setEmailDigestMatchesEnabled: vi.fn(), setEmailDigestWeeklyDay: vi.fn(), setEmailRepliesEnabled: vi.fn(), setEmailWeekAheadEnabled: vi.fn(),
      setLastSeenFeed: vi.fn(), setProfilePromptDismissed: vi.fn(),
    setTermsAccepted: vi.fn(),
    clearUser: vi.fn(),
    })
    render(<MemoryRouter><SettingsNav /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'Notifications' })).toHaveAttribute('href', '/notifications')
    expect(screen.queryByRole('link', { name: 'Modules' })).not.toBeInTheDocument()
  })

  it('orders admin tabs Account, Notifications, Config, Members and drops the pipe divider', () => {
    vi.spyOn(AuthContext, 'useAuth').mockReturnValue({
      user: { id: '1', email: 'a@b.com', name: 'Admin', role: 'admin', title: null, canVote: true, emailDigestEnabled: true, emailDigestMatchesEnabled: true, emailWeekAheadEnabled: true, emailRepliesEnabled: true, lastSeenFeed: null, isLastOwner: false, termsAcceptanceRequired: false, termsAcceptanceKind: 'existing_member' as const },
      loading: false,
      authError: false,
      authProgress: { current: null },
      setTitle: vi.fn(),
      setName: vi.fn(),
      setEmailDigestEnabled: vi.fn(), setEmailDigestMatchesEnabled: vi.fn(), setEmailDigestWeeklyDay: vi.fn(), setEmailRepliesEnabled: vi.fn(), setEmailWeekAheadEnabled: vi.fn(),
      setLastSeenFeed: vi.fn(), setProfilePromptDismissed: vi.fn(),
    setTermsAccepted: vi.fn(),
    clearUser: vi.fn(),
    })
    const { container } = render(<MemoryRouter><SettingsNav /></MemoryRouter>)

    const links = screen.getAllByRole('link')
    expect(links.map((el) => el.textContent)).toEqual([
      'Account',
      'Notifications',
      'Config',
      'Members',
    ])

    // Drafts are created and found on the Bills page now; Settings has no tab for them.
    expect(screen.queryByRole('link', { name: 'Draft bills' })).not.toBeInTheDocument()
    expect(container.querySelector('a[href*="draft"]')).toBeNull()

    // The vertical pipe divider before "Admin" has been removed.
    const nav = container.querySelector('nav.settings-nav')
    const pipe = Array.from(nav?.children ?? []).find(
      (el) => el.tagName === 'DIV' && (el as HTMLElement).style.width === '1px',
    )
    expect(pipe).toBeUndefined()
  })

  it('locks vertical scroll on the tab row so only horizontal scrolling is possible', () => {
    mockAdminUser()
    const { container } = render(<MemoryRouter><SettingsNav /></MemoryRouter>)
    const nav = container.querySelector('nav.settings-nav') as HTMLElement

    // overflow-x stays scrollable; overflow-y must NOT be 'auto' (or 'visible',
    // which the CSS spec would force to 'auto' anyway) — otherwise a non-visible
    // overflow-x forces a scrollable overflow-y too, letting the row scroll
    // vertically as well as horizontally.
    expect(nav.style.overflowX).toBe('auto')
    expect(['hidden', 'clip']).toContain(nav.style.overflowY)

    // overflow-clip-margin is a no-op under overflow-y: hidden — it only takes
    // effect for 'clip' — so this only guards the ring when 'clip' is in use.
    // Pins the margin to a real, static inline style so a future swap to
    // 'hidden', or a shrunk/removed margin, fails a test instead of silently
    // re-clipping the focused tab's outline ring (2px + 2px offset = 4px).
    if (nav.style.overflowY === 'clip') {
      expect(parseFloat(nav.style.overflowClipMargin)).toBeGreaterThanOrEqual(4)
    }
  })

  it('shows a right-edge fade when the tab row overflows and there is more to scroll', () => {
    mockAdminUser()
    const { container } = render(<MemoryRouter><SettingsNav /></MemoryRouter>)
    const nav = container.querySelector('nav.settings-nav') as HTMLElement
    const rightFade = container.querySelector('[data-testid="settings-nav-fade-right"]') as HTMLElement

    // Desktop-like: no overflow at all — fade absent.
    act(() => {
      stubScrollMetrics(nav, { scrollWidth: 400, clientWidth: 400, scrollLeft: 0 })
      fireEvent.scroll(nav)
    })
    expect(rightFade.style.opacity).toBe('0')

    // Overflowing and scrolled to the start — more content to the right.
    act(() => {
      stubScrollMetrics(nav, { scrollWidth: 600, clientWidth: 400, scrollLeft: 0 })
      fireEvent.scroll(nav)
    })
    expect(rightFade.style.opacity).toBe('1')

    // Scrolled all the way to the end — right fade hides.
    act(() => {
      stubScrollMetrics(nav, { scrollWidth: 600, clientWidth: 400, scrollLeft: 200 })
      fireEvent.scroll(nav)
    })
    expect(rightFade.style.opacity).toBe('0')
  })

  it('shows a left-edge fade only once the tab row has scrolled away from the start', () => {
    mockAdminUser()
    const { container } = render(<MemoryRouter><SettingsNav /></MemoryRouter>)
    const nav = container.querySelector('nav.settings-nav') as HTMLElement
    const leftFade = container.querySelector('[data-testid="settings-nav-fade-left"]') as HTMLElement

    act(() => {
      stubScrollMetrics(nav, { scrollWidth: 600, clientWidth: 400, scrollLeft: 0 })
      fireEvent.scroll(nav)
    })
    expect(leftFade.style.opacity).toBe('0')

    act(() => {
      stubScrollMetrics(nav, { scrollWidth: 600, clientWidth: 400, scrollLeft: 120 })
      fireEvent.scroll(nav)
    })
    expect(leftFade.style.opacity).toBe('1')
  })

  it('does not let the fade overlays intercept tab clicks', () => {
    mockAdminUser()
    const { container } = render(<MemoryRouter><SettingsNav /></MemoryRouter>)
    const rightFade = container.querySelector('[data-testid="settings-nav-fade-right"]') as HTMLElement
    const leftFade = container.querySelector('[data-testid="settings-nav-fade-left"]') as HTMLElement

    expect(rightFade.style.pointerEvents).toBe('none')
    expect(leftFade.style.pointerEvents).toBe('none')
    expect(rightFade.getAttribute('aria-hidden')).toBe('true')
    expect(leftFade.getAttribute('aria-hidden')).toBe('true')
  })

  it('has no Calendar events tab, with or without a covered state that publishes its own calendar (#420: the choice moved to the Calendar page)', () => {
    mockAdminUser()
    const withCapabilities = (capabilities: AppConfig['capabilities']) => (
      <ConfigContext value={{ config: { states: ['DC', 'MD'], capabilities }, multiState: true, loading: false }}>
        <MemoryRouter><SettingsNav /></MemoryRouter>
      </ConfigContext>
    )
    const { rerender } = render(withCapabilities({ MD: { bodyEvents: false, deadlines: true } }))
    expect(screen.queryByRole('link', { name: 'Calendar events' })).not.toBeInTheDocument()
    rerender(withCapabilities({ DC: { bodyEvents: true, deadlines: true } }))
    expect(screen.queryByRole('link', { name: 'Calendar events' })).not.toBeInTheDocument()
    expect(document.querySelector('a[href="/admin/calendar-events"]')).toBeNull()
    // The rest of the tabs are as they were.
    expect(screen.getAllByRole('link').map(a => a.textContent)).toEqual(['Account', 'Notifications', 'Config', 'Members'])
  })
  describe('Notifications tab', () => {
    function renderAs(role: 'admin' | 'member', orgNoun: string | undefined, path = '/account') {
      vi.spyOn(AuthContext, 'useAuth').mockReturnValue({
        user: { id: '2', email: 'm@b.com', name: 'Someone', role, title: null, canVote: true, emailDigestEnabled: true, emailDigestMatchesEnabled: true, emailWeekAheadEnabled: true, emailRepliesEnabled: true, lastSeenFeed: null, isLastOwner: false, termsAcceptanceRequired: false, termsAcceptanceKind: 'existing_member' as const },
        loading: false, authError: false, authProgress: { current: null },
        setTitle: vi.fn(), setName: vi.fn(),
        setEmailDigestEnabled: vi.fn(), setEmailDigestMatchesEnabled: vi.fn(), setEmailDigestWeeklyDay: vi.fn(), setEmailRepliesEnabled: vi.fn(), setEmailWeekAheadEnabled: vi.fn(),
        setLastSeenFeed: vi.fn(), setProfilePromptDismissed: vi.fn(), setTermsAccepted: vi.fn(), clearUser: vi.fn(),
      })
      return render(
        <ConfigContext value={{ config: { states: ['DC'], ...(orgNoun === undefined ? {} : { orgNoun }) }, multiState: false, loading: false }}>
          <MemoryRouter initialEntries={[path]}><SettingsNav /></MemoryRouter>
        </ConfigContext>,
      )
    }

    it('shows every member a Notifications tab after Account', () => {
      renderAs('member', 'association')
      expect(screen.getAllByRole('link').map((el) => el.textContent)).toEqual(['Account', 'Notifications'])
      expect(screen.getByRole('link', { name: 'Notifications' })).toHaveAttribute('href', '/notifications')
    })

    it('shows an admin the Notifications tab before the admin tabs, with no "{org noun} notifications" tab', () => {
      renderAs('admin', 'association')
      expect(screen.getAllByRole('link').map((el) => el.textContent)).toEqual(['Account', 'Notifications', 'Config', 'Members'])
      expect(screen.queryByRole('link', { name: /association notifications/i })).not.toBeInTheDocument()
      expect(document.querySelector('a[href="/admin/notifications"]')).toBeNull()
    })

    it('keeps the tab named "Notifications" whatever the org noun is', () => {
      renderAs('admin', 'coalition')
      expect(screen.getByRole('link', { name: 'Notifications' })).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: /coalition/i })).not.toBeInTheDocument()
    })

    it('marks the tab current at /notifications', () => {
      renderAs('member', undefined, '/notifications')
      expect(screen.getByRole('link', { name: 'Notifications' })).toHaveAttribute('aria-current', 'page')
      expect(screen.getByRole('link', { name: 'Account' })).not.toHaveAttribute('aria-current')
    })
  })
})
