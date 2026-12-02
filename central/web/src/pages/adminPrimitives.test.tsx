import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

// Source text of every admin-app file (and the brand tokens), read at build time so the checks need no node types.
const sources = import.meta.glob<string>(['../**/*.{ts,tsx,css}', '!../**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true })
const brandTokens = Object.values(import.meta.glob<string>('../../../../shared/tokens.ts', { query: '?raw', import: 'default', eager: true }))[0]
const pageSources = Object.entries(sources).filter(([p]) => p.startsWith('../pages/'))

// Fixtures are invented; paths are matched exactly so a page cannot quietly read a path this test did not plan for.
const tenantRows = [
  {
    id: 'multi-1', name: 'Multi Example', states: ['AA', 'BB'],
    billCounts: { keyword: 5, manual: 2, null: 1, total: 8 },
    stateBreakdown: [
      { state: 'AA', keyword: 3, manual: 1, null: 0, total: 4 },
      { state: 'BB', keyword: 2, manual: 1, null: 1, total: 4 },
    ],
    keywordCount: 4, lastBillIngestedAt: null, lastActivityAt: null,
  },
  {
    id: 'single-1', name: 'Single Example', states: ['AA'],
    billCounts: { keyword: 1, manual: 0, null: 0, total: 1 },
    stateBreakdown: [{ state: 'AA', keyword: 1, manual: 0, null: 0, total: 1 }],
    keywordCount: 1, lastBillIngestedAt: null, lastActivityAt: null,
  },
]
const syncTick = {
  id: 7, sessionId: 1, sessionName: 'AA 2026', state: 'AA', syncedAt: '2026-10-14T05:00:00.000Z',
  billsChecked: 40, billsChanged: 2, billsQueued: 1, status: 'ok', error: null,
}
const syncChanges = [
  { billId: 1, state: 'AA', billNumber: 'HB 1', changeType: 'status', oldValue: 'a', newValue: 'b', detail: null, detectedAt: '2026-10-14T05:00:00.000Z' },
  { billId: 1, state: 'AA', billNumber: 'HB 1', changeType: 'title', oldValue: 'x', newValue: 'y', detail: null, detectedAt: '2026-10-14T05:01:00.000Z' },
]
let unknownAttempts: unknown[] = []
let tenantList: unknown[] = tenantRows
let ticks: unknown[] = [syncTick]
const series = {
  tenants: [{ id: 't1', name: 'Tenant One' }],
  dates: ['2026-10-01', '2026-10-02'],
  metrics: { total_members: { t1: [1, 2] } },
}
const fixtures: Record<string, () => unknown> = {
  '/admin/dash/tenants': () => ({ tenants: tenantList }),
  '/admin/dash/unknown-logins': () => ({ attempts: unknownAttempts }),
  '/admin/dash/sync/states': () => ({ states: [{ state: 'AA', activeSessions: 1, lastSyncedAt: null, lastBillChangeAt: null, stale: false }] }),
  '/admin/dash/sync/sessions': () => ({ active: [], sineDie: [] }),
  '/admin/dash/sync/keyword-union': () => ({ states: [] }),
  '/admin/dash/sync/ticks': () => ({ syncs: ticks }),
  '/admin/dash/sync/ticks/7/changes': () => ({ changes: syncChanges }),
  '/admin/dash/states': () => ({ states: [] }),
  '/admin/dash/overview': () => ({ tenants: { total: 0, list: [] }, bills: { fullyTracked: 0, lightweight: 0 }, apiBudget: { used: 0, limit: 1, pct: 0 } }),
  '/admin/dash/engagement/overview': () => ({ tenantCount: 0, asOfDate: null, totals: { active_members_7d: 0, total_members: 0, votes_cast: 0, bills_with_engagement: 0 } }),
  '/admin/dash/activity?limit=50&offset=0': () => ({ entries: [], hasMore: false }),
  '/admin/dash/engagement/series?days=90': () => series,
  '/admin/dash/engagement/exclude-config': () => ({ domains: [] }),
  '/admin/dash/sync/api-budget': () => ({ monthToDate: 1, limit: 10, monthDaily: [], topCalls: [] }),
  '/admin/dash/budget/ai': () => ({ available: false, reason: 'not configured' }),
  '/admin/dash/ops-health': () => ({ tenants: [], states: [], thresholds: {} }),
  '/admin/dash/profile': () => ({ email: 'op@example.com', name: 'Op', title: '' }),
  '/admin/dash/tenants/t1': () => ({
    tenant: { id: 't1', name: 'Tenant One', states: ['AA'], aiContextPersonalized: true },
    matchTypeBreakdown: { keyword: 1, manual: 0, null: 0 },
    textStatusBreakdown: { not_checked: 0, no_texts: 0, available: 1 },
    keywordEffectiveness: [], crossTenantBills: [],
  }),
  '/admin/dash/engagement/tenants/t1': () => ({ tenant: { id: 't1', name: 'Tenant One' }, dates: [], metrics: {} }),
  '/admin/dash/tenants/t1/claim-sources': () => ({ sources: [] }),
  '/admin/dash/auth/config': () => ({ turnstileSiteKey: '' }),
}
vi.mock('../lib/api', () => ({
  ApiError: class extends Error {},
  api: async (path: string) => {
    const f = fixtures[path]
    if (!f) throw new Error(`unplanned api path ${path}`)
    return f()
  },
}))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ identity: { email: 'admin@example.com' }, setName: () => {} }) }))
vi.mock('../components/Turnstile', () => ({ Turnstile: () => null }))
// jsdom has no canvas, and these tests are about the page chrome, not the charts.
vi.mock('../components/EngagementChart', () => ({ EngagementChart: () => null }))

