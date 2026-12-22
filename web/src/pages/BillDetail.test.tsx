import { color } from '../styles/tokens'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { BillDetail, countClippedSponsors, largestFittingPrefix } from './BillDetail'
import * as api from '../lib/api'

// ── Route params (mutable so individual tests can vary route + nav state) ──────
const routerMock = vi.hoisted(() => ({
  params: { billId: '42' } as Record<string, string | undefined>,
  location: { state: null as unknown, pathname: '/bills/42', hash: '', search: '' } as {
    state: unknown; pathname: string; hash: string; search: string
  },
  // The route loader runs before render in the real app; when rendering BillDetail
  // directly we feed its result through this (set by makeMockApiFetch).
  loaderData: null as unknown,
}))
function resetRouterMock() {
  routerMock.params = { billId: '42' }
  routerMock.location = { state: null, pathname: '/bills/42', hash: '', search: '' }
}
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return {
    ...actual,
    useParams: () => routerMock.params,
    useNavigate: () => vi.fn(),
    // BillDetail derives prev/next "pending" from the router's navigation state;
    // under a plain MemoryRouter the real useNavigation has no data-router context,
    // so stub it idle.
    useNavigation: () => ({ state: 'idle' }),
    useLocation: () => routerMock.location,
    useLoaderData: () => routerMock.loaderData,
  }
})

// ── Scroll container (jsdom has no .scrollTo) ─────────────────────────────────
vi.mock('../lib/scrollUtils', () => ({
  getScrollContainer: () => ({ scrollTo: vi.fn() }),
}))

// ── Heavy editor components that break in jsdom ───────────────────────────────
vi.mock('../components/RichTextEditor', () => ({
  RichTextEditor: () => null,
}))

// ── PositionBadge: render tooltip as data-tooltip attr for testability ─────────
vi.mock('../components/PositionBadge', () => ({
  PositionBadge: ({ position, tooltip }: { position: string; tooltip?: string }) => (
    <span data-tooltip={tooltip}>{position}</span>
  ),
}))

// ── Hooks / contexts ──────────────────────────────────────────────────────────
const authState = vi.hoisted(() => ({ role: 'member' as 'member' | 'admin' | 'owner', canVote: false }))
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'a@b.c', name: 'Alice', role: authState.role, title: null, canVote: authState.canVote },
    loading: false,
  }),
}))

// Mutable so the demo-tenant cases below can flip demoMode/settled without a
// per-test module mock. Defaults mirror a settled non-demo tenant, which is what
// every other test in this file assumes.
const demoState = vi.hoisted(() => ({ demoMode: false, demoLocked: false, settled: true, demoResetAt: 'epoch-1' }))
vi.mock('../context/DemoContext', () => ({
  useDemo: () => ({ ...demoState }),
}))

vi.mock('../context/SidebarRefreshContext', () => ({
  useSidebarRefresh: () => vi.fn(),
}))

// mentionIds drives a *fresh* mentions array on every call — mirroring the real
// NotificationsProvider, whose refresh() calls setMentions(freshArrayFromJSON)
// (NotificationsContext.tsx), so mentions never keeps a stable identity across
// renders. Empty by default so existing tests, which don't care about mentions,
// see a merely-empty (not undefined) array.
const notifState = vi.hoisted(() => ({
  mentionIds: [] as string[],
  refresh: vi.fn(async () => {}),
}))
vi.mock('../context/NotificationsContext', () => ({
  useNotifications: () => ({
    unreadCount: 0,
    notifications: notifState.mentionIds.map(id => ({ kind: 'mention', id, billId: '42' })),
    refresh: notifState.refresh,
  }),
}))

vi.mock('../hooks/usePolling', () => ({
  usePolling: () => {},
}))

vi.mock('../hooks/usePageTitle', () => ({
  usePageTitle: () => {},
}))

// ── Minimal bill fixture ──────────────────────────────────────────────────────
const BILL = {
  id: '42',
  externalId: 'legiscan:42',
  billNumber: 'HB 1',
  title: 'Test Bill',
  state: 'RI',
  status: 'Introduced',
  statusDate: null,
  session: '2025-2026',
  sessionId: '1',
  sessionSlug: '2025-2026',
  yearStart: 2025,
  yearEnd: 2026,
  description: null,
  billType: null,
  body: null,
  currentBody: null,
  abstract: null,
  stateLink: null,
  stateUrl: null,
  url: null,
  legiscanUrl: null,
  committee: null,
  referrals: [],
  tenantSummary: 'This bill does things.',
  tags: [],
  relevanceScore: 85,
  priority: null,
  textR2Key: null,
  sponsor: null,
  sponsorParty: null,
  sponsorUrl: null,
  coSponsors: [],
  lastAction: null,
  lastActionDate: null,
  history: [],
  voteSummary: [],
  subjects: [],
  relatedBillIds: [],
  texts: [],
  calendar: [],
  supplements: [],
  amendments: [],
  customFieldValues: {},
  matchType: 'keyword' as const,
  isDraft: false,
  draftText: null,
  createdAt: '2025-01-01 00:00:00',
  updatedAt: '2025-01-01 00:00:00',
  centralSyncedAt: null,
  // Non-null and coherent with the other timestamps: the queue processor writes
  // tenantSummary/tags/relevanceScore/aiProcessedAt in one statement, so a
  // fixture carrying analysis fields must carry the timestamp too. Tests that
  // want the analysis-absent or stuck shapes clear all four explicitly.
  aiProcessedAt: '2025-01-01 00:00:00',
  aiSkipReason: null,
  lastAiTextDocId: null,
  textStatus: 'not_checked' as const,
  myVote: null,
  myNote: null,
  priorityMeta: null,
  position: { position: 'support', setByName: 'Admin', updatedAt: '2025-01-01 00:00:00' },
  voteCounts: { support: 0, oppose: 0, neutral: 0, total: 0 },
  memberVotes: [],
  comments: [],
  commentsTotal: 0,
}

const CONFIG = {
  associationName: 'Test Assoc',
  positionVocabulary: ['support', 'oppose', 'neutral'],
  states: ['RI'],
  instanceDomains: {},
  orgNoun: 'association',
}

function makeMockApiFetch(overrides: Record<string, unknown> = {}) {
  // BillDetail now reads the bill from the route loader (useLoaderData), so seed
  // that with the same fixture+overrides the bill fetch used to return.
  routerMock.loaderData = { ...BILL, ...overrides }
  return vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
    if (path === '/bills/42') return { ...BILL, ...overrides } as never
    if (path === '/config') return { ...CONFIG } as never
    if (path === '/config/custom-fields') return [] as never
    if (path === '/notifications/mark-read-by-bill/42') return {} as never
    if (path === '/roles') return [] as never
    if (path === '/users') return [] as never
    return {} as never
  })
}

beforeEach(resetRouterMock)
afterEach(() => {
  notifState.mentionIds = []
  notifState.refresh.mockClear()
})

