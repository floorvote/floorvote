import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Members } from './Members'
import * as api from '../../lib/api'
import { ApiError } from '../../lib/api'

function member(overrides: Record<string, unknown>) {
  return {
    email: 'x@example.com', name: 'Someone', role: 'member' as const, title: null,
    createdAt: '2024-01-01T00:00:00Z', lastActive: '2024-01-01T00:00:00Z', deactivatedAt: null,
    hasLoggedIn: true, invitedBy: null, roles: [], canVote: true, voteCount: 0, ...overrides,
  }
}
const OWNER = member({ id: 'owner-1', email: 'owner@example.com', name: 'Sole Owner', role: 'owner' })
const SAM = member({ id: 'in-1', email: 'sam@oldjob.org', name: 'Sam Signed In', title: 'Analyst' })
const PAT = member({ id: 'in-2', email: 'pat@elsewhere.org', name: 'Pat Other' })
const ROOT = member({ id: 'sa-1', email: 'root@operator.example', name: 'Central Superadmin', profileManaged: true })

let demoLocked = false
vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'owner-1', email: 'owner@example.com', name: 'Sole Owner', role: 'owner' }, loading: false }),
}))
vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: demoLocked, demoLocked }),
}))

type Handler = (init?: RequestInit) => unknown
function mockApi(handlers: Record<string, Handler> = {}) {
  return vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/admin/members') return [OWNER, SAM, PAT, ROOT] as never
    if (path === '/admin/roles') return [] as never
    if (path === '/admin/config') return {} as never
    const handler = handlers[path]
    if (handler) return handler(init) as never
    return {} as never
  })
}
const patches = (spy: ReturnType<typeof mockApi>, id: string) =>
  spy.mock.calls.filter(c => c[0] === `/admin/members/${id}` && c[1]?.method === 'PATCH').map(c => JSON.parse(String(c[1]?.body)))

const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr')!
async function openEditorFor(name: string) {
  const row = await rowOf(name)
  fireEvent.click(within(row).getByRole('button', { name: '···' }))
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Edit name and title…' }))
  await within(row).findByLabelText('Name')
  return row
}

describe('Members row: edit name and title', () => {
  beforeEach(() => { vi.restoreAllMocks(); demoLocked = false })

  it('lists "Edit name and title…" in a member row menu', async () => {
    mockApi()
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = await rowOf('Sam Signed In')
    fireEvent.click(within(row).getByRole('button', { name: '···' }))
    expect(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Edit name and title…' })).toBeInTheDocument()
  })

  it('opens an inline editor on the row, pre-filled, with no dialog', async () => {
    mockApi()
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = await openEditorFor('Sam Signed In')
    expect((within(row).getByLabelText('Name') as HTMLInputElement).value).toBe('Sam Signed In')
    expect((within(row).getByLabelText('Title') as HTMLInputElement).value).toBe('Analyst')
    expect(within(row).getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('saves a new name and title, sends both, and shows them on the row from the response', async () => {
    const spy = mockApi({ '/admin/members/in-1': () => ({ ok: true, name: 'Samuel Signed In', title: 'Director' }) })
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = await openEditorFor('Sam Signed In')
    fireEvent.change(within(row).getByLabelText('Name'), { target: { value: ' Samuel Signed In ' } })
    fireEvent.change(within(row).getByLabelText('Title'), { target: { value: 'Director' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Samuel Signed In')).toBeInTheDocument()
    expect(screen.getByText('Director')).toBeInTheDocument()
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
    expect(patches(spy, 'in-1')).toEqual([{ name: ' Samuel Signed In ', title: 'Director' }])
  })

  it('Cancel restores the row and sends no request', async () => {
    const spy = mockApi()
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = await openEditorFor('Sam Signed In')
    fireEvent.change(within(row).getByLabelText('Name'), { target: { value: 'Changed' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
    expect(screen.getByText('Sam Signed In')).toBeInTheDocument()
    expect(patches(spy, 'in-1')).toHaveLength(0)
  })

  it('leaves "Edit name and title…" out of the menu for a member whose profile is managed centrally', async () => {
    mockApi()
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = await rowOf('Central Superadmin')
    fireEvent.click(within(row).getByRole('button', { name: '···' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: 'Login activity' })).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: 'Edit name and title…' })).toBeNull()
  })

  it("shows the server's refusal in the editor and keeps the row's values", async () => {
    mockApi({ '/admin/members/in-1': () => { throw new ApiError(403, "This member's name and title are managed centrally, so they can't be changed here.") } })
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = await openEditorFor('Sam Signed In')
    fireEvent.change(within(row).getByLabelText('Name'), { target: { value: 'Changed' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }))
    expect(await within(row).findByRole('alert')).toHaveTextContent("managed centrally")
    expect(within(row).getByLabelText('Name')).toBeInTheDocument()
    fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('Sam Signed In')).toBeInTheDocument()
  })

  it('disables the menu item in demo mode, like the other row actions', async () => {
    demoLocked = true
    mockApi()
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = await rowOf('Sam Signed In')
    fireEvent.click(within(row).getByRole('button', { name: '···' }))
    await waitFor(() => expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Edit name and title…' })).toBeDisabled())
  })

  it('moves focus back to the Name field after a refusal', async () => {
    mockApi({ '/admin/members/in-1': () => { throw new ApiError(403, 'Managed centrally.') } })
    render(<MemoryRouter><Members /></MemoryRouter>)
    const row = await openEditorFor('Sam Signed In')
    const save = within(row).getByRole('button', { name: 'Save' })
    save.focus()
    fireEvent.click(save)
    await within(row).findByRole('alert')
    await waitFor(() => expect(within(row).getByLabelText('Name')).toHaveFocus())
  })
})
