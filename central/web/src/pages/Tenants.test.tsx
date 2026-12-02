import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'

// Fixture names and numbers are invented.
const counts = { keyword: 3, manual: 1, null: 2, total: 6 }
const tenant = (id: string, name: string, states: string[], over: Record<string, unknown> = {}) => ({
  id, name, states, billCounts: counts, stateBreakdown: [], keywordCount: 4, active: true,
  lastBillIngestedAt: '2026-11-03T00:00:00Z', lastActivityAt: null,
  lastStatsPullAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  stalledAi: 0, stalledAiOldestHours: 0, aiContextPersonalized: true,
  ...over,
})
type Warning = { kind: string; sentence: string; link: string; tenantId?: string; tenants?: { tenantId: string; sentence: string }[] }
type Attempt = { tenantId: string; tenantName: string; email: string; ipCountry: string | null; userAgent: string | null; createdAt: string }

let tenants: unknown[] = []
let warnings: Warning[] = []
let healthFails = false
let tenantsGate: Promise<void> | null = null
let tenantsFail = false
let attempts: Attempt[] = []
const requested: string[] = []

vi.mock('../lib/api', () => ({
  api: async (path: string) => {
    requested.push(path)
    if (path === '/admin/dash/tenants') {
      await tenantsGate
      if (tenantsFail) throw new Error('boom')
      return { tenants }
    }
    if (path === '/admin/dash/health') {
      if (healthFails) throw new Error('boom')
      return { warnings }
    }
    if (path === '/admin/dash/unknown-logins') return { attempts }
    throw new Error(`unexpected request ${path}`)
  },
}))

import Tenants from './Tenants'

function Where() {
  const l = useLocation()
  return <div data-testid="where">{l.pathname}{l.search}</div>
}
const renderAt = (path = '/tenants') =>
  render(<MemoryRouter initialEntries={[path]}><Tenants /><Where /></MemoryRouter>)
const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(name) })

beforeEach(() => {
  tenants = [
    tenant('alpha', 'Alpha Coalition', ['RI', 'MA'], { stalledAi: 3, stalledAiOldestHours: 50, aiContextPersonalized: false, keywordCount: 7 }),
    tenant('beta', 'Beta Council', ['*']),
    tenant('gamma', 'Gamma Group', ['RI']),
  ]
  warnings = []
  healthFails = false
  tenantsGate = null
  tenantsFail = false
  attempts = []
  requested.length = 0
})

describe('Tenants table: tracking and pipeline columns together', () => {
  it('headers cover the tracking columns and the pipeline columns', async () => {
    renderAt()
    await screen.findByText('Alpha Coalition')
    for (const h of ['States', 'Tracked', 'Match split', '# keywords', 'Last bill', 'Status', 'Last stats pull', 'AI stalled', 'AI instructions']) {
      expect(screen.getByRole('columnheader', { name: h })).toBeInTheDocument()
    }
  })

  it('one row shows both its tracking values and its pipeline values', async () => {
    renderAt()
    await screen.findByText('Alpha Coalition')
    const row = within(rowOf('Alpha Coalition'))
    expect(row.getByText('RI, MA')).toBeInTheDocument()
    expect(row.getByText('4')).toBeInTheDocument() // tracked: keyword + manual
    expect(row.getByText('7')).toBeInTheDocument() // keywords
    expect(row.getByText('OK')).toBeInTheDocument()
    expect(row.getByText('2 hours ago')).toBeInTheDocument()
    expect(row.getByText('3 (oldest 50h)')).toBeInTheDocument()
    expect(row.getByText('generic default')).toBeInTheDocument()
    expect(within(rowOf('Beta Council')).getByText('personalized')).toBeInTheDocument()
  })

  it('shows a dash for a tenant that has not answered a stats pull yet', async () => {
    tenants = [tenant('fresh', 'Fresh Forum', ['RI'], { lastStatsPullAt: null })]
    renderAt()
    await screen.findByText('Fresh Forum')
    const cells = within(rowOf('Fresh Forum')).getAllByRole('cell').map(c => c.textContent)
    expect(cells).toContain('—')
    expect(within(rowOf('Fresh Forum')).getByText('OK')).toBeInTheDocument()
  })

  it('says no tenants when there are none', async () => {
    tenants = []
    renderAt()
    expect(await screen.findByText('No tenants.')).toBeInTheDocument()
  })
})