describe('BillDetail org noun labels', () => {
  beforeEach(() => vi.restoreAllMocks())

  // The demo tour's stops on the bill page (#1284).
  it('marks its summary, position, and comments as demo tour anchors', async () => {
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Association position')
    const anchor = (name: string) => document.querySelectorAll(`[data-tour~="${name}"]`)
    expect(anchor('bill-position')).toHaveLength(1)
    expect(anchor('bill-position')[0]).toHaveTextContent('Association position')
    expect(anchor('bill-comments')).toHaveLength(1)
    expect(anchor('bill-comments')[0]).toHaveTextContent('Comments')
    expect(anchor('bill-summary')).toHaveLength(1)
  })

  // The demo tour's third stop (#1284) spotlights the whole discussion area: the comments, the position,
  // the member votes, and the personal note. Four elements share the anchor, so the tour can take their union.
  describe('the demo tour\'s discussion anchor', () => {
    it('is on the comments card, the position card, the member votes, and the note, and nowhere else', async () => {
      makeMockApiFetch()
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      await screen.findByText('Association position')
      const parts = [...document.querySelectorAll('[data-tour~="bill-discussion"]')]
      expect(parts).toHaveLength(4)
      expect(parts.some(el => el.id === 'section-comments')).toBe(true)
      expect(parts.some(el => el.id === 'section-note')).toBe(true)
      expect(parts.some(el => el.textContent?.includes('Association position'))).toBe(true)
      expect(parts.some(el => el.matches('[data-tour~="bill-position"]'))).toBe(true)
      expect(parts.some(el => el.matches('[data-tour~="bill-comments"]'))).toBe(true)
      // The member votes (the bars' own card) are one of the four.
      const votes = parts.filter(el => !el.id && !el.matches('[data-tour~="bill-position"], [data-tour~="bill-comments"]'))
      expect(votes).toHaveLength(1)
      expect(votes[0].textContent).toMatch(/support|vote/i)
    })

    it('leaves the custom fields card out of the spotlight', async () => {
      makeMockApiFetch()
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      await screen.findByText('Association position')
      for (const el of document.querySelectorAll('[data-tour~="bill-discussion"]')) {
        expect(el.textContent ?? '').not.toMatch(/custom fields/i)
      }
    })

    it('no longer marks a single comment as an anchor', async () => {
      const MENTION = '<p><span data-type="mention" data-id="user:u9" data-label="Cy">@Cy</span> take a look</p>'
      makeMockApiFetch({ comments: [{ id: 'c2', userId: 'u2', userName: 'Bo', userTitle: null, content: MENTION, createdAt: '2026-10-11 12:00:00', reactions: [] }] })
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      await screen.findByText('Association position')
      expect(document.querySelector('#comment-c2')).not.toHaveAttribute('data-tour')
    })
  })

  it('renders the position section header using orgPositionLabel', async () => {
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    expect(await screen.findByText('Association position')).toBeInTheDocument()
  })

  it('renders the relevance chip label using orgRelevanceLabel', async () => {
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    expect(await screen.findByText('Association relevance')).toBeInTheDocument()
  })

  it('carries a short relevance label for phones beside the full one, which the stylesheet swaps', async () => {
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    expect(await screen.findByText('Association relevance')).toHaveClass('relevance-label-full')
    expect(screen.getByText('Relevance')).toHaveClass('relevance-label-short')
  })

  it('names the summary heading and its parts for the phone stylesheet', async () => {
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    const full = await screen.findByText('Association relevance')
    const header = full.closest('.ai-summary-header') as HTMLElement
    expect(header).not.toBeNull()
    expect(header.querySelector('.ai-summary-header-left')).toHaveTextContent('AI Summary')
    expect(header.querySelector('.ai-summary-header-right')).toContainElement(full)
  })

  it('names the header strip, its right-hand cluster, and two row breaks for the phone stylesheet', async () => {
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    const strip = (await screen.findByTestId('bill-header-badge')).parentElement as HTMLElement
    expect(strip).toHaveClass('bill-header-strip')
    expect(strip.querySelector('.bill-header-right .bill-header-actions')).not.toBeNull()
    expect(strip.querySelector('.bill-header-right .bill-header-priority-slot')).not.toBeNull()
    const breaks = strip.querySelectorAll(':scope > .bill-header-break')
    expect(Array.from(breaks).map(b => b.className)).toEqual(['bill-header-break bill-header-break-1', 'bill-header-break bill-header-break-2'])
    // Layout only: nothing for a screen reader.
    breaks.forEach(b => expect(b).toHaveAttribute('aria-hidden', 'true'))
  })

  it('gives the position badge no hover bubble, which only restated the "position" label', async () => {
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Association position')
    // PositionBadge is mocked to expose a tooltip prop as data-tooltip; none is passed.
    expect(document.querySelector('[data-tooltip]')).toBeNull()
  })
})

describe('BillDetail committee line', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('says where the bill is, with chamber, when it has a pending committee', async () => {
    makeMockApiFetch({
      committee: { committeeId: '7001', name: 'Judiciary', chamber: 'S' },
      referrals: [{ date: '2026-03-02', committeeId: '7001', name: 'Judiciary', chamber: 'S' }],
    })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    expect(screen.getByText('In committee:').parentElement).toHaveTextContent('In committee: Judiciary (Senate)')
  })

  it('says "Last referred to" for a bill with referrals and no pending committee', async () => {
    makeMockApiFetch({
      committee: null,
      referrals: [
        { date: '2026-01-16', committeeId: '7001', name: 'Committee on Health', chamber: 'C' },
        { date: '2026-03-02', committeeId: '7001', name: 'Committee on Health', chamber: 'C' },
        { date: null, committeeId: null, name: 'Retained by the Council', chamber: 'C' },
      ],
    })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    expect(screen.getByText('Last referred to:').parentElement).toHaveTextContent('Last referred to: Retained by the Council (Council)')
    expect(screen.queryByText('Referrals:')).not.toBeInTheDocument()
  })

  it('shows no committee line for a bill with no committee and no referrals', async () => {
    makeMockApiFetch({ committee: null, referrals: [] })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    expect(screen.queryByText(/In committee:|Last referred to:/)).not.toBeInTheDocument()
  })
})

describe('BillDetail item dates', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('shows the recovered date for a document whose structured date is missing', async () => {
    const user = userEvent.setup()
    makeMockApiFetch({
      supplements: [
        {
          supplementId: 1,
          typeId: 2,
          type: 'Analysis',
          date: '0000-00-00',
          dateResolved: '2026-05-21',
          dateInferred: true,
          title: 'Analysis',
          description: 'Statement SSG 5/21/26 SCS SR99',
          mime: 'text/html',
          url: null,
          stateLink: 'https://x',
        },
      ],
    })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    // Wait for bill to load
    await screen.findByText('Test Bill')
    // Open the Documents collapsible section
    const docsButton = screen.getByRole('button', { name: /documents/i })
    await user.click(docsButton)
    // The recovered date should appear in the documents table
    expect(await screen.findByText('2026-05-21')).toBeInTheDocument()
  })
})

describe('BillDetail stuck-state repair affordance', () => {
  beforeEach(() => { vi.restoreAllMocks(); authState.role = 'member' })

  // A tracked bill with text present in R2 but no AI output yet = the dead state.
  // relevanceScore/tags cleared too: the base fixture carries a score, and "no AI
  // output yet" means none of the analysis fields landed, not just the summary.
  // Leaving the score set would describe a row the pipeline cannot produce.
  const STUCK = {
    matchType: 'manual' as const,
    textStatus: 'in_r2' as const,
    aiProcessedAt: null,
    aiSkipReason: null,
    tenantSummary: null,
    tags: [],
    relevanceScore: null,
  }

  it('shows a Run analysis button to admins for a stuck tracked bill', async () => {
    authState.role = 'admin'
    makeMockApiFetch(STUCK)
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    expect(await screen.findByRole('button', { name: /run analysis/i })).toBeInTheDocument()
  })

  it('does NOT show the keyword-adjust link for a stuck tracked bill (that is lightweight-only)', async () => {
    authState.role = 'admin'
    makeMockApiFetch(STUCK)
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    await screen.findByRole('button', { name: /run analysis/i })
    expect(screen.queryByText(/Adjust keywords/i)).not.toBeInTheDocument()
  })

  it('shows nothing extra to members for a stuck tracked bill (unchanged behavior)', async () => {
    authState.role = 'member'
    makeMockApiFetch(STUCK)
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    expect(screen.queryByRole('button', { name: /run analysis|enable full analysis/i })).not.toBeInTheDocument()
  })

  it('shows Run analysis to admins on an untracked stub, with the stub message', async () => {
    authState.role = 'admin'
    makeMockApiFetch({ matchType: null, textStatus: 'available', aiProcessedAt: null, aiSkipReason: null, tenantSummary: null, tags: [], relevanceScore: null })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    expect(await screen.findByRole('button', { name: 'Run analysis' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /enable full analysis/i })).not.toBeInTheDocument()
    expect(screen.getByText(/Sponsors, full action history, and bill text are not/)).toBeInTheDocument()
  })

  it('shows an untracked, fully ingested bill its data and the no-analysis message', async () => {
    authState.role = 'admin'
    makeMockApiFetch({
      matchType: null, fullyIngested: true, textStatus: 'available', aiProcessedAt: null, aiSkipReason: null,
      tenantSummary: null, tags: [], relevanceScore: null,
      sponsor: 'Jane Smith', history: [{ date: '2026-05-02', action: 'Introduced in the House', chamber: 'lower' }],
    })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    expect(await screen.findByText("This bill doesn't match your keywords, so it has no AI analysis.")).toBeInTheDocument()
    expect(screen.queryByText(/are not\./)).not.toBeInTheDocument()
    expect(screen.getByText('Jane Smith')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run analysis' })).toBeInTheDocument()
  })
})

describe('BillDetail subjects disclosure default-open derivation', () => {
  beforeEach(() => vi.restoreAllMocks())

  const SUBJECTS = ['Election Law', 'Election Administration']

  it('opens the panel by default on a bill with subjects and no AI analysis', async () => {
    makeMockApiFetch({ subjects: SUBJECTS, tenantSummary: null, tags: [], relevanceScore: null })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    expect(await screen.findByRole('button', { name: /subjects/i })).toBeInTheDocument()
    // Panel content visible without any interaction.
    expect(screen.getByText('Election Law')).toBeInTheDocument()
    expect(screen.getByText('Election Administration')).toBeInTheDocument()
  })

  it('collapses the panel by default on a bill with subjects and AI analysis present', async () => {
    makeMockApiFetch({ subjects: SUBJECTS, tenantSummary: 'This bill does things.', tags: [], relevanceScore: 85 })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    const trigger = await screen.findByRole('button', { name: /subjects/i })
    expect(trigger).toHaveTextContent('2')
    expect(screen.queryByText('Election Law')).not.toBeInTheDocument()
    expect(screen.queryByText('Election Administration')).not.toBeInTheDocument()
  })
})

describe('BillDetail deferred-nav via /bills/:id (calendar chips, etc.)', () => {
  beforeEach(() => vi.restoreAllMocks())

  // Calendar chips navigate to /bills/:id (no sessionSlug) with prefetchedBill in
  // state. BillDetail must honor the prefetched bill instead of re-fetching (which
  // showed the center spinner on top of the wait cursor).
  it('renders from prefetchedBill without re-fetching the bill, even when arriving via /bills/:id', async () => {
    routerMock.params = { billId: '42' }
    routerMock.location = { state: { prefetchedBill: BILL }, pathname: '/bills/42', hash: '', search: '' }
    const spy = makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    expect(await screen.findByText('Test Bill')).toBeInTheDocument()
    // The prefetched data must be used — no fetch of the bill itself (no spinner).
    expect(spy).not.toHaveBeenCalledWith('/bills/42')
  })
})

describe('BillDetail vote failure rollback', () => {
  beforeEach(() => { vi.restoreAllMocks(); authState.role = 'member'; authState.canVote = true })
  afterEach(() => { authState.canVote = false })

  // Changing an existing vote (support → oppose) and having the request fail must
  // roll the optimistic UI all the way back to the prior vote — not leave the
  // count decremented while the old choice still shows selected (a desync bug).
  it('reverts to the previous vote when changing a vote fails', async () => {
    const user = userEvent.setup()
    // BillDetail seeds from the route loader (useLoaderData), so the starting
    // vote state must be on loaderData, not just the bill fetch.
    routerMock.loaderData = { ...BILL, myVote: 'support', voteCounts: { support: 1, oppose: 0, neutral: 0, total: 1 } }
    vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
      if (path === '/bills/42') return { ...BILL, myVote: 'support', voteCounts: { support: 1, oppose: 0, neutral: 0, total: 1 } } as never
      if (path === '/config') return { ...CONFIG } as never
      if (path === '/config/custom-fields') return [] as never
      if (path === '/notifications/mark-read-by-bill/42') return {} as never
      if (path === '/roles') return [] as never
      if (path === '/users') return [] as never
      if (path === '/bills/42/votes') throw new api.ApiError(500, 'fail')
      return {} as never
    })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    const supportRow = screen.getByRole('button', { name: 'Support' }).parentElement!.parentElement!
    const oppic = screen.getByRole('button', { name: 'Oppose' }).parentElement!.parentElement!
    // Baseline: support shows its 1 vote, oppose shows 0.
    expect(within(supportRow).getByText('1')).toBeInTheDocument()
    expect(within(oppic).getByText('0')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Oppose' }))

    // After the failed request settles, the count must be back where it started.
    await waitFor(() => {
      expect(within(supportRow).getByText('1')).toBeInTheDocument()
      expect(within(oppic).getByText('0')).toBeInTheDocument()
    })
  })
})

