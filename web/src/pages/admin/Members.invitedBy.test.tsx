/**
 * Members: who invited a member shows as a caption at the top of that member's
 * actions menu, not on the table row.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Members } from './Members'
import * as api from '../../lib/api'

const BASE = {
  title: null, createdAt: '2024-01-01T00:00:00Z', lastActive: '2026-03-01T00:00:00Z', deactivatedAt: null,
  hasLoggedIn: true, invitedBy: null, roles: [], canVote: true, voteCount: 0,
  loginTrouble: false, emailBounce: null,
}
const OWNER = { ...BASE, id: 'owner-1', email: 'owner@example.com', name: 'Sole Owner', role: 'owner' as const }
const INVITER = { id: 'owner-1', name: 'Sole Owner', email: 'owner@example.com' }
const ACTIVE = { ...BASE, id: 'm-2', email: 'active@example.com', name: 'Active Member', role: 'member' as const, invitedBy: INVITER }
const PENDING = { ...BASE, id: 'm-3', email: 'pending@example.com', name: 'Pending Member', role: 'member' as const, hasLoggedIn: false, invitedBy: { id: 'a-9', name: null, email: 'nameless@example.com' } }
const SELF_MADE = { ...BASE, id: 'm-4', email: 'self@example.com', name: 'Self Made', role: 'member' as const }

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'owner-1', email: 'owner@example.com', name: 'Sole Owner', role: 'owner' }, loading: false }),
}))
vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false }),
}))

async function openMenu(name: string) {
  render(<MemoryRouter><Members /></MemoryRouter>)
  const row = (await screen.findByText(name)).closest('tr')!
  fireEvent.click(within(row).getByRole('button', { name: '···' }))
  return { row, menu: await screen.findByRole('menu') }
}

describe('Members invited-by caption', () => {
  beforeEach(() => {
    vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
      if (path === '/admin/members') return [OWNER, ACTIVE, PENDING, SELF_MADE] as never
      if (path === '/admin/roles') return [] as never
      return {} as never
    })
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('heads the menu of a member who signed in', async () => {
    const { menu } = await openMenu('Active Member')
    expect(menu.firstElementChild).toHaveTextContent('Invited by Sole Owner')
  })

  it('heads the menu of a pending invite, naming an unnamed inviter by email', async () => {
    const { menu } = await openMenu('Pending Member')
    expect(menu.firstElementChild).toHaveTextContent('Invited by nameless@example.com')
  })

  it('is not a menu item, so arrow keys skip it', async () => {
    const { menu } = await openMenu('Active Member')
    const items = within(menu).getAllByRole('menuitem')
    expect(items[0]).toHaveTextContent('Login activity')
    expect(items.some(i => i.textContent?.includes('Invited by'))).toBe(false)
  })

  it('is read to screen readers as the menu description, not as a child of the menu', async () => {
    const { menu } = await openMenu('Active Member')
    expect(menu).toHaveAccessibleDescription('Invited by Sole Owner')
    expect(menu.firstElementChild).toHaveAttribute('aria-hidden', 'true')
  })

  it('is absent for a member nobody invited', async () => {
    const { menu } = await openMenu('Self Made')
    expect(menu).not.toHaveTextContent('Invited by')
    expect(menu).not.toHaveAttribute('aria-describedby')
  })

  it('no longer shows on the table row', async () => {
    const { row } = await openMenu('Active Member')
    expect(row).not.toHaveTextContent('Invited by')
  })
})
