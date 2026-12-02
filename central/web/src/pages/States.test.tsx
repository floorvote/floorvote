import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// A plain function behind the mock: vitest reports a rejection that a vi.fn returned as unhandled.
const calls: unknown[][] = []
let respond: () => Promise<unknown> = async () => ({ states: [] })
let sessionsResponse: () => Promise<unknown> = async () => ({ active: [], sineDie: [] })
let saveResponse: () => Promise<unknown> = async () => ({ sessionId: 0 })
vi.mock('../lib/api', () => ({
  api: (...a: unknown[]) => {
    calls.push(a)
    const path = String(a[0])
    if (path === '/admin/dash/sync/sessions') return sessionsResponse()
    if (path.startsWith('/admin/dash/sync/session/')) return saveResponse()
    // The Sync log tab's own requests.
    if (path === '/admin/dash/sync/ticks') return Promise.resolve({ syncs: [] })
    if (path === '/admin/dash/sync/keyword-union') return Promise.resolve({ states: [] })
    if (path.startsWith('/admin/dash/activity')) return Promise.resolve({ entries: [], hasMore: false })
    return respond()
  },
}))

import States from './States'

type Row = Record<string, any>
const row = (over: Row = {}): Row => ({
  state: 'RI',
  tenantCount: 2,
  provider: { id: 'legiscan', name: 'LegiScan', since: null, sinceKind: 'default', undoAvailable: false, otherProviders: [] },
  configured: { keyStatus: 'not_required', queue: 'default', warning: null },
  schedule: {
    fullHours: [5, 13, 23], rawHours: [7, 9], override: false,
    lastRead: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    nextRead: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    stale: false,
    lastPass: { at: new Date(Date.now() - 3 * 3_600_000).toISOString(), status: 'ok', error: null, billsChecked: 40, billsChanged: 7, billsQueued: 3 },
  },
  waitingFirstIngest: 0,
  calls: { provider: 'legiscan', count: 1200, coverage: 'full' },
  capabilities: { bodyEvents: false, deadlines: true, calendarEvents: { bill: 4, body: 0 } },
  ...over,
})
const merge = (base: Row, over: Row) => ({ ...base, ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, { ...base[k], ...v }])) })

async function show(rows: Row[]) {
  respond = async () => ({ states: rows })
  render(<MemoryRouter><States /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'States' })
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
}
// A row's name starts with its expand toggle's glyph.
const rowEl = (state: string) => screen.getByRole('row', { name: new RegExp(`^[▸▾] ${state}\\b`) })

beforeEach(() => {
  calls.length = 0
  sessionsResponse = async () => ({ active: [], sineDie: [] })
  saveResponse = async () => ({ sessionId: 0 })
})

