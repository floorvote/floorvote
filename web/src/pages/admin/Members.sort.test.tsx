import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within } from '@testing-library/react'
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

const PENDING = { ...base, id: 'm-4', email: 'pat@example.com', name: 'Pat', hasLoggedIn: false, invitedBy: { id: 'm-2', name: 'Bob', email: 'bob@example.com' }, lastActive: '2024-01-01 00:00:00' }
const BOUNCED = { ...base, id: 'm-5', email: 'quinn@example.com', name: 'Quinn', hasLoggedIn: false, invitedBy: { id: 'm-2', name: 'Bob', email: 'bob@example.com' }, emailBounce: { reason: 'user unknown' }, lastActive: '2024-01-01 00:00:00' }
const GONE = { ...base, id: 'm-6', email: 'rae@example.com', name: 'Rae', deactivatedAt: '2024-02-01 00:00:00', lastActive: '2024-01-01 00:00:00' }

let roster: Array<Record<string, unknown>> = [ALICE, BOB, CARA]

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'm-1', email: 'x@example.com', name: 'Alice', role: 'member' }, loading: false }),
}))

vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false }),
}))

function renderMembers() {
  vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
    if (path === '/admin/members') return roster as never
    if (path === '/admin/roles') return [] as never
    return {} as never
  })
  return render(<MemoryRouter><Members /></MemoryRouter>)
}

function nameOrder(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.members-name-cell')].map(td => td.querySelector('span')?.textContent ?? '')
}

afterEach(() => { vi.restoreAllMocks(); roster = [ALICE, BOB, CARA] })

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

describe('Members table columns', () => {
  it('has exactly four sortable headers: Name, Role, Last active, Can vote', async () => {
    const { container } = renderMembers()
    await screen.findByText('Alice')
    const head = container.querySelector('thead') as HTMLElement
    const sortButtons = [...head.querySelectorAll('th button')].filter(b => !b.closest('[data-info-tooltip]') && !/info/i.test(b.getAttribute('aria-label') ?? '') && !/info/i.test(b.textContent ?? ''))
    expect(sortButtons.map(b => b.textContent?.replace(/[▲▼]/g, '').trim())).toEqual(['Name', 'Role', 'Last active', 'Can vote'])
    expect(screen.queryByRole('button', { name: /^status/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /^invited by/i })).toBeNull()
  })

  it('labels the columns Name, Role, Team roles, Last active, Can vote, and leaves the actions column unlabeled', async () => {
    const { container } = renderMembers()
    await screen.findByText('Alice')
    const heads = [...container.querySelectorAll('thead th')].map(th => th.textContent?.replace(/[▲▼]/g, '').replace(/info/i, '').trim())
    expect(heads).toEqual(['Name', 'Role', 'Team roles', 'Last active', 'Can vote', ''])
  })

  it('shows a status pill under the name for a pending, bounced, or deactivated member, and none for an active one', async () => {
    roster = [ALICE, PENDING, BOUNCED, GONE]
    const { container } = renderMembers()
    await screen.findByText('Alice')
    const cellOf = (name: string) => within((screen.getByText(name).closest('tr') as HTMLElement).querySelector('td.members-name-cell') as HTMLElement)
    expect(cellOf('Pat').getByText('Invite pending')).toBeInTheDocument()
    expect(cellOf('Quinn').getByText('Email bounced')).toBeInTheDocument()
    expect(cellOf('Rae').getByText('Deactivated')).toBeInTheDocument()
    expect(cellOf('Alice').queryByText('Active')).toBeNull()
    expect(container.querySelector('td[data-label="Status"]')).toBeNull()
  })

  it('puts "Invited by X" as a muted line under Last active', async () => {
    roster = [ALICE, PENDING]
    renderMembers()
    await screen.findByText('Alice')
    const lastActive = (screen.getByText('Pat').closest('tr') as HTMLElement).querySelector('td[data-label="Last active"]') as HTMLElement
    expect(within(lastActive).getByText('Invited by Bob')).toBeInTheDocument()
    const aliceCell = (screen.getByText('Alice').closest('tr') as HTMLElement).querySelector('td[data-label="Last active"]') as HTMLElement
    expect(within(aliceCell).queryByText(/Invited by/)).toBeNull()
  })
})

describe('Members "Sort by" bar (card mode)', () => {
  it('has a labeled select with the four sortable columns', async () => {
    renderMembers()
    await screen.findByText('Alice')
    const select = screen.getByLabelText('Sort by') as HTMLSelectElement
    expect([...select.options].map(o => o.textContent)).toEqual(['Name', 'Role', 'Last active', 'Can vote'])
    expect(select.value).toBe('role')
  })

  it('sorts the rows when another column is chosen, and the reverse button flips the order', async () => {
    const { container } = renderMembers()
    await screen.findByText('Alice')
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('Sort by'), 'lastActive')
    expect(nameOrder(container)).toEqual(['Bob', 'Cara', 'Alice'])
    await user.click(screen.getByRole('button', { name: 'Reverse order' }))
    expect(nameOrder(container)).toEqual(['Alice', 'Cara', 'Bob'])
    await user.click(screen.getByRole('button', { name: 'Reverse order' }))
    expect(nameOrder(container)).toEqual(['Bob', 'Cara', 'Alice'])
  })

  it('keeps the table headers and the bar on one sort state', async () => {
    renderMembers()
    await screen.findByText('Alice')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /^name/i }))
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('name')
  })
})

describe('Members card mode stylesheet', () => {
  // jsdom evaluates no container queries, so pin the rules themselves.
  const css = readFileSync(resolve(__dirname, '../../styles/mobile.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  it('turns rows into cards by the table\'s own width, under 760px', () => {
    expect(css).toMatch(/\.members-table-cq\s*\{\s*container-type:\s*inline-size/)
    expect(css).toMatch(/@container \(max-width: 759\.98px\)\s*\{[^@]*\.members-sort-bar\s*\{\s*display:\s*flex/)
  })

  it('hides the sort bar in table mode', () => {
    expect(css).toMatch(/\n\.members-sort-bar\s*\{\s*display:\s*none/)
  })

  it('leaves the popup on its viewport media query and the admin table off it', () => {
    const media = css.slice(css.indexOf('@media (max-width: 768px)'), css.indexOf('.members-table-cq'))
    expect(media).toMatch(/\.members-table td\.members-name-cell/)
    expect(media).not.toMatch(/members-admin-table/)
    expect(media).not.toMatch(/members-table-wrap/)
  })

  it('uses only CSS variables for color in the admin card rules', () => {
    const block = css.slice(css.indexOf('.members-table-cq'), css.indexOf('/* Tag taxonomy table'))
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })
})
