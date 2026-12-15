import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import type { ReactNode } from 'react'

// #1220, second round. This file runs the REAL virtualizer (index.test.tsx mocks it away), because the bug lives in
// it: after a new list lands and the page is written back to the top, the virtualizer still holds its own pre-reset
// scroll offset, and as it measures the new rows (heights the 150px estimate got wrong) it scrolls the list back to
// where it was. jsdom has no layout, so the test supplies one: row heights, the scroll box, and a scrollTop whose
// 'scroll' event arrives a tick after the write, as in a browser.

const ROW_HEIGHT = 220 // not the 150px estimate, so measuring a new row shifts the rows below it
const VIEWPORT = 600
const apiCalls: string[] = []

const listState = vi.hoisted(() => ({
  total: 50,
  pageSize: 50,
  // Held open to observe the window between a request and its answer.
  gate: null as Promise<void> | null,
  viewQuery: 'status=4',
}))

vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false, settled: true }),
}))

function makeBill(id: string, n: number) {
  return {
    id, billNumber: `HB ${n}`, title: `Title ${id}`, state: 'RI', status: '2',
    session: '2025-2026', sessionId: null, yearStart: 2025, yearEnd: 2026,
    abstract: null, url: null, stateUrl: null, lastAction: 'Referred',
    lastActionDate: '2026-02-01', tenantSummary: null, tags: [], priority: null,
    matchType: 'keyword', position: null, relevanceScore: 80, aiProcessedAt: null,
    voteCounts: { support: 0, oppose: 0, neutral: 0 }, myVote: null,
    commentCount: 0, hasNote: false, hasComment: false, updatedAt: '2026-02-01 10:00:00',
    customFieldValues: {},
  }
}

// Every distinct query (filters, sort, search) is a different list, with ids no other list shares, so its rows are
// unmeasured when they arrive. Page 2 of a query continues the same ids.
function idFor(listKey: string, i: number) { return `${listKey}-${i}` }

vi.mock('../../lib/api', () => {
  class ApiError extends Error {
    constructor(public status: number, message: string) { super(message); this.name = 'ApiError' }
  }
  async function apiFetch<T>(path: string): Promise<T> {
    apiCalls.push(path)
    if (path === '/auth/me') {
      return { id: 'u', email: 'u@example.com', name: 'U', role: 'owner', title: null, canVote: true,
        emailDigestEnabled: false, emailDigestMatchesEnabled: false, emailDigestWeeklyDay: null, lastSeenFeed: null } as T
    }
    if (path === '/config') return { associationName: 'Test Assoc', states: ['RI'], positionVocabulary: ['Support', 'Oppose'], orgNoun: 'association' } as T
    if (path === '/users/me/bills') return [] as T
    if (path === '/config/custom-fields') return [] as T
    if (path === '/views') return { views: [{ id: 'v1', name: 'Passed bills', query: listState.viewQuery }] } as T
    if (path.startsWith('/bills/facets')) {
      const { facetsReply } = await import('../../test/facetsContract')
      return facetsReply(path, {
        status: { '2': 40, '4': 10 }, priority: {}, sessionName: {}, year: {}, state: { RI: 50 }, position: {}, tag: {},
        subject: {}, subjectStates: [], billStates: ['RI'], field: {}, myBillsCount: 0, newMatchesCount: 0,
      }) as T
    }
    if (path === '/bills/draft-defaults') return { billNumber: 'D1', year: 2026, tenantState: null } as T
    if (path === '/bills/draft-states') return { states: [] } as T
    if (path.startsWith('/bills?')) {
      if (listState.gate) await listState.gate
      const qs = new URLSearchParams(path.split('?')[1])
      const page = Number(qs.get('page') ?? 1)
      qs.delete('page'); qs.delete('pageSize')
      const listKey = qs.toString() || 'all'
      const from = (page - 1) * listState.pageSize
      const count = Math.max(0, Math.min(listState.pageSize, listState.total - from))
      const bills = Array.from({ length: count }, (_, k) => makeBill(idFor(listKey, from + k), from + k))
      return { bills, pagination: { page, pageSize: listState.pageSize, total: listState.total, totalPages: Math.ceil(listState.total / listState.pageSize) } } as T
    }
    return {} as T
  }
  return { apiFetch, ApiError }
})

import { BillList } from './index'
import { AuthProvider } from '../../context/AuthContext'
import { SidebarRefreshProvider } from '../../context/SidebarRefreshContext'
import { ConfigContext } from '../../context/ConfigContext'

function NavButtons() {
  const nav = useNavigate()
  const loc = useLocation()
  return (
    <>
      <button onClick={() => nav('/bills?status=4')}>go-status-4</button>
      <button onClick={() => nav(-1)}>go-back</button>
      <button onClick={() => nav(1)}>go-forward</button>
      <span data-testid="loc">{loc.pathname}{loc.search}</span>
    </>
  )
}