describe('States page', () => {
  it('reads the states endpoint', async () => {
    await show([row()])
    expect(calls.map(c => c[0])).toContain('/admin/dash/states')
  })

  it('says so when there are no states', async () => {
    await show([])
    expect(screen.getByText(/No states/)).toBeInTheDocument()
  })

  it('says so when the states cannot be loaded', async () => {
    respond = () => Promise.reject(new Error('boom'))
    render(<MemoryRouter><States /></MemoryRouter>)
    expect(await screen.findByText(/Couldn.t load states/)).toBeInTheDocument()
  })

  it('shows a LegiScan-only state with no warning or undo note', async () => {
    await show([row()])
    const r = within(rowEl('RI'))
    expect(r.getByText('LegiScan')).toBeInTheDocument()
    expect(r.queryByText(/Undo available/)).toBeNull()
    expect(r.queryByRole('alert')).toBeNull()
    expect(r.getByText(/No key needed/)).toBeInTheDocument()
  })

  it('shows the claim or cutover date and undo available only while it can be undone', async () => {
    const since = '2026-09-20T08:00:00.000Z'
    const provider = { id: 'lims', name: 'DC Council', since, sinceKind: 'cutover' }
    await show([
      row({ state: 'DC', provider: { ...row().provider, ...provider, undoAvailable: true } }),
      row({ state: 'MD', provider: { ...row().provider, ...provider, undoAvailable: false } }),
    ])
    const date = new Date(since).toLocaleDateString()
    expect(within(rowEl('DC')).getByText(new RegExp(`Cut over ${date}`))).toBeInTheDocument()
    expect(within(rowEl('DC')).getByText(/Undo available/)).toBeInTheDocument()
    expect(within(rowEl('MD')).queryByText(/Undo available/)).toBeNull()
  })

  it('says claimed for a claim, and lists the other provider holding sessions', async () => {
    await show([row({ provider: { ...row().provider, id: 'lis', name: 'Virginia General Assembly', since: '2026-09-01T00:00:00.000Z', sinceKind: 'claim', otherProviders: ['legiscan'] } })])
    const r = within(rowEl('RI'))
    expect(r.getByText(new RegExp(`Claimed ${new Date('2026-09-01T00:00:00.000Z').toLocaleDateString()}`))).toBeInTheDocument()
    expect(r.getByText(/Also holds sessions from legiscan/)).toBeInTheDocument()
  })

  it('shows the unconfigured warning as an alert', async () => {
    await show([merge(row({ provider: { ...row().provider, id: 'lims', name: 'DC Council' } }), {
      configured: { keyStatus: 'missing', warning: "DC Council owns this state but isn't configured, so the state isn't syncing" },
    })])
    const r = within(rowEl('RI'))
    expect(r.getByRole('alert')).toHaveTextContent(/isn't configured/)
    expect(r.getByText(/Key missing/)).toBeInTheDocument()
  })

  it('shows whether the key is set and which queue the provider uses', async () => {
    await show([
      merge(row({ state: 'AA' }), { configured: { keyStatus: 'set', queue: 'own' } }),
      merge(row({ state: 'BB' }), { configured: { keyStatus: 'set', queue: 'shared' } }),
      merge(row({ state: 'CC' }), { configured: { queue: 'default' } }),
    ])
    expect(within(rowEl('AA')).getByText(/Key set/)).toBeInTheDocument()
    expect(within(rowEl('AA')).getByText(/Own ingest queue/)).toBeInTheDocument()
    expect(within(rowEl('BB')).getByText(/Shares LegiScan.s queue/)).toBeInTheDocument()
    expect(within(rowEl('CC')).getByText(/LegiScan.s queue/)).toBeInTheDocument()
  })

  it('shows the read hours, an override marker, and the last pass counts', async () => {
    await show([
      merge(row({ state: 'AA' }), { schedule: { override: true } }),
      row({ state: 'BB' }),
    ])
    const a = within(rowEl('AA'))
    expect(a.getByText(/Full 5, 13, 23 ET/)).toBeInTheDocument()
    expect(a.getByText(/Raw 7, 9 ET/)).toBeInTheDocument()
    expect(a.getByText(/Override/)).toBeInTheDocument()
    expect(a.getByText(/40 checked · 7 changed · 3 queued/)).toBeInTheDocument()
    expect(within(rowEl('BB')).queryByText(/Override/)).toBeNull()
  })

  it('omits raw hours for a snapshot provider', async () => {
    await show([merge(row(), { schedule: { rawHours: null } })])
    expect(within(rowEl('RI')).queryByText(/Raw/)).toBeNull()
  })

  it('shows last and next read, and flags a state with no recent read', async () => {
    await show([
      row({ state: 'AA' }),
      merge(row({ state: 'BB' }), { schedule: { lastRead: null, nextRead: null, stale: true, lastPass: null } }),
    ])
    expect(within(rowEl('AA')).getByText(/Last read 3 hours ago/)).toBeInTheDocument()
    expect(within(rowEl('AA')).getByText(/Next read in 2 hours/)).toBeInTheDocument()
    expect(within(rowEl('BB')).getByText(/Never read/)).toBeInTheDocument()
    expect(within(rowEl('BB')).getByText(/No recent read/)).toBeInTheDocument()
    expect(within(rowEl('BB')).getByText(/Nothing scheduled/)).toBeInTheDocument()
    expect(within(rowEl('BB')).getByText(/No pass logged/)).toBeInTheDocument()
  })

  it('shows the last pass\'s time and counts', async () => {
    await show([merge(row(), { schedule: { lastPass: {
      at: new Date(Date.now() - 2 * 3_600_000).toISOString(), status: 'ok', error: null, billsChecked: 40, billsChanged: 7, billsQueued: 3,
    } } })])
    expect(within(rowEl('RI')).getByText(/Last pass 2 hours ago · 40 checked · 7 changed · 3 queued/)).toBeInTheDocument()
  })

  it('shows a failed last pass as failed with its time and error, and no counts', async () => {
    await show([merge(row(), { schedule: { lastPass: {
      at: new Date(Date.now() - 2 * 3_600_000).toISOString(), status: 'failed', error: 'Error: LIMS is down',
      billsChecked: 0, billsChanged: 0, billsQueued: 0,
    } } })])
    const r = within(rowEl('RI'))
    expect(r.getByText(/Last pass failed 2 hours ago/)).toBeInTheDocument()
    expect(r.getByText(/LIMS is down/)).toBeInTheDocument()
    expect(r.queryByText(/0 checked/)).toBeNull()
    expect(r.queryByText(/No pass logged/)).toBeNull()
  })

  it('shows a failed last pass without an error as failed', async () => {
    await show([merge(row(), { schedule: { lastPass: {
      at: new Date(Date.now() - 2 * 3_600_000).toISOString(), status: 'failed', error: null, billsChecked: 0, billsChanged: 0, billsQueued: 0,
    } } })])
    expect(within(rowEl('RI')).getByText(/Last pass failed 2 hours ago/)).toBeInTheDocument()
  })

  it('shows a pass that finished with nothing as zero checked, not as failed', async () => {
    await show([merge(row(), { schedule: { lastPass: {
      at: new Date(Date.now() - 2 * 3_600_000).toISOString(), status: 'ok', error: null, billsChecked: 0, billsChanged: 0, billsQueued: 0,
    } } })])
    const r = within(rowEl('RI'))
    expect(r.getByText(/0 checked · 0 changed · 0 queued/)).toBeInTheDocument()
    expect(r.queryByText(/failed/)).toBeNull()
  })

  it('shows how many moved bills still wait for their first ingest', async () => {
    await show([row({ state: 'AA', waitingFirstIngest: 17 }), row({ state: 'BB' })])
    expect(within(rowEl('AA')).getByText(/17 bills waiting for first ingest/)).toBeInTheDocument()
    expect(within(rowEl('BB')).queryByText(/waiting for first ingest/)).toBeNull()
  })

  it('says one bill, not one bills', async () => {
    await show([row({ waitingFirstIngest: 1 })])
    expect(within(rowEl('RI')).getByText(/1 bill waiting for first ingest/)).toBeInTheDocument()
  })

  it('shows logged calls, marks partial ones, and says not recorded rather than zero', async () => {
    await show([
      row({ state: 'AA' }),
      row({ state: 'BB', calls: { provider: 'lis', count: 9, coverage: 'partial' } }),
      row({ state: 'CC', calls: { provider: 'mga', count: 0, coverage: 'none' } }),
      row({ state: 'DD', calls: { provider: 'lims', count: 0, coverage: 'full' } }),
    ])
    expect(within(rowEl('AA')).getByText(/1,200 calls this month/)).toBeInTheDocument()
    expect(within(rowEl('BB')).getByText(/9 calls this month \(partial\)/)).toBeInTheDocument()
    expect(within(rowEl('CC')).getByText(/Not recorded/)).toBeInTheDocument()
    expect(within(rowEl('CC')).queryByText(/0 calls/)).toBeNull()
    expect(within(rowEl('DD')).getByText(/0 calls this month/)).toBeInTheDocument()
  })

  it('shows what the state data supports and the calendar events held', async () => {
    await show([
      merge(row({ state: 'AA' }), { capabilities: { bodyEvents: true, deadlines: false, calendarEvents: { bill: 2, body: 3 } } }),
      row({ state: 'BB' }),
    ])
    expect(within(rowEl('AA')).getByText(/Body events/)).toBeInTheDocument()
    expect(within(rowEl('AA')).queryByText(/Deadlines/)).toBeNull()
    expect(within(rowEl('AA')).getByText(/5 calendar events/)).toBeInTheDocument()
    expect(within(rowEl('BB')).getByText(/Deadlines/)).toBeInTheDocument()
    expect(within(rowEl('BB')).getByText(/4 calendar events/)).toBeInTheDocument()
  })

  it('shows the state\'s tenant count, including none', async () => {
    await show([row({ state: 'AA', tenantCount: 0 }), row({ state: 'BB', tenantCount: 1 })])
    expect(within(rowEl('AA')).getByText(/No tenants/)).toBeInTheDocument()
    expect(within(rowEl('BB')).getByText(/1 tenant\b/)).toBeInTheDocument()
  })
})

// ---- Sessions inside a state's row, and the schedule editor (moved here from Settings). ----

const EVERY_HOUR = Array.from({ length: 24 }, (_, h) => h)
const session = (over: Row = {}): Row => ({
  sessionId: 10, state: 'AA', sessionName: 'AA 2026 Regular', yearStart: 2025, yearEnd: 2026, billCount: 42,
  lastSyncedAt: new Date(Date.now() - 5 * 3_600_000).toISOString(),
  fullSyncHours: [5, 13, 23], fullSyncIsDefault: true, rawSyncHours: [7, 9], rawSyncIsDefault: true,
  defaultFullHours: [5, 13, 23], defaultRawHours: [7, 9], snapshot: false, syncEnabled: true, sineDie: false,
  ...over,
})
const concluded = (over: Row = {}): Row => session({ sessionId: 11, sessionName: 'AA 2023 Regular', yearStart: 2023, yearEnd: 2024, billCount: 9, sineDie: true, ...over })

async function showSessions(rows: Row[], active: Row[], sineDie: Row[] = []) {
  sessionsResponse = async () => ({ active, sineDie })
  await show(rows)
}
const expand = (state: string) => fireEvent.click(screen.getByRole('button', { name: `Expand ${state}` }))
const putCall = () => calls.find(c => String(c[0]).startsWith('/admin/dash/sync/session/') && (c[1] as any)?.method === 'PUT')
const putBody = () => JSON.parse((putCall()![1] as any).body)
const grid = (name: string) => within(screen.getByRole('group', { name }))

describe('States page: a state row expands to its sessions', () => {
  it('reads the sessions endpoint the Settings page used', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expect(calls.map(c => c[0])).toContain('/admin/dash/sync/sessions')
  })

  it('lists the state\'s sessions with years, bill count, and last sync', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expect(screen.queryByText('AA 2026 Regular')).toBeNull()
    expand('AA')
    expect(screen.getByText('AA 2026 Regular')).toBeInTheDocument()
    expect(screen.getByText(/2025–2026/)).toBeInTheDocument()
    expect(screen.getByText(/42 bills/)).toBeInTheDocument()
    expect(screen.getByText(/Last synced 5 hours ago/)).toBeInTheDocument()
  })

  it('says never synced for a session with no sync, and one bill for a single bill', async () => {
    await showSessions([row({ state: 'AA' })], [session({ lastSyncedAt: null, billCount: 1 })])
    expand('AA')
    expect(screen.getByText(/Never synced/)).toBeInTheDocument()
    expect(screen.getByText(/1 bill\b/)).toBeInTheDocument()
  })

  it('collapses again', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    fireEvent.click(screen.getByRole('button', { name: 'Collapse AA' }))
    expect(screen.queryByText('AA 2026 Regular')).toBeNull()
  })

  it('marks a concluded session as not synced, with no editor', async () => {
    await showSessions([row({ state: 'AA' })], [session()], [concluded()])
    expand('AA')
    expect(screen.getByText('AA 2023 Regular')).toBeInTheDocument()
    expect(screen.getByText(/2023–2024/)).toBeInTheDocument()
    expect(screen.getByText(/9 bills/)).toBeInTheDocument()
    expect(screen.getByText(/Concluded — not synced/)).toBeInTheDocument()
    // Only the active session has an editor.
    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(1)
  })

  it('lists a state with only concluded sessions as not synced, and offers no editor', async () => {
    await showSessions([row({ state: 'AA' })], [], [concluded()])
    expand('AA')
    expect(screen.getByText(/Concluded — not synced/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByText(/No sessions/)).toBeNull()
  })

  it('says so for a state that has no sessions', async () => {
    await showSessions([row({ state: 'AA' })], [])
    expand('AA')
    expect(screen.getByText(/No sessions/)).toBeInTheDocument()
  })

  it('shows each state only its own sessions', async () => {
    await showSessions([row({ state: 'AA' }), row({ state: 'BB' })], [
      session(), session({ sessionId: 20, state: 'BB', sessionName: 'BB 2026 Regular' }),
    ])
    expand('BB')
    expect(screen.getByText('BB 2026 Regular')).toBeInTheDocument()
    expect(screen.queryByText('AA 2026 Regular')).toBeNull()
  })

  it('still shows the states when the sessions cannot be loaded, and says so in the row', async () => {
    sessionsResponse = () => Promise.reject(new Error('boom'))
    await show([row({ state: 'AA' })])
    expect(within(rowEl('AA')).getByText('AA')).toBeInTheDocument()
    expand('AA')
    expect(screen.getByText(/Couldn.t load sessions/)).toBeInTheDocument()
  })
})

