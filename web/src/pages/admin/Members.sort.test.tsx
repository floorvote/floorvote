import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { Members } from './Members'
import * as api from '../../lib/api'

const base = {
  title: null,
  createdAt: '2024-01-01 00:00:00',
  deactivatedAt: null,
  hasLoggedIn: true,
  invitedBy: null,
  roles: [],
  canVote: true,
  voteCount: 0,
  role: 'member' as const,
}

const ALICE = { ...base, role: 'member' as const, id: 'm-1', email: 'alice@example.com', name: 'Alice', lastActive: '2024-03-01 00:00:00' }
const BOB = { ...base, role: 'owner' as const, id: 'm-2', email: 'bob@example.com', name: 'Bob', lastActive: '2025-03-01 00:00:00' }
const CARA = { ...base, role: 'admin' as const, id: 'm-3', email: 'cara@example.com', name: 'Cara', lastActive: '2024-09-01 00:00:00' }

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'm-1', email: 'x@example.com', name: 'Alice', role: 'member' }, loading: false }),
}))

vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false }),
}))

function renderMembers() {
  vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
    if (path === '/admin/members') return [ALICE, BOB, CARA] as never
    if (path === '/admin/roles') return [] as never
    return {} as never
  })
  return render(<MemoryRouter><Members /></MemoryRouter>)
}

function nameOrder(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.members-name-cell')].map(td => td.querySelector('span')?.textContent ?? '')
}

afterEach(() => { vi.restoreAllMocks() })

describe('Members table sorting', () => {
  it('opens in role order with the signed-in person on top', async () => {
    const { container } = renderMembers()
    await screen.findByText('Alice')
    expect(nameOrder(container)).toEqual(['Alice', 'Bob', 'Cara'])
  })

  it('sorts by Last active newest first, then oldest first on a second click', async () => {
    const { container } = renderMembers()
    await screen.findByText('Alice')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /last active/i }))
    expect(nameOrder(container)).toEqual(['Bob', 'Cara', 'Alice'])
    await user.click(screen.getByRole('button', { name: /last active/i }))
    expect(nameOrder(container)).toEqual(['Alice', 'Cara', 'Bob'])
  })

  it('starts a different column in its own first-click direction', async () => {
    const { container } = renderMembers()
    await screen.findByText('Alice')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /last active/i }))
    await user.click(screen.getByRole('button', { name: /last active/i }))
    expect(nameOrder(container)).toEqual(['Alice', 'Cara', 'Bob'])
    await user.click(screen.getByRole('button', { name: /^name/i }))
    expect(nameOrder(container)).toEqual(['Alice', 'Bob', 'Cara'])
  })

  it('does not pin the signed-in person while a search is active', async () => {
    const { container } = renderMembers()
    await screen.findByText('Alice')
    const user = userEvent.setup()
    await user.type(screen.getByPlaceholderText(/search by name, email, role, or permission level/i), 'a')
    // Owner Bob, admin Cara, then member Alice: plain role order, no pin.
    expect(nameOrder(container)).toEqual(['Bob', 'Cara', 'Alice'])
  })
})
