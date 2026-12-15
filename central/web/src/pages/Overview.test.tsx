import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

// Fixture names, URLs, and numbers are synthetic.
type Warning = { kind: string; sentence: string; link: string; tenantId?: string; tenants?: { tenantId: string; sentence: string }[] }
const requested: string[] = []
let warnings: Warning[] = []
let overviewTenants: { id: string; name: string; url: string | null; active: boolean }[] = []
let series: any = null
let seriesFor: Record<string, any> = {}
let gates: Record<string, Promise<void>> = {}
let failRequest: string | null = null

vi.mock('../lib/api', () => ({
  api: async (path: string) => {
    requested.push(path)
    if (failRequest && path.startsWith(failRequest)) throw new Error('boom')
    if (path === '/admin/dash/overview') return { tenants: { total: overviewTenants.length, list: overviewTenants }, bills: { fullyTracked: 0, lightweight: 0 }, apiBudget: { used: 0, limit: 1, pct: 0 } }
    if (path === '/admin/dash/health') return { warnings }
    if (path.startsWith('/admin/dash/engagement/series')) {
      await gates[path]
      return seriesFor[path] ?? series
    }
    if (path === '/admin/dash/engagement/exclude-config') return { domains: [] }
    throw new Error(`unexpected request ${path}`)
  },
}))

import Overview from './Overview'
import Adoption from './Adoption'

const dates = ['2026-11-01', '2026-11-02', '2026-11-03']
const T = [
  { id: 'alpha', name: 'Alpha Coalition', active: true },
  { id: 'beta', name: 'Beta Council', active: true },
  { id: 'zero', name: 'Zero Group', active: true },
  { id: 'idle', name: 'Idle Forum', active: false },
]

function baseSeries() {
  return {
    tenants: T,
    dates,
    metrics: {
      total_members: { alpha: [10, 10, 12], beta: [5, 5, 6], zero: [3, 3, 3], idle: [100, 100, 100] },
      // alpha has no excluded count for the last date: the raw 12 stands in.
      total_members__excl: { alpha: [8, 8, null], beta: [4, 4, 4], zero: [0, 0, 0], idle: [90, 90, 90] },
      active_members_7d: { alpha: [4, 4, 5], beta: [2, 2, 3], zero: [0, 0, 0], idle: [50, 50, 50] },
      active_members_7d__excl: { alpha: [3, 3, 3], beta: [1, 1, 1], zero: [0, 0, 0], idle: [40, 40, 40] },
      votes_cast: { alpha: [20, 25, 30], beta: [10, 12, 15], zero: [0, 0, 0], idle: [200, 200, 200] },
      comments_written: { alpha: [1, 3, 5], beta: [1, 1, 2], zero: [0, 0, 0], idle: [70, 70, 70] },
    },
  }
}

beforeEach(() => {
  cleanup()
  requested.length = 0
  warnings = []
  overviewTenants = [
    { id: 'alpha', name: 'Alpha Coalition', url: 'https://alpha.example.org', active: true },
    { id: 'beta', name: 'Beta Council', url: 'javascript:alert(1)', active: true },
    { id: 'zero', name: 'Zero Group', url: 'ftp://files.example.org', active: true },
    { id: 'idle', name: 'Idle Forum', url: 'https://idle.example.org', active: false },
  ]
  series = baseSeries()
  seriesFor = {}
  gates = {}
  failRequest = null
  try { localStorage.clear() } catch { /* ignore */ }
})

const show = async () => {
  const view = render(<MemoryRouter><Overview /></MemoryRouter>)
  await screen.findByRole('row', { name: /Alpha Coalition/ })
  return view
}
const card = (label: string) => screen.getByText(label, { selector: 'div' }).parentElement as HTMLElement
const row = (name: RegExp) => screen.getByRole('row', { name })

describe('Overview: warning box', () => {
  it('renders no warning box with no warnings', async () => {
    await show()
    expect(screen.queryByRole('region', { name: 'Warnings' })).toBeNull()
  })

  it('lists each warning sentence as a link to its target', async () => {
    warnings = [
      { kind: 'state_sync', sentence: 'XX: the last three sync passes failed', link: '/states?state=XX' },
      { kind: 'stats_pull', sentence: 'Alpha Coalition: stats pull is 3 days old', link: '/tenants/alpha', tenantId: 'alpha' },
    ]
    await show()
    const box = await screen.findByRole('region', { name: 'Warnings' })
    expect(within(box).getByRole('link', { name: 'XX: the last three sync passes failed' })).toHaveAttribute('href', '/states?state=XX')
    expect(within(box).getByRole('link', { name: 'Alpha Coalition: stats pull is 3 days old' })).toHaveAttribute('href', '/tenants/alpha')
  })
})

