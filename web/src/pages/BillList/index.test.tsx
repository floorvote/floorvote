import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import type { ReactNode } from 'react'

// Renders the current pathname + hash so navigation tests can assert where a
// click landed (including the #section-* anchor on the bill detail page).
function LocationProbe() {
  const loc = useLocation()
  return <div data-testid="loc">{loc.pathname}{loc.search}{loc.hash}</div>
}

// --- Mock the API client ----------------------------------------------------
// BillList (and the AuthProvider it renders under) talk to the backend only
// through apiFetch. We route by path and record the calls so we can assert the
// list both renders the fixture and re-fetches when a filter changes.
const apiCalls: string[] = []
// While set, an on-demand facets reply (only=) waits for it, so a test can act while that request is out.
const lazyHold = vi.hoisted(() => ({ gate: null as Promise<void> | null }))

// Lets a test hold the `/bills/:id` prefetch open so it can observe the
// navigation-pending window (when the body should carry the wait-cursor class).
const deferred: {
  resolveBillDetail: ((v: unknown) => void) | null
  rejectVote: ((reason?: unknown) => void) | null
} = { resolveBillDetail: null, rejectVote: null }

// Lets a test force the vote endpoint to reject so we can assert the optimistic
// vote rolls back.
const voteReject = { value: false }

// Lets a test force the `/bills?` list fetch to fail (e.g. an over-cap filter
// selection returning 400), so we can assert the toolbar/chip row survive it.
const billsListError = vi.hoisted(() => ({ value: null as string | null }))

// Lets a test answer `/bills/facets` itself (e.g. hold one reply open so a
// later request can overtake it) and swap the bills the list returns. Both
// default to null, which keeps the fixture behaviour every other test relies on.
const facetsState = vi.hoisted(() => ({
  respond: null as ((path: string) => unknown) | null,
  bills: null as unknown[] | null,
}))

// Lets a test serve /bills in pages and hold the list fetch open. `all` null keeps the fixture
// behaviour every other test relies on.
const pagedState = vi.hoisted(() => ({
  all: null as unknown[] | null,
  gate: null as Promise<void> | null,
  // Small pages keep the rendered rows few; the list takes the page size from the reply, not from its own request.
  pageSize: 20,
  // A page number whose request fails for good (a 500, which is not retried).
  failPage: null as number | null,
}))

// What the mocked virtualizer lays out, so a test can reproduce a remount: `heights` are the rows' real heights, and
// `measured` says whether this virtualizer has measured them yet (a fresh one, after a remount, has only its
// 150px estimate). scrollToIndex records its calls and lands where this layout puts the row.
const virtState = vi.hoisted(() => ({
  heights: null as number[] | null,
  measured: true,
  scrollToIndexCalls: [] as Array<{ index: number; align?: string }>,
}))

// Lets a test hold the `/views` fetch open (to simulate it resolving on a
// later tick than the mount commit) and control what it eventually resolves
// with. Defaults to an immediate empty list, matching every test that doesn't
// care about saved views.
const viewsState: { deferred: boolean; response: { views: Array<{ id: string; name: string; query: string; slug?: string; previousSlug?: string | null; subscribed?: boolean }> } } =
  { deferred: false, response: { views: [] } }
let resolveViews: ((v: unknown) => void) | null = null

// Lets a test hold the `/config/custom-fields` fetch open, so a `field.` filter
// or view can be active in the URL before customFieldDefs resolves — the
// scenario the chip-label and useBillFilters re-resolution fixes are for.
// Defaults to an immediate empty list, matching every test that doesn't care.
type CustomFieldDefFixture = { id: string; name: string; slug: string | null; type: 'binary' | 'dropdown' | 'text' | 'date'; options: string[] | null; displayOrder: number }
const customFieldsState: { deferred: boolean; response: CustomFieldDefFixture[] } = { deferred: false, response: [] }
let resolveCustomFields: ((v: unknown) => void) | null = null

// Records every PUT /admin/views/:id body so a test can assert on the exact
// query the overwrite handler sent. Mirrors the server's validateViewQuery
// (savedViewsApi.ts) closely enough to reproduce the 400 an empty query
// causes for real, rather than only checking a button was clicked.
const overwriteCalls: Array<{ id: string; query: string | undefined }> = []

// Records every POST /admin/views body, so a test can assert on the exact
// query a new saved view is created with — the "Save as view" counterpart to
// overwriteCalls above.
const saveViewCalls: Array<{ name: string | undefined; query: string | undefined }> = []

// Records each POST /bills/bulk-delete body and lets a test shape the reply (default: every id deleted).
// A preview (`preview: true`) is recorded apart, and by default counts the drafts and filed bills it
// names from the bills the list shows, with no engagement.
type BulkDeleteBody = { ids?: string[]; filter?: string; includeEngaged?: boolean; preview?: boolean }
const bulkDeleteState = vi.hoisted(() => ({
  bodies: [] as Array<BulkDeleteBody>,
  previewBodies: [] as Array<BulkDeleteBody>,
  respond: null as ((body: BulkDeleteBody) => unknown) | null,
  preview: null as ((body: BulkDeleteBody) => unknown) | null,
}))

// Mutable so one test can opt into a locked demo tenant. Member votes are on the
// server's demo allowlist, so handleVote must NOT consult demoLocked — see the
// "list-page votes on a locked demo tenant" describe below.
const demoState = vi.hoisted(() => ({ demoLocked: false, demoMode: false, settled: true }))
vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: demoState.demoMode, demoLocked: demoState.demoLocked, settled: demoState.settled }),
}))

const CONFIG = {
  associationName: 'Test Assoc',
  states: ['RI'],
  positionVocabulary: ['Support', 'Oppose', 'Amend', 'Monitor', 'No Position'],
  orgNoun: 'association',
}

function makeBill(over: Partial<Record<string, unknown>>) {
  return {
    id: 'b1', billNumber: 'HB 1', title: 'Default bill', state: 'RI', status: '2',
    session: '2025-2026', sessionId: null, yearStart: 2025, yearEnd: 2026,
    abstract: null, url: null, stateUrl: null, lastAction: 'Referred',
    lastActionDate: '2026-02-01', tenantSummary: null, tags: [], priority: null,
    matchType: 'keyword', position: null, relevanceScore: 80, aiProcessedAt: null,
    voteCounts: { support: 0, oppose: 0, neutral: 0 }, myVote: null,
    commentCount: 0, hasNote: false, hasComment: false, updatedAt: '2026-02-01 10:00:00',
    customFieldValues: {},
    ...over,
  }
}

const BILLS = [
  makeBill({ id: 'bill-early-vote', billNumber: 'SB 2218', title: 'Early Voting Centers', status: '2', commentCount: 2, hasNote: true }),
  makeBill({ id: 'bill-voter-id', billNumber: 'HB 5042', title: 'Voter Identification Requirements', status: '1' }),
  makeBill({ id: 'bill-training', billNumber: 'SB 2500', title: 'Election Official Training', status: '4' }),
]

const FACETS = {
  status: { '1': 1, '2': 1, '4': 1 },
  priority: {},
  sessionName: {},
  year: {},
  state: { RI: 3 },
  position: {},
  tag: {},
  subject: { 'UT:Counties': 1 } as Record<string, number>,
  // Unfiltered, unlike `subjects`: every state that has subjects at all.
  subjectStates: ['UT'] as string[] | undefined,
  // Unfiltered too: every state the instance has bills in, which is what * coverage means.
  billStates: ['UT'] as string[] | undefined,
  field: {},
  myBillsCount: 0,
  newMatchesCount: 0,
}

// What the instance covers, as GET /config reports it, handed to BillList
// through ConfigContext. Null = config not loaded, which is what every test
// that doesn't care about covered states gets.
const configState: { value: { states: string[]; modules?: Record<string, unknown>; notificationEmailsEnabled?: boolean } | null } = { value: null }

// #449: the member's own digest switch as GET /auth/me reports it, and what the envelope on a view row sent.
const digestState = { memberOn: false, weeklyDay: null as number | null }
const digestCalls: Array<{ method: string; path: string; body: unknown }> = []

// The signed-in user's role as GET /auth/me reports it. Defaults to an owner, which
// is what every test that doesn't care about roles gets.
const authState = vi.hoisted(() => ({ role: 'owner' as string }))

vi.mock('../../lib/api', () => {
  class ApiError extends Error {
    constructor(public status: number, message: string) { super(message); this.name = 'ApiError' }
  }
  async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
    apiCalls.push(path)
    if (lazyHold.gate && path.startsWith('/bills/facets') && path.includes('only=')) await lazyHold.gate
    const putViewMatch = init?.method === 'PUT' && path.match(/^\/admin\/views\/([^/]+)$/)
    if (putViewMatch) {
      const body = init?.body ? JSON.parse(init.body as string) : {}
      overwriteCalls.push({ id: putViewMatch[1], query: body.query })
      // Same validation the real server applies (savedViewsApi.ts
      // validateViewQuery): a falsy/empty query 400s with this message.
      if ('query' in body && !body.query) {
        throw new ApiError(400, 'query is required')
      }
      return {} as T
    }
    if (init?.method === 'POST' && path === '/admin/views') {
      const body = init?.body ? JSON.parse(init.body as string) : {}
      saveViewCalls.push({ name: body.name, query: body.query })
      return {} as T
    }
    if (init?.method && (/^\/views\/[^/]+\/subscription$/.test(path) || path === '/users/me')) {
      digestCalls.push({ method: init.method, path, body: JSON.parse(init.body as string) })
      return {} as T
    }
    if (path === '/auth/me') {
      return { id: 'demo-user', email: 'demo@example.com', name: 'Demo', role: authState.role,
        title: null, canVote: true, emailDigestEnabled: digestState.memberOn, emailDigestMatchesEnabled: digestState.memberOn, emailDigestWeeklyDay: digestState.weeklyDay, lastSeenFeed: null } as T
    }
    if (path === '/config') return CONFIG as T
    if (path === '/users/me/bills') return [] as T
    if (path === '/config/custom-fields') {
      if (customFieldsState.deferred) {
        return new Promise<T>(res => { resolveCustomFields = res as (v: unknown) => void })
      }
      return customFieldsState.response as T
    }
    if (path === '/views') {
      if (viewsState.deferred) {
        return new Promise<T>(res => { resolveViews = res as (v: unknown) => void })
      }
      return viewsState.response as T
    }
    if (path.startsWith('/bills/facets')) {
      if (facetsState.respond) return facetsState.respond(path) as T
      // As the API answers `omit` and `only`: the page loads without the Subject and Committee counts.
      const { facetsReply } = await import('../../test/facetsContract')
      return facetsReply(path, FACETS) as T
    }
    if (init?.method === 'POST' && path === '/bills/bulk-delete') {
      const body = JSON.parse(init.body as string) as BulkDeleteBody
      const shown = (facetsState.bills ?? BILLS) as Array<{ id: string; isDraft?: boolean }>
      if (body.preview) {
        bulkDeleteState.previewBodies.push(body)
        if (bulkDeleteState.preview) return bulkDeleteState.preview(body) as T
        const named = body.ids ? shown.filter(b => body.ids!.includes(b.id)) : shown.filter(b => b.isDraft)
        const drafts = named.filter(b => b.isDraft).length
        const draftIds = named.filter(b => b.isDraft).map(b => b.id)
        return { draftIds, drafts, filed: named.length - drafts, engagedDrafts: 0, engagement: { votes: 0, comments: 0, notes: 0, positions: 0 } } as T
      }
      bulkDeleteState.bodies.push(body)
      const ids = body.ids ?? shown.filter(b => b.isDraft).map(b => b.id)
      return (bulkDeleteState.respond ? bulkDeleteState.respond(body) : { deleted: ids, skipped: [] }) as T
    }
    // What the Add draft bill button reads when the page mounts: a multi-state tenant with no states yet.
    if (path === '/bills/draft-defaults') return { billNumber: 'D1', year: 2026, tenantState: null } as T
    if (path === '/bills/draft-states') return { states: [] } as T
    if (path === '/bills/bulk-dismiss' || path.endsWith('/triage-dismiss')) return {} as T
    if (init?.method === 'PATCH' && path.endsWith('/priority')) return { priority: JSON.parse(init.body as string).priority } as T
    if (path.endsWith('/votes')) {
      // When a test wants the vote to fail, hold the rejection open (deferred) so
      // the optimistic count stays observable until the test triggers the failure
      // — otherwise the rollback can beat the assertion on a loaded CI runner.
      if (voteReject.value) {
        return new Promise<T>((_resolve, reject) => { deferred.rejectVote = reject })
      }
      return {} as T
    }
    // A single-bill prefetch (e.g. /bills/bill-early-vote) — held open so a
    // test can inspect state while navigation is pending.
    if (/^\/bills\/[^?]/.test(path)) {
      return new Promise<T>(res => { deferred.resolveBillDetail = res as (v: unknown) => void })
    }
    if (path.startsWith('/bills?')) {
      if (billsListError.value) throw new ApiError(400, billsListError.value)
      // Honor a status filter so the test can observe the list responding.
      const qs = new URLSearchParams(path.split('?')[1])
      const statuses = qs.getAll('status')
      if (pagedState.gate) await pagedState.gate
      if (pagedState.all) {
        const page = Number(qs.get('page') ?? 1)
        const pageSize = pagedState.pageSize
        if (pagedState.failPage === page) throw new ApiError(500, 'The list is unavailable.')
        const total = pagedState.all.length
        return { bills: pagedState.all.slice((page - 1) * pageSize, page * pageSize),
          pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } } as T
      }
      const source = (facetsState.bills ?? BILLS) as typeof BILLS
      const filtered = statuses.length > 0 ? source.filter(b => statuses.includes(b.status)) : source
      return { bills: filtered, pagination: { page: 1, pageSize: 100, total: filtered.length, totalPages: 1 } } as T
    }
    return {} as T
  }
  return { apiFetch, ApiError }
})

// --- Mock the virtualizer ---------------------------------------------------
// jsdom has no layout, so the real useVirtualizer measures a 0-height scroll
// element and renders no rows. Render every row instead so we can assert on it.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number; scrollPaddingStart?: number; getScrollElement: () => HTMLElement | null }) => {
    const sizeOf = (i: number) => (virtState.measured && virtState.heights?.[i]) || 150
    const startOf = (i: number) => { let y = 0; for (let k = 0; k < i; k++) y += sizeOf(k); return y }
    return {
      getTotalSize: () => startOf(opts.count),
      getVirtualItems: () =>
        Array.from({ length: opts.count }, (_, index) => ({
          index, key: index, start: startOf(index), size: sizeOf(index),
        })),
      measureElement: () => {},
      scrollToOffset: (offset: number) => {
        const el = opts.getScrollElement()
        if (el) el.scrollTop = offset
      },
      scrollToIndex: (index: number, o?: { align?: string }) => {
        virtState.scrollToIndexCalls.push({ index, align: o?.align })
        const el = opts.getScrollElement()
        if (el) el.scrollTop = startOf(index) - (opts.scrollPaddingStart ?? 0)
      },
    }
  },
}))

import { BillList, resetFacetCache } from './index'
import { ApiError } from '../../lib/api'
import { AuthProvider } from '../../context/AuthContext'
import { SidebarRefreshProvider, useRegisterSidebarRefresh } from '../../context/SidebarRefreshContext'
import { ConfigContext } from '../../context/ConfigContext'
import { MAX_SUBJECT_FILTERS } from '../../../../shared/limits'
import { expectClosedLabel } from '../../test/closedLabel'

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <MemoryRouter initialEntries={['/bills']}>
      <ConfigContext value={{ config: configState.value as never, multiState: (configState.value?.states.length ?? 0) > 1, loading: false }}>
        <AuthProvider>
          <SidebarRefreshProvider>{children}</SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </ConfigContext>
    </MemoryRouter>
  )
}