describe('BillDetail draft admin inline edit (title/sponsor) keyboard access', () => {
  beforeEach(() => { vi.restoreAllMocks(); authState.role = 'admin' })
  afterEach(() => { authState.role = 'member' })

  // The title and sponsor "click to edit" affordances are admin-only controls
  // shown on draft bills. They must be real, keyboard-operable buttons — not
  // divs/spans that only respond to a mouse click.
  it('lets an admin enter title-edit mode from the keyboard', async () => {
    const user = userEvent.setup()
    makeMockApiFetch({ isDraft: true })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    const edit = screen.getByRole('button', { name: /edit title/i })
    edit.focus()
    await user.keyboard('{Enter}')

    // Scope to the draft-title input by name: the draft banner's BillPicker
    // also renders a "Search bills…" textbox, so an unscoped role query would
    // be ambiguous.
    expect(document.querySelector('input[name="draftTitle"]')).toBeInTheDocument()
  })

  // <button> permits only phrasing content, and <h1> is not phrasing content,
  // so a <button><h1>…</h1></button> nesting is an invalid HTML5 content
  // model. The edit control must live inside the heading, not wrap it.
  it('exposes the title as a valid level-1 heading with the edit button inside it, not wrapping it', async () => {
    makeMockApiFetch({ isDraft: true })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    const heading = screen.getByRole('heading', { level: 1 })
    const edit = screen.getByRole('button', { name: /edit title/i })

    expect(heading.contains(edit)).toBe(true)
    expect(edit.contains(heading)).toBe(false)
  })

  it('lets an admin enter sponsor-edit mode from the keyboard', async () => {
    const user = userEvent.setup()
    makeMockApiFetch({ isDraft: true, sponsor: null })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    const edit = screen.getByRole('button', { name: /edit sponsor/i })
    edit.focus()
    await user.keyboard('{Enter}')

    expect(document.querySelector('input[name="draftSponsor"]')).toBeInTheDocument()
  })
})

describe('BillDetail draft admin inline edit (summary/text) keyboard access', () => {
  beforeEach(() => { vi.restoreAllMocks(); authState.role = 'admin' })
  afterEach(() => { authState.role = 'member' })

  // The draft summary and bill-text "click to edit" affordances are admin-only
  // controls, same as title/sponsor. They must be real, keyboard-operable
  // buttons — not divs that only respond to a mouse click.
  it('lets an admin enter summary-edit mode from the keyboard', async () => {
    const user = userEvent.setup()
    makeMockApiFetch({ isDraft: true })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    const edit = screen.getByRole('button', { name: /edit summary/i })
    edit.focus()
    await user.keyboard('{Enter}')

    // RichTextEditor is mocked to render null, so entering edit mode removes
    // the read-only edit affordance from the DOM — confirming the handler fired.
    expect(screen.queryByRole('button', { name: /edit summary/i })).not.toBeInTheDocument()
  })

  it('lets an admin enter bill-text-edit mode from the keyboard', async () => {
    const user = userEvent.setup()
    makeMockApiFetch({ isDraft: true })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    const edit = screen.getByRole('button', { name: /edit bill text/i })
    edit.focus()
    await user.keyboard('{Enter}')

    expect(screen.queryByRole('button', { name: /edit bill text/i })).not.toBeInTheDocument()
  })

  it('does not render summary/text edit affordances as buttons for non-admins', async () => {
    authState.role = 'member'
    makeMockApiFetch({ isDraft: true })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    expect(screen.queryByRole('button', { name: /edit summary/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /edit bill text/i })).not.toBeInTheDocument()
  })
})

describe('BillDetail pinned custom field inline edit keyboard access', () => {
  beforeEach(() => { vi.restoreAllMocks(); authState.role = 'admin' })
  afterEach(() => { authState.role = 'member' })

  function mockWithPinnedField() {
    const billWithField = {
      ...BILL,
      customFieldValues: { f1: { value: 'Committee notes here', setBy: 'Admin', updatedAt: '2025-01-01 00:00:00' } },
    }
    routerMock.loaderData = billWithField
    return vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
      if (path === '/bills/42') return billWithField as never
      if (path === '/config') return { ...CONFIG } as never
      if (path === '/config/custom-fields') return [
        { id: 'f1', name: 'Committee Notes', slug: null, type: 'text', options: null, multiple: false, displayOrder: 0, pinned: true },
      ] as never
      if (path === '/notifications/mark-read-by-bill/42') return {} as never
      if (path === '/roles') return [] as never
      if (path === '/users') return [] as never
      return {} as never
    })
  }

  // The pinned custom field "click to edit" affordance is admin-only, same
  // pattern as title/sponsor/summary/text — must be keyboard-operable.
  it('renders the pinned custom field edit affordance as a button and enters edit mode from the keyboard', async () => {
    const user = userEvent.setup()
    mockWithPinnedField()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    // A pinned field with a value also renders in the full custom-fields list
    // further down the page (CustomFieldsSection), so there are two buttons
    // with this accessible name — the pinned box's is first in DOM order.
    const edits = await screen.findAllByRole('button', { name: /edit committee notes/i })
    expect(edits.length).toBeGreaterThanOrEqual(1)
    const edit = edits[0]
    edit.focus()
    await user.keyboard('{Enter}')

    // RichTextEditor is mocked to render null, so entering edit mode removes
    // just the pinned box's edit affordance — one fewer button afterward.
    const remaining = screen.queryAllByRole('button', { name: /edit committee notes/i })
    expect(remaining.length).toBe(edits.length - 1)
  })

  it('does not render the pinned custom field edit affordance as a button for non-admins', async () => {
    authState.role = 'member'
    mockWithPinnedField()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    // The same value also appears in the full custom-fields list elsewhere on
    // the page, so there are multiple matches — findAllByText both waits for
    // render and tolerates that, unlike findByText.
    await screen.findAllByText('Committee notes here')

    expect(screen.queryByRole('button', { name: /edit committee notes/i })).not.toBeInTheDocument()
  })
})

