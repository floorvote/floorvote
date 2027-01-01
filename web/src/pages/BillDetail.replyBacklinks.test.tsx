// A quoted comment lists who replied, and a quote of a deleted comment says so (#1345).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { waitFor, act } from '@testing-library/react'
import { color } from '../styles/tokens'
import { BillDetail } from './BillDetail'
import * as api from '../lib/api'

// ── Router mock (mutable so the test can switch bills mid-session) ─────────────
const routerMock = vi.hoisted(() => ({
  params: { billId: '42' } as Record<string, string | undefined>,
  location: { state: null as unknown, pathname: '/bills/42', hash: '', search: '', key: 'default' } as {
    state: unknown; pathname: string; hash: string; search: string; key: string
  },
  loaderData: null as unknown, // bill provided by the route loader (useLoaderData)
}))
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return {
    ...actual,
    useParams: () => routerMock.params,
    useNavigate: () => nav.navigate,
    useNavigation: () => ({ state: 'idle' }),
    useLocation: () => routerMock.location,
    useLoaderData: () => routerMock.loaderData,
  }
})

const scroll = vi.hoisted(() => ({ scrollTo: vi.fn(), scrollTop: 0 }))
vi.mock('../lib/scrollUtils', () => ({ getScrollContainer: () => scroll }))

