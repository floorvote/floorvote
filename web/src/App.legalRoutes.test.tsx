import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

// Loader-backed authed routes call apiFetch; an unauthenticated 401 must route
// to login, not the error boundary (mirrors App.authRedirect.test.tsx).
vi.mock('./lib/api', () => {
  class ApiError extends Error {
    status: number
    constructor(status: number, message: string) {
      super(message)
      this.status = status
      this.name = 'ApiError'
    }
  }
  return {
    ApiError,
    apiFetch: async (path: string) => {
      if (path === '/auth/legal?document=terms') return { content: '# Terms of Use' }
      throw new ApiError(401, 'Not authenticated')
    },
  }
})

import { routes } from './App'
import { AuthProvider } from './context/AuthContext'

describe('legal routes', () => {
  it('renders /terms when the terms doc is available', async () => {
    const router = createMemoryRouter(routes, { initialEntries: ['/terms'] })
    render(<AuthProvider><RouterProvider router={router} /></AuthProvider>)
    expect(await screen.findByRole('heading', { name: 'Terms of Use' })).toBeInTheDocument()
  })

  it('sends /privacy to login when the privacy doc is absent', async () => {
    const router = createMemoryRouter(routes, { initialEntries: ['/privacy'] })
    render(<AuthProvider><RouterProvider router={router} /></AuthProvider>)
    expect(await screen.findByText(/sign in/i)).toBeInTheDocument()
  })
})
