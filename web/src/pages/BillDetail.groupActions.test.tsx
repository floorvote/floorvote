import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'

import { MemoryRouter } from 'react-router-dom'
import { BillDetail } from './BillDetail'
import * as api from '../lib/api'

// ── Scaffolding copied from BillDetail.statusExplainer.test.tsx ───────────────

const routerMock = vi.hoisted(() => ({
  params: { billId: '42' } as Record<string, string | undefined>,
  location: { state: null as unknown, pathname: '/bills/42', hash: '', search: '' } as {
    state: unknown; pathname: string; hash: string; search: string
  },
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
    useNavigation: () => ({ state: 'idle' }),
    useLocation: () => routerMock.location,
    useLoaderData: () => routerMock.loaderData,
  }
})

vi.mock('../lib/scrollUtils', () => ({
  getScrollContainer: () => ({ scrollTo: vi.fn() }),
}))

// Unlike BillDetail.test.tsx (which mocks this to null), this task's controls
// live partly inside RichTextEditor (the comment composer's "Post", the
// edit-comment "Save"), so the mock needs to actually render a button and
// forward the `disabled` prop for the demo-lock assertions to see.
vi.mock('../components/RichTextEditor', () => ({
  RichTextEditor: ({ submitLabel = 'Post', onSubmit, disabled }: { submitLabel?: string; onSubmit?: (html: string) => void; disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={() => onSubmit?.('<p>hi</p>')}>{submitLabel}</button>
  ),
}))

vi.mock('../components/PositionBadge', () => ({
  PositionBadge: ({ position }: { position: string }) => <span>{position}</span>,
}))

const demoState = vi.hoisted(() => ({ demoLocked: false }))
vi.mock('../context/DemoContext', () => ({
  useDemo: () => ({ demoLocked: demoState.demoLocked }),
}))

const authState = vi.hoisted(() => ({ role: 'admin' as 'member' | 'admin' | 'owner', canVote: true }))
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'a@b.c', name: 'Alice', role: authState.role, canVote: authState.canVote },
    loading: false,
  }),
}))

vi.mock('../context/SidebarRefreshContext', () => ({
  useSidebarRefresh: () => vi.fn(),
}))

vi.mock('../context/NotificationsContext', () => ({
  useNotifications: () => ({ unreadCount: 0, notifications: [], refresh: vi.fn() }),
}))

vi.mock('../hooks/usePolling', () => ({
  usePolling: () => {},
}))

vi.mock('../hooks/usePageTitle', () => ({
  usePageTitle: () => {},
}))

// ── Fixtures ────────────────────────────────────────────────────────────────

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
  aiProcessedAt: null,
  aiSkipReason: null,
  lastAiTextDocId: null,
  textStatus: 'not_checked' as const,
  myVote: null,
  myNote: 'A private note',
  priorityMeta: null,
  position: { position: 'support', setByName: 'Admin', updatedAt: '2025-01-01 00:00:00' },
  voteCounts: { support: 1, oppose: 0, neutral: 0, total: 1 },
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



function renderBillDetail(overrides: Record<string, unknown>, config: Record<string, unknown> = {}, customFields: unknown[] = []) {
  const bill = { ...BILL, ...overrides }
  routerMock.loaderData = bill
  vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
    if (path === '/bills/42') return bill as never
    if (path === '/config') return { ...CONFIG, ...config } as never
    if (path === '/config/custom-fields') return customFields as never
    if (path === '/roles' || path === '/users') return [] as never
    return {} as never
  })
  return render(<MemoryRouter><BillDetail /></MemoryRouter>)
}

beforeEach(() => {
  resetRouterMock()
  vi.restoreAllMocks()
})

const link = (billId: string, billNumber: string) => ({ billId, billNumber, state: 'RI', sessionSlug: '2025-2026', status: '' })

const GROUPED = {
  billNumber: 'AB 1',
  lastAction: 'Introduced in the lower chamber',
  lastActionDate: '2026-02-01',
  history: [{ date: '2026-02-01', action: 'Introduced in the lower chamber', chamber: 'A' }],
  groupBills: [link('42', 'AB 1'), link('b2', 'SB 2')],
  groupActions: [
    { billId: 'b2', billNumber: 'SB 2', date: '2026-03-01', action: 'Read first time in the upper chamber', chamber: 'S' },
    { billId: '42', billNumber: 'AB 1', date: '2026-02-01', action: 'Introduced in the lower chamber', chamber: 'A' },
  ],
  groupActionSources: [
    { billId: '42', billNumber: 'AB 1', lastAction: 'Introduced in the lower chamber', lastActionDate: '2026-02-01' },
    { billId: 'b2', billNumber: 'SB 2', lastAction: 'Read first time in the upper chamber', lastActionDate: '2026-03-01' },
  ],
}

const actionsSection = () => document.getElementById('section-actions') as HTMLElement

describe('the Actions panel of a grouped bill page', () => {
  it('lists the companion’s action with its bill badge, leaves the page’s own bill’s badge cell empty, and counts every row', async () => {
    renderBillDetail(GROUPED)
    await screen.findByText('Read first time in the upper chamber')
    const cells = within(actionsSection()).getAllByTestId('tabular-row-badge')
    expect(cells.map(c => within(c).queryAllByRole('link', { hidden: true }).map(l => l.textContent))).toEqual([['SB 2'], []])
    expect(cells[1]).toBeEmptyDOMElement()
    expect(within(actionsSection()).getByText('2')).toBeInTheDocument()
  })

  it('shows the panel from a companion’s actions when the page’s own bill has none', async () => {
    renderBillDetail({ ...GROUPED, lastAction: null, lastActionDate: null, history: [] })
    expect(await screen.findByText('Read first time in the upper chamber')).toBeInTheDocument()
  })

  it('renders an ungrouped bill’s panel with no badge column', async () => {
    renderBillDetail({
      lastAction: 'Introduced in the lower chamber', lastActionDate: '2026-02-01',
      history: [{ date: '2026-02-01', action: 'Introduced in the lower chamber', chamber: 'A' }],
      groupBills: [link('42', 'AB 1')],
    })
    await screen.findByText('Introduced in the lower chamber')
    expect(within(actionsSection()).queryAllByTestId('tabular-row-badge')).toHaveLength(0)
  })
})