// Stub IntersectionObserver (infinite-scroll sentinel) — absent in jsdom.
// Use vi.stubGlobal so afterEach's unstubAllGlobals actually restores it
// (a direct globalThis assignment would leak into other test files).
class FakeIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  apiCalls.length = 0
  pagedState.all = null
  pagedState.gate = null
  pagedState.failPage = null
  virtState.heights = null
  virtState.measured = true
  virtState.scrollToIndexCalls.length = 0
  history.replaceState(null, '')
  lazyHold.gate = null
  overwriteCalls.length = 0
  saveViewCalls.length = 0
  deferred.resolveBillDetail = null
  deferred.rejectVote = null
  voteReject.value = false
  billsListError.value = null
  facetsState.respond = null
  facetsState.bills = null
  bulkDeleteState.bodies.length = 0
  bulkDeleteState.previewBodies.length = 0
  bulkDeleteState.respond = null
  bulkDeleteState.preview = null
  demoState.demoLocked = false
  demoState.demoMode = false
  demoState.settled = true
  viewsState.deferred = false
  viewsState.response = { views: [] }
  resolveViews = null
  customFieldsState.deferred = false
  customFieldsState.response = []
  resolveCustomFields = null
  configState.value = null
  digestState.memberOn = false
  digestState.weeklyDay = null
  digestCalls.length = 0
  authState.role = 'owner'
  FACETS.subject = { 'UT:Counties': 1 }
  FACETS.subjectStates = ['UT']
  FACETS.billStates = ['UT']
  document.body.classList.remove('nav-pending')
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// The filter control, not the sort header of the same name: a header's arrow is aria-hidden, so both read "Status".
function filterButton(name: string | RegExp) {
  return screen.getAllByRole('button', { name }).find(b => !b.closest('.bill-list-header-row'))!
}

describe('BillList vote failure rollback', () => {
  it('rolls back the optimistic vote when the vote request fails', async () => {
    voteReject.value = true
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    // First bill (Early Voting Centers) — its Support vote button + count.
    // Re-resolve the row on each check rather than caching the node: an optimistic
    // re-render can replace the row's DOM element, so a reference captured once can
    // go stale (an intermittent "unable to find 1/0" under load).
    // Scope by the row's own test hook rather than by DOM depth: walking
    // parentElement a fixed number of times silently broke when the vote button
    // gained a tooltip wrapper.
    const supportRow = () => screen.getAllByRole('button', { name: 'Support' })[0].closest('[data-testid="vote-row"]') as HTMLElement
    expect(within(supportRow()).getByText('0')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: 'Support' })[0])
    // Optimistic update bumps the count to 1 (the failing vote request is held
    // pending by the mock, so the count stays observably at 1)...
    await waitFor(() => expect(within(supportRow()).getByText('1')).toBeInTheDocument())
    // ...now fail the request; the count must roll back to 0.
    deferred.rejectVote?.(new ApiError(500, 'fail'))
    await waitFor(() => expect(within(supportRow()).getByText('0')).toBeInTheDocument())
  })
})

describe('BillList Add draft bill button', () => {
  it.each(['admin', 'owner'])('is shown to an %s', async role => {
    authState.role = role
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')
    expect(await screen.findByRole('button', { name: 'Add draft bill' })).toBeInTheDocument()
  })

  it('sits in a header row that wraps, so a long error cannot push past a phone-width screen', async () => {
    render(<BillList />, { wrapper: Wrapper })
    const button = await screen.findByRole('button', { name: 'Add draft bill' })
    const heading = screen.getByRole('heading', { level: 1, name: 'Bills' })
    const row = heading.parentElement as HTMLElement
    expect(row).toContainElement(button)
    expect(row.style.flexWrap).toBe('wrap')
  })

  it('is not shown to a member who is not an admin', async () => {
    authState.role = 'member'
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')
    // Absence only means something once the user has loaded: let /auth/me resolve and the page re-render.
    await waitFor(() => expect(apiCalls).toContain('/auth/me'))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.queryByRole('button', { name: 'Add draft bill' })).toBeNull()
  })

  it('reads draft-defaults and the state list once when the page mounts, and creates nothing', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByRole('button', { name: 'Add draft bill' })
    await waitFor(() => expect(apiCalls.filter(p => p.startsWith('/bills/draft'))).toEqual(['/bills/draft-defaults', '/bills/draft-states']))
    // Neither the create nor the full facets computation is paid for the menu.
    expect(apiCalls).not.toContain('/bills/draft')
  })

  it('makes no draft request for a member who is not an admin', async () => {
    authState.role = 'member'
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')
    await waitFor(() => expect(apiCalls).toContain('/auth/me'))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(apiCalls.some(p => p.startsWith('/bills/draft'))).toBe(false)
  })

  it('matches the Views control in size and line box, and is lighter in weight, so the two share a baseline', async () => {
    // A tenant with no saved views has no Views control to compare with.
    viewsState.response = { views: [{ id: 'v1', name: 'Clerk bills', query: 'subject=UT%3AElections' }] }
    render(<BillList />, { wrapper: Wrapper })
    const add = await screen.findByRole('button', { name: 'Add draft bill' })
    const views = await screen.findByRole('button', { name: /^Views$/ })
    const a = getComputedStyle(add)
    const v = getComputedStyle(views)
    expect(a.fontSize).toBe(v.fontSize)
    expect(a.fontFamily).toBe(v.fontFamily)
    expect(a.lineHeight).toBe(v.lineHeight)
    expect(a.paddingTop).toBe(v.paddingTop)
    expect(a.paddingBottom).toBe(v.paddingBottom)
    expect(Number(a.fontWeight)).toBeLessThan(Number(v.fontWeight))
    expect(a.color).toBe(v.color)
    // Both sit in the header's one flex row, which centers its items on a line.
    const row = screen.getByRole('heading', { level: 1, name: 'Bills' }).parentElement as HTMLElement
    expect(row).toContainElement(add)
    expect(row).toContainElement(views)
    expect(row.style.alignItems).toBe('center')
  })
})


describe('BillList votes on a locked demo tenant', () => {
  // Pins the handler, not the button. BillRow.test.tsx covers the vote bar being
  // enabled, but it passes its own vi.fn() for onVote, so it never reaches
  // BillList's handleVote — a reinstated `if (demoLocked) return` there would
  // make every list-page vote a silent no-op with a green suite. POST
  // /bills/:id/votes is on the server's demo allowlist; assert it actually fires.
  it('still POSTs /bills/:id/votes when the demo is locked', async () => {
    demoState.demoLocked = true
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    fireEvent.click(screen.getAllByRole('button', { name: 'Support' })[0])
    await waitFor(() => expect(apiCalls.some(p => p.endsWith('/votes'))).toBe(true))
  })
})

describe('BillList page', () => {
  it('renders the seeded bills from the API', async () => {
    render(<BillList />, { wrapper: Wrapper })

    expect(await screen.findByText('Early Voting Centers')).toBeInTheDocument()
    expect(screen.getByText('Voter Identification Requirements')).toBeInTheDocument()
    expect(screen.getByText('Election Official Training')).toBeInTheDocument()

    // Bill count reflects the full fixture.
    expect(await screen.findByText(/3 bills/)).toBeInTheDocument()

    // Column headers are fixed labels regardless of org noun.
    // The SortHeader buttons include the sort arrow indicator after the label.
    expect(screen.getAllByRole('button', { name: /^Position/ }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: /^Relevance/ }).length).toBeGreaterThan(0)

    // Sort description uses the configured org noun via orgPositionLabel.
    // Default sort shows the full hierarchy including the position label.
    expect(screen.getByText(/Sorted by:/)).toBeInTheDocument()
  })

  // The Subject filter's tooltip carries a caveat about legislatures that
  // assign no subjects, but only where it applies: when some state the instance
  // covers has no subjects. The caveat never names a state.
  describe('Subject filter tooltip', () => {
    const SHORT = 'Filter by legislature-assigned subject.'
    const CAVEAT = `${SHORT} Not all legislatures assign subjects.`

    async function hoverSubjectFilter() {
      render(<BillList />, { wrapper: Wrapper })
      await screen.findByText('Early Voting Centers')
      const subjectButton = await screen.findByRole('button', { name: 'Subject' })
      fireEvent.pointerEnter(subjectButton, { pointerType: 'mouse' })
    }

    it('is just the short text on a single-state instance with subjects', async () => {
      configState.value = { states: ['UT'] }
      await hoverSubjectFilter()
      expect(await screen.findByText(SHORT)).toBeInTheDocument()
    })

    it('is just the short text when every covered state has subjects', async () => {
      configState.value = { states: ['NJ', 'UT'] }
      FACETS.subject = { 'UT:Counties': 1, 'NJ:Elections': 2 }
      FACETS.subjectStates = ['NJ', 'UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(SHORT)).toBeInTheDocument()
    })

    // The subjects facet is scoped by the active filters, so a State=UT filter
    // (or a search that only hits UT bills) leaves NJ out of it even though NJ
    // has subjects. The tooltip must go by subjectStates, not by the facet.
    it('is just the short text when a filter hides a state that does have subjects', async () => {
      configState.value = { states: ['NJ', 'UT'] }
      FACETS.subject = { 'UT:Counties': 1 }
      FACETS.subjectStates = ['NJ', 'UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(SHORT)).toBeInTheDocument()
    })

    it('adds the caveat, without naming a state, when one covered state has no subjects', async () => {
      configState.value = { states: ['NJ', 'UT'] }
      FACETS.subjectStates = ['UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(CAVEAT)).toBeInTheDocument()
      expect(screen.queryByText(/NJ/)).not.toBeInTheDocument()
    })

    it('adds the same caveat, and no state list, when several covered states have no subjects', async () => {
      configState.value = { states: ['AZ', 'NJ', 'OH', 'UT'] }
      FACETS.subjectStates = ['UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(CAVEAT)).toBeInTheDocument()
    })

    // The instance has subjects elsewhere (so the control is offered), but not in the one state it covers.
    it('adds the caveat on a single covered state that has no subjects', async () => {
      configState.value = { states: ['NJ'] }
      FACETS.subjectStates = ['UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(CAVEAT)).toBeInTheDocument()
    })

    it('is just the short text on * coverage when every state with bills has subjects', async () => {
      configState.value = { states: ['*'] }
      FACETS.billStates = ['NJ', 'UT']
      FACETS.subjectStates = ['NJ', 'UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(SHORT)).toBeInTheDocument()
    })

    it('adds the caveat on * coverage when a state with bills has no subjects, never printing *', async () => {
      configState.value = { states: ['*'] }
      FACETS.billStates = ['NJ', 'OH', 'UT']
      FACETS.subjectStates = ['NJ', 'UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(CAVEAT)).toBeInTheDocument()
      expect(screen.queryByText(/\*/)).not.toBeInTheDocument()
    })

    it('is just the short text on * coverage when the facets carry no bill states yet', async () => {
      configState.value = { states: ['*'] }
      FACETS.billStates = undefined
      FACETS.subjectStates = ['UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(SHORT)).toBeInTheDocument()
    })

    // subjectStates leaves a suppressed state out (tested at the API seam), so
    // a suppressed state lacks subjects as far as the tooltip can tell.
    it('adds the caveat when a covered state is suppressed (absent from subjectStates)', async () => {
      configState.value = { states: ['NJ', 'UT'] }
      FACETS.subject = { 'UT:Counties': 1 }
      FACETS.subjectStates = ['UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(CAVEAT)).toBeInTheDocument()
    })

    it('is just the short text while the config has not loaded', async () => {
      configState.value = null
      FACETS.subjectStates = ['UT']
      await hoverSubjectFilter()
      expect(await screen.findByText(SHORT)).toBeInTheDocument()
    })

    // Not knowing which states have subjects, the page offers Subject only where one is picked.
    it('is just the short text while the facets carry no subjectStates yet', async () => {
      configState.value = { states: ['NJ', 'UT'] }
      FACETS.subjectStates = undefined
      render(
        <MemoryRouter initialEntries={['/bills?subject=UT%3ACounties']}>
          <ConfigContext value={{ config: configState.value as never, multiState: true, loading: false }}>
            <AuthProvider>
              <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
            </AuthProvider>
          </ConfigContext>
        </MemoryRouter>,
      )
      await screen.findByText('Early Voting Centers')
      fireEvent.pointerEnter(await screen.findByRole('button', { name: 'Subject (1)' }), { pointerType: 'mouse' })
      expect(await screen.findByText(SHORT)).toBeInTheDocument()
    })
  })

  it('re-fetches and narrows the list when a status filter is applied', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    // Open the Status filter dropdown and pick "Passed" (LegiScan code 4),
    // which only the training bill has.
    // The filter dropdown button, not the sortable column header of the same name.
    fireEvent.click(filterButton('Status'))
    // "Passed" also appears on a row's status chip, so pick the dropdown option
    // specifically: the one rendered inside a <label> (checkbox row).
    const passedOption = (await screen.findAllByText('Passed'))
      .find(el => el.closest('label') !== null)
    expect(passedOption).toBeTruthy()
    fireEvent.click(passedOption!)

    // The list re-queries /bills with status=4 ...
    await waitFor(() => {
      expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('status=4'))).toBe(true)
    })

    // ... and the other two bills drop out of the list.
    await waitFor(() => {
      expect(screen.queryByText('Early Voting Centers')).toBeNull()
    })
    expect(screen.getByText('Election Official Training')).toBeInTheDocument()
  })

  // (The "nav-pending while opening a bill" test was removed with the custom nav
  // layer — the wait cursor is now driven by the router's navigation state via
  // useNavPendingCursor; see useNavPendingCursor.test.tsx. Clicking a bill now
  // navigates straight through the router, so the indicator tests below no longer
  // hold a prefetch open.)

  it('comment indicator navigates to the bill comments section', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    fireEvent.click(screen.getByRole('button', { name: /2 comments/ }))

    await waitFor(() => {
      expect(screen.getByTestId('loc').textContent).toContain('#section-comments')
    })
  })

  it('personal note indicator navigates to the bill note section', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    fireEvent.click(screen.getByRole('button', { name: /Personal note/ }))

    await waitFor(() => {
      expect(screen.getByTestId('loc').textContent).toContain('#section-note')
    })
  })
})

// Regression for a whole-branch review finding: an over-cap filter selection
// (e.g. a 41st subject) makes /bills 400, and the old `if (error) return
// <div>...</div>` gate rendered that message in place of the ENTIRE page —
// including the toolbar and chip row, so there was no control left capable of
// removing the offending filter. The error must render inline, above a still-
// functional toolbar/chip row, so the selection that caused it can be undone.
describe('BillList list-fetch failure', () => {
  it('keeps the toolbar and chip row on screen, with the server error inline', async () => {
    billsListError.value = 'Too many subject filters. The maximum is 40.'
    render(<BillList />, { wrapper: Wrapper })

    // The server's own message is surfaced, not a generic fallback.
    expect(await screen.findByText('Too many subject filters. The maximum is 40.')).toBeInTheDocument()

    // The search box (part of the toolbar) is still present and usable.
    expect(screen.getByPlaceholderText('Search…')).toBeInTheDocument()
    // Filter dropdowns (part of the toolbar) are still present and clickable.
    expect(filterButton('Status')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Subject' })).toBeInTheDocument()
  })
})

// A bookmark or saved view that already holds more subjects than the API allows
// (#692). The list 400s, so the page must say why inline, and the picker must
// let the member take subjects off without offering more.
describe('BillList with a link already over the subject limit', () => {
  const HINT = `You can pick up to ${MAX_SUBJECT_FILTERS} subjects.`
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `UT:Filler ${i + 1}`)

  it('keeps the error banner, then stops offering subjects until enough are removed', async () => {
    FACETS.subject = { 'UT:Counties': 1, 'UT:Elections': 2 }
    billsListError.value = `Too many subject filters. The maximum is ${MAX_SUBJECT_FILTERS}.`
    const subjects = ['UT:Counties', ...filler(MAX_SUBJECT_FILTERS)] // one over
    const search = subjects.map(s => `subject=${encodeURIComponent(s)}`).join('&')
    render(
      <MemoryRouter initialEntries={[`/bills?${search}`]}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByText(`Too many subject filters. The maximum is ${MAX_SUBJECT_FILTERS}.`)).toBeInTheDocument()

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`Subject.*\\(${MAX_SUBJECT_FILTERS + 1}\\)`) }))
    expect(screen.getByText(`${HINT} This filter has ${MAX_SUBJECT_FILTERS + 1}. Remove 1 to continue.`)).toBeInTheDocument()
    // The same names also label the active-filter chips, so look only inside the open picker. Its counts load once it
    // opens.
    const picker = () => within(screen.getByRole('group', { name: /subject/i }))
    await picker().findByText('Elections')
    const option = (label: string) => picker().getByText(label).closest('label')!.querySelector('input') as HTMLInputElement
    expect(option('Elections').disabled).toBe(true)

    // Unchecking one subject leaves 40: allowed, but the picker is still full.
    fireEvent.click(picker().getByText('Counties'))
    await waitFor(() => {
      const loc = screen.getByTestId('loc').textContent ?? ''
      expect(new URLSearchParams(loc.split('?')[1]).getAll('subject')).toHaveLength(MAX_SUBJECT_FILTERS)
    })
    // The toolbar remounts on the new URL, which closes the picker; open it again.
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`Subject.*\\(${MAX_SUBJECT_FILTERS}\\)`) }))
    expect(screen.getByText(HINT)).toBeInTheDocument()
    await picker().findByText('Elections')
    expect(option('Elections').disabled).toBe(true)
  })
})