describe('Overview: adoption cards', () => {
  it('shows the latest excluded totals across active tenants by default, with a fallback to raw where a date has no excluded count', async () => {
    await show()
    expect(within(card('Total members')).getByText('16')).toBeInTheDocument() // 12 (raw fallback) + 4 + 0
    expect(within(card('Active members (7d)')).getByText('4')).toBeInTheDocument() // 3 + 1 + 0
    expect(within(card('Votes cast')).getByText('45')).toBeInTheDocument() // no excluded variant: raw
    expect(within(card('Comments')).getByText('7')).toBeInTheDocument()
  })

  it('draws a trend line on each card over the selected range', async () => {
    await show()
    for (const label of ['Active members (7d)', 'Total members', 'Votes cast', 'Comments']) {
      expect(within(card(label)).getByRole('img', { name: `${label} trend` }).querySelector('polyline')).not.toBeNull()
    }
  })

  it('asks for the series over the chosen range', async () => {
    await show()
    expect(requested).toContain('/admin/dash/engagement/series?days=90')
    await userEvent.selectOptions(screen.getByLabelText('Date range'), '30')
    await waitFor(() => expect(requested).toContain('/admin/dash/engagement/series?days=30'))
  })

  it('shows raw counts with the exclusion toggle off', async () => {
    await show()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Exclude internal users' }))
    expect(within(card('Total members')).getByText('21')).toBeInTheDocument() // 12 + 6 + 3
    expect(within(row(/Alpha Coalition/)).getAllByText('12').length).toBeGreaterThan(0)
  })

  it('leaves inactive tenants out of the totals until show inactive is on', async () => {
    await show()
    expect(within(card('Total members')).queryByText('106')).toBeNull()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show inactive tenants' }))
    expect(within(card('Total members')).getByText('106')).toBeInTheDocument() // 16 + 90
  })
})

describe('Overview: tenants that last reported on different dates', () => {
  const lagging = () => {
    const s = baseSeries()
    s.metrics.total_members.beta = [5, 5, null as any]
    s.metrics.total_members__excl.beta = [4, 4, null as any]
    return s
  }

  it('makes a card equal the sum of the table rows when a tenant lags a date', async () => {
    series = lagging()
    await show()
    // alpha 12 (raw fallback), beta 4 (its own latest), zero 0
    expect(within(card('Total members')).getByText('16')).toBeInTheDocument()
    expect(within(row(/Beta Council/)).getByRole('cell', { name: '4' })).toBeInTheDocument()
  })

  it('has Adoption show the same latest total', async () => {
    series = lagging()
    render(<MemoryRouter><Adoption /></MemoryRouter>)
    await screen.findByRole('checkbox', { name: 'Exclude internal users' })
    expect(screen.getByText('Total Members').parentElement).toHaveTextContent('16')
  })
})

describe('Overview: range changes', () => {
  it('ignores a slow series response for a range that is no longer selected', async () => {
    let release!: () => void
    gates['/admin/dash/engagement/series?days=90'] = new Promise<void>(r => { release = r })
    const fresh = baseSeries()
    fresh.metrics.total_members__excl.alpha = [1, 1, 1]
    seriesFor['/admin/dash/engagement/series?days=30'] = fresh
    render(<MemoryRouter><Overview /></MemoryRouter>)
    await screen.findByText('Loading…')
    await userEvent.selectOptions(screen.getByLabelText('Date range'), '30')
    await screen.findByRole('row', { name: /Alpha Coalition/ })
    release()
    await new Promise(r => setTimeout(r, 20))
    // fresh: alpha 1 + beta 4 + zero 0
    expect(within(card('Total members')).getByText('5')).toBeInTheDocument()
  })
})

