import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, waitFor } from '@testing-library/react'

let profile: () => Promise<unknown>
vi.mock('./api', () => ({
  ApiError: class extends Error { status = 0 },
  api: async (path: string) => {
    if (path === '/admin/dash/auth/me') return { email: 'ada@example.com' }
    if (path === '/admin/dash/profile') return profile()
    throw new Error(`unplanned ${path}`)
  },
}))

import { AuthProvider, useAuth } from './auth'

let latest: ReturnType<typeof useAuth>
function Probe() { latest = useAuth(); return <div>{latest.loading ? 'loading' : latest.identity ? `${latest.identity.name ?? ''}|${latest.identity.email}` : 'signed out'}</div> }

beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}')) })

describe('AuthProvider operator name', () => {
  it('fills in the saved name from the profile', async () => {
    profile = async () => ({ name: 'Ada' })
    render(<AuthProvider><Probe /></AuthProvider>)
    expect(await screen.findByText('Ada|ada@example.com')).toBeInTheDocument()
  })

  it('leaves the email showing when the profile request fails', async () => {
    profile = async () => { throw new Error('500') }
    render(<AuthProvider><Probe /></AuthProvider>)
    expect(await screen.findByText('|ada@example.com')).toBeInTheDocument()
    await new Promise(r => setTimeout(r, 20))
    expect(screen.getByText('|ada@example.com')).toBeInTheDocument()
  })

  it('stays signed out when the profile arrives after logout', async () => {
    let release!: (v: unknown) => void
    profile = () => new Promise(r => { release = r })
    render(<AuthProvider><Probe /></AuthProvider>)
    await screen.findByText('|ada@example.com')
    await act(async () => { await latest.logout() })
    expect(screen.getByText('signed out')).toBeInTheDocument()
    await act(async () => { release({ name: 'Ada' }) })
    await waitFor(() => expect(screen.getByText('signed out')).toBeInTheDocument())
  })
})
