import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// A plain function behind the mock: vitest reports a rejection that a vi.fn returned as unhandled.
type Row = Record<string, any>
const calls: string[] = []
let ticks: Row[] = []
let changes: Row[] = []
let kw: Row[] = []
let feedPages: { entries: Row[]; hasMore: boolean }[] = []
let feedFails = false
let feedCalls = 0
let ticksFail = false
vi.mock('../lib/api', () => ({
  api: async (path: string) => {
    calls.push(path)
    if (path === '/admin/dash/states') return { states: [] }
    if (path === '/admin/dash/sync/sessions') return { active: [], sineDie: [] }
    if (path === '/admin/dash/sync/ticks') { if (ticksFail) throw new Error('boom'); return { syncs: ticks } }
    if (/^\/admin\/dash\/sync\/ticks\/\d+\/changes$/.test(path)) return { changes }
    if (path === '/admin/dash/sync/keyword-union') return { states: kw }
    if (/^\/admin\/dash\/activity\?limit=50&offset=\d+$/.test(path)) {
      if (feedFails) throw new Error('boom')
      return feedPages[feedCalls++] ?? { entries: [], hasMore: false }
    }
    throw new Error(`unplanned api path ${path}`)
  },
}))

import States from './States'

const tick = (over: Row = {}): Row => ({
  id: 1, sessionId: 1, sessionName: 'AA 2026', state: 'AA', syncedAt: '2026-10-14T05:00:00.000Z',
  billsChecked: 40, billsChanged: 7, billsQueued: 3, status: 'ok', error: null, ...over,
})
const change = (over: Row = {}): Row => ({
  billId: 1, state: 'AA', billNumber: 'HB 1', changeType: 'status', oldValue: 'a', newValue: 'b', detail: null, detectedAt: '2026-10-14T05:00:00.000Z', ...over,
})
const feedEntry = (n: number, over: Row = {}): Row => ({
  billId: 100 + n, state: 'BB', billNumber: `SB ${n}`, changeType: 'lastAction', oldValue: `old${n}`, newValue: `new${n}`, detail: null, detectedAt: '2026-10-14T06:00:00.000Z', ...over,
})

async function show(rows: Row[] = []) {
  ticks = rows
  render(<MemoryRouter initialEntries={['/states?tab=sync-log']}><States /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'States' })
  await waitFor(() => expect(screen.queryByText('Loading syncs…')).toBeNull())
}
const rowFor = (name: string) => screen.getByRole('row', { name: new RegExp(name) })

beforeEach(() => {
  calls.length = 0; ticks = []; changes = []; kw = []; feedPages = [{ entries: [], hasMore: false }]; feedFails = false; ticksFail = false; feedCalls = 0
})