describe('Overview: tenant table', () => {
  it('shows members and active members per tenant, excluded by default', async () => {
    await show()
    const r = row(/Beta Council/)
    expect(within(r).getByRole('cell', { name: '4' })).toBeInTheDocument()
    expect(within(r).getByRole('cell', { name: '1' })).toBeInTheDocument()
  })

  it('links the name to the tenant detail page', async () => {
    await show()
    expect(within(row(/Alpha Coalition/)).getByRole('link', { name: 'Alpha Coalition' })).toHaveAttribute('href', '/tenants/alpha')
  })

  it("links an https site to the instance's operator sign-in start, shown as its host", async () => {
    await show()
    const link = within(row(/Alpha Coalition/)).getByRole('link', { name: 'Alpha Coalition site' })
    expect(link).toHaveAttribute('href', 'https://alpha.example.org/api/auth/operator/start')
    expect(link).toHaveTextContent('alpha.example.org')
  })

  it("sends the dashboard's origin as the Referer, which the instance requires to start a sign-in", async () => {
    await show()
    const link = within(row(/Alpha Coalition/)).getByRole('link', { name: 'Alpha Coalition site' })
    const rel = (link.getAttribute('rel') ?? '').split(/\s+/)
    expect(rel).toContain('noopener')
    expect(rel).not.toContain('noreferrer')
    expect(link).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin')
  })

  it.each(['JAVASCRIPT:alert(1)', '//evil.example', 'not a url', 'data:text/html,hi'])('renders no site link for %s', async (bad) => {
    overviewTenants = overviewTenants.map(t => t.id === 'alpha' ? { ...t, url: bad } : t)
    await show()
    const r = row(/Alpha Coalition/)
    expect(within(r).queryByRole('link', { name: 'Alpha Coalition site' })).toBeNull()
    expect(within(r).getByRole('link', { name: 'Alpha Coalition' })).toBeInTheDocument()
  })

  it.each([['Beta Council', /Beta Council/], ['Zero Group', /Zero Group/]])('renders %s with no site link for a javascript: or ftp: address', async (name, re) => {
    await show()
    const r = row(re)
    expect(within(r).queryByRole('link', { name: `${name} site` })).toBeNull()
    expect(within(r).getByRole('link', { name })).toBeInTheDocument()
  })

  it('still renders a tenant with zero members after exclusion', async () => {
    await show()
    const r = row(/Zero Group/)
    expect(within(r).getAllByText('0').length).toBeGreaterThanOrEqual(2)
  })

  it('draws a trend line per row', async () => {
    await show()
    expect(within(row(/Alpha Coalition/)).getByRole('img', { name: 'Alpha Coalition trend' })).toBeInTheDocument()
  })

  it('hides an inactive tenant until show inactive is on', async () => {
    await show()
    expect(screen.queryByRole('row', { name: /Idle Forum/ })).toBeNull()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show inactive tenants' }))
    expect(screen.getByRole('row', { name: /Idle Forum/ })).toBeInTheDocument()
  })

  it('shows OK for a healthy tenant and the sentence for a tenant with a warning', async () => {
    warnings = [
      { kind: 'stats_pull', sentence: 'Alpha Coalition: stats pull is 3 days old', link: '/tenants/alpha', tenantId: 'alpha' },
      { kind: 'ai_stalled', sentence: 'AI analysis gave up on 2 bills, oldest 3 days: Beta Council (2)', link: '/tenants/beta', tenants: [{ tenantId: 'beta', sentence: 'AI analysis gave up on 2 bills, oldest 3 days' }] },
    ]
    await show()
    await screen.findByRole('region', { name: 'Warnings' })
    expect(within(row(/Alpha Coalition/)).getByText('Alpha Coalition: stats pull is 3 days old')).toBeInTheDocument()
    expect(within(row(/Beta Council/)).getByText(/AI analysis gave up on 2 bills/)).toBeInTheDocument()
    expect(within(row(/Zero Group/)).getByText('OK')).toBeInTheDocument()
  })

  it('shows each tenant only its own stalled-AI sentence, while the box keeps the combined one', async () => {
    const combined = 'AI analysis gave up on 7 bills, oldest 5 days: Alpha Coalition (3), Beta Council (4)'
    warnings = [{
      kind: 'ai_stalled', sentence: combined, link: '/tenants',
      tenants: [
        { tenantId: 'alpha', sentence: 'AI analysis gave up on 3 bills, oldest 2 days' },
        { tenantId: 'beta', sentence: 'AI analysis gave up on 4 bills, oldest 5 days' },
      ],
    }]
    await show()
    const box = await screen.findByRole('region', { name: 'Warnings' })
    expect(within(box).getByRole('link', { name: combined })).toBeInTheDocument()
    const alpha = row(/Alpha Coalition/)
    expect(within(alpha).getByText('AI analysis gave up on 3 bills, oldest 2 days')).toBeInTheDocument()
    expect(alpha.textContent).not.toContain('Beta Council')
    expect(alpha.textContent).not.toContain('7 bills')
    const beta = row(/Beta Council/)
    expect(within(beta).getByText('AI analysis gave up on 4 bills, oldest 5 days')).toBeInTheDocument()
    expect(beta.textContent).not.toContain('Alpha Coalition')
    expect(within(row(/Zero Group/)).getByText('OK')).toBeInTheDocument()
  })

  it('shows loading, not the empty state, while the tenant data is in flight', async () => {
    let release!: () => void
    gates['/admin/dash/engagement/series?days=90'] = new Promise<void>(r => { release = r })
    render(<MemoryRouter><Overview /></MemoryRouter>)
    expect(await screen.findByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('No tenants.')).toBeNull()
    release()
    await screen.findByRole('row', { name: /Alpha Coalition/ })
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('shows an error, not the empty state, when the tenant request fails', async () => {
    failRequest = '/admin/dash/overview'
    render(<MemoryRouter><Overview /></MemoryRouter>)
    expect(await screen.findByText("Couldn't load tenants.")).toBeInTheDocument()
    expect(screen.queryByText('No tenants.')).toBeNull()
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('shows an error when the series request fails', async () => {
    failRequest = '/admin/dash/engagement/series'
    render(<MemoryRouter><Overview /></MemoryRouter>)
    expect(await screen.findByText("Couldn't load tenants.")).toBeInTheDocument()
  })

  it('shows an empty state with no tenants', async () => {
    overviewTenants = []
    series = { tenants: [], dates, metrics: {} }
    render(<MemoryRouter><Overview /></MemoryRouter>)
    expect(await screen.findByText('No tenants.')).toBeInTheDocument()
  })
})

describe('Overview: requests', () => {
  it('no longer requests the bill activity feed', async () => {
    await show()
    expect(requested.some(p => p.startsWith('/admin/dash/activity'))).toBe(false)
    expect(screen.queryByText('Recent bill changes')).toBeNull()
  })
})

describe('Overview and Adoption share the toggles', () => {
  it('keeps the defaults when storage throws', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    try {
      await show()
      expect(screen.getByRole('checkbox', { name: 'Exclude internal users' })).toBeChecked()
      expect(screen.getByRole('checkbox', { name: 'Show inactive tenants' })).not.toBeChecked()
    } finally { get.mockRestore(); set.mockRestore() }
  })

  it('keeps the exclusion choice across a remount', async () => {
    const first = await show()
    const box = screen.getByRole('checkbox', { name: 'Exclude internal users' })
    expect(box).toBeChecked()
    await userEvent.click(box)
    first.unmount()
    await show()
    expect(screen.getByRole('checkbox', { name: 'Exclude internal users' })).not.toBeChecked()
  })

  it('keeps the show-inactive choice across a remount', async () => {
    const first = await show()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show inactive tenants' }))
    first.unmount()
    await show()
    expect(screen.getByRole('checkbox', { name: 'Show inactive tenants' })).toBeChecked()
  })

  it('has Adoption read the choice Overview stored', async () => {
    const first = await show()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Exclude internal users' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show inactive tenants' }))
    first.unmount()
    render(<MemoryRouter><Adoption /></MemoryRouter>)
    expect(await screen.findByRole('checkbox', { name: 'Exclude internal users' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Show inactive tenants' })).toBeChecked()
  })

  it('has Adoption default to excluding internal users and hiding inactive tenants', async () => {
    render(<MemoryRouter><Adoption /></MemoryRouter>)
    expect(await screen.findByRole('checkbox', { name: 'Exclude internal users' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Show inactive tenants' })).not.toBeChecked()
    expect(screen.queryByRole('button', { name: /Idle Forum/ })).toBeNull()
  })
})
