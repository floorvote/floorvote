import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Members } from './Members'
import * as api from '../../lib/api'

// With no roles defined, "Add role" used to open a menu reading "All roles
// assigned". It is now disabled, and hovering it explains that no roles exist
// yet. The roles section itself shows no empty-state text.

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

  it('disables Add role and explains why on hover, not inline', async () => {
    mockApi([])
    const row = await ownerRow()
    const button = within(row).getByRole('button', { name: /Add role/ })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription('No team roles yet')
    // The description is for screen readers only: nothing visible sits beside the button.
    const note = within(row).getByText('No team roles yet')
    expect(note).toHaveStyle({ position: 'absolute', width: '1px', height: '1px' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    fireEvent.pointerEnter(button.parentElement!, { pointerType: 'mouse' })
    const bubbles = screen.getAllByText('No team roles yet').filter((el) => !row.contains(el))
    expect(bubbles).toHaveLength(1)
  })

  it('shows no empty-state text in the roles section', async () => {
    mockApi([])
    await ownerRow()
    expect(screen.queryByText(/No roles yet/)).not.toBeInTheDocument()
  })

  it('keeps Add role enabled, with no note, once a role exists', async () => {
    mockApi([{ id: 'r1', name: 'Finance' }])
    const row = await ownerRow()
    expect(within(row).getByRole('button', { name: /Add role/ })).toBeEnabled()
    expect(within(row).queryByText('No team roles yet')).not.toBeInTheDocument()
    expect(within(row).getByRole('button', { name: /Add role/ })).not.toHaveAccessibleDescription()
  })
})
