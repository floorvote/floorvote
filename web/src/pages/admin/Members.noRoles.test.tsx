import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Members } from './Members'
import * as api from '../../lib/api'

// With no roles defined, "Add role" used to open a menu reading "All roles
// assigned". It is now disabled, with a note saying no roles exist yet.

const OWNER = {
  id: 'owner-1',
  email: 'owner@example.com',
  name: 'Sole Owner',
  role: 'owner' as const,
  title: null,
  createdAt: '2024-01-01T00:00:00Z',
  lastActive: '2024-01-01T00:00:00Z',
  deactivatedAt: null,
  hasLoggedIn: true,
  invitedBy: null,
  roles: [],
  canVote: true,
  voteCount: 0,
}

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'owner-1', email: 'owner@example.com', name: 'Sole Owner', role: 'owner' },
    loading: false,
  }),
}))

function mockApi(roles: { id: string; name: string }[]) {
  vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
    if (path === '/admin/members') return [OWNER] as never
    if (path === '/admin/roles') return roles as never
    if (path === '/admin/config') return {} as never
    return {} as never
  })
}

async function ownerRow() {
  render(
    <MemoryRouter>
      <Members />
    </MemoryRouter>,
  )
  return (await screen.findByText('Sole Owner')).closest('tr')!
}

describe('Members add-role with no roles defined', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('disables Add role and says no roles exist yet', async () => {
    mockApi([])
    const row = await ownerRow()
    const button = within(row).getByRole('button', { name: /Add role/ })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription('No team roles yet')
    expect(within(row).getByText('No team roles yet')).toBeInTheDocument()
  })

  it('keeps Add role enabled, with no note, once a role exists', async () => {
    mockApi([{ id: 'r1', name: 'Finance' }])
    const row = await ownerRow()
    expect(within(row).getByRole('button', { name: /Add role/ })).toBeEnabled()
    expect(within(row).queryByText('No team roles yet')).not.toBeInTheDocument()
  })
})
