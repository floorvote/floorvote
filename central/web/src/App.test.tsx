import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('./lib/auth', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({ identity: { email: 'admin@example.com' }, loading: false, logout: vi.fn() }),
}))
const stub = vi.hoisted(() => (label: string) => ({ default: () => <div>{label} page</div> }))
vi.mock('./pages/Login', () => stub('Login'))
vi.mock('./pages/DashVerify', () => stub('DashVerify'))
vi.mock('./pages/Overview', () => stub('Overview'))
vi.mock('./pages/Adoption', () => stub('Adoption'))
vi.mock('./pages/Tenants', () => stub('Tenants'))
vi.mock('./pages/TenantDetail', () => stub('TenantDetail'))
vi.mock('./pages/States', () => stub('States'))
vi.mock('./pages/Budget', () => stub('Budget'))
vi.mock('./pages/Profile', () => stub('Profile'))
vi.mock('./pages/Sync', () => stub('Sync'))
vi.mock('./pages/Settings', () => stub('Settings'))
vi.mock('./pages/OpsHealth', () => stub('OpsHealth'))
vi.mock('./pages/UnknownLogins', () => stub('UnknownLogins'))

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
    ['/ops-health', 'OpsHealth'],
    ['/unknown-logins', 'UnknownLogins'],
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
