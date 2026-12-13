import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BillDetail } from './BillDetail'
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
    user: { id: 'u1', email: 'a@b.c', name: 'Alice', role: 'admin', emailRepliesEnabled: authMock.emailRepliesEnabled },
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

let apiSpy: MockInstance<typeof api.apiFetch>

beforeEach(() => {
  vi.restoreAllMocks()
  authMock.emailRepliesEnabled = true
  routerMock.params = { billId: '42' }
  routerMock.location = { state: null, pathname: '/bills/42', hash: '', search: '' }
  routerMock.loaderData = makeBill('42', 'HB 1')
  apiSpy = vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/config') return { ...CONFIG } as never
    if (path === '/config/custom-fields') return [] as never
    if (path === '/roles') return [] as never
    if (path === '/users') return [] as never
    if (path === '/bills/42/mute') return { muted: init?.method === 'PUT' } as never
    return {} as never
  })
})

let confirmMock: ReturnType<typeof vi.spyOn>
beforeEach(() => { confirmMock = vi.spyOn(window, 'confirm').mockReturnValue(false) })
afterEach(() => confirmMock.mockRestore())

const prioritySelect = async () => screen.findByRole('combobox', { name: /priority/i })

// The bill page's priority control passes the bill's flag (#1209): the control's own behavior is tested in
// CompactPrioritySelect.test.tsx.
describe('BillDetail priority warning (#1209)', () => {
  it('asks before setting a priority on a bill from a session that has ended', async () => {
    routerMock.loaderData = { ...makeBill('42', 'HB 1'), sessionCurrent: false, yearStart: 2025, yearEnd: 2025 }
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    const select = await prioritySelect()
    fireEvent.change(select, { target: { value: 'high' } })
    expect(confirmMock).toHaveBeenCalledWith('This bill is from the 2025 session, which has ended. Set its priority anyway?')
    expect(apiSpy.mock.calls.filter(([path]) => path === '/bills/42/priority')).toEqual([])
    expect((select as HTMLSelectElement).value).toBe('__none__')
  })

  it('does not ask for a bill from a current session, or one whose session is not known', async () => {
    for (const sessionCurrent of [true, null]) {
      routerMock.loaderData = { ...makeBill('42', 'HB 1'), sessionCurrent }
      const { unmount } = render(<MemoryRouter><BillDetail /></MemoryRouter>)
      fireEvent.change(await prioritySelect(), { target: { value: 'high' } })
      expect(confirmMock).not.toHaveBeenCalled()
      unmount()
    }
  })
})