let n = 0
// The list remembers the last page it fetched for a URL, so each test uses a URL no other test loads.
const uniqueUrl = (extra = '') => `?lastAction=virt${++n}${extra}`
const wrapperAt = (search: string) => function W({ children }: { children: ReactNode }) {
  return (
    <main>
      <MemoryRouter initialEntries={[`/bills${search}`]}>
        <ConfigContext value={{ config: null as never, multiState: false, loading: false }}>
          <AuthProvider>
            <SidebarRefreshProvider>{children}</SidebarRefreshProvider>
            <NavButtons />
          </AuthProvider>
        </ConfigContext>
      </MemoryRouter>
    </main>
  )
}

const WAIT = { timeout: 5000 }
const mainEl = () => document.querySelector('main') as HTMLElement
const settle = (ms = 250) => act(async () => { await new Promise(r => setTimeout(r, ms)) })

let scrollWrites: number[] = []

// Gives the page's scroll box a scrollTop that fires 'scroll' a tick after it is written (as a browser does), and a
// scrollTo the virtualizer's own writes go through. Called once the page has rendered.
function installScrollBox() {
  const el = mainEl()
  let top = 0
  const write = (v: number) => {
    scrollWrites.push(v)
    const next = Math.max(0, v)
    if (next === top) return
    top = next
    setTimeout(() => el.dispatchEvent(new Event('scroll')), 0)
  }
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: write })
  el.scrollTo = ((opts: ScrollToOptions) => { if (opts.top !== undefined) write(opts.top) }) as typeof el.scrollTo
}

// The user scrolls: the page moves and the virtualizer hears of it.
async function userScrollsTo(px: number) {
  await act(async () => {
    mainEl().scrollTop = px
    await new Promise(r => setTimeout(r, 60))
  })
}

beforeEach(() => {
  apiCalls.length = 0
  scrollWrites = []
  listState.total = 50
  listState.pageSize = 50
  listState.gate = null
  listState.viewQuery = 'status=4'
  history.replaceState(null, '')
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  // The layout jsdom lacks: the scroll box is a viewport tall, a row is ROW_HEIGHT, everything else has no size.
  const sizeOf = (el: HTMLElement) => (el.tagName === 'MAIN' ? VIEWPORT : el.hasAttribute('data-index') ? ROW_HEIGHT : 0)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return sizeOf(this) })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.tagName === 'MAIN' ? VIEWPORT : 0 })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.tagName === 'MAIN' ? 900 : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.tagName === 'MAIN' ? 900 : 0 })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const h = sizeOf(this)
    return { x: 0, y: 0, top: 0, left: 0, right: 900, bottom: h, width: this.tagName === 'MAIN' ? 900 : 0, height: h, toJSON() {} } as DOMRect
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// Renders the list, makes it scrollable, and scrolls it well down, so its rows there are measured.
async function openScrolledDown(search = uniqueUrl()) {
  const view = render(<BillList />, { wrapper: wrapperAt(search) })
  await waitFor(() => expect(document.querySelectorAll('[data-index]').length).toBeGreaterThan(0), WAIT)
  installScrollBox()
  await userScrollsTo(2640)
  expect(mainEl().scrollTop).toBe(2640)
  await settle()
  expect(mainEl().scrollTop).toBe(2640)
  return view
}

const bills = () => apiCalls.filter(c => c.startsWith('/bills?'))
const rowIndexes = () => Array.from(document.querySelectorAll('[data-index]')).map(e => Number(e.getAttribute('data-index')))

async function expectAtTop(afterCalls: number) {
  await waitFor(() => expect(bills().length).toBeGreaterThan(afterCalls), WAIT)
  await settle(400)
  expect(mainEl().scrollTop).toBe(0)
  expect(Math.min(...rowIndexes())).toBe(0)
}

// The filter control, not the sort header of the same name: a header's arrow is aria-hidden, so both read "Status".
function filterButton(name: string | RegExp) {
  return screen.getAllByRole('button', { name }).find(b => !b.closest('.bill-list-header-row'))!
}

