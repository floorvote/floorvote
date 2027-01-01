// Each comment's Reply button quotes that comment in the composer (#1344).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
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

// The composer's handle, so the test sees what Reply hands it.
const composer = vi.hoisted(() => ({ insertQuote: vi.fn(), quoteDates: new Map<string, ReadonlyMap<string, string> | undefined>() }))
vi.mock('../components/RichTextEditor', () => ({
  RichTextEditor: ({ ref, initialContent, quoteDates }: { ref?: React.Ref<{ insertQuote: (q: unknown) => void }>; initialContent?: string; quoteDates?: ReadonlyMap<string, string> }) => {
    composer.quoteDates.set(initialContent ? 'edit' : 'new', quoteDates)
    if (typeof ref === 'function') ref(composer)
    else if (ref) (ref as React.RefObject<unknown>).current = composer
    return <textarea data-testid={initialContent ? 'edit-composer' : 'comment-composer'} defaultValue="" />
  },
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
  composer.insertQuote.mockClear()
  composer.quoteDates.clear()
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


const aaron = { id: 'c-aaron', billId: '42', billNumber: 'HB 1', userId: 'u7', userName: 'Aaron Greer', userTitle: null, content: '<p>Notice should be <strong>thirty</strong> days.</p><p>Second paragraph.</p>', createdAt: '2026-12-01 10:00:00', reactions: [], attachments: [] }
const sofia = { id: 'c-sofia', billId: '42', billNumber: 'HB 1', userId: 'u8', userName: 'Sofia Marino', userTitle: null, content: '<p>Ten days is plenty.</p>', createdAt: '2026-12-01 11:00:00', reactions: [], attachments: [] }

function renderWithComments() {
  routerMock.loaderData = { ...makeBill('42', 'HB 1'), comments: [aaron, sofia], commentsTotal: 2 }
  render(<MemoryRouter><BillDetail /></MemoryRouter>)
}
const commentEl = (id: string) => document.getElementById(`comment-${id}`) as HTMLElement
const reply = (id: string) => within(commentEl(id)).getByRole('button', { name: /^Reply/ })

describe('BillDetail Reply button', () => {
  it('has a Reply button on every comment', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    expect(reply('c-aaron')).toBeInTheDocument()
    expect(reply('c-sofia')).toBeInTheDocument()
  })

  it('quotes the whole comment, with its author, in the composer', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    fireEvent.click(reply('c-aaron'))
    expect(composer.insertQuote).toHaveBeenCalledTimes(1)
    expect(composer.insertQuote).toHaveBeenCalledWith({
      commentId: 'c-aaron',
      author: { id: 'u7', name: 'Aaron Greer' },
      paragraphs: ['Notice should be thirty days.', 'Second paragraph.'],
    })
  })

  it('quotes only the selected text when it is inside that comment', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    const text = screen.getByText('Second paragraph.').firstChild!
    window.getSelection()!.setBaseAndExtent(text, 0, text, 6)
    fireEvent.click(reply('c-aaron'))
    expect(composer.insertQuote.mock.calls[0][0].paragraphs).toEqual(['Second'])
    window.getSelection()!.removeAllRanges()
  })

  it('quotes the whole comment whose button was pressed when the selection is in a different comment', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    const text = screen.getByText('Ten days is plenty.').firstChild!
    window.getSelection()!.setBaseAndExtent(text, 0, text, 3)
    fireEvent.click(reply('c-aaron'))
    expect(composer.insertQuote.mock.calls[0][0]).toMatchObject({
      commentId: 'c-aaron', paragraphs: ['Notice should be thirty days.', 'Second paragraph.'],
    })
    window.getSelection()!.removeAllRanges()
  })

  it('quotes each comment in turn, one call per press', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    fireEvent.click(reply('c-aaron'))
    fireEvent.click(reply('c-sofia'))
    expect(composer.insertQuote.mock.calls.map(c => c[0].commentId)).toEqual(['c-aaron', 'c-sofia'])
  })

  it('keeps the selection when the button is pressed', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    // Pressing a button can collapse a selection in some browsers: the mousedown is cancelled so it does not.
    expect(fireEvent.mouseDown(reply('c-aaron'))).toBe(false)
  })

  it('sits in the reactions row, right after the add-reaction button', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    const add = within(commentEl('c-aaron')).getByRole('button', { name: 'Add reaction' })
    expect(reply('c-aaron').parentElement).toBe(add.parentElement)
    expect(add.nextElementSibling).toBe(reply('c-aaron'))
  })

  it('has a reply-arrow icon and the word Reply', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    const icon = reply('c-aaron').querySelector('.material-symbols-outlined')
    expect(icon).not.toBeNull()
    expect(icon!.textContent).toBe('reply')
    expect(reply('c-aaron').textContent).toContain('Reply')
  })

  it('matches the add-reaction button pill styling', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    const add = within(commentEl('c-aaron')).getByRole('button', { name: 'Add reaction' })
    const btn = reply('c-aaron')
    for (const prop of ['borderRadius', 'border', 'padding', 'color', 'fontSize', 'cursor'] as const) {
      expect(btn.style[prop], prop).toBe(add.style[prop])
    }
  })

  it('is always visible like the reaction button, not faded until hover', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    expect(reply('c-aaron').className).not.toContain('comment-reply')
  })

  it('gives the composer each comment\'s date, for the quote header "said on <date>:"', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    const dates = composer.quoteDates.get('new')
    expect(dates?.get('c-aaron')).toBe('2026-12-01 10:00:00')
    expect(dates?.get('c-sofia')).toBe('2026-12-01 11:00:00')
  })

  it('gives the edit composer the dates too, for quotes in the comment being edited', async () => {
    const mine = { ...sofia, id: 'c-mine', userId: 'u1', userName: 'Alice', content: '<p>My own point.</p>', createdAt: '2026-12-02 09:00:00' }
    routerMock.loaderData = { ...makeBill('42', 'HB 1'), comments: [aaron, mine], commentsTotal: 2 }
    render(<MemoryRouter><BillDetail /></MemoryRouter>)
    await screen.findByText('Bill HB 1')
    fireEvent.click(within(commentEl('c-mine')).getByRole('button', { name: 'Edit' }))
    expect(composer.quoteDates.get('edit')?.get('c-aaron')).toBe('2026-12-01 10:00:00')
  })

  it('keeps an accessible name naming the author', async () => {
    renderWithComments()
    await screen.findByText('Bill HB 1')
    expect(within(commentEl('c-aaron')).getByRole('button', { name: 'Reply to Aaron Greer' })).toBeInTheDocument()
  })
})