describe('BillDetail pinned custom field links', () => {
  beforeEach(() => { vi.restoreAllMocks(); authState.role = 'admin' })
  afterEach(() => { authState.role = 'member' })

  const LINK_VALUE = '<p>See <a href="https://example.com/one">first</a> and <a href="https://example.com/two">second</a> for <strong>details</strong>.</p>'

  function mockWithLinkField() {
    const bill = {
      ...BILL,
      customFieldValues: { f1: { value: LINK_VALUE, setBy: 'Admin', updatedAt: '2025-01-01 00:00:00' } },
    }
    routerMock.loaderData = bill
    return vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
      if (path === '/bills/42') return bill as never
      if (path === '/config') return { ...CONFIG } as never
      if (path === '/config/custom-fields') return [
        { id: 'f1', name: 'Committee Notes', slug: null, type: 'text', options: null, multiple: false, displayOrder: 0, pinned: true },
      ] as never
      if (path === '/notifications/mark-read-by-bill/42') return {} as never
      if (path === '/roles') return [] as never
      if (path === '/users') return [] as never
      return {} as never
    })
  }
  const editButtons = () => screen.queryAllByRole('button', { name: /edit committee notes/i })
  // The pinned card renders first in DOM order, before the Custom fields card.
  async function setup() {
    mockWithLinkField()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    const before = (await screen.findAllByRole('button', { name: /edit committee notes/i })).length
    const links = await screen.findAllByRole('link', { name: 'first' })
    const second = screen.getAllByRole('link', { name: 'second' })
    const details = screen.getAllByText('details')
    return { before, links, second, details, user: userEvent.setup() }
  }
  function stopNavigation() {
    const handler = (e: Event) => e.preventDefault()
    document.addEventListener('click', handler)
    return () => document.removeEventListener('click', handler)
  }

  it('does not open the editor when a link in the pinned card is clicked', async () => {
    const stop = stopNavigation()
    const { before, links, user } = await setup()
    await user.click(links[0])
    expect(editButtons().length).toBe(before)
    stop()
  })

  it('does not open the editor for any of several links in the pinned card', async () => {
    const stop = stopNavigation()
    const { before, links, second, user } = await setup()
    await user.click(links[0])
    await user.click(second[0])
    expect(editButtons().length).toBe(before)
    stop()
  })

  it('still opens the editor when the pinned value outside a link is clicked', async () => {
    const { before, details, user } = await setup()
    await user.click(details[0])
    expect(editButtons().length).toBe(before - 1)
  })

  it('still opens the editor from Enter on the focused pinned field', async () => {
    const { before, user } = await setup()
    editButtons()[0].focus()
    await user.keyboard('{Enter}')
    expect(editButtons().length).toBe(before - 1)
  })

  it('still opens the editor from Space on the focused pinned field', async () => {
    const { before, user } = await setup()
    editButtons()[0].focus()
    await user.keyboard(' ')
    expect(editButtons().length).toBe(before - 1)
  })

  it('leaves the members view unchanged: links render with no edit button', async () => {
    authState.role = 'member'
    mockWithLinkField()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')
    const links = await screen.findAllByRole('link', { name: 'first' })
    expect(links[0]).toHaveAttribute('href', 'https://example.com/one')
    expect(editButtons().length).toBe(0)
  })
})

describe('BillDetail deferred-nav entry (prefetchedBill without billPaths)', () => {
  beforeEach(() => vi.restoreAllMocks())

  // Arriving via useBillNavigate from Feed / sidebar / calendar / notifications:
  // canonical route, router state carries prefetchedBill but NO billPaths/currentIndex.
  // Regression: BillDetail used to read navState.billPaths.length unconditionally,
  // throwing "Cannot read properties of undefined (reading 'length')" → blank page.
  it('renders the prefetched bill and does not crash when billPaths is absent', async () => {
    routerMock.params = { state: 'RI', sessionSlug: '2025-2026', billNumber: 'HB1' }
    routerMock.location = { state: { prefetchedBill: BILL }, pathname: '/RI/2025-2026/HB1', hash: '', search: '' }
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    expect(await screen.findByText('Test Bill')).toBeInTheDocument()
    expect(screen.getByText('Association position')).toBeInTheDocument()
  })
})

// ── Sponsors row: overflow-driven co-sponsor reveal ───────────────────────────
// The collapsed row shows sponsors on one line and reveals a "+N more" toggle
// only when the line actually overflows. Because that decision is layout-driven
// (and jsdom has no layout), the clip math lives in a pure helper we test directly.
describe('countClippedSponsors', () => {
  it('counts items whose right edge falls past the boundary', () => {
    expect(countClippedSponsors([40, 120, 260, 400], 200)).toBe(2)
  })

  it('returns 0 when every item fits within the boundary', () => {
    expect(countClippedSponsors([40, 120, 195], 200)).toBe(0)
  })

  it('tolerates sub-pixel overhang at the boundary', () => {
    expect(countClippedSponsors([200.4], 200)).toBe(0)
  })
})

// ── Abstract and sponsor line: the toggle rides the end of the last line ───────
// Both folds use the shared fold link (FoldToggle), but sit it inline: the abstract by a
// measured truncation (a line clamp would cut an inline toggle off with the text), the
// sponsor line in a flex row beside the names. jsdom has no layout, so each test models
// the geometry it needs.

// Same reasoning as countClippedSponsors: the truncation point is layout-driven, so the
// search is a pure helper that takes the fits() predicate rather than measuring anything.
describe('largestFittingPrefix', () => {
  // fits() is monotonic in the real caller (more characters can only be taller), so a
  // synthetic threshold is a faithful stand-in.
  const upTo = (threshold: number) => (n: number) => n <= threshold

  it('returns the full length when everything fits', () => {
    expect(largestFittingPrefix(10, upTo(10))).toBe(10)
    expect(largestFittingPrefix(10, upTo(99))).toBe(10)
  })

  it('finds the exact threshold when it does not', () => {
    expect(largestFittingPrefix(10, upTo(5))).toBe(5)
    expect(largestFittingPrefix(100, upTo(37))).toBe(37)
  })

  it('finds the threshold at either extreme', () => {
    expect(largestFittingPrefix(10, upTo(9))).toBe(9)
    expect(largestFittingPrefix(10, upTo(0))).toBe(0)
  })

  it('returns 0 when nothing fits, including the empty prefix', () => {
    expect(largestFittingPrefix(10, () => false)).toBe(0)
  })

  it('handles empty text', () => {
    expect(largestFittingPrefix(0, () => true)).toBe(0)
  })

  // A linear scan would be O(n) calls to a layout-forcing predicate on text that can run
  // to several hundred characters; the search must stay logarithmic or every resize janks.
  it('probes a logarithmic number of times', () => {
    let calls = 0
    largestFittingPrefix(1000, (n) => { calls++; return n <= 500 })
    expect(calls).toBeLessThan(15)
  })
})

// A fake Element.animate, so a test can see whether the fold started a height animation.
const animations: Array<{ cancel: () => void; onfinish: (() => void) | null; oncancel: (() => void) | null }> = []
function installAnimate() {
  animations.length = 0
  Element.prototype.animate = vi.fn(function () {
    const a = { cancel: vi.fn(), onfinish: null, oncancel: null }
    animations.push(a)
    return a
  }) as unknown as typeof Element.prototype.animate
}
function animateCalls() {
  return (Element.prototype.animate as unknown as { mock: { calls: unknown[][] } }).mock.calls
}
function reduceMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query.includes('reduce'), media: query,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null,
  }))
}

