import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { LegalPage } from './LegalPage'

vi.mock('../lib/api', () => ({ apiFetch: async () => ({ content: '# Terms of Use\n\nHello **world**.' }) }))

describe('LegalPage', () => {
  it('renders the markdown as sanitized HTML with a back link home', async () => {
    render(
      <MemoryRouter>
        <LegalPage title="Terms of Use" document="terms" />
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'Terms of Use' })).toBeInTheDocument()
    expect(screen.getByText('world')).toBeInTheDocument() // rendered inside <strong>
    expect(screen.getByRole('link', { name: /back to/i })).toHaveAttribute('href', '/')
  })
})