describe('States page: the schedule editor', () => {
  it('saves full hours, raw hours, and the enabled switch to the sessions save endpoint', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    fireEvent.click(grid('Full sync hours (ET)').getByRole('button', { name: '0' }))
    fireEvent.click(grid('Raw sync hours (ET)').getByRole('button', { name: '1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: /sync enabled/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(putCall()).toBeTruthy())
    expect(putCall()![0]).toBe('/admin/dash/sync/session/10')
    expect(putBody()).toEqual({ fullSyncHoursEt: [0, 5, 13, 23], rawSyncHoursEt: [1, 7, 9], syncEnabled: false })
  })

  it('applies a preset to both grids before saving', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    fireEvent.click(screen.getByRole('button', { name: 'Frequent' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(putCall()).toBeTruthy())
    expect(putBody()).toMatchObject({ fullSyncHoursEt: [1, 5, 9, 13, 17, 21], rawSyncHoursEt: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22] })
  })

  it('marks hours that match no preset as custom, and clears it on a preset', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    expect(screen.queryByText('(custom)')).toBeNull()
    fireEvent.click(grid('Full sync hours (ET)').getByRole('button', { name: '0' }))
    expect(screen.getByText('(custom)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Default' }))
    expect(screen.queryByText('(custom)')).toBeNull()
  })

  it('shows a save error and keeps the edit', async () => {
    saveResponse = () => Promise.reject(new Error('Hours must be 0 to 23'))
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    fireEvent.click(grid('Full sync hours (ET)').getByRole('button', { name: '0' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Hours must be 0 to 23')).toBeInTheDocument()
    expect(screen.getByText('(custom)')).toBeInTheDocument()
    expect(grid('Full sync hours (ET)').getByRole('button', { name: '0' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
  })

  it('clears the error on the next save, and reloads the states and sessions after a good one', async () => {
    saveResponse = () => Promise.reject(new Error('nope'))
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('nope')).toBeInTheDocument()
    saveResponse = async () => ({ sessionId: 10 })
    const before = calls.filter(c => c[0] === '/admin/dash/states').length
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByText('nope')).toBeNull())
    await waitFor(() => expect(calls.filter(c => c[0] === '/admin/dash/states').length).toBe(before + 1))
    expect(calls.filter(c => c[0] === '/admin/dash/sync/sessions').length).toBeGreaterThan(1)
  })

  it('hides raw hours for a snapshot provider\'s session, and fills Default with the provider hours', async () => {
    await showSessions([row({ state: 'AA' })], [session({
      snapshot: true, rawSyncHours: [], defaultRawHours: [], fullSyncHours: [6], fullSyncIsDefault: false, defaultFullHours: EVERY_HOUR,
    })])
    expand('AA')
    expect(screen.queryByText('Raw sync hours (ET)')).toBeNull()
    expect(screen.getByText('Full sync hours (ET)')).toBeInTheDocument()
    expect(screen.getByText('(custom)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Default' }))
    expect(screen.queryByText('(custom)')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(putCall()).toBeTruthy())
    expect(putBody().fullSyncHoursEt).toEqual(EVERY_HOUR)
  })

  it('keeps the raw hours for a session that has a raw pass', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    expect(screen.getByText('Raw sync hours (ET)')).toBeInTheDocument()
  })

  it('shows an editor for a session whose sync is switched off, so it can be switched back on', async () => {
    await showSessions([row({ state: 'AA' })], [session({ syncEnabled: false })])
    expand('AA')
    expect(screen.getByRole('checkbox', { name: /sync enabled/i })).not.toBeChecked()
  })
})

// ---- Tabs ----

import { Routes, Route, useLocation } from 'react-router-dom'
function Probe() { const l = useLocation(); return <span data-testid="at">{l.pathname}{l.search}</span> }
const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="*" element={<><States /><Probe /></>} /></Routes>
  </MemoryRouter>,
)