describe('BillList bookmarked view slug', () => {
  // Regression for: savedViews starts as [] and is populated by an async
  // /views fetch, so the stale-slug effect used to run during the mount
  // commit — before that fetch resolved — see no matching view, and clear
  // the `view` param permanently (it never got a second look once the fetch
  // landed, because activeViewSlug was already gone). A bookmarked
  // ?view=<id> URL must survive past that fetch resolving, and once it does,
  // the switcher must show the matched view as active.
  it('keeps the view param across a /views fetch that resolves after mount', async () => {
    const VIEW = { id: 'v1', name: 'Clerk bills', query: 'subject=UT%3AElections' }
    viewsState.deferred = true

    render(
      <MemoryRouter initialEntries={['/bills?view=v1&subject=UT%3AElections']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')

    // The /views fetch is still pending — flush a tick so any effect that
    // runs before it resolves (the bug) has had its chance.
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(screen.getByTestId('loc').textContent).toContain('view=v1')

    // Now let /views resolve with the matching view.
    resolveViews?.({ views: [VIEW] })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /clerk bills/i })).toBeTruthy()
    })
    expect(screen.getByTestId('loc').textContent).toContain('view=v1')
  })
})

describe('BillList saved views — search interaction', () => {
  it('offers "Save as view" once a typed search reaches the URL, and not before the pause', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    fireEvent.change(screen.getByPlaceholderText('Search…'), { target: { value: 'voting' } })
    expect(screen.queryByRole('button', { name: /save as view/i })).toBeNull()

    expect(await screen.findByRole('button', { name: /save as view/i })).toBeInTheDocument()
  })

  it('writes the search to the URL after the pause, as one replace and not a history entry', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')
    const search = screen.getByPlaceholderText('Search…')
    const historyBefore = window.history.length

    fireEvent.change(search, { target: { value: 'v' } })
    fireEvent.change(search, { target: { value: 'vo' } })
    fireEvent.change(search, { target: { value: 'vot' } })
    expect(screen.getByTestId('loc').textContent).not.toContain('search=')

    await waitFor(() => expect(screen.getByTestId('loc').textContent).toContain('?search=vot'))
    expect(window.history.length).toBe(historyBefore)
  })

  it('removes search= from the URL when the box is cleared', async () => {
    render(<MemoryRouter initialEntries={['/bills?search=voting']}><AuthProvider><SidebarRefreshProvider><BillList /></SidebarRefreshProvider><LocationProbe /></AuthProvider></MemoryRouter>)
    await screen.findByText('Early Voting Centers')
    fireEvent.change(screen.getByPlaceholderText('Search…'), { target: { value: '' } })
    await waitFor(() => expect(screen.getByTestId('loc').textContent).not.toContain('search='))
  })

  it('fills the box and asks for the matching bills when the URL has search=', async () => {
    render(<MemoryRouter initialEntries={['/bills?search=early+voting']}><AuthProvider><SidebarRefreshProvider><BillList /></SidebarRefreshProvider><LocationProbe /></AuthProvider></MemoryRouter>)
    await screen.findByText('Early Voting Centers')
    expect((screen.getByPlaceholderText('Search…') as HTMLInputElement).value).toBe('early voting')
    expect(apiCalls.some(c => c.startsWith('/bills?') && new URLSearchParams(c.split('?')[1]).get('search') === 'early voting')).toBe(true)
  })

  it('restores the search from a saved view that stores one', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Voting', query: 'status=4&search=voting+rights', slug: 'voting' }] }
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    fireEvent.click(await screen.findByRole('button', { name: /views/i }))
    fireEvent.click(await screen.findByText('Voting'))

    await waitFor(() => expect((screen.getByPlaceholderText('Search…') as HTMLInputElement).value).toBe('voting rights'))
  })

  it('saves the search with a view', async () => {
    render(<MemoryRouter initialEntries={['/bills?search=voting']}><AuthProvider><SidebarRefreshProvider><BillList /></SidebarRefreshProvider><LocationProbe /></AuthProvider></MemoryRouter>)
    await screen.findByText('Early Voting Centers')
    fireEvent.click(await screen.findByRole('button', { name: /save as view/i }))
    fireEvent.change(screen.getByLabelText('View name'), { target: { value: 'My view' } })
    fireEvent.click(screen.getByRole('button', { name: /^save view$/i }))
    await waitFor(() => expect(saveViewCalls).toHaveLength(1))
    expect(new URLSearchParams(saveViewCalls[0].query).get('search')).toBe('voting')
  })

  it('a saved view without a search clears the box and the URL of a search typed before', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'status=4', slug: 'passed' }] }
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')
    const search = screen.getByPlaceholderText('Search…') as HTMLInputElement
    fireEvent.change(search, { target: { value: 'voting' } })
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toContain('search=voting'))

    fireEvent.click(await screen.findByRole('button', { name: /views/i }))
    fireEvent.click(await screen.findByText('Passed bills'))

    await waitFor(() => expect(search.value).toBe(''))
    expect(screen.getByTestId('loc').textContent).not.toContain('search=')
  })

  it('clears an active search term when a view is applied', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'status=4' }] }
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    const search = screen.getByPlaceholderText('Search…') as HTMLInputElement
    fireEvent.change(search, { target: { value: 'voting' } })
    expect(search.value).toBe('voting')

    fireEvent.click(await screen.findByRole('button', { name: /views/i }))
    fireEvent.click(await screen.findByText('Passed bills'))

    await waitFor(() => expect(search.value).toBe(''))
  })

  it('clears an active search term when "All bills" is applied', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'status=4' }] }
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    const search = screen.getByPlaceholderText('Search…') as HTMLInputElement
    fireEvent.change(search, { target: { value: 'voting' } })
    expect(search.value).toBe('voting')

    fireEvent.click(await screen.findByRole('button', { name: /views/i }))
    fireEvent.click(await screen.findByText('All bills'))

    await waitFor(() => expect(search.value).toBe(''))
  })
})

// Task 2: the mobile filter sheet's "Reset filters" button used to call a
// hand-duplicated copy of useBillFilters' handleResetFilters that had
// drifted — it missed setSearch, setUnvoted, setTag,
// setMatch, and setCfFilters, then raced its own setters with a trailing
// setSearchParams({}). This is the test that actually proves the fix: it
// drives the real sheet (not a mock) and asserts every URL param the old
// copy left behind is gone, plus the search box the old copy never touched.
describe('BillList mobile filter sheet — reset', () => {
  it('mobile reset clears unvoted, tags, the operator, status, and the search box', async () => {
    render(
      <MemoryRouter initialEntries={['/bills?unvoted=1&tag=Clerk&status=1&match=any']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Voter Identification Requirements')

    // `search` is part of the drift the old copy had (no setSearch call), so set it
    // here and assert the input clears.
    fireEvent.change(screen.getByPlaceholderText('Search…'), { target: { value: 'election' } })

    // Anchored so it matches only the mobile filter button ("Filters", plus
    // its active-count badge) and not the sheet's own clear-all button, which
    // also contains the substring "filters" once its label matches desktop's.
    fireEvent.click(await screen.findByRole('button', { name: /^filters/i }))

    // BillList's bill-count row has its OWN "Reset filters" link, already
    // wired straight to f.handleResetFilters and unaffected by this bug —
    // it exists regardless of viewport in this jsdom harness (the mobile/
    // desktop split is CSS-only). A bare findByRole('reset filters') would
    // match it instead of the sheet's own button and pass whether or not the
    // sheet's onClearAll is fixed. Scope to the sheet itself, via its "Filter
    // Bills" heading's row (a sibling of the clear-all/close button pair —
    // see FilterSheet.tsx), so this test exercises the control it claims to.
    const sheetHeading = await screen.findByRole('heading', { name: 'Filter Bills' })
    const sheetHeaderRow = sheetHeading.parentElement as HTMLElement
    fireEvent.click(within(sheetHeaderRow).getByRole('button', { name: /reset filters/i }))

    // MemoryRouter doesn't touch window.location — LocationProbe (rendered
    // via useLocation) is what exposes the router's current URL in this
    // harness (see the "keeps the view param" test above for the pattern).
    await waitFor(() => {
      const search = screen.getByTestId('loc').textContent ?? ''
      const url = new URLSearchParams(search.split('?')[1] ?? '')
      expect(url.get('unvoted')).toBeNull()
      expect(url.get('tag')).toBeNull()
      expect(url.get('match')).toBeNull()
      expect(url.get('status')).toBeNull()
      expect(url.get('search')).toBeNull()
    })
    expect((screen.getByPlaceholderText('Search…') as HTMLInputElement).value).toBe('')
  })
})

// #449, #1035: the envelope on a view row follows the view in the member's own email. It is
// offered while the admin's "Send email to members" is on (or not heard from), and a click follows or unfollows
// directly, whatever the member's own switches say.
describe('BillList saved views — include in the digest', () => {
  const VIEW = { id: 'v1', name: 'Passed bills', query: 'status=4', slug: 'passed-bills', subscribed: false }
  const digestOn = { states: ['RI'], notificationEmailsEnabled: true }

  async function openMenu() {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')
    fireEvent.click(await screen.findByRole('button', { name: /^views$/i }))
    await screen.findByText('Passed bills')
  }

  it('offers no envelope when the admin has turned off email to members', async () => {
    viewsState.response = { views: [VIEW] }
    configState.value = { states: ['RI'], notificationEmailsEnabled: false }
    await openMenu()
    expect(screen.queryByRole('button', { name: /^Email me ".*" (daily|weekly)$/ })).toBeNull()
  })

  it("offers an envelope when email to members is on, and the cadence follows the person's own choice", async () => {
    digestState.weeklyDay = 5
    viewsState.response = { views: [VIEW] }
    configState.value = digestOn
    await openMenu()
    expect(screen.getByRole('button', { name: 'Email me "Passed bills" weekly' })).toBeInTheDocument()
  })

  it('offers the envelope, daily for someone with no weekday, when the setting is missing from the config', async () => {
    viewsState.response = { views: [VIEW] }
    configState.value = { states: ['RI'] }
    await openMenu()
    expect(screen.getByRole('button', { name: 'Email me "Passed bills" daily' })).toBeInTheDocument()
  })

  it('includes the view for a member whose digest is on: saves it and fills the envelope', async () => {
    digestState.memberOn = true
    viewsState.response = { views: [VIEW] }
    configState.value = digestOn
    await openMenu()

    fireEvent.click(screen.getByRole('button', { name: 'Email me "Passed bills" daily' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Email me "Passed bills" daily' })).toHaveAttribute('aria-pressed', 'true'))
    expect(digestCalls).toEqual([{ method: 'PUT', path: '/views/v1/subscription', body: { subscribed: true } }])
  })

  it('removes an included view the same way', async () => {
    digestState.memberOn = true
    viewsState.response = { views: [{ ...VIEW, subscribed: true }] }
    configState.value = digestOn
    await openMenu()

    fireEvent.click(screen.getByRole('button', { name: 'Email me "Passed bills" daily' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Email me "Passed bills" daily' })).toHaveAttribute('aria-pressed', 'false'))
    expect(digestCalls).toEqual([{ method: 'PUT', path: '/views/v1/subscription', body: { subscribed: false } }])
  })

  it('follows the view in one click, with no prompt, for a member with both parts off', async () => {
    digestState.memberOn = false
    viewsState.response = { views: [VIEW] }
    configState.value = digestOn
    await openMenu()

    fireEvent.click(screen.getByRole('button', { name: 'Email me "Passed bills" daily' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Email me "Passed bills" daily' })).toHaveAttribute('aria-pressed', 'true'))
    expect(screen.queryByText(/turn on your email digest/i)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Turn on digest' })).toBeNull()
    expect(digestCalls).toEqual([{ method: 'PUT', path: '/views/v1/subscription', body: { subscribed: true } }])
  })
})

describe('BillList saved views — demo tenants', () => {
  function renderWithFilter() {
    return render(
      <MemoryRouter initialEntries={['/bills?status=2']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it('does not render "Save as view" on a demo tenant, even with filters active', async () => {
    demoState.demoMode = true
    renderWithFilter()
    await screen.findByText('Early Voting Centers')
    expect(screen.queryByRole('button', { name: /save as view/i })).toBeNull()
  })

  it('does not render Rename or Delete on a demo tenant', async () => {
    demoState.demoMode = true
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'status=4' }] }
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    fireEvent.click(await screen.findByRole('button', { name: /views/i }))
    fireEvent.focus(screen.getByText('Passed bills').closest('div')!)
    expect(screen.queryByRole('button', { name: /rename/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull()
  })

  it('still renders "Save as view" on a non-demo tenant with filters active — guards against too-broad a gate', async () => {
    renderWithFilter()
    await screen.findByText('Early Voting Centers')
    expect(await screen.findByRole('button', { name: /save as view/i })).toBeTruthy()
  })

  it('still renders Rename and Delete on a settled non-demo tenant', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'status=4' }] }
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')

    fireEvent.click(await screen.findByRole('button', { name: /views/i }))
    fireEvent.focus(screen.getByText('Passed bills').closest('div')!)
    expect(screen.getAllByRole('button', { name: /rename/i }).length).toBeGreaterThan(0)
  })
})

describe('BillList saved views — short URL resolution', () => {
  it('loading ?view=<id> cold applies that view\'s filters and keeps the URL short', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'status=4' }] }

    render(
      <MemoryRouter initialEntries={['/bills?view=v1']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /passed bills/i })).toBeTruthy()
    })
    await waitFor(() => {
      expect(screen.queryByText('Early Voting Centers')).toBeNull()
    })
    expect(screen.getByText('Election Official Training')).toBeInTheDocument()

    const loc = screen.getByTestId('loc').textContent!
    expect(loc).toContain('view=v1')
    expect(loc).not.toContain('status=')
  })

  it('expands the URL and clears view once a filter changes after applying one', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'status=4' }] }

    render(
      <MemoryRouter initialEntries={['/bills?view=v1']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /passed bills/i })).toBeTruthy()
    })

    // Wait for the view's own status filter to be applied (the trigger reads
    // "Status (1)"), so the edit below is a change to the view rather than a
    // race with it. findByRole, not getByRole: the dropdown mounts once facets
    // load, a separate fetch from the /views one the waitFor above is gated on.
    fireEvent.click(await screen.findByRole('button', { name: 'Status (1)' }))
    const introducedOption = (await screen.findAllByText('Introduced'))
      .find(el => el.closest('label') !== null)
    fireEvent.click(introducedOption!)

    await waitFor(() => {
      const loc = screen.getByTestId('loc').textContent!
      expect(loc).not.toContain('view=')
      expect(loc).toContain('status=')
    })
    expect(screen.getByRole('button', { name: /^views$/i })).toBeTruthy()
  })

  it('clears a ?view=<id> naming a nonexistent view once views have loaded', async () => {
    viewsState.response = { views: [] }

    render(
      <MemoryRouter initialEntries={['/bills?view=ghost']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')

    await waitFor(() => {
      expect(screen.getByTestId('loc').textContent).not.toContain('view=')
    })
  })
})

