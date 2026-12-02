import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

let identity: { email: string; name?: string } = { email: 'admin@example.com' }
vi.mock('../lib/auth', () => ({
  useAuth: () => ({ identity, logout: vi.fn() }),
}))

import Layout from './Layout'

const renderAt = (path = '/') => render(<MemoryRouter initialEntries={[path]}><Layout /></MemoryRouter>)
const sidebar = () => screen.getByRole('complementary')
const navLinks = () => within(screen.getByRole('navigation')).getAllByRole('link')

beforeEach(() => { identity = { email: 'admin@example.com' } })

const stubHealth = (impl: () => Promise<unknown>) => {
  const f = vi.fn((..._args: unknown[]) => impl())
  vi.stubGlobal('fetch', f)
  return f
}
afterEach(() => { vi.unstubAllGlobals() })

describe('central Layout', () => {
  it('renders the FloorVote lockup and a Central Admin caption', () => {
    stubHealth(() => Promise.reject(new Error('offline')))
    renderAt()
    expect(screen.getByText('Floor')).toBeInTheDocument()
    expect(screen.getByText('Vote')).toBeInTheDocument()
    expect(screen.getByText('Central Admin')).toBeInTheDocument()
  })

  it('adds the operator name from /api/health to the caption, fetched once', async () => {
    const f = stubHealth(async () => ({ ok: true, json: async () => ({ status: 'ok', operator: 'Sample Operator' }) }))
    renderAt()
    expect(await screen.findByText('Central Admin · Sample Operator')).toBeInTheDocument()
    expect(f).toHaveBeenCalledTimes(1)
    expect(f.mock.calls[0][0]).toBe('/api/health')
  })

  it('keeps the plain caption when the request fails', async () => {
    const f = stubHealth(() => Promise.reject(new Error('offline')))
    renderAt()
    await waitFor(() => expect(f).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 0))
    expect(screen.getByText('Central Admin')).toBeInTheDocument()
    expect(screen.queryByText(/·/)).toBeNull()
  })

  it('keeps the plain caption on a non-OK response', async () => {
    const f = stubHealth(async () => ({ ok: false, json: async () => ({ operator: 'Sample Operator' }) }))
    renderAt()
    await waitFor(() => expect(f).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 0))
    expect(screen.getByText('Central Admin')).toBeInTheDocument()
  })

  it.each([['empty', ''], ['blank', '   '], ['missing', undefined]])('keeps the plain caption when the operator is %s', async (_n, operator) => {
    const f = stubHealth(async () => ({ ok: true, json: async () => ({ status: 'ok', operator }) }))
    renderAt()
    await waitFor(() => expect(f).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 0))
    expect(screen.getByText('Central Admin')).toBeInTheDocument()
    expect(screen.queryByText(/·/)).toBeNull()
  })
})

describe('central Layout nav', () => {
  it('lists exactly Overview, Adoption, Tenants, States, and Budget, in that order', () => {
    renderAt()
    expect(navLinks().map(a => a.textContent)).toEqual(['Overview', 'Adoption', 'Tenants', 'States', 'Budget'])
    expect(navLinks().map(a => a.getAttribute('href'))).toEqual(['/', '/adoption', '/tenants', '/states', '/budget'])
  })

  it('no longer lists Sync, Settings, Ops health, or Unknown logins', () => {
    renderAt()
    for (const gone of ['Sync', 'Settings', 'Ops health', 'Unknown logins']) {
      expect(screen.queryByRole('link', { name: gone })).toBeNull()
    }
  })

  it('marks only the active link as the current page', () => {
    renderAt('/states')
    const current = navLinks().filter(a => a.getAttribute('aria-current') === 'page')
    expect(current.map(a => a.textContent)).toEqual(['States'])
  })

  it('marks Overview current at the root, and nothing else', () => {
    renderAt('/')
    const current = navLinks().filter(a => a.getAttribute('aria-current') === 'page')
    expect(current.map(a => a.textContent)).toEqual(['Overview'])
  })

  it('keeps Tenants current on a tenant detail address', () => {
    renderAt('/tenants/alpha')
    const current = navLinks().filter(a => a.getAttribute('aria-current') === 'page')
    expect(current.map(a => a.textContent)).toEqual(['Tenants'])
  })

  it('marks States current on its Sync log tab', () => {
    renderAt('/states?tab=sync-log')
    const current = navLinks().filter(a => a.getAttribute('aria-current') === 'page')
    expect(current.map(a => a.textContent)).toEqual(['States'])
  })
})

describe('central Layout footer', () => {
  it('shows the operator name, a Profile link, and Sign out', () => {
    identity = { email: 'admin@example.com', name: 'Ada Admin' }
    renderAt()
    const footer = within(sidebar())
    expect(footer.getByText('Ada Admin')).toBeInTheDocument()
    expect(footer.queryByText('admin@example.com')).toBeNull()
    expect(footer.getByRole('link', { name: 'Profile' })).toHaveAttribute('href', '/profile')
    expect(footer.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
  })

  it('shows the email when no name is set', () => {
    renderAt()
    expect(within(sidebar()).getByText('admin@example.com')).toBeInTheDocument()
  })

  it('shows the email when the name is blank', () => {
    identity = { email: 'admin@example.com', name: '   ' }
    renderAt()
    expect(within(sidebar()).getByText('admin@example.com')).toBeInTheDocument()
  })

  it('keeps Profile out of the five nav links', () => {
    renderAt()
    expect(navLinks().map(a => a.textContent)).not.toContain('Profile')
  })

  it('marks the Profile link current on the profile page', () => {
    renderAt('/profile')
    expect(screen.getByRole('link', { name: 'Profile' })).toHaveAttribute('aria-current', 'page')
  })
})

describe('central Layout footer layout', () => {
  it('stacks Profile and Sign out as block elements, with no line break', () => {
    renderAt()
    expect(sidebar().querySelector('br')).toBeNull()
    expect(screen.getByRole('link', { name: 'Profile' })).toHaveStyle({ display: 'block' })
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveStyle({ display: 'block' })
  })

  it('styles the active Profile link like an active sidebar link', () => {
    renderAt('/profile')
    const active = screen.getByRole('link', { name: 'Profile' })
    expect(active.style.background).toBe('var(--accent)')
    expect(active.style.color).toBe('white')
  })
})