describe('States page: tabs', () => {
  beforeEach(() => { respond = async () => ({ states: [row({ state: 'AA' })] }) })

  it('offers the States and Sync log tabs, with States selected', async () => {
    renderAt('/states')
    expect(screen.getByRole('tab', { name: 'States' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Sync log' })).toHaveAttribute('aria-selected', 'false')
    expect(await screen.findByRole('row', { name: /^[▸▾] AA\b/ })).toBeInTheDocument()
  })

  it('opens the Sync log tab from the address, without loading the table first', async () => {
    renderAt('/states?tab=sync-log')
    expect(screen.getByRole('tab', { name: 'Sync log' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByRole('region', { name: 'Recent syncs' })).toBeInTheDocument()
    expect(screen.queryByRole('row', { name: /^[▸▾] AA\b/ })).toBeNull()
  })

  it('falls back to the States tab for an unknown tab value', async () => {
    renderAt('/states?tab=nonsense')
    expect(screen.getByRole('tab', { name: 'States' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByRole('row', { name: /^[▸▾] AA\b/ })).toBeInTheDocument()
  })

  it('keeps the tab in the address, and drops it again for States', async () => {
    renderAt('/states')
    fireEvent.click(screen.getByRole('tab', { name: 'Sync log' }))
    expect(screen.getByTestId('at').textContent).toBe('/states?tab=sync-log')
    expect(await screen.findByRole('region', { name: 'Recent syncs' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'States' }))
    expect(screen.getByTestId('at').textContent).toBe('/states')
    expect(await screen.findByRole('row', { name: /^[▸▾] AA\b/ })).toBeInTheDocument()
  })
})

describe('States page: the health warning\'s link', () => {
  it('opens the row of the state named in the address, so a warning lands on its evidence', async () => {
    sessionsResponse = async () => ({ active: [session()], sineDie: [] })
    respond = async () => ({ states: [row({ state: 'AA' }), row({ state: 'BB' })] })
    renderAt('/states?state=AA')
    expect(await screen.findByText('AA 2026 Regular')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Collapse AA' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expand BB' })).toBeInTheDocument()
  })

  it('opens nothing for a state that is not in the table', async () => {
    respond = async () => ({ states: [row({ state: 'AA' })] })
    renderAt('/states?state=ZZ')
    expect(await screen.findByRole('button', { name: 'Expand AA' })).toBeInTheDocument()
  })
})

describe('States page: unsaved schedule edits survive', () => {
  const edit = () => fireEvent.click(grid('Full sync hours (ET)').getByRole('button', { name: '0' }))
  const pressed = () => grid('Full sync hours (ET)').getByRole('button', { name: '0' }).getAttribute('aria-pressed')

  it('across collapsing and expanding the row', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    edit()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse AA' }))
    expand('AA')
    expect(pressed()).toBe('true')
    expect(screen.getByText('(custom)')).toBeInTheDocument()
  })

  it('across a trip to the Sync log tab and back', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    edit()
    fireEvent.click(screen.getByRole('tab', { name: 'Sync log' }))
    fireEvent.click(screen.getByRole('tab', { name: 'States' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Expand AA' }))
    expect(await screen.findByText('(custom)')).toBeInTheDocument()
    expect(pressed()).toBe('true')
  })

  it('until a save clears the draft', async () => {
    await showSessions([row({ state: 'AA' })], [session()])
    expand('AA')
    edit()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(putCall()).toBeTruthy())
    // The server now holds the edit.
    sessionsResponse = async () => ({ active: [session({ fullSyncHours: [0, 5, 13, 23] })], sineDie: [] })
    fireEvent.click(await screen.findByRole('button', { name: 'Collapse AA' }))
    expand('AA')
    expect(screen.queryByText('(custom)')).toBeNull()
  })
})
