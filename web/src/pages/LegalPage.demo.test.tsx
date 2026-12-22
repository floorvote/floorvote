import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const fetchMock = vi.hoisted(() => vi.fn())
vi.mock('../lib/api', () => ({ apiFetch: (...a: unknown[]) => fetchMock(...a) }))

import { LegalPage } from './LegalPage'

const DOC = '## Section One\n\nBody text of the document.'

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/terms']}>
      <Routes>
        <Route path="/terms" element={<LegalPage title="Terms of Use" document="terms" />} />
        <Route path="/" element={<div>home</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => { fetchMock.mockReset() })

describe('LegalPage — demo tenant', () => {
  it('redirects when the server withholds the document', async () => {
    fetchMock.mockRejectedValue({ status: 404 })
    renderPage()
    expect(await screen.findByText('home')).toBeInTheDocument()
  })

  it('falls back to the public endpoint only for signed-out visitors', async () => {
    fetchMock.mockRejectedValueOnce({ status: 401 }).mockResolvedValue({ content: DOC })
    renderPage()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/auth/public-legal?document=terms'))
    expect(await screen.findByText(/Body text/)).toBeInTheDocument()
  })

  it('shows a retry message on failure', async () => {
    fetchMock.mockRejectedValue(new Error('offline'))
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent(/reload/i)
  })
})