import Overview from './Overview'
import Adoption from './Adoption'
import Tenants from './Tenants'
import TenantDetail from './TenantDetail'
import States from './States'
import Sync from './Sync'
import Budget from './Budget'
import Settings from './Settings'
import OpsHealth from './OpsHealth'
import Profile from './Profile'
import UnknownLogins from './UnknownLogins'
import Login from './Login'
import DashVerify from './DashVerify'

beforeEach(() => {
  unknownAttempts = []
  tenantList = tenantRows
  ticks = [syncTick]
  try { localStorage.clear() } catch { /* ignore */ }
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

function renderAt(ui: React.ReactElement, path = '/') {
  const pattern = path.startsWith('/tenants/') ? '/tenants/:id' : '*'
  return render(<MemoryRouter initialEntries={[path]}><Routes><Route path={pattern} element={ui} /></Routes></MemoryRouter>)
}

describe('every page title goes through the shared PageTitle', () => {
  const pages: [string, React.ReactElement, string, string][] = [
    ['Overview', <Overview />, 'Overview', '/'],
    ['Adoption', <Adoption />, 'Adoption', '/'],
    ['Tenants', <Tenants />, 'Tenants', '/'],
    ['Tenant detail', <TenantDetail />, 'Tenant One', '/tenants/t1'],
    ['States', <States />, 'States', '/'],
    ['Sync', <Sync />, 'Sync', '/'],
    ['Budget', <Budget />, 'Budget', '/'],
    ['Settings', <Settings />, 'Settings', '/'],
    ['Ops health', <OpsHealth />, 'Ops health', '/'],
    ['Profile', <Profile />, 'Profile', '/'],
    ['Unknown logins', <UnknownLogins />, 'Unknown login attempts', '/'],
    ['Sign in', <Login />, 'Sign in to Central Admin', '/'],
    ['Verify sign-in', <DashVerify />, 'Sign in to Central Admin', '/?token=abc'],
  ]
  it.each(pages)('%s: its h1 uses the shared title class with no inline size', async (_n, ui, title, path) => {
    renderAt(ui as React.ReactElement, path)
    const h = await screen.findByRole('heading', { level: 1, name: new RegExp(title) })
    expect(h).toHaveClass('page-title')
    expect(h.style.fontSize).toBe('')
    expect(document.querySelectorAll('h1')).toHaveLength(1)
  })

  it('no page file sets a font size on its own h1', () => {
    const offenders = pageSources.filter(([, text]) => /<h1\b/.test(text)).map(([p]) => p)
    expect(offenders).toEqual([])
  })
})

describe('pages that had their own section wrapper now use the shared Section', () => {
  it.each([
    ['Budget', <Budget />, 'LegiScan API'],
    ['Settings', <Settings />, 'Sync schedules — active sessions'],
    ['Ops health', <OpsHealth />, 'Tenant pipelines'],
    ['Sync', <Sync />, 'Per-state status'],
  ] as [string, React.ReactElement, string][])('%s renders its sections through the shared component', async (_n, ui, title) => {
    renderAt(ui)
    const region = await screen.findByRole('region', { name: title })
    expect(region.querySelector('.section-card')).not.toBeNull()
  })

  it('no page file defines its own Section function', () => {
    const offenders = pageSources.filter(([, text]) => /function Section\b|const Section\b/.test(text)).map(([p]) => p)
    expect(offenders).toEqual([])
  })

  it('Sync keeps its sine die toggle inside a shared section', async () => {
    const user = userEvent.setup()
    renderAt(<Sync />)
    const toggle = await screen.findByRole('button', { name: /Sine die sessions \(0\)/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(await screen.findByText('No sine die sessions.')).toBeInTheDocument()
  })
})

describe('Tenants uses the shared table', () => {
  it('renders its rows through DataTable', async () => {
    renderAt(<Tenants />)
    await screen.findByText('Multi Example')
    expect(screen.getByRole('table')).toHaveClass('data-table')
    expect(screen.getByRole('link', { name: 'multi-1' })).toHaveAttribute('href', '/tenants/multi-1')
  })

  it('shows an Expand toggle only on multi-state tenants', async () => {
    renderAt(<Tenants />)
    await screen.findByText('Multi Example')
    expect(within(screen.getByRole('row', { name: /Multi Example/ })).getByRole('button', { name: 'Expand Multi Example' })).toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /Single Example/ })).queryByRole('button')).toBeNull()
  })

  it('opens the per-state breakdown from the keyboard and closes it again', async () => {
    const user = userEvent.setup()
    renderAt(<Tenants />)
    await screen.findByText('Multi Example')
    const btn = within(screen.getByRole('row', { name: /Multi Example/ })).getByRole('button', { name: 'Expand Multi Example' })
    btn.focus()
    await user.keyboard('{Enter}')
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    const nested = screen.getAllByRole('table').find(t => t !== screen.getAllByRole('table')[0])!
    expect(within(nested).getByText('BB')).toBeInTheDocument()
    await user.keyboard(' ')
    expect(screen.getAllByRole('table')).toHaveLength(1)
  })

  it('says so when a tenant has no ingested bills yet', async () => {
    tenantList = [{ ...tenantRows[0], stateBreakdown: [] }]
    const user = userEvent.setup()
    renderAt(<Tenants />)
    await user.click(await screen.findByRole('button', { name: 'Expand Multi Example' }))
    expect(screen.getByText('No bills ingested yet for this tenant.')).toBeInTheDocument()
  })

  it('shows the empty message when there are no tenants', async () => {
    tenantList = []
    renderAt(<Tenants />)
    expect(await screen.findByText('No tenants.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })
})

describe('Sync recent syncs use the shared table with expandable rows', () => {
  it('renders the sync rows in a shared table and expands a row to its bill changes', async () => {
    const user = userEvent.setup()
    renderAt(<Sync />)
    const row = await screen.findByRole('row', { name: /AA 2026/ })
    expect(row.closest('table')).toHaveClass('data-table')
    const btn = within(row).getByRole('button', { name: 'Expand AA 2026 sync' })
    btn.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText(/2 field changes across 1 bill/)).toBeInTheDocument()
  })

  it('expands a bill within a sync to its field changes, by keyboard', async () => {
    const user = userEvent.setup()
    renderAt(<Sync />)
    await user.click(within(await screen.findByRole('row', { name: /AA 2026/ })).getByRole('button', { name: 'Expand AA 2026 sync' }))
    const billRow = (await screen.findByText('AA HB 1')).closest('tr')!
    within(billRow).getByRole('button', { name: 'Expand AA HB 1' }).focus()
    await user.keyboard('{Enter}')
    expect(screen.getByText('a → b')).toBeInTheDocument()
    expect(screen.getByText('x → y')).toBeInTheDocument()
  })

  it('disables the toggle for a pass that changed no bills', async () => {
    ticks = [{ ...syncTick, billsChanged: 0 }]
    renderAt(<Sync />)
    const row = await screen.findByRole('row', { name: /AA 2026/ })
    expect(within(row).getByRole('button')).toBeDisabled()
  })

  it('shows a failed pass with its error across the count columns', async () => {
    ticks = [{ ...syncTick, status: 'failed', error: 'upstream timeout', billsChanged: 0 }]
    renderAt(<Sync />)
    const row = await screen.findByRole('row', { name: /AA 2026/ })
    expect(within(row).getByText('Failed: upstream timeout')).toBeInTheDocument()
    expect(within(row).queryByText('40')).toBeNull()
  })

  it('shows the empty message when no syncs have run', async () => {
    ticks = []
    renderAt(<Sync />)
    expect(await screen.findByText('No syncs.')).toBeInTheDocument()
  })
})

describe('Unknown logins uses the shared table', () => {
  it('renders attempts in a shared table', async () => {
    unknownAttempts = [
      { tenantId: 't1', tenantName: 'Tenant One', email: 'someone@example.com', ipCountry: 'US', userAgent: null, createdAt: '2026-10-14 05:00:00' },
      { tenantId: 't1', tenantName: 'Tenant One', email: 'other@example.com', ipCountry: null, userAgent: null, createdAt: '2026-10-14 06:00:00' },
    ]
    renderAt(<UnknownLogins />)
    await screen.findByText('someone@example.com')
    expect(screen.getByRole('table')).toHaveClass('data-table')
    expect(screen.getAllByRole('row')).toHaveLength(3)
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('keeps its empty message', async () => {
    renderAt(<UnknownLogins />)
    expect(await screen.findByText('No unknown login attempts recorded.')).toBeInTheDocument()
  })
})

describe('Adoption download control', () => {
  async function ready() {
    const view = renderAt(<Adoption />)
    await screen.findByRole('heading', { level: 1, name: 'Adoption' })
    return view
  }

  it('is a real button element', async () => {
    await ready()
    const btn = screen.getByRole('button', { name: /Download adoption stats/ })
    expect(btn.tagName).toBe('BUTTON')
    expect(btn).toHaveAttribute('type', 'button')
  })

  it('is reachable by keyboard and does not use a positive tabindex', async () => {
    const user = userEvent.setup()
    await ready()
    const btn = screen.getByRole('button', { name: /Download adoption stats/ })
    expect(btn).not.toHaveAttribute('tabindex', '-1')
    let reached = false
    for (let i = 0; i < 40 && !reached; i++) { await user.tab(); reached = document.activeElement === btn }
    expect(reached).toBe(true)
  })

  it('does not nest the format picker inside the button', async () => {
    await ready()
    const btn = screen.getByRole('button', { name: /Download adoption stats/ })
    expect(btn.querySelector('select')).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Download format' })).toBeInTheDocument()
  })

  function stubDownload() {
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) }))
    vi.stubGlobal('fetch', fetchMock)
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    return fetchMock
  }

  it('starts a CSV download when activated with Enter', async () => {
    const fetchMock = stubDownload()
    const user = userEvent.setup()
    await ready()
    screen.getByRole('button', { name: /Download adoption stats/ }).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0] as unknown[]).toEqual(['/admin/dash/engagement/export?format=csv&days=90', { credentials: 'include' }])
  })

  it('starts the download in the chosen format', async () => {
    const fetchMock = stubDownload()
    const user = userEvent.setup()
    await ready()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Download format' }), 'json')
    await user.click(screen.getByRole('button', { name: /Download adoption stats/ }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect((fetchMock.mock.calls[0] as unknown[])[0]).toBe('/admin/dash/engagement/export?format=json&days=90')
  })

  it('changing the format alone does not start a download', async () => {
    const fetchMock = stubDownload()
    const user = userEvent.setup()
    await ready()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Download format' }), 'json')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is disabled while the download runs', async () => {
    let release: (v: unknown) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise(r => { release = r })))
    const user = userEvent.setup()
    await ready()
    await user.click(screen.getByRole('button', { name: /Download adoption stats/ }))
    const busy = await screen.findByRole('button', { name: /Downloading/ })
    expect(busy).toBeDisabled()
    release({ ok: true, blob: async () => new Blob(['x']) })
  })
})

describe('warning color is brand Honey', () => {
  const css = sources['../styles.css']
  const honey = brandTokens.match(/accentAmber:\s*'(#[0-9a-fA-F]{6})'/)![1].toLowerCase()

  it('takes Honey from the shared brand tokens', () => {
    expect(honey).toBe('#e8a33d')
  })

  it('sets the stylesheet warning token to Honey', () => {
    const warning = css.match(/--warning:\s*(#[0-9a-fA-F]{6})/)![1].toLowerCase()
    expect(warning).toBe(honey)
  })

  it('hard-codes neither the legacy amber nor the off-brand blue anywhere in the admin app', () => {
    const banned = /#f59e0b|#3b82f6|#93c5fd/i
    const offenders = Object.entries(sources).filter(([, text]) => banned.test(text)).map(([p]) => p)
    expect(offenders).toEqual([])
  })
})