describe('BillList scroll reset against the real virtualizer', { timeout: 30000 }, () => {
  it('goes back to the top when a filter changes, while the new rows are measured', async () => {
    await openScrolledDown()
    const before = bills().length

    fireEvent.click(filterButton('Status'))
    const option = (await screen.findAllByText('Passed')).find(el => el.closest('label') !== null)
    fireEvent.click(option!)

    await expectAtTop(before)
  })

  it('goes back to the top on Reset filters', async () => {
    await openScrolledDown(uniqueUrl('&status=4'))
    const before = bills().length

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }))

    await expectAtTop(before)
  })

  it('goes back to the top when the sort changes', async () => {
    await openScrolledDown(uniqueUrl('&sort=year&dir=desc'))
    const before = bills().length

    fireEvent.click(screen.getAllByRole('button', { name: /^Relevance/ })[0])

    await expectAtTop(before)
  })

  it('goes back to the top when a search lands', async () => {
    await openScrolledDown()
    const before = bills().length

    fireEvent.change(screen.getByPlaceholderText('Search…'), { target: { value: 'row' } })

    await expectAtTop(before)
    expect(bills().some(c => c.includes('search=row'))).toBe(true)
  })

  it('does not jump a list scrolled since, after opening the view whose filters already show', async () => {
    listState.total = 100
    listState.pageSize = 50
    const observers: Array<() => void> = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { observers.push(() => cb([{ isIntersecting: true }])) }
      observe() {} unobserve() {} disconnect() {}
    })
    const url = uniqueUrl('&status=4')
    await openScrolledDown(url)

    // The filters already match the view, so the same list comes back and the page goes to the top at once.
    fireEvent.click(await screen.findByRole('button', { name: /passed bills/i }))
    const items = await screen.findAllByText('Passed bills')
    fireEvent.click(items[items.length - 1])
    await settle()
    expect(mainEl().scrollTop).toBe(0)
    const before = bills().length

    // Scrolled since, then the next page loads: nothing drags the list back to the top.
    await userScrollsTo(1800)
    scrollWrites.length = 0
    await act(async () => { observers[observers.length - 1]() })
    await waitFor(() => expect(bills().length).toBeGreaterThan(before), WAIT)
    await settle(400)
    expect(mainEl().scrollTop).toBe(1800)
    expect(scrollWrites).not.toContain(0)
  })

  it('goes back to the top when a saved view is opened', async () => {
    await openScrolledDown()
    const before = bills().length

    fireEvent.click(await screen.findByRole('button', { name: /^views$/i }))
    fireEvent.click(await screen.findByText('Passed bills'))

    await expectAtTop(before)
  })

  it('goes back to the top on a pushed navigation, and on back and forward', async () => {
    await openScrolledDown()
    let before = bills().length

    fireEvent.click(screen.getByText('go-status-4'))
    await expectAtTop(before)

    await userScrollsTo(2640)
    before = bills().length
    fireEvent.click(screen.getByText('go-back'))
    await expectAtTop(before)

    await userScrollsTo(2640)
    before = bills().length
    fireEvent.click(screen.getByText('go-forward'))
    await expectAtTop(before)
  })

  it('does not scroll when the next page loads below', async () => {
    listState.total = 100
    listState.pageSize = 50
    const observers: Array<() => void> = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { observers.push(() => cb([{ isIntersecting: true }])) }
      observe() {} unobserve() {} disconnect() {}
    })
    await openScrolledDown()
    const before = bills().length
    scrollWrites.length = 0

    await act(async () => { observers[observers.length - 1]() })
    await waitFor(() => expect(bills().length).toBeGreaterThan(before), WAIT)
    await settle(400)

    expect(mainEl().scrollTop).toBe(2640)
    expect(scrollWrites).not.toContain(0)
  })

  it('does not scroll when the same list is fetched again in the background', async () => {
    const url = uniqueUrl()
    const first = render(<BillList />, { wrapper: wrapperAt(url) })
    await waitFor(() => expect(document.querySelectorAll('[data-index]').length).toBeGreaterThan(0), WAIT)
    first.unmount()
    const before = bills().length

    // Shown at once from the last page for this URL, then asked for again with the same filters.
    render(<BillList />, { wrapper: wrapperAt(url) })
    installScrollBox()
    await userScrollsTo(1320)
    await waitFor(() => expect(bills().length).toBeGreaterThan(before), WAIT)
    await settle(400)

    expect(mainEl().scrollTop).toBe(1320)
    expect(scrollWrites).not.toContain(0)
  })

  it('still returns to the opened bill, not the top', async () => {
    const anchorIndex = 12
    history.replaceState({ billsScroll: 2640, billsAnchor: { id: idFor('lastAction=virt-return', anchorIndex), offset: 40, page: 1 } }, '')
    n += 0
    const search = '?lastAction=virt-return'
    render(<BillList />, { wrapper: wrapperAt(search) })
    await waitFor(() => expect(document.querySelectorAll('[data-index]').length).toBeGreaterThan(0), WAIT)
    installScrollBox()
    await waitFor(() => expect(mainEl().scrollTop).toBeGreaterThan(0), WAIT)
    await settle(500)

    expect(mainEl().scrollTop).toBeGreaterThan(0)
    expect(rowIndexes()).toContain(anchorIndex)
  })
})