describe('BillList search-term hint', () => {
  it('warns when a search term is too long, and clears it otherwise', async () => {
    render(<Wrapper><BillList /></Wrapper>)
    await screen.findByText('Early Voting Centers')   // fixture list loaded
    const search = screen.getByPlaceholderText('Search…')

    fireEvent.change(search, { target: { value: 'a'.repeat(60) } })
    expect(screen.getByText(/shortened/i)).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'voting' } })
    expect(screen.queryByText(/shortened/i)).not.toBeInTheDocument()
  })

  it('warns when there are too many search terms', async () => {
    render(<Wrapper><BillList /></Wrapper>)
    await screen.findByText('Early Voting Centers')
    const search = screen.getByPlaceholderText('Search…')

    fireEvent.change(search, { target: { value: Array.from({ length: 16 }, (_, i) => `w${i}`).join(' ') } })
    expect(screen.getByText(/first 12 terms/i)).toBeInTheDocument()
  })
})

// Regression: a view whose query contains a field. (custom field) filter used to be
// dropped on apply. field. params live in the URL rather than in hook state, so
// applyView wrote them through a second setSearchParams call that raced the sync
// effect — the view's field. constraint never reached the bills query, and the
// self-comparison then failed, so the view was judged "diverged" instantly.
describe('BillList saved views — applying a view from the switcher', () => {
  it('applies a field. filter from the view, collapses the URL, and labels the switcher', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'field.acet_is_tracking=1&state=NJ&subject=NJ%3AState+Government%2C+Wagering%2C+Tourism+%26+Historic+Preservation' }] }

    render(
      <MemoryRouter initialEntries={['/bills']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )

    // Switcher is present (views loaded) and resting.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^views$/i })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: /^views$/i }))
    fireEvent.click(await screen.findByText('Passed bills'))

    await waitFor(() => {
      const loc = screen.getByTestId('loc').textContent!
      expect(loc).toContain('view=v1')
    })
    expect(screen.getByRole('button', { name: /passed bills/i })).toBeTruthy()

    // The point of the fix isn't just a tidy URL — the view's field. filter must
    // actually reach the bills query. Assert on the recorded /bills? request
    // (same style as the status=4 assertion above) rather than the URL, since
    // the URL legitimately collapses to the short ?view=v1 form.
    await waitFor(() => {
      expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('field.acet_is_tracking=1'))).toBe(true)
    })
  })

  // Draft-bills round trip, apply direction (see the save-direction test in
  // "BillList saved views — saving the Drafts filter" below): a view whose
  // stored query carries drafts=1 must restore the Drafts filter as active
  // and get it into the actual /bills request, not just the URL.
  it('applies a drafts=1 filter from the view and reaches the bills query', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Draft bills', query: 'drafts=1' }] }

    render(
      <MemoryRouter initialEntries={['/bills']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^views$/i })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: /^views$/i }))
    fireEvent.click(await screen.findByText('Draft bills'))

    await waitFor(() => {
      const loc = screen.getByTestId('loc').textContent!
      expect(loc).toContain('view=v1')
    })
    expect(screen.getByRole('button', { name: /draft bills/i })).toBeTruthy()

    await waitFor(() => {
      expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('drafts=1'))).toBe(true)
    })
  })

  // The bookmark URL should carry the human-readable slug, not the view's
  // internal UUID — that's the whole point of adding slugs.
  it('puts the slug, not the UUID, in the URL when a view with both is applied', async () => {
    viewsState.response = { views: [{ id: '3f6a1c2e-9b3d-4c1a-8e2f-2a5b6c7d8e9f', name: 'Passed bills', slug: 'passed-bills', query: 'status=4' }] }

    render(
      <MemoryRouter initialEntries={['/bills']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: /^views$/i }))
    fireEvent.click(await screen.findByText('Passed bills'))

    await waitFor(() => {
      const loc = screen.getByTestId('loc').textContent!
      expect(loc).toContain('view=passed-bills')
      expect(loc).not.toContain('3f6a1c2e-9b3d-4c1a-8e2f-2a5b6c7d8e9f')
    })
  })
})

// Draft-bills round trip, save direction: the Drafts filter is wired as a
// `drafts=1` query param through useBillFilters, and saved views store the
// bill list's serialized filter params opaquely — no schema change — so
// drafts=1 should flow straight into a newly saved view's stored query. See
// the "applies a drafts=1 filter from the view" test above for the apply
// direction of this same round trip.
describe('BillList saved views — saving the Drafts filter', () => {
  it('includes drafts=1 in the query POSTed when saving a view while Drafts is active', async () => {
    render(
      <MemoryRouter initialEntries={['/bills?drafts=1']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: /save as view/i }))
    fireEvent.change(screen.getByLabelText('View name'), { target: { value: 'Draft bills' } })
    fireEvent.click(screen.getByRole('button', { name: /^save view$/i }))

    await waitFor(() => {
      expect(saveViewCalls.some(c => c.name === 'Draft bills' && c.query?.includes('drafts=1'))).toBe(true)
    })
  })
})

// Regression for the bug this branch's final review flagged: as soon as ANY
// view is applied, the URL collapses to the short `?view=<slug>` form (see
// useBillFilters' sync effect), at which point normalizeViewQuery(location.search)
// is '' — not the filters on screen. onOverwrite used to send that raw '' straight
// to the server, which 400s ("query is required"), leaving the confirm row stuck
// open and a generic error banner up. This drives the real handler (ViewSwitcher's
// onOverwrite prop is mocked in ViewSwitcher.test.tsx, so nothing there could catch
// this) through exactly that state: a view applied, then overwriting a *different*
// row.
describe('BillList saved views — overwriting while a view is applied', () => {
  it('sends the applied view\'s filters, not an empty query, when overwriting another view', async () => {
    viewsState.response = {
      views: [
        { id: 'clerk-id', name: 'Clerk bills', slug: 'clerk-bills', query: 'status=4' },
        { id: 'auditor-id', name: 'Auditor bills', slug: 'auditor-bills', query: 'status=1' },
      ],
    }

    render(
      <MemoryRouter initialEntries={['/bills']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )

    // Apply "Clerk bills" — the URL collapses to the short `?view=clerk-bills`
    // form once the on-screen filters match its stored query.
    fireEvent.click(await screen.findByRole('button', { name: /^views$/i }))
    fireEvent.click(await screen.findByText('Clerk bills'))
    await waitFor(() => {
      expect(screen.getByTestId('loc').textContent).toContain('view=clerk-bills')
    })

    // Reopen Views (its label is now "Clerk bills"), hover "Auditor bills",
    // and click its Replace (save) glyph, then confirm Replace.
    fireEvent.click(screen.getByRole('button', { name: /clerk bills/i }))
    const auditorButton = await screen.findByText('Auditor bills')
    const auditorRow = auditorButton.closest('div')!
    fireEvent.mouseEnter(auditorRow)
    fireEvent.click(await screen.findByRole('button', { name: /replace this view's filters with the current ones/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Replace' }))

    await waitFor(() => {
      expect(overwriteCalls.length).toBeGreaterThan(0)
    })
    // The applied view's filters (Clerk bills: status=4), saved onto the
    // Auditor bills row — not the collapsed URL's empty query.
    expect(overwriteCalls[0]).toEqual({ id: 'auditor-id', query: 'status=4' })
    expect(screen.queryByText(/failed to update view/i)).not.toBeInTheDocument()
  })
})

// A view's bookmark URL used to be the raw UUID before slugs existed, and
// staging already has those links out in the wild — they must keep resolving
// even though the switcher now always writes the slug going forward.
describe('BillList saved views — legacy UUID bookmark', () => {
  it('resolves a ?view=<uuid> URL to the matching view even though the view now has a slug', async () => {
    const UUID = '3f6a1c2e-9b3d-4c1a-8e2f-2a5b6c7d8e9f'
    viewsState.response = { views: [{ id: UUID, name: 'Passed bills', slug: 'passed-bills', query: 'status=4' }] }

    render(
      <MemoryRouter initialEntries={[`/bills?view=${UUID}`]}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /passed bills/i })).toBeTruthy()
    })
    await waitFor(() => {
      expect(screen.queryByText('Early Voting Centers')).toBeNull()
    })
    expect(screen.getByText('Election Official Training')).toBeInTheDocument()
  })
})

