import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('./lib/auth', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({ identity: { email: 'admin@example.com' }, loading: false, logout: vi.fn() }),
}))
const stub = vi.hoisted(() => (label: string) => ({ default: () => <div>{label} page</div> }))
// The Tenants stub reports its address, so a redirect's query string can be checked.
vi.mock('./pages/Tenants', async () => {
  const { useLocation } = await import('react-router-dom')
  return { default: () => { const l = useLocation(); return <div>Tenants page <span data-testid="at">{l.pathname}{l.search}</span></div> } }
})
vi.mock('./pages/Login', () => stub('Login'))
vi.mock('./pages/DashVerify', () => stub('DashVerify'))
vi.mock('./pages/Overview', () => stub('Overview'))
vi.mock('./pages/Adoption', () => stub('Adoption'))
vi.mock('./pages/TenantDetail', () => stub('TenantDetail'))
vi.mock('./pages/States', () => stub('States'))
vi.mock('./pages/Budget', () => stub('Budget'))
vi.mock('./pages/Profile', () => stub('Profile'))
vi.mock('./pages/Sync', () => stub('Sync'))
vi.mock('./pages/Settings', () => stub('Settings'))

import App from './App'

const at = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)

describe('App routes', () => {
  it('redirects an unknown address to Overview', () => {
    at('/no/such/page')
    expect(screen.getByText('Overview page')).toBeInTheDocument()
  })

  it.each([
    ['/sync', 'Sync'],
    ['/settings', 'Settings'],
  ])('still renders the retired page at %s', (path, label) => {
    at(path)
    expect(screen.getByText(`${label} page`)).toBeInTheDocument()
  })

  it.each([
    ['/profile', 'Profile'],
    ['/adoption', 'Adoption'],
    ['/tenants', 'Tenants'],
    ['/tenants/alpha', 'TenantDetail'],
    ['/states', 'States'],
    ['/budget', 'Budget'],
  ])('renders %s', (path, label) => {
    at(path)
    expect(screen.getByText(`${label} page`)).toBeInTheDocument()
  })
})

describe('retired Ops health and Unknown logins addresses', () => {
  it('sends /ops-health to Tenants', () => {
    at('/ops-health')
    expect(screen.getByText('Tenants page')).toBeInTheDocument()
    expect(screen.getByTestId('at').textContent).toBe('/tenants')
  })

  it('sends /unknown-logins to Tenants with the logins tab open', () => {
    at('/unknown-logins')
    expect(screen.getByText('Tenants page')).toBeInTheDocument()
    expect(screen.getByTestId('at').textContent).toBe('/tenants?tab=logins')
  })

  it('no longer has page modules for Ops health or Unknown logins', () => {
    const pages = Object.keys(import.meta.glob('./pages/*.tsx'))
    expect(pages).not.toContain('./pages/OpsHealth.tsx')
    expect(pages).not.toContain('./pages/UnknownLogins.tsx')
  })
})