// The composer's handle, so the test sees what Reply hands it.
const composer = vi.hoisted(() => ({ insertQuote: vi.fn() }))
const nav = vi.hoisted(() => ({ navigate: vi.fn() }))
vi.mock('../components/RichTextEditor', () => ({
  RichTextEditor: ({ ref, initialContent }: { ref?: React.Ref<{ insertQuote: (q: unknown) => void }>; initialContent?: string }) => {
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
  nav.navigate.mockClear()
  routerMock.params = { billId: '42' }
  routerMock.location = { state: null, pathname: '/bills/42', hash: '', search: '', key: 'default' }
  scroll.scrollTo.mockClear()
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



const mk = (id: string, userId: string, userName: string, content: string, at: string, extra: Record<string, unknown> = {}) =>
  ({ id, billId: '42', billNumber: 'HB 1', userId, userName, userTitle: null, content, createdAt: `2026-12-01 ${at}`, reactions: [], attachments: [], ...extra })
const quote = (id: string, who: string) => `<blockquote data-comment-id="${id}"><p><span data-type="mention" data-id="user:x" data-label="${who}">@${who}</span></p><p>Quoted words.</p></blockquote><p>Reply text.</p>`

const original = mk('c-orig', 'u7', 'Aaron Greer', '<p>Notice should be thirty days.</p>', '10:00:00')

async function show(comments: unknown[]) {
  routerMock.loaderData = { ...makeBill('42', 'HB 1'), comments, commentsTotal: comments.length }
  const view = render(<MemoryRouter><BillDetail /></MemoryRouter>)
  await screen.findByText('Bill HB 1')
  return view
}
const commentEl = (id: string) => document.getElementById(`comment-${id}`) as HTMLElement
const backlinkLine = (id: string) => within(commentEl(id)).queryByText(/replied$/)

describe('BillDetail backlinks', () => {
  it('lists three repliers in posted order, each linking to their reply', async () => {
    await show([
      original,
      mk('r1', 'u1', 'Karen Waters', quote('c-orig', 'Aaron Greer'), '11:00:00'),
      mk('r2', 'u2', 'Devon Clarke', quote('c-orig', 'Aaron Greer'), '12:00:00'),
      mk('r3', 'u3', 'Mina Okafor', quote('c-orig', 'Aaron Greer'), '13:00:00'),
    ])
    expect(backlinkLine('c-orig')!.textContent).toBe('↓ Karen Waters, Devon Clarke, and Mina Okafor replied')
    const links = within(backlinkLine('c-orig') as HTMLElement).getAllByRole('link')
    expect(links.map(l => l.getAttribute('href'))).toEqual(['#comment-r1', '#comment-r2', '#comment-r3'])
    fireEvent.click(links[1])
    expect(nav.navigate).toHaveBeenCalledWith({ pathname: '/bills/42', search: '', hash: '#comment-r2' })
  })

  it('lists a person who replied twice once, at their latest reply', async () => {
    await show([
      original,
      mk('r1', 'u1', 'Karen Waters', quote('c-orig', 'Aaron Greer'), '11:00:00'),
      mk('r2', 'u2', 'Devon Clarke', quote('c-orig', 'Aaron Greer'), '12:00:00'),
      mk('r3', 'u1', 'Karen Waters', quote('c-orig', 'Aaron Greer'), '13:00:00'),
    ])
    expect(backlinkLine('c-orig')!.textContent).toBe('↓ Devon Clarke and Karen Waters replied')
    expect(within(backlinkLine('c-orig') as HTMLElement).getByRole('link', { name: 'Karen Waters' }).getAttribute('href')).toBe('#comment-r3')
  })

  it('shows a backlink for a reply directly below the original', async () => {
    await show([original, mk('r1', 'u1', 'Karen Waters', quote('c-orig', 'Aaron Greer'), '11:00:00')])
    expect(backlinkLine('c-orig')!.textContent).toBe('↓ Karen Waters replied')
  })

  it('lists the author who quotes their own comment', async () => {
    await show([original, mk('r1', 'u7', 'Aaron Greer', quote('c-orig', 'Aaron Greer'), '11:00:00')])
    expect(backlinkLine('c-orig')!.textContent).toBe('↓ Aaron Greer replied')
  })

  it('shows a backlink on a comment from a companion bill in the group', async () => {
    const companion = mk('c-comp', 'u9', 'Priya Nair', '<p>On the companion bill.</p>', '10:30:00', { billId: '43', billNumber: 'SB 2' })
    await show([original, companion, mk('r1', 'u1', 'Karen Waters', quote('c-comp', 'Priya Nair'), '11:00:00')])
    expect(backlinkLine('c-comp')!.textContent).toBe('↓ Karen Waters replied')
    expect(backlinkLine('c-orig')).toBeNull()
  })

  it('shows no backlink line on a comment nobody quoted', async () => {
    await show([original, mk('r1', 'u1', 'Karen Waters', '<p>Plain.</p>', '11:00:00')])
    expect(screen.queryByText(/replied$/)).toBeNull()
  })

  it('says "original deleted" on a quote of a comment that is no longer there, and not on one that is', async () => {
    await show([
      original,
      mk('r1', 'u1', 'Karen Waters', quote('c-gone', 'Sofia Marino'), '11:00:00'),
      mk('r2', 'u2', 'Devon Clarke', quote('c-orig', 'Aaron Greer'), '12:00:00'),
    ])
    expect(within(commentEl('r1')).getByText(/original deleted/)).toBeInTheDocument()
    expect(within(commentEl('r2')).queryByText(/original deleted/)).toBeNull()
    fireEvent.click(within(commentEl('r1')).getByText('Quoted words.'))
    expect(nav.navigate).not.toHaveBeenCalled()
  })

  it('goes to the original from a live quote', async () => {
    await show([original, mk('r2', 'u2', 'Devon Clarke', quote('c-orig', 'Aaron Greer'), '12:00:00')])
    fireEvent.click(within(commentEl('r2')).getByText('Quoted words.'))
    expect(nav.navigate).toHaveBeenCalledWith({ pathname: window.location.pathname, search: window.location.search, hash: '#comment-c-orig' })
  })
})

// Staging feedback on #1352.
describe('BillDetail backlink hover and jumps', () => {
  const three = () => [
    original,
    mk('r1', 'u1', 'Karen Waters', quote('c-orig', 'Aaron Greer'), '11:00:00'),
    mk('r2', 'u2', 'Devon Clarke', quote('c-orig', 'Aaron Greer'), '12:00:00'),
  ]
  // The page's scroll to the top on load is scrollTo(0, 0); a jump passes an options object.
  const jumps = () => scroll.scrollTo.mock.calls.map(c => c[0]).filter((a): a is ScrollToOptions => typeof a === 'object')
  const highlighted = (id: string) => commentEl(id).style.boxShadow.includes(color.borderAmber)

  it('highlights the reply while its backlink name is hovered, with the jump highlight, and never scrolls', async () => {
    await show(three())
    const devon = within(backlinkLine('c-orig') as HTMLElement).getByRole('link', { name: 'Devon Clarke' })
    fireEvent.pointerEnter(devon, { pointerType: 'mouse' })
    expect(highlighted('r2')).toBe(true)
    expect(highlighted('r1')).toBe(false)
    fireEvent.pointerLeave(devon, { pointerType: 'mouse' })
    expect(highlighted('r2')).toBe(false)
    fireEvent.focus(devon)
    expect(highlighted('r2')).toBe(true)
    fireEvent.blur(devon)
    expect(highlighted('r2')).toBe(false)
    expect(jumps()).toEqual([])
    expect(nav.navigate).not.toHaveBeenCalled()
  })

  it('does not leave the hover highlight on after a click on the name', async () => {
    await show(three())
    const devon = within(backlinkLine('c-orig') as HTMLElement).getByRole('link', { name: 'Devon Clarke' })
    fireEvent.pointerEnter(devon, { pointerType: 'mouse' })
    fireEvent.focus(devon)
    fireEvent.click(devon)
    expect(nav.navigate).toHaveBeenCalledWith({ pathname: '/bills/42', search: '', hash: '#comment-r2' })
    expect(highlighted('r2')).toBe(false)
  })

  it('scrolls to and highlights the comment again on a repeat jump to the same hash', async () => {
    const view = await show(three())
    routerMock.location = { ...routerMock.location, hash: '#comment-r2', key: 'jump-1' }
    view.rerender(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(jumps()).toHaveLength(1))
    await waitFor(() => expect(highlighted('r2')).toBe(true))
    // The same name clicked again: the router gives the same hash a new key.
    routerMock.location = { ...routerMock.location, hash: '#comment-r2', key: 'jump-2' }
    view.rerender(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(jumps()).toHaveLength(2))
  })

  it('does not scroll again when the comments change under the same jump', async () => {
    const view = await show(three())
    routerMock.location = { ...routerMock.location, hash: '#comment-r2', key: 'jump-1' }
    view.rerender(<MemoryRouter><BillDetail /></MemoryRouter>)
    await waitFor(() => expect(jumps()).toHaveLength(1))
    routerMock.loaderData = { ...(routerMock.loaderData as object), comments: [...three(), mk('r3', 'u3', 'Mina Okafor', '<p>Later.</p>', '13:00:00')], commentsTotal: 4 }
    view.rerender(<MemoryRouter><BillDetail /></MemoryRouter>)
    await act(async () => { await new Promise(r => requestAnimationFrame(r)) })
    expect(jumps()).toHaveLength(1)
  })

  it('scrolls smoothly, and instantly under prefers-reduced-motion', async () => {
    const base = window.matchMedia
    try {
      const view = await show(three())
      routerMock.location = { ...routerMock.location, hash: '#comment-r1', key: 'jump-1' }
      view.rerender(<MemoryRouter><BillDetail /></MemoryRouter>)
      await waitFor(() => expect(jumps()).toHaveLength(1))
      expect(jumps()[0].behavior).toBe('smooth')
      window.matchMedia = ((q: string) => ({ matches: q.includes('prefers-reduced-motion'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
      routerMock.location = { ...routerMock.location, hash: '#comment-r1', key: 'jump-2' }
      view.rerender(<MemoryRouter><BillDetail /></MemoryRouter>)
      await waitFor(() => expect(jumps()).toHaveLength(2))
      expect(jumps()[1].behavior).toBe('auto')
    } finally {
      window.matchMedia = base
    }
  })
})