// Regression: the active-filter chip for a field. filter resolved its custom field
// def by id only, so a field. key that was still the raw slug (the URL/view form —
// see useBillFilters' field. resolution) rendered as a raw chip like
// "acet_is_tracking: 1" instead of the field's display name. This covers both
// the immediate case and customFieldDefs resolving after the chip has already
// rendered once.
describe('BillList active filter chips — custom fields', () => {
  it('labels a field. chip with the field display name, including when defs arrive late', async () => {
    customFieldsState.deferred = true

    render(
      <MemoryRouter initialEntries={['/bills?field.acet_is_tracking=1']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')

    // customFieldDefs hasn't resolved yet — the chip must not be missing, and
    // once defs land it must never be stuck on the raw key.
    resolveCustomFields?.([
      { id: 'cf-acet-uuid', name: 'ACET is tracking', slug: 'acet_is_tracking', type: 'binary', options: null, displayOrder: 1 },
    ])

    await waitFor(() => {
      expect(screen.getByText('ACET is tracking')).toBeInTheDocument()
    })
    // The raw-key chip text must be gone, not merely joined by a correct one.
    expect(screen.queryByText('acet_is_tracking: 1')).toBeNull()
    expect(screen.queryByText('acet_is_tracking')).toBeNull()
  })
})

// Regression for #241: every filter change clears the bulk selection so a bulk
// action never reaches bills that are no longer shown. field. filters were the
// exception because the reset keys were a hand-written list that omitted them.
describe('BillList bulk selection — custom-field filters', () => {
  async function renderWithSelection(initial: string) {
    customFieldsState.response = [
      { id: 'cf-phase', name: 'Phase', slug: 'phase', type: 'dropdown', options: ['Early', 'Late'], displayOrder: 1 },
    ]
    render(
      <MemoryRouter initialEntries={[initial]}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')
    const row = document.querySelector('.bill-row') as HTMLElement
    fireEvent.mouseEnter(row)
    fireEvent.click(await within(row).findByRole('checkbox'))
    await screen.findByText('1 bill selected')
  }
  const selectionGone = () => waitFor(() => expect(screen.queryByText('1 bill selected')).toBeNull())

  it('adding a field. filter clears the selection', async () => {
    await renderWithSelection('/bills')
    fireEvent.click((await screen.findAllByRole('button', { name: /Phase/ }))[0])
    fireEvent.click(await screen.findByText('Early'))
    await selectionGone()
  })

  it('changing a field. filter clears the selection', async () => {
    await renderWithSelection('/bills?field.phase=Early')
    fireEvent.click((await screen.findAllByRole('button', { name: /Phase/ }))[0])
    fireEvent.click(await screen.findByText('Late'))
    await selectionGone()
  })

  it('removing a field. filter clears the selection', async () => {
    await renderWithSelection('/bills?field.phase=Early')
    // The × on the value in the capsule the bar draws for the filter (#1221).
    const capsule = await screen.findByTestId(/^capsule-field\./)
    expect(capsule).toHaveTextContent('Phase')
    fireEvent.click(within(capsule).getByRole('button', { name: '×' }))
    await selectionGone()
  })
})

// The same for a built-in filter and for a saved view: every change is a change to the one bill filter value, and
// the selection is keyed on that value, so none of them needs its own entry in a list of filters to clear it.
describe('BillList bulk selection — one filter value', () => {
  async function selected(initial: string) {
    render(
      <MemoryRouter initialEntries={[initial]}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')
    const row = document.querySelector('.bill-row') as HTMLElement
    fireEvent.mouseEnter(row)
    fireEvent.click(await within(row).findByRole('checkbox'))
    await screen.findByText('1 bill selected')
  }
  const selectionGone = () => waitFor(() => expect(screen.queryByText('1 bill selected')).toBeNull())

  it('turning on a toggle clears the selection', async () => {
    await selected('/bills')
    fireEvent.click(screen.getAllByRole('button', { name: /My bills/ })[0])
    await selectionGone()
  })

  it('keeps the selection when nothing about the filter changes', async () => {
    await selected('/bills')
    await new Promise(r => setTimeout(r, 50))
    expect(screen.getByText('1 bill selected')).toBeInTheDocument()
  })
})

describe('BillList active filter chips — group operator interleaving', () => {
  it('renders zero operators with exactly one active filter group', async () => {
    render(
      <MemoryRouter initialEntries={['/bills?status=2']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')
    expect(screen.queryAllByText('AND')).toHaveLength(0)
    expect(screen.queryAllByText('OR')).toHaveLength(0)
    expect(screen.queryByTestId('filter-bracket')).toBeNull()
  })

  it('draws the operator once for two fact groups, and the not-yet-voted scope as a chip before the bracket (#1221)', async () => {
    // state + status = 2 fact groups -> one bracket with a lead and one joiner. unvoted=1 is a scope: it always narrows, so it
    // sits before the bracket, joined to it by a fixed AND.
    render(
      <MemoryRouter initialEntries={['/bills?status=2&state=RI&unvoted=1']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')

    const chipRow = screen.getByTestId('active-filter-chips')
    const bracket = within(chipRow).getByTestId('filter-bracket')
    expect(within(bracket).getAllByText(/^(ALL OF|AND)$/)).toHaveLength(2)
    expect(within(bracket).queryAllByText('OR')).toHaveLength(0)
    // The scope chip is in the row, outside the bracket, and the one fixed AND joins it to the bracket.
    const scope = within(chipRow).getByText('Not yet voted')
    expect(bracket).not.toContainElement(scope)
    expect(scope.compareDocumentPosition(bracket) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(chipRow).getAllByTestId('fixed-and')).toHaveLength(1)
  })

  it('writes match=any to the URL when the lead is clicked, and removes it when clicked again (#1221)', async () => {
    render(
      <MemoryRouter initialEntries={['/bills?status=2&state=RI']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')
    expect(screen.getByTestId('loc').textContent).not.toContain('match=any')
    fireEvent.click(within(screen.getByTestId('filter-bracket')).getByText('ALL OF'))
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toContain('match=any'))
    fireEvent.click(within(screen.getByTestId('filter-bracket')).getByText('ANY OF'))
    await waitFor(() => expect(screen.getByTestId('loc').textContent).not.toContain('match=any'))
  })

  it('removes a scope\'s param from the URL with its chip\'s ×', async () => {
    render(
      <MemoryRouter initialEntries={['/bills?status=2&unvoted=1']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')
    expect(screen.getByTestId('loc').textContent).toContain('unvoted=1')
    const chip = within(screen.getByTestId('active-filter-chips')).getByText('Not yet voted').closest('span') as HTMLElement
    fireEvent.click(within(chip).getByRole('button', { name: '×' }))
    await waitFor(() => expect(screen.getByTestId('loc').textContent).not.toContain('unvoted'))
    expect(screen.getByTestId('loc').textContent).toContain('status=2')
  })

  it('does not clear match=any when a filter dimension drops the group count to one', async () => {
    render(
      <MemoryRouter initialEntries={['/bills?status=2&state=RI&match=any']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Early Voting Centers')
    // The lead and one joiner, in one bracket.
    expect(within(screen.getByTestId('filter-bracket')).getByText('ANY OF')).toBeInTheDocument()
    expect(screen.queryAllByText('OR')).toHaveLength(1)

    // Remove the state chip so only the status group remains — the operator
    // itself stops rendering (only one group), but matchAny must persist.
    const stateChip = screen.getByText('RI')
    const removeButton = within(stateChip.closest('span') as HTMLElement).getByRole('button')
    fireEvent.click(removeButton)

    await waitFor(() => expect(screen.queryAllByText('OR')).toHaveLength(0))
    expect(screen.getByTestId('loc').textContent).toContain('match=any')
  })
})

describe('BillList active filter chips — relevance threshold alone', () => {
  it('renders the relevance chip when minRelevance is the only active filter', async () => {
    // Regression test: the chip-row render gate (index.tsx) is a separate
    // condition from buildActiveFilterGroups, and previously had no
    // `minRelevance > 0` term — so with no other filter active, the
    // whole row (and this chip) failed to render at all, even though
    // buildActiveFilterGroups correctly produced a minRelevance group.
    render(
      <MemoryRouter initialEntries={['/bills?minRelevance=5']}>
        <AuthProvider>
          <SidebarRefreshProvider><BillList /></SidebarRefreshProvider>
          <LocationProbe />
        </AuthProvider>
      </MemoryRouter>,
    )
    // A capsule named for the filter, holding the threshold alone (#1221).
    const capsule = await screen.findByTestId('capsule-minRelevance')
    expect(within(capsule).getByText('Relevance')).toBeInTheDocument()
    expect(within(capsule).getByText('5+')).toBeInTheDocument()
  })
})

// A companion group is one row (#379): the server sends the row's first bill and
// the group's bills, and a vote on either bill of the group is the row's.
describe('BillList companion group rows', () => {
  const grouped = makeBill({
    id: 'b1713', billNumber: 'S1713', title: 'Ballot Access Act', status: '4', sessionSlug: '2026',
    group: [
      { id: 'b1713', billNumber: 'S1713', state: 'RI', status: '4', sessionSlug: '2026' },
      { id: 'a190', billNumber: 'A190', state: 'RI', status: '1', sessionSlug: '2026' },
    ],
  })
  beforeEach(() => { BILLS.push(grouped) })
  afterEach(() => { BILLS.pop() })

  const groupRow = () => screen.getByText('Ballot Access Act').closest('.bill-row') as HTMLElement

  it('shows the group as one row naming both bills', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Ballot Access Act')
    expect(screen.getAllByText('Ballot Access Act')).toHaveLength(1)
    const numbers = within(groupRow()).getAllByRole('link').map(a => a.getAttribute('href'))
    expect(numbers).toContain('/RI/2026/S1713')
    expect(numbers).toContain('/RI/2026/A190')
  })

  it("updates the row when a vote is cast on the group's other bill", async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Ballot Access Act')
    const supportCount = () => within(within(groupRow()).getAllByTestId('vote-row')[0]).getByText(/^\d+$/).textContent
    expect(supportCount()).toBe('0')
    window.dispatchEvent(new CustomEvent('bill-vote-changed', { detail: { billId: 'a190', newVote: 'support', prevVote: null } }))
    await waitFor(() => expect(supportCount()).toBe('1'))
  })
})

// #331: the dismiss button's count comes from /bills/facets, and the button acts
// on whatever the server matches under the filters at click time. A slow reply
// to an older request must not overwrite the counts for the newest one, and every
// dismiss path must refresh the sidebar's "N new" chip right away.
describe('BillList new-match dismiss — counts and sidebar chip', () => {
  const NEW_MATCH = makeBill({
    id: 'bill-new', billNumber: 'HB 9', title: 'Fresh Match', matchType: 'keyword',
    newMatchAt: '2026-02-02 09:00:00', triagedAt: null,
  })

  // Stands in for the Sidebar: registers the function the page calls to
  // re-fetch the "N new" chip, and counts those calls.
  function renderWithSidebarSpy() {
    const refresh = vi.fn()
    function SidebarProbe() {
      useRegisterSidebarRefresh(refresh)
      return null
    }
    render(
      <MemoryRouter initialEntries={['/bills']}>
        <AuthProvider>
          <SidebarRefreshProvider><SidebarProbe /><BillList /></SidebarRefreshProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    return refresh
  }

  it('keeps the newest request\'s count when a slower reply to an older request arrives last', async () => {
    let resolveSearchReply: ((v: unknown) => void) | null = null
    facetsState.respond = (path) => new URLSearchParams(path.split('?')[1]).get('search') === 'foo'
      ? new Promise(res => { resolveSearchReply = res })
      : { ...FACETS, newMatchesCount: 61 }

    render(<Wrapper><BillList /></Wrapper>)
    await screen.findByText('Early Voting Centers')
    const search = screen.getByPlaceholderText('Search…')

    fireEvent.change(search, { target: { value: 'foo' } })
    await waitFor(() => expect(apiCalls.some(c => c.startsWith('/bills/facets') && c.includes('search=foo'))).toBe(true))
    // The search is cleared while the reply for "foo" is still in flight.
    const callsBeforeClear = apiCalls.length
    fireEvent.change(search, { target: { value: '' } })
    await waitFor(() => expect(apiCalls.slice(callsBeforeClear).some(c => c.startsWith('/bills/facets') && !c.includes('search='))).toBe(true))

    // Now the slow reply for the old search lands: 1 new match under "foo".
    resolveSearchReply!({ ...FACETS, newMatchesCount: 1 })

    fireEvent.click(await screen.findByTitle('Select all matching filters'))
    expect(await screen.findByRole('button', { name: /Dismiss new matches \(61\)/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Dismiss new matches \(1\)/ })).toBeNull()
  })

  it('offers no dismiss count for new filters until the facet reply for them lands', async () => {
    let resolveSearchReply: ((v: unknown) => void) | null = null
    facetsState.respond = (path) => new URLSearchParams(path.split('?')[1]).get('search') === 'foo'
      ? new Promise(res => { resolveSearchReply = res })
      : { ...FACETS, newMatchesCount: 61 }

    render(<Wrapper><BillList /></Wrapper>)
    await screen.findByText('Early Voting Centers')

    fireEvent.change(screen.getByPlaceholderText('Search…'), { target: { value: 'foo' } })
    await waitFor(() => expect(apiCalls.some(c => c.startsWith('/bills/facets') && c.includes('search=foo'))).toBe(true))

    // The reply for "foo" is still in flight, so 61 describes the old filters,
    // but the dismiss request would carry search=foo.
    fireEvent.click(await screen.findByTitle('Select all matching filters'))
    expect(screen.queryByRole('button', { name: /Dismiss new matches/ })).toBeNull()

    resolveSearchReply!({ ...FACETS, newMatchesCount: 3 })
    expect(await screen.findByRole('button', { name: /Dismiss new matches \(3\)/ })).toBeInTheDocument()
  })

  it('refreshes the sidebar chip after a select-all dismiss', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.respond = () => ({ ...FACETS, newMatchesCount: 61 })
    const refresh = renderWithSidebarSpy()
    await screen.findByText('Early Voting Centers')
    refresh.mockClear()

    fireEvent.click(await screen.findByTitle('Select all matching filters'))
    fireEvent.click(await screen.findByRole('button', { name: /Dismiss new matches \(61\)/ }))

    await waitFor(() => expect(apiCalls).toContain('/bills/bulk-dismiss'))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it('refreshes the sidebar chip after dismissing selected rows', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.bills = [NEW_MATCH]
    const refresh = renderWithSidebarSpy()
    await screen.findByText('Fresh Match')
    refresh.mockClear()

    const row = document.querySelector('.bill-row') as HTMLElement
    fireEvent.mouseEnter(row)
    fireEvent.click(await within(row).findByRole('checkbox'))
    fireEvent.click(await screen.findByRole('button', { name: /Dismiss new matches \(1\)/ }))

    await waitFor(() => expect(apiCalls).toContain('/bills/bulk-dismiss'))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it('refreshes the sidebar chip after dismissing a single row', async () => {
    facetsState.bills = [NEW_MATCH]
    const refresh = renderWithSidebarSpy()
    await screen.findByText('Fresh Match')
    refresh.mockClear()

    fireEvent.change((await screen.findAllByRole('combobox', { name: /priority/i }))[0], { target: { value: 'dismiss' } })

    await waitFor(() => expect(apiCalls).toContain('/bills/bill-new/triage-dismiss'))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it('turns the row\'s amber dropdown back into a plain "Set priority" after Dismiss', async () => {
    facetsState.bills = [NEW_MATCH]
    renderWithSidebarSpy()
    await screen.findByText('Fresh Match')
    const selects = () => screen.getAllByRole('combobox', { name: /priority/i })
    expectClosedLabel(selects()[0], 'New · Set priority')

    fireEvent.change(selects()[0], { target: { value: 'dismiss' } })

    await waitFor(() => expectClosedLabel(selects()[0], 'Set priority'))
    expect(screen.queryByText('New · Set priority')).toBeNull()
  })

  it('clears the new-match state when a priority is chosen from the dropdown', async () => {
    facetsState.bills = [NEW_MATCH]
    const refresh = renderWithSidebarSpy()
    await screen.findByText('Fresh Match')
    refresh.mockClear()

    fireEvent.change(screen.getAllByRole('combobox', { name: /priority/i })[0], { target: { value: 'medium' } })

    await waitFor(() => expect(apiCalls).toContain('/bills/bill-new/priority'))
    await waitFor(() => expect(screen.getAllByRole('combobox', { name: /priority/i })[0]).toHaveDisplayValue('Medium Priority'))
    expect(screen.queryByText('New · Set priority')).toBeNull()
    expect(apiCalls).not.toContain('/bills/bill-new/triage-dismiss')
  })
})

// The header's columns sit over the rows': one grid template, and the same
// horizontal padding, so the Priority header is over the Priority control.
// #1209: a selection of rows hands the bulk bar each bill's session flag, so setting a priority on rows from an
// ended session asks once for the selection. (The bar's own cases are in BulkActionBar.test.tsx.)
describe('BillList bulk priority warning', () => {
  it('asks, naming the selected bills from sessions that have ended, before a bulk priority', async () => {
    // Earlier tests leave their spy on window.confirm: count only this test's calls.
    const confirmMock = vi.spyOn(window, 'confirm').mockReset().mockReturnValue(false)
    facetsState.bills = [
      makeBill({ id: 'bill-old', billNumber: 'HB 11', title: 'Old Session Bill', sessionCurrent: false }),
      makeBill({ id: 'bill-cur', billNumber: 'HB 12', title: 'Current Session Bill', sessionCurrent: true }),
    ]
    render(<Wrapper><BillList /></Wrapper>)
    await screen.findByText('Old Session Bill')
    for (const row of Array.from(document.querySelectorAll('.bill-row')) as HTMLElement[]) {
      fireEvent.mouseEnter(row)
      fireEvent.click(await within(row).findByRole('checkbox'))
    }
    fireEvent.click(await screen.findByRole('button', { name: /Priority:/i }))
    fireEvent.click(screen.getByText('High'))
    fireEvent.click(screen.getByRole('button', { name: /Apply to 2 bills/i }))
    expect(confirmMock).toHaveBeenCalledTimes(1)
    expect(confirmMock.mock.calls[0][0]).toContain('1 of these 2 bills is from a past session. Set its priority anyway?')
    expect(apiCalls).not.toContain('/bills/bulk')
    confirmMock.mockRestore()
  })
})

describe('BillList column header alignment', () => {
  it('uses the rows\' grid template and horizontal padding', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')
    const header = document.querySelector('.bill-list-header-row') as HTMLElement
    const row = document.querySelector('.bill-row-grid') as HTMLElement
    expect(header.style.gridTemplateColumns).toBe('12px minmax(0,1fr) 170px 140px')
    expect(header.style.gridTemplateColumns).toBe(row.style.gridTemplateColumns)
    expect(header.style.gap).toBe(row.style.gap)
    // The header's own box holds the padding the row holds on its own element.
    const padded = header.parentElement as HTMLElement
    expect(row.style.padding).toBe('12px 28px 12px 8px')
    expect(padded.style.paddingLeft).toBe('8px')
    expect(padded.style.paddingRight).toBe('28px')
    expect(padded.style.paddingRight).toBe(row.style.paddingRight)
    expect(padded.style.paddingLeft).toBe(row.style.paddingLeft)
  })

  it('has its Priority header in the last track and its Position header in the one before', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')
    const header = document.querySelector('.bill-list-header-row') as HTMLElement
    const children = [...header.children]
    expect(children).toHaveLength(4)
    expect(children[2]).toHaveClass('bill-col-position')
    expect(children[3]).toHaveTextContent(/^Priority/)
  })
})

describe('BillList delete selected drafts', () => {
  const DRAFT_A = makeBill({ id: 'draft-a', billNumber: 'DRAFT 1', title: 'First Draft', matchType: 'manual', isDraft: true })
  const DRAFT_B = makeBill({ id: 'draft-b', billNumber: 'DRAFT 2', title: 'Second Draft', matchType: 'manual', isDraft: true })
  const FILED = makeBill({ id: 'filed-1', billNumber: 'HB 9', title: 'Filed Bill', matchType: 'manual', isDraft: false })

  function renderWithSidebarSpy(entry = '/bills') {
    const refresh = vi.fn()
    function SidebarProbe() {
      useRegisterSidebarRefresh(refresh)
      return null
    }
    render(
      <MemoryRouter initialEntries={[entry]}>
        <AuthProvider>
          <SidebarRefreshProvider><SidebarProbe /><BillList /></SidebarRefreshProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    return refresh
  }

  async function select(title: string) {
    const row = (await screen.findByText(title)).closest('.bill-row') as HTMLElement
    fireEvent.mouseEnter(row)
    fireEvent.click(await within(row).findByRole('checkbox'))
  }

  it('removes the deleted drafts from the list and the selection, and keeps the selected filed bill selected', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.bills = [DRAFT_A, FILED, DRAFT_B]
    const refresh = renderWithSidebarSpy()
    await select('First Draft')
    await select('Filed Bill')
    refresh.mockClear()

    fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(1\)/ }))

    await waitFor(() => expect(screen.queryByText('First Draft')).toBeNull())
    expect(bulkDeleteState.bodies).toEqual([{ ids: ['draft-a'] }])
    // The unselected draft and the selected filed bill are untouched.
    expect(screen.getByText('Second Draft')).toBeInTheDocument()
    expect(screen.getByText('Filed Bill')).toBeInTheDocument()
    // The selection shrank to the filed bill: the bar now offers no delete, and counts one bill.
    expect(screen.queryByRole('button', { name: /Delete drafts/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Apply to 1 bill/ })).toBeInTheDocument()
    // The sidebar's draft count and the Drafts chip are refetched.
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  // Deleting drafts can change the Subject and Committee counts, so once they were wanted they are asked for again,
  // under the same filter, and not before.
  it('asks again for the on-demand Subject and Committee counts after a delete, once they were wanted', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.bills = [DRAFT_A, FILED]
    renderWithSidebarSpy()
    const lazy = () => apiCalls.filter(c => c.startsWith('/bills/facets') && c.includes('only='))
    fireEvent.pointerEnter(await screen.findByRole('button', { name: 'Subject' }), { pointerType: 'mouse' })
    await waitFor(() => expect(lazy()).toHaveLength(1))
    await select('First Draft')
    fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(1\)/ }))
    await waitFor(() => expect(screen.queryByText('First Draft')).toBeNull())
    await waitFor(() => expect(lazy()).toHaveLength(2))
    expect(lazy()[1]).toBe(lazy()[0])
  })

  // A request for the on-demand counts already out when the member deletes drafts may be answered with counts from
  // before the delete (the server keeps a member's counts for a minute), so the delete asks again rather than wait on it.
  it('asks again for the on-demand counts after a delete, even while an earlier request for them is out', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    let release!: () => void
    lazyHold.gate = new Promise(resolve => { release = resolve })
    facetsState.bills = [DRAFT_A, FILED]
    renderWithSidebarSpy()
    const lazy = () => apiCalls.filter(c => c.startsWith('/bills/facets') && c.includes('only='))
    fireEvent.pointerEnter(await screen.findByRole('button', { name: 'Subject' }), { pointerType: 'mouse' })
    await waitFor(() => expect(lazy()).toHaveLength(1))
    await select('First Draft')
    fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(1\)/ }))
    await waitFor(() => expect(screen.queryByText('First Draft')).toBeNull())
    await waitFor(() => expect(lazy()).toHaveLength(2))
    release()
  })

  it('does not ask for the on-demand counts after a delete when nobody wanted them', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.bills = [DRAFT_A, FILED]
    renderWithSidebarSpy()
    const pageFacets = () => apiCalls.filter(c => c.startsWith('/bills/facets') && !c.includes('only='))
    await select('First Draft')
    const before = pageFacets().length
    fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(1\)/ }))
    await waitFor(() => expect(pageFacets().length).toBeGreaterThan(before))
    expect(apiCalls.filter(c => c.includes('only='))).toEqual([])
  })

  it('leaves the bar once the last selected bill was a deleted draft', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.bills = [DRAFT_A, DRAFT_B]
    renderWithSidebarSpy()
    await select('First Draft')
    await select('Second Draft')

    fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(2\)/ }))

    await waitFor(() => expect(screen.queryByText('First Draft')).toBeNull())
    expect(screen.queryByText('Second Draft')).toBeNull()
    expect(screen.queryByRole('button', { name: /Apply to/ })).toBeNull()
  })

  it('keeps a draft the server refused in the list and selected, and shows why', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.bills = [DRAFT_A, DRAFT_B]
    bulkDeleteState.respond = () => ({ deleted: ['draft-a'], skipped: [{ id: 'draft-b', reason: 'engaged' }] })
    renderWithSidebarSpy()
    await select('First Draft')
    await select('Second Draft')

    fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(2\)/ }))

    await waitFor(() => expect(screen.queryByText('First Draft')).toBeNull())
    expect(screen.getByText('Second Draft')).toBeInTheDocument()
    expect(await screen.findByText(/1 draft was kept: it gained votes/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Delete drafts \(1\)/ })).toBeInTheDocument()
  })

  it('removes a draft another admin already deleted, as well as the ones it deleted', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.bills = [DRAFT_A, DRAFT_B]
    bulkDeleteState.respond = () => ({ deleted: ['draft-a'], skipped: [{ id: 'draft-b', reason: 'not_found' }] })
    renderWithSidebarSpy()
    await select('First Draft')
    await select('Second Draft')

    fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(2\)/ }))

    await waitFor(() => expect(screen.queryByText('First Draft')).toBeNull())
    expect(screen.queryByText('Second Draft')).toBeNull()
  })

  it('leaves the list and the selection as they were when cancelled', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    facetsState.bills = [DRAFT_A, FILED]
    renderWithSidebarSpy()
    await select('First Draft')

    fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(1\)/ }))

    await waitFor(() => expect(window.confirm).toHaveBeenCalled())
    expect(bulkDeleteState.bodies).toEqual([])
    expect(screen.getByText('First Draft')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Delete drafts \(1\)/ })).toBeInTheDocument()
  })

  it('sends includeEngaged when the preview finds work on the selected drafts', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.bills = [DRAFT_A, DRAFT_B]
    bulkDeleteState.preview = () => ({ draftIds: ['draft-a'], drafts: 1, filed: 0, engagedDrafts: 1, engagement: { votes: 2, comments: 0, notes: 0, positions: 0 } })
    renderWithSidebarSpy()
    await select('First Draft')

    fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(1\)/ }))

    await waitFor(() => expect(screen.queryByText('First Draft')).toBeNull())
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("Your team's 2 votes on it will be deleted too."))
    expect(bulkDeleteState.bodies).toEqual([{ ids: ['draft-a'], includeEngaged: true }])
  })

  describe('with every bill matching the Drafts filter selected', () => {
    it('offers Delete drafts, counted by the preview, and deletes the drafts it counted', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      facetsState.bills = [DRAFT_A, DRAFT_B]
      renderWithSidebarSpy('/bills?drafts=1')
      await screen.findByText('First Draft')

      fireEvent.click(await screen.findByTitle('Select all matching filters'))
      fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(2\)/ }))

      await waitFor(() => expect(screen.queryByText('First Draft')).toBeNull())
      expect(screen.queryByText('Second Draft')).toBeNull()
      expect(window.confirm).toHaveBeenCalledWith("Delete 2 draft bills? This can't be undone.")
      expect(bulkDeleteState.bodies).toEqual([{ ids: ['draft-a', 'draft-b'] }])
      expect(bulkDeleteState.previewBodies[0]).toEqual({ filter: 'drafts=1', preview: true })
      // Every draft it held is gone, so the selection ends with it.
      expect(screen.queryByRole('button', { name: /Apply to/ })).toBeNull()
    })

    it('offers no Delete drafts when the Drafts filter is off', async () => {
      facetsState.bills = [DRAFT_A, FILED]
      renderWithSidebarSpy()
      await screen.findByText('First Draft')

      fireEvent.click(await screen.findByTitle('Select all matching filters'))

      expect(await screen.findByRole('button', { name: /Apply to/ })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Delete drafts/ })).toBeNull()
      expect(bulkDeleteState.previewBodies).toEqual([])
    })

    it('deletes nothing when cancelled', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(false)
      facetsState.bills = [DRAFT_A, DRAFT_B]
      renderWithSidebarSpy('/bills?drafts=1')
      await screen.findByText('First Draft')

      fireEvent.click(await screen.findByTitle('Select all matching filters'))
      fireEvent.click(await screen.findByRole('button', { name: /Delete drafts \(2\)/ }))

      await waitFor(() => expect(window.confirm).toHaveBeenCalled())
      expect(bulkDeleteState.bodies).toEqual([])
      expect(screen.getByText('First Draft')).toBeInTheDocument()
    })
  })

  it('shows a member no bulk bar and so no delete button', async () => {
    authState.role = 'member'
    facetsState.bills = [DRAFT_A]
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('First Draft')
    expect(screen.queryByRole('button', { name: /Delete drafts/ })).toBeNull()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  })

  it('disables the button in a locked demo and sends nothing', async () => {
    demoState.demoLocked = true
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    facetsState.bills = [DRAFT_A]
    renderWithSidebarSpy()
    await select('First Draft')

    const btn = await screen.findByRole('button', { name: /Delete drafts \(1\)/ })
    expect(btn).toBeDisabled()
    expect(btn).toHaveAttribute('title', 'Locked in demo mode')
    fireEvent.click(btn)
    expect(bulkDeleteState.bodies).toEqual([])
  })
})