describe('BillDetail abstract fold', () => {
  beforeEach(() => { vi.restoreAllMocks(); layout.cpl = 30 })
  afterEach(() => {
    vi.unstubAllGlobals()
    // @ts-expect-error jsdom has no Element.animate; tests that install one remove it here
    delete Element.prototype.animate
  })

  // 12px type at line-height 1.45 gives a 17.4px line; the budget is two lines. The model:
  // `layout.cpl` characters fit a line, and a box is as many lines tall as its text needs.
  const ABSTRACT = 'Relates to the administration of ballot access, early voting, and the handling of returned mail ballots by county offices.'
  const SHORT = 'Relates to ballot access.'
  const TOGGLE_LEN = 'Show more▼'.length
  const layout = { cpl: 30 }

  const linesFor = (chars: number) => Math.max(1, Math.ceil(chars / layout.cpl))
  const measurerChars = (el: HTMLElement) => {
    const toggle = el.querySelector<HTMLElement>('[data-abstract-measure-toggle]')
    const hidden = toggle && toggle.style.display === 'none' ? (toggle.textContent ?? '').length : 0
    return (el.textContent ?? '').length - hidden
  }
  function stubLayout() {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-abstract-measurer') ? linesFor(measurerChars(this)) * 17.4 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.hasAttribute('data-abstract-wrap') ? layout.cpl * 10 : 0
      const height = this.getAttribute('data-fold-state') === 'open' ? 120 : this.getAttribute('data-fold-state') === 'folded' ? 40 : 0
      return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect
    })
  }
  const expectedPrefix = () => {
    let best = 0
    for (let n = 1; n <= ABSTRACT.length; n++) {
      if (linesFor(`${ABSTRACT.slice(0, n).trimEnd()}… `.length + TOGGLE_LEN) <= 2) best = n
    }
    return best
  }
  async function renderBill(abstract: string) {
    makeMockApiFetch({ abstract })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(document.querySelector('[data-abstract-wrap] p')).not.toBeNull())
  }
  const paragraph = () => document.querySelector('[data-abstract-wrap] p') as HTMLElement

  it('shows no toggle while the whole abstract fits two lines', async () => {
    stubLayout()
    await renderBill(SHORT)
    expect(paragraph().textContent).toBe(SHORT)
    expect(screen.queryByRole('button', { name: /^Show (more|less)$/ })).toBeNull()
  })

  it('cuts a longer abstract to a prefix, an ellipsis, and the toggle inside the same paragraph', async () => {
    stubLayout()
    await renderBill(ABSTRACT)
    const p = paragraph()
    const btn = screen.getByRole('button', { name: 'Show more' })
    expect(p.contains(btn)).toBe(true)
    expect(btn.parentElement).toBe(p)
    const n = expectedPrefix()
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThan(ABSTRACT.length)
    expect(p.textContent).toBe(`${ABSTRACT.slice(0, n).trimEnd()}… Show more▼`)
    expect(btn.querySelector('[data-fold-chevron]')).not.toBeNull()
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    // Not a line clamp: that would cut the inline toggle off with the text.
    expect(p.style.getPropertyValue('-webkit-line-clamp') || p.style.webkitLineClamp || '').toBe('')
  })

  it('keeps the reserved width exact: the measurer carries the same toggle element and style as the real one', async () => {
    stubLayout()
    await renderBill(ABSTRACT)
    const real = screen.getByRole('button', { name: 'Show more' })
    const stand = document.querySelector('[data-abstract-measurer] button') as HTMLElement
    expect(stand).not.toBeNull()
    expect(stand.style.cssText).toBe(real.style.cssText)
    expect(stand.innerHTML).toBe(real.innerHTML)
    expect(stand.querySelector('[data-fold-chevron]')).not.toBeNull()
    // Nothing in the hidden measurer can be focused or read out.
    expect(document.querySelector('[data-abstract-measurer]')).toHaveAttribute('aria-hidden', 'true')
    expect(document.querySelector('[data-abstract-measurer]')).toHaveAttribute('inert')
    expect(screen.getAllByRole('button', { name: 'Show more' })).toHaveLength(1)
  })

  it('wears the shared fold look: 12px link blue, no chrome', async () => {
    stubLayout()
    await renderBill(ABSTRACT)
    const btn = screen.getByRole('button', { name: 'Show more' })
    expect(btn.style.fontSize).toBe('12px')
    expect(btn.style.color).toBe(color.linkBlue)
    expect(btn.style.whiteSpace).toBe('nowrap')
    expect(btn.style.marginTop).toBe('0px')
  })

  it('opens to the whole abstract with "Show less" at the end of its last line, and aria-expanded follows', async () => {
    stubLayout()
    await renderBill(ABSTRACT)
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
    const p = paragraph()
    const btn = screen.getByRole('button', { name: 'Show less' })
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    expect(p.textContent).toBe(`${ABSTRACT}Show less▼`)
    expect(p.lastElementChild).toBe(btn)
    expect(btn.parentElement).toBe(p)
    expect(btn.querySelector('[data-fold-chevron]')?.getAttribute('style')).toContain('rotate(180deg)')
    expect(document.getElementById(btn.getAttribute('aria-controls')!)).toContainElement(p)
  })

  it('folds back to the prefix with "Show more"', async () => {
    stubLayout()
    await renderBill(ABSTRACT)
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(screen.getByRole('button', { name: 'Show more' })).toHaveAttribute('aria-expanded', 'false')
    expect(paragraph().textContent).toBe(`${ABSTRACT.slice(0, expectedPrefix()).trimEnd()}… Show more▼`)
  })

  it('does not let a click on the toggle reach anything above it', async () => {
    stubLayout()
    await renderBill(ABSTRACT)
    const outer = vi.fn()
    document.body.addEventListener('click', outer)
    try {
      await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
      expect(outer).not.toHaveBeenCalled()
    } finally {
      document.body.removeEventListener('click', outer)
    }
  })

  it('leaves 10px after the abstract, toggle included', async () => {
    stubLayout()
    await renderBill(ABSTRACT)
    const wrap = document.querySelector('[data-abstract-wrap]') as HTMLElement
    expect(wrap.style.marginBottom).toBe('10px')
    expect(wrap.contains(screen.getByRole('button', { name: 'Show more' }))).toBe(true)
  })

  it('re-measures when the width changes: the toggle appears when text stops fitting, and the prefix shortens in a narrower column', async () => {
    let notify: () => void = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { notify = cb }
      observe() {}
      disconnect() {}
      unobserve() {}
    })
    stubLayout()
    layout.cpl = 200
    await renderBill(ABSTRACT)
    expect(screen.queryByRole('button', { name: /^Show (more|less)$/ })).toBeNull()
    act(() => { layout.cpl = 30; notify() })
    const wide = paragraph().textContent!
    expect(screen.getByRole('button', { name: 'Show more' })).toBeInTheDocument()
    act(() => { layout.cpl = 20; notify() })
    expect(paragraph().textContent!.length).toBeLessThan(wide.length)
    expect(screen.getByRole('button', { name: 'Show more' })).toBeInTheDocument()
  })

  it('leaves the hidden measurer empty after measuring, so it cannot hold the page open', async () => {
    stubLayout()
    await renderBill(ABSTRACT)
    const textSpan = document.querySelector('[data-abstract-measurer] [data-abstract-measure-text]') as HTMLElement
    expect(textSpan).not.toBeNull()
    expect(textSpan.textContent).toBe('')
  })

  it('re-measures once web fonts have loaded', async () => {
    let loaded: () => void = () => {}
    const ready = new Promise<void>(resolve => { loaded = resolve })
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready } })
    try {
      stubLayout()
      layout.cpl = 200
      await renderBill(ABSTRACT)
      expect(screen.queryByRole('button', { name: /^Show (more|less)$/ })).toBeNull()
      // The fallback font fit the text; the real one is wider.
      layout.cpl = 30
      await act(async () => { loaded(); await ready })
      expect(screen.getByRole('button', { name: 'Show more' })).toBeInTheDocument()
    } finally {
      // @ts-expect-error remove the stub; jsdom has no document.fonts
      delete document.fonts
    }
  })

  it('folding keeps the open text until the motion ends, then shows the prefix with "Show more"', async () => {
    installAnimate(); reduceMotion(false); stubLayout()
    await renderBill(ABSTRACT)
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
    act(() => { animations[0].onfinish?.() })
    expect(paragraph().textContent).toBe(`${ABSTRACT}Show less▼`)
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(animations).toHaveLength(2)
    // Mid-motion: still the whole abstract, the toggle still at its end.
    expect(paragraph().textContent!.startsWith(ABSTRACT)).toBe(true)
    expect(paragraph().lastElementChild).toBe(screen.getByRole('button', { name: /^Show (more|less)$/ }))
    act(() => { animations[1].onfinish?.() })
    expect(paragraph().textContent).toBe(`${ABSTRACT.slice(0, expectedPrefix()).trimEnd()}… Show more▼`)
    expect(screen.getByRole('button', { name: 'Show more' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('animates the height between folded and open when motion is allowed', async () => {
    installAnimate(); reduceMotion(false); stubLayout()
    await renderBill(ABSTRACT)
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(animateCalls()).toHaveLength(1)
    const [keyframes, options] = animateCalls()[0]
    expect(keyframes).toEqual([{ height: '40px' }, { height: '120px' }])
    expect(options).toMatchObject({ duration: 240 })
  })

  it('does not animate with reduced motion, and still opens and folds', async () => {
    installAnimate(); reduceMotion(true); stubLayout()
    await renderBill(ABSTRACT)
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(screen.getByRole('button', { name: 'Show more' })).toHaveAttribute('aria-expanded', 'false')
    expect(animateCalls()).toHaveLength(0)
  })
})

describe('BillDetail sponsor line fold', () => {
  beforeEach(() => vi.restoreAllMocks())
  afterEach(() => {
    vi.unstubAllGlobals()
    // @ts-expect-error jsdom has no Element.animate; tests that install one remove it here
    delete Element.prototype.animate
  })
  const RIGHTS: Record<string, number> = { 'Prime Sponsor': 60, 'Cosponsor 1': 140, 'Cosponsor 2': 320, 'Cosponsor 3': 410 }
  const coSponsors = [1, 2, 3].map(i => ({ name: `Cosponsor ${i}`, party: null, url: null, primary: false }))

  // The line is 250px wide: Cosponsor 2 and 3 fall past its right edge.
  function stubSponsorGeometry(boundary = 250) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const right = this.hasAttribute('data-sponsor-flow') ? boundary
        : this.hasAttribute('data-sponsor-item') ? (RIGHTS[this.textContent ?? ''] ?? 0)
        : 0
      const height = this.getAttribute('data-fold-state') === 'open' ? 60 : this.getAttribute('data-fold-state') === 'folded' ? 20 : 0
      return { x: 0, y: 0, top: 0, left: 0, right, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect
    })
  }
  async function renderOverflowing(boundary = 250) {
    stubSponsorGeometry(boundary)
    makeMockApiFetch({ sponsor: 'Prime Sponsor', coSponsors })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Prime Sponsor')
  }

  it('offers a "+N more" count-fold toggle with the clipped count, and no chevron', async () => {
    await renderOverflowing()
    const btn = screen.getByRole('button', { name: '+2 more' })
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    expect(btn.querySelector('[data-fold-chevron]')).toBeNull()
    expect(btn.style.fontSize).toBe('12px')
    expect(btn.style.color).toBe(color.linkBlue)
  })

  it('counts only the sponsors clipped off the line', async () => {
    await renderOverflowing(330)
    expect(screen.getByRole('button', { name: '+1 more' })).toBeInTheDocument()
  })

  it('shows no toggle when every sponsor fits the line', async () => {
    await renderOverflowing(450)
    expect(screen.queryByRole('button', { name: /more$|^Show less$/ })).toBeNull()
  })

  it('wraps the whole line when opened and relabels the toggle "Show less"', async () => {
    await renderOverflowing()
    const flow = document.querySelector('[data-sponsor-flow]') as HTMLElement
    expect(flow.style.whiteSpace).toBe('nowrap')
    await userEvent.click(screen.getByRole('button', { name: '+2 more' }))
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
    expect(flow.style.whiteSpace).toBe('normal')
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(screen.getByRole('button', { name: '+2 more' })).toBeInTheDocument()
    expect(flow.style.whiteSpace).toBe('nowrap')
  })

  it('puts "+N more" in the same row as the names, after them', async () => {
    await renderOverflowing()
    const flow = document.querySelector('[data-sponsor-flow]') as HTMLElement
    const btn = screen.getByRole('button', { name: '+2 more' })
    expect(flow.contains(btn)).toBe(false)
    expect(btn.parentElement).toBe(flow.parentElement)
    expect(flow.parentElement!.style.display).toBe('flex')
    expect(flow.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // A few pixels off the names, and never squeezed out of the row.
    expect(btn.style.marginLeft).toBe('6px')
    expect(btn.style.flexShrink).toBe('0')
    expect(btn.style.marginTop).toBe('0px')
  })

  it('shows every name with "Show less" after them when opened, in one flow', async () => {
    await renderOverflowing()
    await userEvent.click(screen.getByRole('button', { name: '+2 more' }))
    const flow = document.querySelector('[data-sponsor-flow]') as HTMLElement
    const btn = screen.getByRole('button', { name: 'Show less' })
    for (const name of ['Prime Sponsor', 'Cosponsor 1', 'Cosponsor 2', 'Cosponsor 3']) expect(flow).toHaveTextContent(name)
    expect(flow.parentElement!.style.display).toBe('block')
    expect(btn.parentElement).toBe(flow.parentElement)
    expect(flow.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(btn.querySelector('[data-fold-chevron]')).toBeNull()
  })

  it('does not let a click on the toggle reach anything above it', async () => {
    await renderOverflowing()
    const outer = vi.fn()
    document.body.addEventListener('click', outer)
    try {
      await userEvent.click(screen.getByRole('button', { name: '+2 more' }))
      expect(outer).not.toHaveBeenCalled()
    } finally {
      document.body.removeEventListener('click', outer)
    }
  })

  it('animates the height when motion is allowed', async () => {
    installAnimate(); reduceMotion(false)
    await renderOverflowing()
    await userEvent.click(screen.getByRole('button', { name: '+2 more' }))
    expect(animateCalls()).toHaveLength(1)
    expect(animateCalls()[0][0]).toEqual([{ height: '20px' }, { height: '60px' }])
  })

  it('does not animate with reduced motion', async () => {
    installAnimate(); reduceMotion(true)
    await renderOverflowing()
    await userEvent.click(screen.getByRole('button', { name: '+2 more' }))
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(animateCalls()).toHaveLength(0)
  })

  it('shows no toggle while every sponsor fits, and adds or drops the count as the line resizes', async () => {
    let notify: () => void = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { notify = cb }
      observe() {}
      disconnect() {}
      unobserve() {}
    })
    const geometry = { boundary: 1000 }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const right = this.hasAttribute('data-sponsor-flow') ? geometry.boundary
        : this.hasAttribute('data-sponsor-item') ? (RIGHTS[this.textContent ?? ''] ?? 0)
        : 0
      return { x: 0, y: 0, top: 0, left: 0, right, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect
    })
    makeMockApiFetch({ sponsor: 'Prime Sponsor', coSponsors })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Prime Sponsor')
    expect(screen.queryByRole('button', { name: /more$|^Show less$/ })).toBeNull()
    act(() => { geometry.boundary = 250; notify() })
    expect(screen.getByRole('button', { name: '+2 more' })).toHaveAttribute('aria-expanded', 'false')
    act(() => { geometry.boundary = 1000; notify() })
    expect(screen.queryByRole('button', { name: /more$|^Show less$/ })).toBeNull()
  })
})