describe('Tenants table: per-state breakdown', () => {
  it('expands a multi-state tenant and leaves a single-state one without a toggle', async () => {
    const user = userEvent.setup()
    tenants = [
      tenant('alpha', 'Alpha Coalition', ['RI', 'MA'], { stateBreakdown: [{ state: 'RI', keyword: 2, manual: 1, null: 0, total: 3 }, { state: 'MA', keyword: 1, manual: 0, null: 2, total: 3 }] }),
      tenant('gamma', 'Gamma Group', ['RI']),
    ]
    renderAt()
    await screen.findByText('Alpha Coalition')
    expect(within(rowOf('Gamma Group')).queryByRole('button')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Expand Alpha Coalition' }))
    const nested = screen.getAllByRole('table')[1]
    expect(within(nested).getByText('MA')).toBeInTheDocument()
    expect(within(nested).getByText('RI')).toBeInTheDocument()
  })
})

describe('Tenants table: warnings', () => {
  it('tints a tenant row with a warning and shows the sentence in its status cell', async () => {
    warnings = [{ kind: 'stats_pull', sentence: 'Alpha Coalition: stats pull is 3 days old', link: '/tenants/alpha', tenantId: 'alpha' }]
    renderAt()
    await screen.findByText('Alpha Coalition')
    const row = rowOf('Alpha Coalition')
    expect(row).toHaveClass('row-warning')
    expect(within(row).getByText('Alpha Coalition: stats pull is 3 days old')).toBeInTheDocument()
    expect(within(row).queryByText('OK')).toBeNull()
  })

  it("tints every tenant in a multi-tenant warning and shows each only its own sentence", async () => {
    warnings = [{
      kind: 'ai_stalled', sentence: 'AI analysis gave up on 7 bills, oldest 5 days: Alpha Coalition (3), Beta Council (4)', link: '/tenants',
      tenants: [
        { tenantId: 'alpha', sentence: 'AI analysis gave up on 3 bills, oldest 2 days' },
        { tenantId: 'beta', sentence: 'AI analysis gave up on 4 bills, oldest 5 days' },
      ],
    }]
    renderAt()
    await screen.findByText('Alpha Coalition')
    expect(rowOf('Alpha Coalition')).toHaveClass('row-warning')
    expect(rowOf('Beta Council')).toHaveClass('row-warning')
    expect(within(rowOf('Alpha Coalition')).getByText('AI analysis gave up on 3 bills, oldest 2 days')).toBeInTheDocument()
    expect(rowOf('Alpha Coalition').textContent).not.toContain('Beta Council')
    expect(rowOf('Alpha Coalition').textContent).not.toContain('7 bills')
    expect(within(rowOf('Beta Council')).getByText('AI analysis gave up on 4 bills, oldest 5 days')).toBeInTheDocument()
    expect(rowOf('Beta Council').textContent).not.toContain('Alpha Coalition')
    expect(rowOf('Gamma Group')).not.toHaveClass('row-warning')
  })

  it('leaves a tenant with no warning untinted and showing OK', async () => {
    warnings = [{ kind: 'state_sync', sentence: 'RI: no successful sync pass in 48 hours', link: '/states?state=RI' }]
    renderAt()
    await screen.findByText('Gamma Group')
    expect(rowOf('Gamma Group')).not.toHaveClass('row-warning')
    expect(within(rowOf('Gamma Group')).getByText('OK')).toBeInTheDocument()
  })

  it('still lists the tenants, all OK, when the health request fails', async () => {
    healthFails = true
    renderAt()
    await screen.findByText('Alpha Coalition')
    expect(within(rowOf('Alpha Coalition')).getByText('OK')).toBeInTheDocument()
  })
})

describe('Tenants table: load states', () => {
  it('shows loading, not "No tenants", while the request is in flight', async () => {
    let release!: () => void
    tenantsGate = new Promise<void>(r => { release = r })
    renderAt()
    expect(await screen.findByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('No tenants.')).toBeNull()
    release()
    await screen.findByText('Alpha Coalition')
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('shows "No tenants" only after an empty response', async () => {
    tenants = []
    renderAt()
    expect(await screen.findByText('No tenants.')).toBeInTheDocument()
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('shows an error, not "No tenants", when the request fails', async () => {
    tenantsFail = true
    renderAt()
    expect(await screen.findByText("Couldn't load tenants.")).toBeInTheDocument()
    expect(screen.queryByText('No tenants.')).toBeNull()
    expect(screen.queryByText('Loading…')).toBeNull()
  })
})

describe('Tenants page: tabs', () => {
  it('is an accessible tablist with the table tab selected by default', async () => {
    renderAt()
    await screen.findByText('Alpha Coalition')
    const list = screen.getByRole('tablist')
    const tabs = within(list).getAllByRole('tab')
    expect(tabs.map(t => t.textContent)).toEqual(['Tenants', 'Unknown logins'])
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[1]).toHaveAttribute('aria-selected', 'false')
    expect(tabs[0]).toHaveAttribute('tabindex', '0')
    expect(tabs[1]).toHaveAttribute('tabindex', '-1')
    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAttribute('aria-labelledby', tabs[0].id)
    expect(tabs[0]).toHaveAttribute('aria-controls', panel.id)
  })

  it('does not ask for unknown logins until that tab opens', async () => {
    renderAt()
    await screen.findByText('Alpha Coalition')
    expect(requested).not.toContain('/admin/dash/unknown-logins')
  })

  it('opens the logins tab on click and records it in the address', async () => {
    const user = userEvent.setup()
    attempts = [{ tenantId: 'alpha', tenantName: 'Alpha Coalition', email: 'someone@example.com', ipCountry: 'US', userAgent: null, createdAt: '2026-11-14 05:00:00' }]
    renderAt()
    await screen.findByText('Alpha Coalition')
    await user.click(screen.getByRole('tab', { name: 'Unknown logins' }))
    expect(screen.getByRole('tab', { name: 'Unknown logins' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('where').textContent).toBe('/tenants?tab=logins')
    expect(await screen.findByText('someone@example.com')).toBeInTheDocument()
    expect(screen.queryByText('Beta Council')).toBeNull()
  })

  it('lists each attempt with tenant, email, country, and time', async () => {
    attempts = [
      { tenantId: 'alpha', tenantName: 'Alpha Coalition', email: 'someone@example.com', ipCountry: 'US', userAgent: null, createdAt: '2026-11-14 05:00:00' },
      { tenantId: 'beta', tenantName: 'Beta Council', email: 'other@example.com', ipCountry: null, userAgent: null, createdAt: '2026-11-14 06:00:00' },
    ]
    renderAt('/tenants?tab=logins')
    await screen.findByText('someone@example.com')
    for (const h of ['Tenant', 'Email', 'Country', 'Time']) {
      expect(screen.getByRole('columnheader', { name: h })).toBeInTheDocument()
    }
    const first = within(screen.getByRole('row', { name: /someone@example.com/ }))
    expect(first.getByText('Alpha Coalition')).toBeInTheDocument()
    expect(first.getByText('US')).toBeInTheDocument()
    expect(first.getByText(new Date('2026-11-14 05:00:00Z').toLocaleString())).toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /other@example.com/ })).getByText('—')).toBeInTheDocument()
  })

  it('shows an empty state when there are no attempts', async () => {
    renderAt('/tenants?tab=logins')
    expect(await screen.findByText('No unknown login attempts recorded.')).toBeInTheDocument()
  })

  it('opens straight to the logins tab on a direct load of ?tab=logins', async () => {
    renderAt('/tenants?tab=logins')
    await screen.findByText('No unknown login attempts recorded.')
    expect(screen.getByRole('tab', { name: 'Unknown logins' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Tenants' })).toHaveAttribute('aria-selected', 'false')
  })

  it('falls back to the tenant table for an unknown tab value', async () => {
    renderAt('/tenants?tab=nonsense')
    expect(await screen.findByText('Alpha Coalition')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Tenants' })).toHaveAttribute('aria-selected', 'true')
  })

  it('returns to the table and clears the tab from the address when Tenants is picked again', async () => {
    const user = userEvent.setup()
    renderAt('/tenants?tab=logins')
    await screen.findByText('No unknown login attempts recorded.')
    await user.click(screen.getByRole('tab', { name: 'Tenants' }))
    expect(await screen.findByText('Alpha Coalition')).toBeInTheDocument()
    expect(screen.getByTestId('where').textContent).toBe('/tenants')
  })

  it('moves between tabs with the arrow, Home, and End keys', async () => {
    const user = userEvent.setup()
    renderAt()
    await screen.findByText('Alpha Coalition')
    const [first, second] = screen.getAllByRole('tab')
    first.focus()
    await user.keyboard('{ArrowRight}')
    expect(second).toHaveFocus()
    expect(second).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowRight}')
    expect(first).toHaveFocus()
    await user.keyboard('{End}')
    expect(second).toHaveFocus()
    await user.keyboard('{Home}')
    expect(first).toHaveFocus()
    expect(first).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowLeft}')
    expect(second).toHaveFocus()
  })
})