// Back from a bill returns to the bill that was opened, not to a pixel offset. The offset is wrong after a remount:
// the new virtualizer has measured none of the rows above, so it lays them out at its 150px estimate, and a row
// taller than that pushes every row below it. The list saves the opened bill's id and how far its top sat from the
// top of the list's scroll position, and asks the virtualizer to scroll to that bill once it's loaded.
describe('BillList returns to the opened bill', { timeout: 20000 }, () => {
  const WAIT = { timeout: 4000 }
  const ROW = 150 // the virtualizer's estimate for a row it hasn't measured

  // Real heights, some much taller than the estimate (wrapped titles, several chip lines).
  const heightOf = (i: number) => [150, 420, 150, 310, 560, 150, 260, 180, 480, 150, 220, 150][i % 12]
  const realStart = (i: number) => { let y = 0; for (let k = 0; k < i; k++) y += heightOf(k); return y }
  const makeRows = (n: number) =>
    Array.from({ length: n }, (_, i) => makeBill({ id: `row-${i}`, billNumber: `HB ${i}`, title: `Row title ${i}` }))

  function MainWrapper({ children }: { children: ReactNode }) {
    return <main><Wrapper>{children}</Wrapper></main>
  }
  // The list keeps the last page it fetched for a URL and shows it at once on the next visit, so a test that holds the
  // list fetch open needs a URL no other test has loaded.
  const wrapperAt = (search: string) => function SearchWrapper({ children }: { children: ReactNode }) {
    return (
      <main>
        <MemoryRouter initialEntries={[`/bills${search}`]}>
          <ConfigContext value={{ config: configState.value as never, multiState: false, loading: false }}>
            <AuthProvider>
              <SidebarRefreshProvider>{children}</SidebarRefreshProvider>
            </AuthProvider>
          </ConfigContext>
        </MemoryRouter>
      </main>
    )
  }
  const UncachedWrapper = wrapperAt('?sort=year&dir=desc')
  const mainEl = () => document.querySelector('main') as HTMLElement
  // The row at the top of the list's scroll position, as a virtualizer that has measured nothing lays it out.
  const rowAtTop = (offset: number) => Math.floor((mainEl().scrollTop + offset) / ROW)
  const loadedRows = () => document.querySelectorAll('[data-index]').length

  beforeEach(() => {
    virtState.heights = Array.from({ length: 400 }, (_, i) => heightOf(i))
  })

  // The user scrolled until row `index` sat `offset` px below the top, opened it, and the list unmounted.
  async function openRowAndLeave(index: number, offset: number) {
    const view = render(<BillList />, { wrapper: MainWrapper })
    const title = await screen.findByText(`Row title ${index}`)
    mainEl().scrollTop = realStart(index) - offset
    fireEvent.click(title)
    const saved = { ...history.state }
    view.unmount()
    virtState.measured = false // the remounted list has measured none of its rows
    virtState.scrollToIndexCalls.length = 0
    return saved
  }

  it('saves the opened bill and its offset from the top, next to the pixel fallback', async () => {
    facetsState.bills = makeRows(12)
    const saved = await openRowAndLeave(7, 30)
    expect(saved.billsAnchor).toEqual({ id: 'row-7', offset: 30, page: 1, nextId: 'row-8' })
    expect(saved.billsScroll).toBe(realStart(7) - 30)
  })

  it('goes back to the opened bill when the rows above it were taller than the estimate', async () => {
    facetsState.bills = makeRows(12)
    await openRowAndLeave(7, 30)

    render(<BillList />, { wrapper: MainWrapper })
    await screen.findByText('Row title 7')

    await waitFor(() => expect(virtState.scrollToIndexCalls.map(c => c.index)).toContain(7), WAIT)
    expect(rowAtTop(30)).toBe(7)
  })

  it('keeps a bill that was partly scrolled under the top edge where it was', async () => {
    facetsState.bills = makeRows(12)
    await openRowAndLeave(7, -40)

    render(<BillList />, { wrapper: MainWrapper })
    await screen.findByText('Row title 7')

    await waitFor(() => expect(mainEl().scrollTop).toBe(7 * ROW + 40), WAIT)
  })

  it('goes back to a bill on a later page by loading pages until it is in the list', async () => {
    pagedState.all = makeRows(60)
    // Saved as the list writes it: the user had scrolled through two pages and opened a bill on the second.
    history.replaceState({ billsScroll: realStart(25) - 30, billsAnchor: { id: 'row-25', offset: 30 } }, '')
    virtState.measured = false

    render(<BillList />, { wrapper: MainWrapper })

    await waitFor(() => expect(virtState.scrollToIndexCalls.map(c => c.index)).toContain(25), WAIT)
    expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('page=2'))).toBe(true)
    expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('page=3'))).toBe(false)
    expect(rowAtTop(30)).toBe(25)
  })

  it('still lands on the bill when /config resolves after the list has loaded', async () => {
    facetsState.bills = makeRows(12)
    const saved = await openRowAndLeave(7, 30)
    history.replaceState(saved, '')
    customFieldsState.deferred = true

    render(<BillList />, { wrapper: MainWrapper })
    await screen.findByText('Row title 7')
    // Nothing is scrolled to until the page has what it needs to lay out.
    expect(mainEl().scrollTop).toBe(0)

    await act(async () => { resolveCustomFields!([]) })

    await waitFor(() => expect(virtState.scrollToIndexCalls.map(c => c.index)).toContain(7), WAIT)
    expect(rowAtTop(30)).toBe(7)
  })

  it('waits for the bill list when /config resolves first', async () => {
    facetsState.bills = makeRows(12)
    // Saved as the list writes it.
    history.replaceState({ billsScroll: realStart(7) - 30, billsAnchor: { id: 'row-7', offset: 30 } }, '')
    virtState.measured = false
    let release!: () => void
    pagedState.gate = new Promise<void>(r => { release = r })

    render(<BillList />, { wrapper: UncachedWrapper })
    await waitFor(() => expect(apiCalls.filter(c => c === '/config/custom-fields').length).toBeGreaterThan(0), WAIT)
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    // The list is still on its way: there is no bill to scroll to yet and no pixel offset to trust.
    expect(virtState.scrollToIndexCalls).toEqual([])
    expect(mainEl().scrollTop).toBe(0)

    await act(async () => { release() })

    await waitFor(() => expect(virtState.scrollToIndexCalls.map(c => c.index)).toContain(7), WAIT)
    expect(rowAtTop(30)).toBe(7)
  })

  it('falls back to the saved pixel offset when the bill is no longer in the list', async () => {
    pagedState.all = makeRows(60)
    history.replaceState({ billsScroll: 777, billsAnchor: { id: 'removed-bill', offset: 30 } }, '')

    render(<BillList />, { wrapper: MainWrapper })

    // It looks through every page before giving up on the bill, then uses the pixel offset.
    await waitFor(() => expect(mainEl().scrollTop).toBe(777), WAIT)
    expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('page=3'))).toBe(true)
    expect(virtState.scrollToIndexCalls).toEqual([])
    expect(screen.queryByText('Failed to load bills.')).toBeNull()
    expect(loadedRows()).toBeGreaterThan(0)
  })

  it('does not throw when the bill is gone and the list is empty', async () => {
    facetsState.bills = []
    history.replaceState({ billsScroll: 500, billsAnchor: { id: 'removed-bill', offset: 0 } }, '')

    render(<BillList />, { wrapper: MainWrapper })

    await waitFor(() => expect(mainEl().scrollTop).toBe(500), WAIT)
    expect(screen.queryByText('Failed to load bills.')).toBeNull()
  })

  it('stops looking for a gone bill one page past the page it was on, then uses the pixel offset', async () => {
    pagedState.all = makeRows(200) // ten pages
    history.replaceState({ billsScroll: 777, billsAnchor: { id: 'removed-bill', offset: 30, page: 2 } }, '')

    render(<BillList />, { wrapper: MainWrapper })

    await waitFor(() => expect(mainEl().scrollTop).toBe(777), WAIT)
    expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('page=3'))).toBe(true)
    expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('page=4'))).toBe(false)
  })

  it('lands on the bill that followed the opened one when the opened one is gone', async () => {
    pagedState.all = makeRows(60)
    history.replaceState({ billsScroll: 777, billsAnchor: { id: 'removed-bill', offset: 30, page: 1, nextId: 'row-30' } }, '')
    virtState.measured = false

    render(<BillList />, { wrapper: MainWrapper })

    await waitFor(() => expect(virtState.scrollToIndexCalls.map(c => c.index)).toEqual([30]), WAIT)
    expect(rowAtTop(30)).toBe(30)
  })

  it('uses the pixel offset when neither the opened bill nor the next one is in the list', async () => {
    pagedState.all = makeRows(60)
    history.replaceState({ billsScroll: 777, billsAnchor: { id: 'removed-bill', offset: 30, page: 1, nextId: 'also-removed' } }, '')

    render(<BillList />, { wrapper: MainWrapper })

    await waitFor(() => expect(mainEl().scrollTop).toBe(777), WAIT)
    expect(virtState.scrollToIndexCalls).toEqual([])
  })

  it('resolves the bill against the revalidated list when the cached first page was in another order', async () => {
    const Wrap = wrapperAt('?sort=year&dir=asc')
    const rows = makeRows(12)
    facetsState.bills = rows
    const first = render(<BillList />, { wrapper: Wrap })
    await screen.findByText('Row title 7') // the list now holds this page for the next visit
    first.unmount()
    // On return the fresh page puts the opened bill (row-7) at index 3; hold it so the cached page shows first.
    facetsState.bills = [...rows.slice(0, 3), rows[7], ...rows.slice(3, 7), ...rows.slice(8)]
    history.replaceState({ billsScroll: 1, billsAnchor: { id: 'row-7', offset: 30, page: 1 } }, '')
    virtState.measured = false
    let release!: () => void
    pagedState.gate = new Promise<void>(r => { release = r })

    render(<BillList />, { wrapper: Wrap })
    await screen.findByText('Row title 7')
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(virtState.scrollToIndexCalls).toEqual([])

    await act(async () => { release() })

    await waitFor(() => expect(virtState.scrollToIndexCalls.map(c => c.index)).toEqual([3]), WAIT)
  })

  it('drops the restore when the filter changes before it has run', async () => {
    const first = render(<BillList />, { wrapper: MainWrapper })
    await screen.findByText('Early Voting Centers')
    first.unmount()
    history.replaceState({ billsScroll: 777, billsAnchor: { id: 'removed-bill', offset: 30, page: 1 } }, '')
    let release!: () => void
    pagedState.gate = new Promise<void>(r => { release = r })

    render(<BillList />, { wrapper: MainWrapper })
    await screen.findByText('Early Voting Centers') // the cached page; the restore waits for the fresh one
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    fireEvent.click(filterButton('Status'))
    const passed = (await screen.findAllByText('Passed')).find(el => el.closest('label') !== null)
    fireEvent.click(passed!)
    await act(async () => { release() })
    await waitFor(() => expect(screen.queryByText('Early Voting Centers')).toBeNull(), WAIT)
    await act(async () => { await new Promise(r => setTimeout(r, 100)) })

    expect(mainEl().scrollTop).toBe(0)
    expect(virtState.scrollToIndexCalls).toEqual([])
  })

  it('drops the restore after a list error that is not retried', async () => {
    billsListError.value = 'The list is unavailable.'
    history.replaceState({ billsScroll: 777, billsAnchor: { id: 'removed-bill', offset: 30, page: 1 } }, '')

    render(<BillList />, { wrapper: wrapperAt('?sort=lastAction&dir=desc') })
    expect(await screen.findByText('The list is unavailable.')).toBeInTheDocument()

    // The next list to load, for other filters, is not the one the user left.
    billsListError.value = null
    fireEvent.click(filterButton('Status'))
    const passed = (await screen.findAllByText('Passed')).find(el => el.closest('label') !== null)
    fireEvent.click(passed!)
    await waitFor(() => expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('status=4'))).toBe(true), WAIT)
    await act(async () => { await new Promise(r => setTimeout(r, 100)) })

    expect(mainEl().scrollTop).toBe(0)
  })

  it('goes back to the bill on a bookmarked saved view once the view has put its filters in place', async () => {
    const Wrap = wrapperAt('?view=passed-bills')
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', slug: 'passed-bills', query: 'status=4' }] }
    facetsState.bills = makeRows(12).map(b => ({ ...b, status: '4' }))
    history.replaceState({ billsScroll: realStart(7) - 30, billsAnchor: { id: 'row-7', offset: 30, page: 1 } }, '')
    virtState.measured = false
    viewsState.deferred = true

    render(<BillList />, { wrapper: Wrap })
    await screen.findByText('Row title 7')
    await waitFor(() => expect(resolveViews).not.toBeNull(), WAIT)
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    // The list on screen is the unfiltered one, not the view's: nothing is restored against it.
    expect(virtState.scrollToIndexCalls).toEqual([])

    await act(async () => { resolveViews!(viewsState.response) })

    await waitFor(() => expect(virtState.scrollToIndexCalls.map(c => c.index)).toEqual([7]), WAIT)
    expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('status=4'))).toBe(true)
  })

  it('uses the pixel offset when a page fails for good while it looks for the bill', async () => {
    pagedState.all = makeRows(60)
    pagedState.failPage = 2
    history.replaceState({ billsScroll: 777, billsAnchor: { id: 'removed-bill', offset: 30, page: 2 } }, '')

    render(<BillList />, { wrapper: MainWrapper })

    await waitFor(() => expect(mainEl().scrollTop).toBe(777), WAIT)
  })

  it('still restores the pixel offset from a history entry written before the bill was saved', async () => {
    facetsState.bills = makeRows(12)
    history.replaceState({ billsScroll: 1200 }, '') // the old shape, from a tab opened before this shipped

    render(<BillList />, { wrapper: MainWrapper })

    await waitFor(() => expect(mainEl().scrollTop).toBe(1200), WAIT)
    expect(virtState.scrollToIndexCalls).toEqual([])
  })

  it('saves nothing and leaves the list where it is on a Cmd-click', async () => {
    facetsState.bills = makeRows(12)
    const open = vi.fn()
    vi.stubGlobal('open', open)
    render(<BillList />, { wrapper: MainWrapper })
    const title = await screen.findByText('Row title 7')
    mainEl().scrollTop = 900

    fireEvent.click(title, { metaKey: true })

    expect(open).toHaveBeenCalledTimes(1)
    expect(history.state?.billsScroll).toBeUndefined()
    expect(history.state?.billsAnchor).toBeUndefined()
    expect(mainEl().scrollTop).toBe(900)
  })

  it('saves nothing on a Ctrl-click', async () => {
    facetsState.bills = makeRows(12)
    vi.stubGlobal('open', vi.fn())
    render(<BillList />, { wrapper: MainWrapper })
    const title = await screen.findByText('Row title 7')

    fireEvent.click(title, { ctrlKey: true })

    expect(history.state?.billsAnchor).toBeUndefined()
  })
})