describe('BillDetail sponsors row', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('renders every co-sponsor in the DOM, not just the first five', async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      name: `Cosponsor ${i + 1}`, party: 'D', url: null, primary: false,
    }))
    makeMockApiFetch({ sponsor: 'Prime Sponsor', coSponsors: many })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    expect(await screen.findByText('Prime Sponsor')).toBeInTheDocument()
    expect(screen.getByText('Cosponsor 9')).toBeInTheDocument()
  })
})

describe('BillDetail sponsor party chips', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('keeps the sponsor chip look: default size, party colors, no underline', async () => {
    makeMockApiFetch({
      sponsor: 'Prime Sponsor', sponsorParty: 'R', sponsorUrl: 'https://legislature.example/prime',
      coSponsors: [{ name: 'Cosponsor One', party: 'D', url: null, primary: false }, { name: 'Cosponsor Two', party: 'I', url: null, primary: false }],
    })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    expect(await screen.findByText('Prime Sponsor', { exact: false })).toBeInTheDocument()
    const d = screen.getByText('D')
    expect(d.style.fontSize).toBe('10px')
    expect(d.style.padding).toBe('1px 4px')
    expect(d.style.marginLeft).toBe('3px')
    expect(d.style.display).toBe('inline-block')
    expect(d.style.textDecoration).toBe('none')
    expect(d.style.color).toBe(color.linkBlue)
    expect(screen.getByText('I').style.color).toBe(color.textSlate500)
  })
})

describe('BillDetail sponsor links', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('links a sponsor and a co-sponsor with an http(s) url, in a new tab', async () => {
    makeMockApiFetch({
      sponsor: 'Prime Sponsor', sponsorUrl: 'https://legislature.example/prime',
      coSponsors: [{ name: 'Cosponsor One', party: null, url: 'http://legislature.example/one', primary: false }],
    })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    const prime = await screen.findByRole('link', { name: /Prime Sponsor/ })
    expect(prime).toHaveAttribute('href', 'https://legislature.example/prime')
    expect(prime).toHaveAttribute('target', '_blank')
    expect(screen.getByRole('link', { name: /Cosponsor One/ })).toHaveAttribute('href', 'http://legislature.example/one')
  })

  it.each([['javascript:', 'javascript:alert(1)'], ['data:', 'data:text/html,<script>alert(1)</script>'], ['protocol-relative', '//legislature.example/x'], ['relative', '/members/x']])(
    'renders a sponsor and a co-sponsor whose url is %s as plain text', async (_label, url) => {
      makeMockApiFetch({
        sponsor: 'Prime Sponsor', sponsorUrl: url,
        coSponsors: [{ name: 'Cosponsor One', party: null, url, primary: false }],
      })
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      expect(await screen.findByText('Prime Sponsor')).toBeInTheDocument()
      expect(screen.getByText('Cosponsor One')).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: /Prime Sponsor|Cosponsor One/ })).toBeNull()
      expect(document.querySelector(`a[href="${url}"]`)).toBeNull()
    })
})