describe('Sync log tab: recent syncs', () => {
  it('shows a pass that finished with its counts', async () => {
    await show([tick()])
    const r = within(rowFor('AA 2026'))
    expect(r.getByText('40')).toBeInTheDocument()
    expect(r.getByText('7')).toBeInTheDocument()
    expect(r.queryByText(/Failed/)).toBeNull()
  })

  it('shows a failed pass as failed with its error, not as a sync that found nothing', async () => {
    await show([tick({ id: 2, sessionName: 'BB 2026', state: 'BB', billsChecked: 0, billsChanged: 0, billsQueued: 0, status: 'failed', error: 'Provider HTTP 503' })])
    const r = within(rowFor('BB 2026'))
    expect(r.getByText(/Failed/)).toBeInTheDocument()
    expect(r.getByText(/Provider HTTP 503/)).toBeInTheDocument()
    expect(r.queryByText('0')).toBeNull()
  })

  it('shows a failed pass with no error as failed', async () => {
    await show([tick({ id: 2, sessionName: 'BB 2026', billsChecked: 0, billsChanged: 0, billsQueued: 0, status: 'failed', error: null })])
    expect(within(rowFor('BB 2026')).getByText(/Failed/)).toBeInTheDocument()
  })

  it('renders an error as plain text, never as markup', async () => {
    await show([tick({ id: 2, sessionName: 'BB 2026', status: 'failed', error: '<img src=x onerror=alert(1)><b>bold</b>' })])
    expect(within(rowFor('BB 2026')).getByText(/<img src=x onerror=alert\(1\)><b>bold<\/b>/)).toBeInTheDocument()
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('b')).toBeNull()
  })

  it('shows a pass that finished with nothing as zeros, not as failed', async () => {
    await show([tick({ billsChecked: 0, billsChanged: 0, billsQueued: 0 })])
    const r = within(rowFor('AA 2026'))
    expect(r.getAllByText('0')).toHaveLength(3)
    expect(r.queryByText(/Failed/)).toBeNull()
  })

  it('does not offer to expand a failed pass\'s changes', async () => {
    await show([tick({ id: 2, sessionName: 'BB 2026', status: 'failed', error: 'boom', billsChecked: 0, billsChanged: 0, billsQueued: 0 })])
    expect(within(rowFor('BB 2026')).getByRole('button')).toBeDisabled()
  })

  it('names each recent sync in its expand toggle', async () => {
    await show([tick(), tick({ id: 2, sessionName: 'BB 2026', state: 'BB' })])
    expect(screen.getByRole('button', { name: 'Expand AA 2026 sync' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expand BB 2026 sync' })).toBeInTheDocument()
  })

  it('expands a sync to its changed bills, and a bill to its field changes', async () => {
    changes = [change(), change({ changeType: 'title', oldValue: 'x', newValue: 'y' })]
    await show([tick()])
    fireEvent.click(screen.getByRole('button', { name: 'Expand AA 2026 sync' }))
    expect(await screen.findByText(/2 field changes across 1 bill/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Expand AA HB 1' }))
    expect(screen.getByText('a → b')).toBeInTheDocument()
    expect(screen.getByText('x → y')).toBeInTheDocument()
    expect(calls).toContain('/admin/dash/sync/ticks/1/changes')
  })

  it('says so when an expanded sync recorded no field changes', async () => {
    changes = []
    await show([tick()])
    fireEvent.click(screen.getByRole('button', { name: 'Expand AA 2026 sync' }))
    expect(await screen.findByText(/No field-level changes recorded/)).toBeInTheDocument()
  })

  it('says so when no syncs have run', async () => {
    await show([])
    expect(screen.getByText('No syncs.')).toBeInTheDocument()
  })

  it('says so when the syncs cannot be loaded, and still shows the other sections', async () => {
    ticksFail = true
    kw = [{ state: 'AA', contributingTenants: ['Tenant One'], keywordCount: 3, sampleKeywords: ['water'] }]
    render(<MemoryRouter initialEntries={['/states?tab=sync-log']}><States /></MemoryRouter>)
    expect(await screen.findByText(/Couldn.t load syncs/)).toBeInTheDocument()
    expect(await screen.findByText('Tenant One')).toBeInTheDocument()
  })
})

describe('Sync log tab: recent bill changes', () => {
  it('lists the feed that left the Overview, newest first as sent', async () => {
    feedPages = [{ entries: [feedEntry(1), feedEntry(2)], hasMore: false }]
    await show()
    const section = await screen.findByRole('region', { name: 'Recent bill changes' })
    expect(await within(section).findByText('BB SB 1')).toBeInTheDocument()
    expect(within(section).getByText('BB SB 2')).toBeInTheDocument()
    expect(within(section).getAllByText('lastAction')).toHaveLength(2)
    expect(within(section).getByText('old1 → new1')).toBeInTheDocument()
    expect(within(section).queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('shows ∅ for a missing old or new value', async () => {
    feedPages = [{ entries: [feedEntry(1, { oldValue: null, newValue: null })], hasMore: false }]
    await show()
    expect(await screen.findByText('∅ → ∅')).toBeInTheDocument()
  })

  it('loads the next page on request and appends it', async () => {
    feedPages = [{ entries: [feedEntry(1)], hasMore: true }, { entries: [feedEntry(2)], hasMore: false }]
    await show()
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('BB SB 2')).toBeInTheDocument()
    expect(screen.getByText('BB SB 1')).toBeInTheDocument()
    // The next page starts after the entries already loaded.
    expect(calls).toContain('/admin/dash/activity?limit=50&offset=1')
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('says so when there are no recent bill changes', async () => {
    await show()
    expect(await screen.findByText('No recent bill changes.')).toBeInTheDocument()
  })

  it('says so when the feed cannot be loaded', async () => {
    feedFails = true
    await show()
    expect(await screen.findByText(/Couldn.t load bill changes/)).toBeInTheDocument()
  })
})

describe('Sync log tab: keyword union', () => {
  it('lists each state\'s contributing tenants, keyword count, and a sample', async () => {
    kw = [{ state: 'AA', contributingTenants: ['Tenant One', 'Tenant Two'], keywordCount: 12, sampleKeywords: ['water', 'roads'] }]
    await show()
    const section = await screen.findByRole('region', { name: 'Per-state keyword union' })
    const r = await within(section).findByRole('row', { name: /AA/ })
    expect(within(r).getByText('Tenant One, Tenant Two')).toBeInTheDocument()
    expect(within(r).getByText('12')).toBeInTheDocument()
    expect(within(r).getByText('water, roads')).toBeInTheDocument()
  })

  it('says so when no tenant has keywords', async () => {
    await show()
    const section = await screen.findByRole('region', { name: 'Per-state keyword union' })
    expect(await within(section).findByText('No keywords.')).toBeInTheDocument()
  })
})