// #1220: a new list (other filters, sort, or search results) starts at the top of the page.
describe('BillList scrolls to the top when the list changes', { timeout: 20000 }, () => {
  const WAIT = { timeout: 4000 }
  const settle = () => act(async () => { await new Promise(r => setTimeout(r, 120)) })
  const mainEl = () => document.querySelector('main') as HTMLElement
  const makeRows = (n: number) =>
    Array.from({ length: n }, (_, i) => makeBill({ id: `row-${i}`, billNumber: `HB ${i}`, title: `Row title ${i}`, status: i % 2 ? '4' : '2' }))

  // A page whose scroll position and history can be driven: push/back/forward buttons beside the list.
  function NavButtons() {
    const nav = useNavigate()
    const loc = useLocation()
    return (
      <>
        <button onClick={() => nav('/bills?status=4')}>go-status-4</button>
        <button onClick={() => nav({ pathname: loc.pathname, search: loc.search, hash: '#x' })}>go-other-param</button>
        <button onClick={() => nav(-1)}>go-back</button>
        <button onClick={() => nav(1)}>go-forward</button>
      </>
    )
  }
  const wrapperAt = (search: string) => function ScrollWrapper({ children }: { children: ReactNode }) {
    return (
      <main>
        <MemoryRouter initialEntries={[`/bills${search}`]}>
          <ConfigContext value={{ config: configState.value as never, multiState: false, loading: false }}>
            <AuthProvider>
              <SidebarRefreshProvider>{children}</SidebarRefreshProvider>
              <NavButtons />
              <LocationProbe />
            </AuthProvider>
          </ConfigContext>
        </MemoryRouter>
      </main>
    )
  }
  // The list keeps the last page it fetched for a URL, so each test uses a URL no other test loads.
  let n = 0
  const uniqueUrl = (extra = '') => `?lastAction=none${++n}${extra}`

  // Counts every write to the page's scrollTop, so a test can tell "already at the top" from "scrolled to the top".
  function watchScrollWrites() {
    const el = mainEl()
    let top = el.scrollTop
    const writes: number[] = []
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { writes.push(v); top = v } })
    return writes
  }

  beforeEach(() => { facetsState.bills = makeRows(8) })

  it('goes back to the top when a filter changes', async () => {
    render(<BillList />, { wrapper: wrapperAt('?sort=year&dir=desc') })
    await screen.findByText('Row title 0')
    mainEl().scrollTop = 600

    fireEvent.click(filterButton('Status'))
    const option = (await screen.findAllByText('Passed')).find(el => el.closest('label') !== null)
    fireEvent.click(option!)

    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
    expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('status=4'))).toBe(true)
  })

  it('goes back to the top when the sort column changes', async () => {
    render(<BillList />, { wrapper: wrapperAt('?sort=year&dir=desc') })
    await screen.findByText('Row title 0')
    mainEl().scrollTop = 600

    fireEvent.click(screen.getAllByRole('button', { name: /^Relevance/ })[0])

    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
  })

  it('reverses the Session hover when the Session header is clicked to flip the sort', async () => {
    render(<BillList />, { wrapper: wrapperAt('?sort=year&dir=desc') })
    await screen.findByText('Row title 0')
    // The Session filter's trigger is also named Session, and says it opens a menu: the sort hint is the one that does not.
    const hint = () => screen.getAllByRole('button', { name: 'Session' }).find(b => !b.hasAttribute('aria-expanded'))!
    expect(hint()).toHaveAccessibleDescription(/^Bills from current sessions are listed first/)

    fireEvent.click(screen.getAllByRole('button', { name: /^Session, sorted/ })[0])

    await waitFor(() => expect(hint()).toHaveAccessibleDescription(/^Bills from past sessions are listed first, oldest first/), WAIT)
  })

  it('goes back to the top when the sort direction flips', async () => {
    render(<BillList />, { wrapper: wrapperAt('?sort=relevance&dir=desc') })
    await screen.findByText('Row title 0')
    mainEl().scrollTop = 600

    fireEvent.click(screen.getAllByRole('button', { name: /^Relevance/ })[0])

    await waitFor(() => expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('dir=asc'))).toBe(true), WAIT)
    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
  })

  it('scrolls to the top when the search results load, not on each keystroke', async () => {
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl()) })
    await screen.findByText('Row title 0')
    mainEl().scrollTop = 600
    const box = screen.getByPlaceholderText('Search…')

    fireEvent.change(box, { target: { value: 'r' } })
    fireEvent.change(box, { target: { value: 'ro' } })
    fireEvent.change(box, { target: { value: 'row' } })
    // Typing alone leaves the list where it is: the results have not loaded.
    expect(mainEl().scrollTop).toBe(600)

    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
    expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('search=row'))).toBe(true)
  })

  it('does not touch the scroll position when a filter changes while the list is at the top', async () => {
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl()) })
    await screen.findByText('Row title 0')
    const writes = watchScrollWrites()

    fireEvent.click(filterButton('Status'))
    const option = (await screen.findAllByText('Passed')).find(el => el.closest('label') !== null)
    fireEvent.click(option!)
    await waitFor(() => expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('status=4'))).toBe(true), WAIT)
    await settle()

    expect(writes).toEqual([])
    expect(mainEl().scrollTop).toBe(0)
  })

  it('goes back to the top on Reset filters', async () => {
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl('&status=4')) })
    await screen.findByText('Row title 1')
    mainEl().scrollTop = 600

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }))

    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
  })

  it('goes back to the top when the sort is reset', async () => {
    render(<BillList />, { wrapper: wrapperAt('?sort=year&dir=desc') })
    await screen.findByText('Row title 0')
    mainEl().scrollTop = 600

    fireEvent.click(screen.getByRole('button', { name: 'Reset sort' }))

    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
  })

  it('goes to the top on back and forward between two filter states', async () => {
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl()) })
    await screen.findByText('Row title 0')

    fireEvent.click(screen.getByText('go-status-4'))
    await waitFor(() => expect(screen.queryByText('Row title 0')).toBeNull(), WAIT)
    await settle()

    mainEl().scrollTop = 600
    fireEvent.click(screen.getByText('go-back'))
    await screen.findByText('Row title 0')
    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)

    mainEl().scrollTop = 600
    fireEvent.click(screen.getByText('go-forward'))
    await waitFor(() => expect(screen.queryByText('Row title 0')).toBeNull(), WAIT)
    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
  })

  it('still scrolls on a filter click after a back navigation that changed no list', async () => {
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl()) })
    await screen.findByText('Row title 0')
    // A pushed entry that leaves the filters and sort as they were, then back to the first one.
    fireEvent.click(screen.getByText('go-other-param'))
    await settle()
    fireEvent.click(screen.getByText('go-back'))
    await settle()
    mainEl().scrollTop = 600

    fireEvent.click(filterButton('Status'))
    const option = (await screen.findAllByText('Passed')).find(el => el.closest('label') !== null)
    fireEvent.click(option!)

    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
  })

  it('goes to the top on a pushed navigation to other filters', async () => {
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl()) })
    await screen.findByText('Row title 0')
    mainEl().scrollTop = 600

    fireEvent.click(screen.getByText('go-status-4'))

    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
  })

  it('does not scroll when the same list is fetched again', async () => {
    const url = uniqueUrl()
    const first = render(<BillList />, { wrapper: wrapperAt(url) })
    await screen.findByText('Row title 0')
    first.unmount()
    const before = apiCalls.filter(c => c.startsWith('/bills?')).length

    // Shown at once from the last page for this URL, then asked for again with the same filters.
    render(<BillList />, { wrapper: wrapperAt(url) })
    mainEl().scrollTop = 600
    await waitFor(() => expect(apiCalls.filter(c => c.startsWith('/bills?')).length).toBeGreaterThan(before), WAIT)
    await settle()

    expect(mainEl().scrollTop).toBe(600)
  })

  it('does not scroll when the next page loads at the bottom', async () => {
    pagedState.all = makeRows(60)
    const observers: Array<() => void> = []
    class TriggerObserver {
      constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { observers.push(() => cb([{ isIntersecting: true }])) }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', TriggerObserver)
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl()) })
    await screen.findByText('Row title 0')
    await settle()
    mainEl().scrollTop = 1800

    await act(async () => { observers[observers.length - 1]() })
    await screen.findByText('Row title 25', undefined, WAIT)
    await settle()

    expect(mainEl().scrollTop).toBe(1800)
  })

  it('starts at the top when a saved view is opened', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'status=4' }] }
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl()) })
    await screen.findByText('Row title 0')
    mainEl().scrollTop = 600

    fireEvent.click(await screen.findByRole('button', { name: /^views$/i }))
    fireEvent.click(await screen.findByText('Passed bills'))

    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
  })

  it('starts at the top when a saved view that matches the filters already showing is opened', async () => {
    viewsState.response = { views: [{ id: 'v1', name: 'Passed bills', query: 'status=4' }] }
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl('&status=4')) })
    await screen.findByText('Row title 1')
    mainEl().scrollTop = 600

    // The filters already match the view, so the switcher is labeled with it.
    fireEvent.click(await screen.findByRole('button', { name: /passed bills/i }))
    const items = await screen.findAllByText('Passed bills')
    fireEvent.click(items[items.length - 1])

    await waitFor(() => expect(mainEl().scrollTop).toBe(0), WAIT)
  })

  it('still returns to the opened bill, and does not scroll that list to the top', async () => {
    const ROW = 150
    virtState.heights = Array.from({ length: 12 }, () => ROW)
    facetsState.bills = makeRows(12)
    history.replaceState({ billsScroll: ROW * 7 - 30, billsAnchor: { id: 'row-7', offset: 30, page: 1 } }, '')
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl()) })
    await screen.findByText('Row title 7')

    await waitFor(() => expect(virtState.scrollToIndexCalls.map(c => c.index)).toContain(7), WAIT)
    await settle()
    expect(mainEl().scrollTop).toBe(ROW * 7 - 30)
  })
})