describe('BillDetail reaction hover name list stays in sync with the count', () => {
  beforeEach(() => { vi.restoreAllMocks(); authState.role = 'member' })

  // The hover tooltip on an emoji pill lists the people who reacted (reactors).
  // The optimistic update used to bump `count` but not `reactors`, so a user's
  // own name was missing (on add) or lingering (on remove) from the tooltip
  // until the 15s poll — usePolling is mocked off here, so the tooltip reflects
  // the optimistic update alone. Current user (useAuth mock) is Alice.
  const COMMENT = {
    id: 'c1',
    userId: 'u2',
    userName: 'Carol',
    userTitle: null,
    content: 'Nice bill',
    createdAt: '2025-01-02 00:00:00',
  }
  // The tooltip is always in the DOM (display:none), so its reactor names are
  // queryable without simulating hover.
  const tipFor = (pill: HTMLElement) => pill.parentElement!.querySelector('.reaction-tip')!

  it('adds the current user to the hover name list immediately on reacting', async () => {
    const user = userEvent.setup()
    makeMockApiFetch({
      comments: [{ ...COMMENT, reactions: [{ emoji: '👍', count: 1, userReacted: false, reactors: [{ name: 'Bob', title: null }] }] }],
      commentsTotal: 1,
    })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    const pill = await screen.findByRole('button', { name: '👍 1' })
    expect(tipFor(pill).textContent).toContain('Bob')
    expect(tipFor(pill).textContent).not.toContain('Alice')

    await user.click(pill)

    await waitFor(() => {
      const bumped = screen.getByRole('button', { name: '👍 2' })
      expect(tipFor(bumped).textContent).toContain('Alice')
    })
  })

  it('removes the current user from the hover name list immediately on un-reacting', async () => {
    const user = userEvent.setup()
    makeMockApiFetch({
      comments: [{ ...COMMENT, reactions: [{ emoji: '👍', count: 2, userReacted: true, reactors: [{ name: 'Bob', title: null }, { name: 'Alice', title: null }] }] }],
      commentsTotal: 1,
    })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    const pill = await screen.findByRole('button', { name: '👍 2' })
    expect(tipFor(pill).textContent).toContain('Alice')

    await user.click(pill)

    await waitFor(() => {
      const dropped = screen.getByRole('button', { name: '👍 1' })
      expect(tipFor(dropped).textContent).toContain('Bob')
      expect(tipFor(dropped).textContent).not.toContain('Alice')
    })
  })
})

describe('BillDetail mark-read-by-bill effect', () => {
  it('POSTs mark-read-by-bill exactly once, even though mentions has no stable identity across renders', async () => {
    // Regression test for a self-retriggering loop: the effect used to depend on
    // `mentions` directly and called refreshNotifications() in its own body. Since
    // the real NotificationsProvider.refresh() always calls setMentions(a fresh
    // array), and the mock here reproduces that by rebuilding the array on every
    // call, a `[mentions]` dependency retriggers the effect every time it's read
    // during one of BillDetail's own re-renders — POST, refresh, re-render, POST,
    // forever. The fix depends on a value-stable joined-ids string instead.
    notifState.mentionIds = ['m1']
    const spy = makeMockApiFetch()
    // vi.spyOn reuses the same instance across tests in this file (nothing here
    // resets it globally), so its call history carries over from whatever ran
    // before this test. Clear it after wiring the new mock but before mounting,
    // so only calls this render makes are counted.
    spy.mockClear()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    // Give any runaway effect several turns of the microtask/macrotask queue to
    // retrigger before asserting — a single findBy resolving is not enough time
    // for a synchronous-ish loop to reveal itself.
    await new Promise(r => setTimeout(r, 50))

    const markReadCalls = spy.mock.calls.filter(([path]) => path === '/notifications/mark-read-by-bill/42')
    expect(markReadCalls).toHaveLength(1)
  })

  describe('on a demo tenant', () => {
    afterEach(() => {
      demoState.demoMode = false
      demoState.settled = true
      localStorage.clear()
    })

    it('records read state in localStorage instead of POSTing', async () => {
      // Every demo visitor is the same `demo-user` row, so a server-side
      // mark-read clears the badge for everyone after them until the reset cron
      // re-lights it. See lib/demoReadState.ts.
      demoState.demoMode = true
      notifState.mentionIds = ['m1', 'm2']
      const spy = makeMockApiFetch()
      spy.mockClear()
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      await screen.findByText('Test Bill')

      const { readNotificationIds } = await import('../lib/demoReadState')
      await waitFor(() => expect(readNotificationIds(demoState.demoResetAt)).toEqual(new Set(['m1', 'm2'])))
      expect(spy.mock.calls.filter(([path]) => path === '/notifications/mark-read-by-bill/42')).toHaveLength(0)
    })

    // DemoProvider starts at demoMode:false and only learns the truth when
    // GET /config resolves, so a cold direct load of a demo bill URL renders
    // this effect at least once before the gate can flip. Without `settled` the
    // POST goes out in that window and writes read_at on the shared row.
    it('POSTs nothing while /config is still in flight', async () => {
      demoState.settled = false
      notifState.mentionIds = ['m1']
      const spy = makeMockApiFetch()
      spy.mockClear()
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      await screen.findByText('Test Bill')
      await new Promise(r => setTimeout(r, 50))

      expect(spy.mock.calls.filter(([path]) => path === '/notifications/mark-read-by-bill/42')).toHaveLength(0)
      const { readNotificationIds } = await import('../lib/demoReadState')
      expect(readNotificationIds(demoState.demoResetAt)).toEqual(new Set())
    })
  })
})

