import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const counts = { keyword: 3, manual: 1, null: 2, total: 6 }
const tenant = (id: string, name: string, states: string[]) => ({
  id, name, states, billCounts: counts, stateBreakdown: [], keywordCount: 4,
  lastBillIngestedAt: null, lastActivityAt: null,
})
vi.mock('../lib/api', () => ({
  api: async () => ({ tenants: [tenant('alpha', 'Alpha Coalition', ['RI', 'MA']), tenant('beta', 'Beta Council', ['*']), tenant('gamma', 'Gamma Group', ['RI'])] }),
}))

import Tenants from './Tenants'

describe('Tenants page: row toggles', () => {
  it('names each expandable tenant in its toggle, and leaves single-state tenants without one', async () => {
    render(<MemoryRouter><Tenants /></MemoryRouter>)
    expect(await screen.findByRole('button', { name: 'Expand Alpha Coalition' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expand Beta Council' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Gamma Group/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull()
  })
})