// The demo tour's Bills page stop (#1284) points at the list of bills.
describe('BillList demo tour anchor', () => {
  it('marks the search, sort, and filter bar and the bill rows\' container, at most its first two rows', async () => {
    render(<BillList />, { wrapper: Wrapper })
    await screen.findByText('Early Voting Centers')
    const anchors = document.querySelectorAll('[data-tour~="bills-list"]')
    expect(anchors).toHaveLength(2)
    expect(anchors[0].querySelector('input[placeholder="Search…"]')).not.toBeNull()
    expect(anchors[0]).not.toHaveAttribute('data-tour-fit')
    expect(anchors[1]).toHaveTextContent('Early Voting Centers')
    // The rows run far past the screen: the tour spotlights the first two at most, each marked as a row.
    expect(anchors[1].getAttribute('data-tour-fit')).toBe('2')
    const rows = anchors[1].querySelectorAll('[data-tour-row]')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0]).toHaveTextContent('Early Voting Centers')
  })
})

// #1331: where current sessions end and past ones begin, one divider row when session leads the order.
describe('BillList session divider', { timeout: 20000 }, () => {
  const WAIT = { timeout: 4000 }
  const wrapperAt = (search: string) => function DividerWrapper({ children }: { children: ReactNode }) {
    return (
      <main>
        <MemoryRouter initialEntries={[`/bills${search}`]}>
          <ConfigContext value={{ config: configState.value as never, multiState: false, loading: false }}>
            <AuthProvider>
              <SidebarRefreshProvider>{children}</SidebarRefreshProvider>
            </AuthProvider>
          </ConfigContext>
        </MemoryRouter>
      </main>
    )
  }
  // The list keeps the last page it fetched for a URL, so each test uses a URL no other test loads.
  let n = 0
  const uniqueUrl = (extra: string) => `?lastAction=div${++n}${extra}`
  const dividers = () => Array.from(document.querySelectorAll('[data-session-divider]'))
  const rowTitles = () => Array.from(document.querySelectorAll('[data-index]')).map(el => el.getAttribute('data-index'))

  beforeEach(() => {
    facetsState.bills = [
      makeBill({ id: 'c1', billNumber: 'HB 1', title: 'Current one', sessionCurrent: true }),
      makeBill({ id: 'c2', billNumber: 'HB 2', title: 'Current two', sessionCurrent: true }),
      makeBill({ id: 'p1', billNumber: 'HB 3', title: 'Past one', sessionCurrent: false }),
      makeBill({ id: 'p2', billNumber: 'HB 4', title: 'Past two', sessionCurrent: false }),
    ]
  })

  it('shows one Past sessions divider between the last current bill and the first past one in the default order', async () => {
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl('')) })
    await screen.findByText('Past one', undefined, WAIT)
    expect(dividers()).toHaveLength(1)
    expect(dividers()[0]).toHaveTextContent('Past sessions')
    // It heads the third row, so it sits in that row's wrapper, above the bill.
    const row = dividers()[0].closest('[data-index]')!
    expect(row.getAttribute('data-index')).toBe('2')
    expect(row.textContent!.indexOf('Past sessions')).toBeLessThan(row.textContent!.indexOf('Past one'))
    expect(rowTitles()).toHaveLength(4)
  })

  it('shows one Past sessions divider when the Session column is descending', async () => {
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl('&sort=year&dir=desc')) })
    await screen.findByText('Past one', undefined, WAIT)
    expect(dividers().map(d => d.textContent)).toEqual(['Past sessions'])
  })

  it('shows one Current sessions divider when the Session column is ascending', async () => {
    facetsState.bills = [...(facetsState.bills as unknown[])].reverse()
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl('&sort=year&dir=asc')) })
    await screen.findByText('Past one', undefined, WAIT)
    expect(dividers().map(d => d.textContent)).toEqual(['Current sessions'])
    expect(dividers()[0].closest('[data-index]')!.getAttribute('data-index')).toBe('2')
  })

  it('has no divider, and keeps the Past marks, when sorted by priority, position, relevance, or last action', async () => {
    for (const sort of ['priority', 'position', 'relevance', 'lastAction']) {
      const { unmount } = render(<BillList />, { wrapper: wrapperAt(uniqueUrl(`&sort=${sort}&dir=desc`)) })
      await screen.findByText('Past one', undefined, WAIT)
      expect(dividers()).toHaveLength(0)
      expect(screen.getAllByText('Past').length).toBeGreaterThanOrEqual(2)
      unmount()
    }
  })

  it('has no divider when every bill is current, or every bill is past', async () => {
    const mixed = render(<BillList />, { wrapper: wrapperAt(uniqueUrl('')) })
    await screen.findByText('Past one', undefined, WAIT)
    expect(dividers()).toHaveLength(1) // control: the mixed list divides
    mixed.unmount()
    facetsState.bills = [
      makeBill({ id: 'c1', billNumber: 'HB 1', title: 'Only current', sessionCurrent: true }),
      makeBill({ id: 'c2', billNumber: 'HB 2', title: 'Also current', sessionCurrent: true }),
    ]
    const first = render(<BillList />, { wrapper: wrapperAt(uniqueUrl('')) })
    await screen.findByText('Only current', undefined, WAIT)
    expect(dividers()).toHaveLength(0)
    first.unmount()

    facetsState.bills = [
      makeBill({ id: 'p1', billNumber: 'HB 3', title: 'Only past', sessionCurrent: false }),
      makeBill({ id: 'p2', billNumber: 'HB 4', title: 'Also past', sessionCurrent: false }),
    ]
    render(<BillList />, { wrapper: wrapperAt(uniqueUrl('')) })
    await screen.findByText('Only past', undefined, WAIT)
    expect(dividers()).toHaveLength(0)
  })
})

// The Session menu on the page (#1332): one control for Current, Past, the years sessions met in, and named sessions.
describe('BillList Session menu', { timeout: 20000 }, () => {
  const WAIT = { timeout: 4000 }
  const SESSION_FACETS = {
    ...FACETS,
    state: { CA: 2, NY: 1 },
    billStates: ['CA', 'NY'],
    sessionStatus: { current: 2, past: 1 },
    year: { '2026': 2, '2025': 1 },
    sessionName: { 'CA:2025-2026 Regular Session': 2, 'NY:2023-2024 Regular Session': 1 },
    sessionInfo: {
      'CA:2025-2026 Regular Session': { state: 'CA', name: '2025-2026 Regular Session', current: true },
      'NY:2023-2024 Regular Session': { state: 'NY', name: '2023-2024 Regular Session', current: false },
    },
  }
  beforeEach(() => resetFacetCache())
  let n = 0
  const at = (search: string) => function SessionWrapper({ children }: { children: ReactNode }) {
    return (
      <main>
        <MemoryRouter initialEntries={[`/bills?lastAction=sm${++n}${search}`]}>
          <ConfigContext value={{ config: configState.value as never, multiState: true, loading: false }}>
            <AuthProvider>
              <SidebarRefreshProvider>{children}</SidebarRefreshProvider>
              <LocationProbe />
            </AuthProvider>
          </ConfigContext>
        </MemoryRouter>
      </main>
    )
  }
  const loc = () => new URLSearchParams((screen.getByTestId('loc').textContent ?? '').split('?')[1] ?? '')
  const openMenu = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /^Session/, expanded: false }, WAIT))
    return screen.getByRole('group', { name: 'Session' })
  }
  const useFacets = (full: Record<string, unknown>) => {
    facetsState.respond = (path) => {
      const qs = new URLSearchParams(path.split('?')[1])
      const state = qs.getAll('state')
      return { ...(full as object), ...(state.length === 1 ? {} : {}) }
    }
  }

  it('lists Current sessions, Past sessions, the Met in years, then each jurisdiction, with no search box', async () => {
    useFacets(SESSION_FACETS)
    render(<BillList />, { wrapper: at('') })
    const menu = await openMenu()
    const text = menu.textContent ?? ''
    const order = ['Current sessions', 'Past sessions', 'Met in', '2026', '2025', 'CA', '2025-2026 Regular Session', 'NY', '2023-2024 Regular Session']
    const idx = order.map(s => text.indexOf(s))
    expect(idx.every(i => i >= 0)).toBe(true)
    expect(idx).toEqual([...idx].sort((a, b) => a - b))
    expect(within(menu).getByText('2023-2024 Regular Session').closest('label')!.querySelector('[data-past-pill]')).not.toBeNull()
    expect(within(menu).queryByRole('textbox')).toBeNull()
    expect(screen.queryByText('Session year')).toBeNull()
  })

  it('opening the menu asks for no further counts', async () => {
    useFacets(SESSION_FACETS)
    render(<BillList />, { wrapper: at('') })
    await screen.findByRole('button', { name: /^Session/, expanded: false }, WAIT)
    await waitFor(() => expect(apiCalls.some(c => c.startsWith('/bills/facets'))).toBe(true))
    const before = apiCalls.filter(c => c.startsWith('/bills/facets')).length
    await openMenu()
    expect(apiCalls.filter(c => c.startsWith('/bills/facets')).length).toBe(before)
  })

  it('checking Current and a past named session writes both to the URL and shows both in one capsule joined by or', async () => {
    useFacets(SESSION_FACETS)
    render(<BillList />, { wrapper: at('') })
    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('checkbox', { name: /Current sessions/ }))
    fireEvent.click(within(menu).getByRole('checkbox', { name: /2023-2024 Regular Session/ }))
    await waitFor(() => {
      expect(loc().getAll('sessionStatus')).toEqual(['current'])
      expect(loc().getAll('sessionName')).toEqual(['NY:2023-2024 Regular Session'])
    })
    const capsule = await screen.findByTestId('capsule-year')
    expect(within(capsule).getByText('Session')).toBeInTheDocument()
    expect(within(capsule).getByText('Current')).toBeInTheDocument()
    expect(within(capsule).getByText('NY: 2023-2024 Regular Session')).toBeInTheDocument()
    expect(within(capsule).getAllByText('or')).toHaveLength(1)
    // The list and counts are asked with the same picks.
    await waitFor(() => expect(apiCalls.some(c => c.startsWith('/bills?') && c.includes('sessionStatus=current') && c.includes('sessionName='))).toBe(true))
    expect(apiCalls.some(c => c.startsWith('/bills/facets') && c.includes('sessionStatus=current'))).toBe(true)
  })

  it('opens an old year=2026 link with Met in 2026 checked and shown in the bar', async () => {
    useFacets(SESSION_FACETS)
    render(<BillList />, { wrapper: at('&year=2026') })
    const capsule = await screen.findByTestId('capsule-year', undefined, WAIT)
    expect(within(capsule).getByText('Met in 2026')).toBeInTheDocument()
    const menu = await openMenu()
    expect(within(within(menu).getByText('2026').closest('label')!).getByRole('checkbox')).toBeChecked()
    expect(screen.getByRole('button', { name: 'Session: Met in 2026' })).toBeInTheDocument()
  })

  it('goes flat with one State picked: no headings and no years', async () => {
    useFacets(SESSION_FACETS)
    render(<BillList />, { wrapper: at('&state=CA') })
    const menu = await openMenu()
    expect(within(menu).queryByText('Met in')).toBeNull()
    expect(within(menu).queryByText('NY')).toBeNull()
    expect(within(menu).getByText('Current sessions')).toBeInTheDocument()
  })

  it('goes flat on a one-jurisdiction instance', async () => {
    useFacets({ ...SESSION_FACETS, state: { CA: 3 }, billStates: ['CA'], sessionName: { 'CA:2025-2026 Regular Session': 2 }, sessionInfo: { 'CA:2025-2026 Regular Session': SESSION_FACETS.sessionInfo['CA:2025-2026 Regular Session'] } })
    render(<BillList />, { wrapper: at('') })
    const menu = await openMenu()
    expect(within(menu).queryByText('Met in')).toBeNull()
    expect(within(menu).queryByText('CA')).toBeNull()
    expect(within(menu).getByText('2025-2026 Regular Session')).toBeInTheDocument()
  })

  it('the phone sheet offers the same rows and writes the same URL', async () => {
    useFacets(SESSION_FACETS)
    render(<BillList />, { wrapper: at('') })
    fireEvent.click(await screen.findByRole('button', { name: /^filters/i }, WAIT))
    await screen.findByRole('heading', { name: 'Filter Bills' })
    // The sheet is the last thing BillList renders, after the toolbar and the list's column headers.
    const rows = screen.getAllByRole('button', { name: /^Session/ })
    fireEvent.click(rows[rows.length - 1])
    const list = await screen.findByRole('group', { name: 'Session' })
    fireEvent.click(within(list).getByRole('checkbox', { name: /Current sessions/ }))
    fireEvent.click(within(list).getByRole('checkbox', { name: /2023-2024 Regular Session/ }))
    await waitFor(() => {
      expect(loc().getAll('sessionStatus')).toEqual(['current'])
      expect(loc().getAll('sessionName')).toEqual(['NY:2023-2024 Regular Session'])
    })
  })

  it('shows the Loading row, not stale zero counts, until the first counts arrive', async () => {
    let release: (v: unknown) => void = () => {}
    const gate = new Promise(res => { release = res })
    facetsState.respond = (() => gate.then(() => SESSION_FACETS)) as never
    render(<BillList />, { wrapper: at('') })
    const menu = await openMenu()
    expect(within(menu).getByText('Loading…')).toBeInTheDocument()
    release(null)
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Session' })).getByText('Current sessions')).toBeInTheDocument(), WAIT)
  })

  it('says the counts could not load when the facets request fails', async () => {
    facetsState.respond = (() => { throw new Error('boom') }) as never
    render(<BillList />, { wrapper: at('') })
    const menu = await openMenu()
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Session' })).getByText('Couldn’t load sessions.')).toBeInTheDocument(), WAIT)
    expect(within(menu).queryAllByRole('checkbox')).toEqual([])
  })
})
