import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BillDetail } from './BillDetail'
import { ConfigContext, type AppConfig } from '../context/ConfigContext'
import * as api from '../lib/api'

// ── Router mock (mutable so the test can switch bills mid-session) ─────────────
const routerMock = vi.hoisted(() => ({
  params: { billId: '42' } as Record<string, string | undefined>,
  location: { state: null as unknown, pathname: '/bills/42', hash: '', search: '' } as {
    state: unknown; pathname: string; hash: string; search: string
  },
  loaderData: null as unknown, // bill provided by the route loader (useLoaderData)
}))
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

vi.mock('../lib/scrollUtils', () => ({ getScrollContainer: () => ({ scrollTo: vi.fn() }) }))

vi.mock('../components/RichTextEditor', () => ({
  RichTextEditor: () => <textarea data-testid="comment-composer" defaultValue="" />,
}))

// The member's "Replies on bills you've commented on" setting rides on the
// signed-in user, so the test flips it here.
const authMock = vi.hoisted(() => ({ emailRepliesEnabled: true }))
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'a@b.c', name: 'Alice', role: 'member', emailRepliesEnabled: authMock.emailRepliesEnabled },
    loading: false,
  }),
}))
vi.mock('../context/DemoContext', () => ({ useDemo: () => ({ demoLocked: false }) }))
vi.mock('../context/SidebarRefreshContext', () => ({ useSidebarRefresh: () => vi.fn() }))
vi.mock('../context/NotificationsContext', () => ({ useNotifications: () => ({ unreadCount: 0, notifications: [], refresh: vi.fn() }) }))
vi.mock('../hooks/usePolling', () => ({ usePolling: () => {} }))
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => {} }))

function makeBill(id: string, billNumber: string) {
  return {
    id, externalId: `legiscan:${id}`, billNumber, title: `Bill ${billNumber}`,
    state: 'RI', status: 'Introduced', statusDate: null, session: '2025-2026',
    sessionId: '1', sessionSlug: '2025-2026', yearStart: 2025, yearEnd: 2026,
    description: null, billType: null, body: null, currentBody: null, abstract: null,
    stateLink: null, stateUrl: null, url: null, legiscanUrl: null, committee: null,
    referrals: [], tenantSummary: 'Summary.', tags: [], relevanceScore: 5, priority: null,
    textR2Key: null, sponsor: null, sponsorParty: null, sponsorUrl: null, coSponsors: [],
    lastAction: null, lastActionDate: null, history: [], voteSummary: [], subjects: [],
    relatedBillIds: [], texts: [], calendar: [], supplements: [],
    amendments: [], customFieldValues: {}, matchType: 'keyword' as const, isDraft: false,
    draftText: null, createdAt: '2025-01-01 00:00:00', updatedAt: '2025-01-01 00:00:00',
    centralSyncedAt: null, aiProcessedAt: null, aiSkipReason: null, lastAiTextDocId: null,
    textStatus: 'not_checked' as const, myVote: null, myNote: null, priorityMeta: null,
    position: null, voteCounts: { support: 0, oppose: 0, neutral: 0, total: 0 },
    memberVotes: [], comments: [], commentsTotal: 0, commentsMuted: false, commentsParticipant: false,
  }
}

const CONFIG = {
  associationName: 'Test Assoc', positionVocabulary: ['support', 'oppose', 'neutral'],
  states: ['RI'], instanceDomains: {}, orgNoun: 'association',
}


beforeEach(() => {
  vi.restoreAllMocks()
  authMock.emailRepliesEnabled = true
  routerMock.params = { billId: '42' }
  routerMock.location = { state: null, pathname: '/bills/42', hash: '', search: '' }
  routerMock.loaderData = makeBill('42', 'HB 1')
  vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/config') return { ...CONFIG } as never
    if (path === '/config/custom-fields') return [] as never
    if (path === '/roles') return [] as never
    if (path === '/users') return [] as never
    if (path === '/bills/42/mute') return { muted: init?.method === 'PUT' } as never
    return {} as never
  })
})

const renderWith = (discussion: boolean) => render(
  <ConfigContext.Provider value={{ config: { states: ['RI'], discussion } as AppConfig, multiState: false, loading: false }}>
    <MemoryRouter><BillDetail /></MemoryRouter>
  </ConfigContext.Provider>,
)

// With the operator's DISCUSSION_FEATURES = "off" (#1172) the API sends no comments or votes. The page also drops
// the controls that would add them: the composer, Mute comments, and the Member votes card.
describe('BillDetail with comments and member votes off', () => {
  it('shows no composer, mute, or vote bars', async () => {
    routerMock.loaderData = { ...makeBill('42', 'HB 1'), commentsParticipant: true }
    renderWith(false)
    await screen.findByText('Bill HB 1')
    expect(document.getElementById('section-comments')).toBeNull()
    expect(screen.queryByTestId('comment-composer')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mute comments' })).toBeNull()
    expect(screen.queryByText('Member votes')).toBeNull()
  })

  it('keeps the card for activity lines, titled Activity', async () => {
    routerMock.loaderData = {
      ...makeBill('42', 'HB 1'),
      fieldEvents: [{ id: 'e1', createdAt: '2025-01-02 00:00:00', actorId: 'u2', actorName: 'David Park', billId: '42', billNumber: 'HB 1', field: 'priority', label: 'priority', old: 'medium', new: 'high' }],
    }
    renderWith(false)
    await screen.findByText('Bill HB 1')
    const card = document.getElementById('section-comments') as HTMLElement
    expect(card).not.toBeNull()
    expect(within(card).getByText('Activity')).toBeInTheDocument()
    expect(within(card).queryByTestId('comment-composer')).toBeNull()
  })

  it('shows all three while on', async () => {
    routerMock.loaderData = { ...makeBill('42', 'HB 1'), commentsParticipant: true }
    renderWith(true)
    await screen.findByText('Bill HB 1')
    expect(screen.getByTestId('comment-composer')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mute comments' })).toBeInTheDocument()
    expect(screen.getByText('Member votes')).toBeInTheDocument()
  })
})
