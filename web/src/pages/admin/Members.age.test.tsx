/**
 * Members: the last-active label and the login-activity times follow the shared
 * relative-time rule, relative through six days and a plain date after that.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Members } from './Members'
import * as api from '../../lib/api'

const NOW = new Date(2026, 2, 6, 12, 0, 0)
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
const DAY = 86_400_000

const OWNER = {
  id: 'owner-1', email: 'owner@example.com', name: 'Sole Owner', role: 'owner' as const,
  title: null, createdAt: '2024-01-01T00:00:00Z', lastActive: ago(114 * DAY), deactivatedAt: null,
  hasLoggedIn: true, invitedBy: null, roles: [], canVote: true, voteCount: 0,
}

const OTHER = { ...OWNER, id: 'm-2', email: 'other@example.com', name: 'Other Member', role: 'member' as const, invitedBy: { id: 'owner-1', name: 'Sole Owner', email: 'owner@example.com' } }

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'owner-1', email: 'owner@example.com', name: 'Sole Owner', role: 'owner' }, loading: false }),
}))
vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false }),
}))

describe('Members times', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
      if (path === '/admin/members') return [OWNER, OTHER] as never
      if (path === '/admin/roles') return [] as never
      if (path === '/admin/members/m-2/auth-events') {
        return {
          events: [
            { id: 'e1', event: 'link_requested', reason: null, email: OWNER.email, actorName: null, linkType: 'login', provider: null, ipCountry: null, createdAt: ago(114 * DAY) },
            { id: 'e2', event: 'link_requested', reason: null, email: OWNER.email, actorName: null, linkType: 'login', provider: null, ipCountry: null, createdAt: ago(6 * DAY) },
          ],
          suppression: { suppressed: false },
          delivery: {},
        } as never
      }
      return {} as never
    })
  })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('shows a plain date for an old last-active time', async () => {
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = (await screen.findAllByText('Sole Owner'))[0].closest('tr')!
    expect(row).toHaveTextContent('Nov 12, 2025')
    expect(row).not.toHaveTextContent('114d ago')
  })

  it('shows a plain date in login activity once an event is seven days old', async () => {
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = (await screen.findByText('Other Member')).closest('tr')!
    fireEvent.click(within(row).getByRole('button', { name: '···' }))
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Login activity' }))
    const heading = await screen.findByText('Login activity')
    await screen.findByText('6d ago')
    const text = document.body.textContent ?? ''
    expect(heading).toBeInTheDocument()
    expect(text).toContain('Nov 12, 2025')
    expect(text).not.toContain('114d ago')
  })
})
