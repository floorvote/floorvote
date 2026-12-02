import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const calls: Array<[string, RequestInit | undefined]> = []
let getResult: () => Promise<unknown>
let putResult: (body: any) => Promise<unknown>
const setName = vi.fn()
vi.mock('../lib/api', () => ({
  api: (path: string, init?: RequestInit) => {
    calls.push([path, init])
    if (init?.method === 'PUT') return putResult(JSON.parse(String(init.body)))
    return getResult()
  },
}))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ identity: { email: 'ada@example.com' }, setName }) }))

import Profile from './Profile'

beforeEach(() => {
  calls.length = 0
  setName.mockClear()
  getResult = async () => ({ email: 'ada@example.com', name: 'Ada', title: 'Operator support' })
  putResult = async b => ({ email: 'ada@example.com', ...b })
})

describe('Profile page', () => {
  it('shows email, name, and title in one card, in that order', async () => {
    const { container } = render(<Profile />)
    expect(await screen.findByRole('heading', { name: 'Profile', level: 1 })).toBeInTheDocument()
    expect(container.querySelectorAll('.section-card')).toHaveLength(1)
    const card = container.querySelector('.section-card')!
    const labels = Array.from(card.querySelectorAll('[data-field]')).map(e => e.getAttribute('data-field'))
    expect(labels).toEqual(['email', 'name', 'title'])
    expect(screen.getByText('ada@example.com')).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('Ada')
    expect(screen.getByLabelText('Title')).toHaveValue('Operator support')
  })

  it('does not offer an input for the email', async () => {
    render(<Profile />)
    await screen.findByLabelText('Name')
    expect(screen.queryByLabelText('Email')).toBeNull()
  })

  it('saves the name and title, shows a saved state, and tells the footer the new name', async () => {
    const user = userEvent.setup()
    render(<Profile />)
    const name = await screen.findByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Ada Lovelace')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument()
    const put = calls.find(c => c[1]?.method === 'PUT')!
    expect(put[0]).toBe('/admin/dash/profile')
    expect(JSON.parse(String(put[1]!.body))).toEqual({ name: 'Ada Lovelace', title: 'Operator support' })
    expect(setName).toHaveBeenCalledWith('Ada Lovelace')
  })

  it('clears the saved state when the operator edits again', async () => {
    const user = userEvent.setup()
    render(<Profile />)
    await user.click(await screen.findByRole('button', { name: 'Save' }))
    await screen.findByText('Profile saved.')
    await user.type(screen.getByLabelText('Title'), 'x')
    expect(screen.queryByText('Profile saved.')).toBeNull()
  })

  it('shows the error and keeps the operator\'s edits when the save fails', async () => {
    putResult = async () => { throw new Error('Title is too long') }
    const user = userEvent.setup()
    render(<Profile />)
    const name = await screen.findByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Edited')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Title is too long')).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('Edited')
    expect(screen.queryByText('Profile saved.')).toBeNull()
    expect(setName).not.toHaveBeenCalled()
  })

  it('lets the operator save again after a failure', async () => {
    let fail = true
    putResult = async b => { if (fail) throw new Error('Save failed'); return { email: 'ada@example.com', ...b } }
    const user = userEvent.setup()
    render(<Profile />)
    await user.click(await screen.findByRole('button', { name: 'Save' }))
    await screen.findByText('Save failed')
    fail = false
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument()
    expect(screen.queryByText('Save failed')).toBeNull()
  })

  it('shows an error when the profile cannot be loaded', async () => {
    getResult = async () => { throw new Error('Could not load your profile') }
    render(<Profile />)
    expect(await screen.findByText('Could not load your profile')).toBeInTheDocument()
  })

  it('shows Loading until the profile arrives', async () => {
    render(<Profile />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
  })
})

describe('Profile page: member-app look', () => {
  it('has no section heading inside the card, only the page title', async () => {
    render(<Profile />)
    await screen.findByLabelText('Name')
    expect(screen.getAllByRole('heading').map(h => h.textContent)).toEqual(['Profile'])
  })

  it('lays Name and Email in one two-column grid', async () => {
    const { container } = render(<Profile />)
    await screen.findByLabelText('Name')
    const grid = container.querySelector('[data-field="name"]')!.parentElement!
    expect(grid).toBe(container.querySelector('[data-field="email"]')!.parentElement)
    expect(grid.style.gridTemplateColumns).toBe('1fr 1fr')
  })

  it('uses the border token, not a hard-coded color, on the inputs', async () => {
    render(<Profile />)
    const input = await screen.findByLabelText('Name')
    expect(input.getAttribute('style')).not.toMatch(/#cbd5e1|rgb\(203, 213, 225\)/i)
    expect(input.style.border).toContain('var(--border)')
  })
})

describe('Profile page: saved state timing', () => {
  afterEach(() => { vi.useRealTimers() })

  it('clears "Profile saved." after two seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<Profile />)
    const save = await screen.findByRole('button', { name: 'Save' })
    await act(async () => { save.click() })
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument()
    await act(async () => { vi.advanceTimersByTime(1900) })
    expect(screen.getByText('Profile saved.')).toBeInTheDocument()
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(screen.queryByText('Profile saved.')).toBeNull()
  })
})