describe('overflow menu', () => {
  afterEach(() => { authState.role = 'member'; demoState.demoLocked = false; demoState.demoMode = false })

  it('renders the overflow menu trigger in the header', async () => {
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument()
  })

  it('shows only Copy link for a member', async () => {
    const user = userEvent.setup()
    authState.role = 'member'
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    const items = screen.getAllByRole('menuitem')
    expect(items).toHaveLength(1)
    expect(items[0]).toHaveTextContent(/Copy link to bill/)
  })

  it('shows Copy link + Re-generate + Group with for an admin on a non-draft bill', async () => {
    const user = userEvent.setup()
    authState.role = 'admin'
    makeMockApiFetch()
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    const items = screen.getAllByRole('menuitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent(/Copy link to bill/)
    expect(items[1]).toHaveTextContent(/Re-generate/)
    // Split from group appears only on a grouped bill (BillDetail.manualGroup.test.tsx).
    expect(items[2]).toHaveTextContent(/Group with…/)
  })

  it('shows Copy link + Delete draft (and no Re-generate) for an admin on a draft bill', async () => {
    const user = userEvent.setup()
    authState.role = 'admin'
    makeMockApiFetch({ isDraft: true })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    const items = screen.getAllByRole('menuitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent(/Copy link to bill/)
    expect(items[1]).toHaveTextContent(/Delete this draft bill/)
    // Drafts have no externalId, so reprocess-bill has nothing to address.
    expect(screen.queryByRole('menuitem', { name: /Re-generate/ })).toBeNull()
  })

  it('hides Re-generate on a draft bill that carries a hand-written summary', async () => {
    const user = userEvent.setup()
    authState.role = 'admin'
    makeMockApiFetch({ isDraft: true, matchType: 'manual', externalId: null, tenantSummary: 'Hand-written draft summary.' })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.queryByRole('menuitem', { name: /Re-generate/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /Copy link to bill/ })).toBeInTheDocument()
  })

  it('does not render old inline Re-generate button', async () => {
    authState.role = 'admin'
    makeMockApiFetch({ tags: ['tax'] })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    // The old button had text "Re-generate" as a standalone button; now it's
    // only inside the menu. Confirm no button with that exact text is visible
    // outside the menu.
    const buttons = screen.getAllByRole('button')
    const regenButtons = buttons.filter(b => b.textContent === 'Re-generate' || b.textContent === 'Regenerating…')
    expect(regenButtons).toHaveLength(0)
  })

  it('does not render old inline Delete draft button in the draft banner', async () => {
    authState.role = 'admin'
    makeMockApiFetch({ isDraft: true })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    // The old standalone delete button in the draft banner is gone.
    // "Delete this draft bill" text now only appears inside the overflow menu.
    const buttons = screen.getAllByRole('button')
    const deleteButtons = buttons.filter(b => b.textContent === 'Delete this draft bill' || b.textContent === 'Deleting…')
    expect(deleteButtons).toHaveLength(0)
  })

  it('untagged bill renders no tag row', async () => {
    authState.role = 'admin'
    makeMockApiFetch({ tags: [], tenantSummary: 'Summary', relevanceScore: 85 })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    // With tags=[] the tag row should be absent entirely (no empty flex container)
    expect(screen.queryByText('Re-generate')).not.toBeInTheDocument()
  })

  it('hides Re-generate on a lightweight bill with no analysis to re-generate', async () => {
    const user = userEvent.setup()
    authState.role = 'admin'
    makeMockApiFetch({ matchType: null, aiProcessedAt: null, tenantSummary: null, tags: [], relevanceScore: null })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    const items = screen.getAllByRole('menuitem')
    // Group with… is offered on any filed bill, tracked or not (#382).
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent(/Copy link to bill/)
    expect(items[1]).toHaveTextContent(/Group with…/)
  })

  it('hides Re-generate on a tracked bill whose analysis never landed', async () => {
    const user = userEvent.setup()
    authState.role = 'admin'
    makeMockApiFetch({ matchType: 'keyword', aiProcessedAt: null, tenantSummary: null, tags: [], relevanceScore: null, textStatus: 'in_r2' })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.queryByRole('menuitem', { name: /Re-generate/ })).toBeNull()
  })

  it('still offers Re-generate when only tags exist', async () => {
    const user = userEvent.setup()
    authState.role = 'admin'
    makeMockApiFetch({ tenantSummary: null, tags: ['tax'], relevanceScore: null })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menuitem', { name: /Re-generate/ })).toBeInTheDocument()
  })

  it('renders exactly one analysis box on a lightweight bill', async () => {
    authState.role = 'admin'
    makeMockApiFetch({ matchType: null, aiProcessedAt: null, tenantSummary: null, tags: [], relevanceScore: null })
    const { container } = render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    expect(container.querySelectorAll('.analyzing-box')).toHaveLength(1)
  })

  it('renders exactly one analysis box for an incoherent row (analysis fields, NULL aiProcessedAt)', async () => {
    // The shape this branch removed from the seed: the pipeline writes
    // ai_processed_at and the analysis fields in one statement, so a row with
    // one and not the other should not exist -- but if one does (hand-edited DB,
    // bad seed, future partial write) it must not satisfy both section gates.
    authState.role = 'admin'
    makeMockApiFetch({
      matchType: 'keyword',
      aiProcessedAt: null,
      tenantSummary: 'Summary that arrived without a timestamp.',
      tags: ['tax'],
      relevanceScore: 70,
      textStatus: 'in_r2',
    })
    const { container } = render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
    expect(container.querySelectorAll('.analyzing-box')).toHaveLength(1)
  })

  it('announces a re-generate on a bill whose analysis is tags only', async () => {
    const user = userEvent.setup()
    authState.role = 'admin'
    // hasAnalysis satisfied by tags alone: no summary, no relevance score. The
    // chip used to be nested under bill.tenantSummary, so this bill dimmed and
    // animated with nothing announced.
    makeMockApiFetch({ tenantSummary: null, tags: ['tax'], relevanceScore: null })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    try {
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
      await user.click(screen.getByRole('button', { name: 'More actions' }))
      await user.click(screen.getByRole('menuitem', { name: /Re-generate/ }))
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Regenerating…'))
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('keeps the promote button label stable while a run is in flight', async () => {
    const user = userEvent.setup()
    authState.role = 'admin'
    makeMockApiFetch({ matchType: null, aiProcessedAt: null, tenantSummary: null, tags: [], relevanceScore: null })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    try {
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
      await user.click(screen.getByRole('button', { name: 'Run analysis' }))
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Analyzing…'))
      expect(screen.getByRole('button', { name: 'Run analysis' })).toBeDisabled()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  // ── handleRegenerate's matchType===null && !aiProcessedAt guard ────────────
  // See the comment above the guard in BillDetail.tsx: it must stay narrowed to
  // BOTH conjuncts. These two tests pin the guard by inspecting which endpoint
  // actually gets POSTed, so a regression that re-widens the guard to
  // `matchType === null` alone (dropping the `!bill.aiProcessedAt` half) fails
  // one of them.

  it('demoted-but-analyzed: Re-generate posts to reprocess-bill, not promote-bill', async () => {
    // matchType cleared to null but aiProcessedAt still set and analysis fields
    // retained (hasAnalysis true via the default tenantSummary). Central still
    // has full text for this bill, so reprocess-bill is the correct, working
    // path -- delegating to promote here would render no chip and no error for
    // three minutes, then silently re-track the bill as manual.
    const user = userEvent.setup()
    authState.role = 'admin'
    makeMockApiFetch({ matchType: null, aiProcessedAt: '2025-06-01 00:00:00' })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    try {
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
      await user.click(screen.getByRole('button', { name: 'More actions' }))
      await user.click(screen.getByRole('menuitem', { name: /Re-generate/ }))
      await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
      const urls = fetchSpy.mock.calls.map(c => String(c[0]))
      expect(urls.some(u => u.includes('/api/admin/reprocess-bill/legiscan%3A42'))).toBe(true)
      expect(urls.some(u => u.includes('/api/admin/promote-bill/'))).toBe(false)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('never-processed row with stray analysis fields: Re-generate delegates to promote-bill', async () => {
    // matchType null AND aiProcessedAt null (never actually processed), but
    // hasAnalysis is satisfied by a stray tag so the Re-generate menu item is
    // still offered -- the exact incoherent shape covered by the "renders
    // exactly one analysis box" test above. There is no full text for this
    // bill at central yet, so reprocess-bill would queue a run the consumer
    // silently skips; promote-bill is the only path with anywhere to show the
    // outcome. This is the branch a re-widened guard (matchType alone) would
    // stop reaching, because it would never fall through to the reprocess call
    // this test differentiates against.
    const user = userEvent.setup()
    authState.role = 'admin'
    makeMockApiFetch({ matchType: null, aiProcessedAt: null, tenantSummary: null, tags: ['tax'], relevanceScore: null })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    try {
      render(<MemoryRouter><BillDetail /></MemoryRouter>)
      await waitFor(() => expect(screen.getByText('HB 1')).toBeInTheDocument())
      await user.click(screen.getByRole('button', { name: 'More actions' }))
      await user.click(screen.getByRole('menuitem', { name: /Re-generate/ }))
      await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
      const urls = fetchSpy.mock.calls.map(c => String(c[0]))
      expect(urls.some(u => u.includes('/api/admin/promote-bill/42'))).toBe(true)
      expect(urls.some(u => u.includes('/api/admin/reprocess-bill/'))).toBe(false)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('BillDetail draft visual marker', () => {
  afterEach(() => { authState.role = 'member' })

  it('renders a dashed badge and the Draft chip for a draft bill', async () => {
    makeMockApiFetch({ isDraft: true })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    const badge = screen.getByText('HB 1', { exact: false }).closest('a, span') as HTMLElement
    expect(badge.style.border).toContain('dashed')

    const draftChip = screen.getByText('Draft')
    expect(draftChip.tagName).not.toBe('BUTTON')
    expect(draftChip.style.border).toContain('dashed')
  })

  it('renders neither a dashed badge nor the Draft chip for a filed bill', async () => {
    makeMockApiFetch({ isDraft: false })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Test Bill')

    expect(screen.queryByText('Draft')).not.toBeInTheDocument()
    const badge = screen.getByText('HB 1', { exact: false }).closest('a, span') as HTMLElement
    expect(badge.style.border).not.toContain('dashed')
  })
})

// Some legislatures' official titles run to thousands of characters (a whole table of
// contents of the sections an omnibus bill amends), so the page heading folds past five
// lines with the shared fold link. jsdom has no layout: the heading's scrollHeight and
// clientHeight are stubbed to say whether it is cut off.
describe('BillDetail title fold', () => {
  const LONG = 'In preliminary provisions, further providing for definitions; in county boards, further providing for powers and duties; '.repeat(40).trim()
  const dims = { scrollHeight: 0, clientHeight: 0 }
  beforeEach(() => {
    vi.restoreAllMocks()
    Object.assign(dims, { scrollHeight: 0, clientHeight: 0 })
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'H1' ? dims.scrollHeight : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'H1' ? dims.clientHeight : 0
    })
  })

  async function renderTitle(title: string) {
    makeMockApiFetch({ title })
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    return screen.findByRole('heading', { level: 1 })
  }

  it('clamps a title that runs past five lines and offers "Show more" outside the heading', async () => {
    dims.scrollHeight = 600; dims.clientHeight = 140
    const heading = await renderTitle(LONG)
    expect(heading).toHaveTextContent(LONG)
    expect(heading.style.webkitLineClamp).toBe('5')
    const toggle = await screen.findByRole('button', { name: /^Show more$/ })
    expect(heading.contains(toggle)).toBe(false)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens to the whole title with "Show less", and folds again', async () => {
    const user = userEvent.setup()
    dims.scrollHeight = 600; dims.clientHeight = 140
    await renderTitle(LONG)
    await user.click(await screen.findByRole('button', { name: /^Show more$/ }))
    const less = await screen.findByRole('button', { name: /^Show less$/ })
    expect(less).toHaveAttribute('aria-expanded', 'true')
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading.style.webkitLineClamp).toBe('')
    expect(heading).toHaveTextContent(LONG)
    await user.click(less)
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).style.webkitLineClamp).toBe('5'))
  })

  it('shows no toggle when the title fits in five lines', async () => {
    dims.scrollHeight = 56; dims.clientHeight = 56
    const heading = await renderTitle('Relates to ballot access')
    expect(heading).toHaveTextContent('Relates to ballot access')
    expect(screen.queryByRole('button', { name: /^Show (more|less)$/ })).toBeNull()
  })

  it('keeps the heading margin on the fold wrapper, not the clamped heading', async () => {
    dims.scrollHeight = 600; dims.clientHeight = 140
    const heading = await renderTitle(LONG)
    expect(heading.style.margin).toBe('0px')
    // h1 → clip box → wrapper
    expect(heading.parentElement?.parentElement?.style.margin).toBe('0px 0px 4px')
  })
})
