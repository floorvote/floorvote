import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { MemoryRouter } from 'react-router-dom'
import { BillDetail } from './BillDetail'
import * as api from '../lib/api'
import { ConfigContext } from '../context/ConfigContext'
import { badgeColumnWidth, tabularRowGrid } from '../components/TabularRow'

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



function renderBillDetail(overrides: Record<string, unknown>, config: Record<string, unknown> = {}, customFields: unknown[] = [], multiState = false) {
  const bill = { ...BILL, ...overrides }
  routerMock.loaderData = bill
  vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
    if (path === '/bills/42') return bill as never
    if (path === '/config') return { ...CONFIG, ...config } as never
    if (path === '/config/custom-fields') return customFields as never
    if (path === '/roles' || path === '/users') return [] as never
    return {} as never
  })
  return render(
    <ConfigContext.Provider value={{ config: null, multiState, loading: false }}>
      <MemoryRouter><BillDetail /></MemoryRouter>
    </ConfigContext.Provider>,
  )
}

beforeEach(() => {
  resetRouterMock()
  vi.restoreAllMocks()
})

const link = (billId: string, billNumber: string) => ({ billId, billNumber, state: 'RI', sessionSlug: '2025-2026', status: '' })
const PAGE = { billId: '42', billNumber: 'AB 1' }

const am = (id: number, date: string, desc: string) => ({
  amendmentId: id, adopted: false, chamber: null, date, dateResolved: date, dateInferred: false,
  title: null, description: desc, mime: null, url: `https://example.test/am/${id}`, stateLink: null,
})
const hearing = (hash: string, date: string, desc: string, extra: Record<string, unknown> = {}) => ({
  eventHash: hash, typeId: 1, type: 'Hearing', kind: 'hearing', date, time: null, location: null, description: desc, ...extra,
})
const doc = (id: number, date: string | null, desc: string) => ({
  supplementId: id, typeId: 1, type: 'Fiscal Note', date, dateResolved: date, dateInferred: false,
  title: null, description: desc, mime: null, url: `https://example.test/doc/${id}`, stateLink: null,
})
const tag = <T,>(r: T, billId: string, billNumber: string) => ({ ...r, billId, billNumber })

const GROUPED = {
  billNumber: 'AB 1',
  groupBills: [link('42', 'AB 1'), link('b2', 'SB 2')],
  amendments: [am(1, '2026-02-10', 'Own older amendment'), am(2, '2026-03-10', 'Own tied amendment')],
  calendar: [hearing('h1', '2026-04-01', 'Own hearing')],
  supplements: [doc(1, '2026-05-01', 'Own tied document'), doc(2, null, 'Own undated document')],
  groupSupplements: {
    pageBill: PAGE,
    amendments: [tag(am(3, '2026-03-10', 'Companion tied amendment'), 'b2', 'SB 2'), tag(am(4, '2026-04-10', 'Companion newest amendment'), 'b2', 'SB 2')],
    calendar: [tag(hearing('h2', '2026-06-01', 'Companion hearing'), 'b2', 'SB 2'), tag(hearing('h3', '2026-04-01', 'Companion tied hearing'), 'b2', 'SB 2')],
    supplements: [tag(doc(3, '2026-05-01', 'Companion tied document'), 'b2', 'SB 2'), tag(doc(4, null, 'Companion undated document'), 'b2', 'SB 2')],
    votes: [] as unknown[],
  },
}

const section = (id: string) => document.getElementById(id) as HTMLElement
// Each badge cell's links: a companion's row has its badge, the page's own bill's row an empty cell.
const badgeLinks = (id: string) => within(section(id)).getAllByTestId('tabular-row-badge').map(c => within(c).queryAllByRole('link', { hidden: true }).map(l => l.textContent))
const rowsOf = (id: string) => within(section(id)).getAllByTestId('tabular-row').map(r => r.textContent ?? '')

describe('the Amendments panel of a grouped bill page', () => {
  it('lists the page’s and the companion’s amendments, each with its bill badge, newest first with the page first on a tie', async () => {
    renderBillDetail(GROUPED)
    await screen.findByText('Companion newest amendment')
    const rows = Array.from(section('section-amendments').querySelectorAll('[data-testid="amendment-row"]')).map(r => r.textContent ?? '')
    const cells = Array.from(section('section-amendments').querySelectorAll('[data-testid="amendment-badge"]')) as HTMLElement[]
    expect(cells.map(c => within(c).queryAllByRole('link', { hidden: true }).map(l => l.textContent))).toEqual([['SB 2'], [], ['SB 2'], []])
    expect(rows[0]).toContain('Companion newest amendment')
    expect(rows[1]).toContain('Own tied amendment')
    expect(rows[2]).toContain('Companion tied amendment')
    expect(rows[3]).toContain('Own older amendment')
    expect(within(section('section-amendments')).getByText('4')).toBeInTheDocument()
  })

  it('opens the panel when only a companion has amendments', async () => {
    renderBillDetail({ ...GROUPED, amendments: [] })
    expect(await screen.findByText('Companion newest amendment')).toBeInTheDocument()
  })

  it('shows no badge for an ungrouped bill', async () => {
    renderBillDetail({ amendments: GROUPED.amendments, groupBills: [link('42', 'AB 1')] })
    await screen.findByText('Own tied amendment')
    expect(within(section('section-amendments')).queryAllByTestId('amendment-badge')).toHaveLength(0)
    expect(section('section-amendments').textContent).not.toContain('AB 1')
  })
})

describe('the Hearings panel of a grouped bill page', () => {
  it('lists both bills’ hearings with badges, newest first, page first on a tie', async () => {
    renderBillDetail(GROUPED)
    await screen.findByText('Companion hearing')
    const rows = rowsOf('section-hearings')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toContain('Companion hearing')
    expect(rows[1]).toContain('Own hearing')
    expect(rows[2]).toContain('Companion tied hearing')
    expect(badgeLinks('section-hearings')).toEqual([['SB 2'], [], ['SB 2']])
  })

  it('opens the panel for a companion’s hearing alone, and labels deadlines when the companion has one', async () => {
    renderBillDetail({ ...GROUPED, calendar: [], groupSupplements: { ...GROUPED.groupSupplements, calendar: [tag(hearing('d', '2026-07-01', 'Filing deadline', { kind: 'deadline', type: 'Deadline' }), 'b2', 'SB 2')] } })
    expect(await screen.findByText('Filing deadline')).toBeInTheDocument()
    expect(within(section('section-hearings')).getByText('Hearings and deadlines')).toBeInTheDocument()
  })

  it('renders a companion’s hearing the way the page’s own renders', async () => {
    renderBillDetail({ ...GROUPED, calendar: [hearing('x', '2026-04-01', 'Same hearing', { time: '10:00', location: 'Room 4' })], groupSupplements: { ...GROUPED.groupSupplements, calendar: [tag(hearing('y', '2026-04-01', 'Same hearing', { time: '10:00', location: 'Room 4' }), 'b2', 'SB 2')] } })
    await screen.findAllByText('Same hearing')
    const [own, theirs] = rowsOf('section-hearings').map(t => t.replace(/SB 2This hearing is for SB 2, a companion bill in this group\./, ''))
    expect(theirs).toBe(own)
    expect(own).toContain('10:00')
    expect(own).toContain('Room 4')
  })

  it('shows no badge for an ungrouped bill', async () => {
    renderBillDetail({ calendar: GROUPED.calendar, groupBills: [link('42', 'AB 1')] })
    await screen.findByText('Own hearing')
    expect(within(section('section-hearings')).queryAllByTestId('tabular-row-badge')).toHaveLength(0)
  })
})

describe('fix round 1', () => {
  it('renders both rows when the page and a companion share a hearing hash, each with its own badge', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    renderBillDetail({ ...GROUPED, calendar: [hearing('same', '2026-04-01', 'Shared agenda item')], groupSupplements: { ...GROUPED.groupSupplements, calendar: [tag(hearing('same', '2026-04-01', 'Shared agenda item'), 'b2', 'SB 2')] } })
    await screen.findAllByText('Shared agenda item')
    expect(within(section('section-hearings')).getAllByTestId('tabular-row')).toHaveLength(2)
    expect(badgeLinks('section-hearings')).toEqual([[], ['SB 2']])
    expect(errors.mock.calls.flat().join(' ')).not.toContain('same key')
  })

  it('draws the next section’s top rule when only a companion has actions', async () => {
    renderBillDetail({
      ...GROUPED, amendments: [], supplements: [], lastAction: null, lastActionDate: null, history: [],
      groupActions: [{ billId: 'b2', billNumber: 'SB 2', date: '2026-03-01', action: 'Third reading', chamber: 'S' }],
      groupActionSources: [{ billId: '42', billNumber: 'AB 1', lastAction: null, lastActionDate: null }, { billId: 'b2', billNumber: 'SB 2', lastAction: 'Third reading', lastActionDate: '2026-03-01' }],
      groupSupplements: { ...GROUPED.groupSupplements, amendments: [], supplements: [] },
    })
    await screen.findByText('Third reading')
    expect(section('section-hearings').getAttribute('style')).toMatch(/border-top/)
  })
})

describe('the Documents panel of a grouped bill page', () => {
  it('lists both bills’ documents with badges, undated last, page first on a tie', async () => {
    renderBillDetail(GROUPED)
    await screen.findByText('Companion tied document')
    const rows = rowsOf('section-documents')
    expect(rows).toHaveLength(4)
    expect(rows[0]).toContain('Own tied document')
    expect(rows[1]).toContain('Companion tied document')
    expect(rows[2]).toContain('Own undated document')
    expect(rows[3]).toContain('Companion undated document')
    // An undated document shows a dash, as on its own page.
    expect(rows[3]).toContain('—')
    expect(badgeLinks('section-documents')).toEqual([[], ['SB 2'], [], ['SB 2']])
  })

  it('shows no badge for an ungrouped bill', async () => {
    renderBillDetail({ supplements: GROUPED.supplements, groupBills: [link('42', 'AB 1')] })
    await screen.findByText('Own tied document')
    expect(within(section('section-documents')).queryAllByTestId('tabular-row-badge')).toHaveLength(0)
  })
})

const rc = (desc: string, date: string, passed: number, billId?: string, billNumber?: string) => ({
  date, chamber: 'S', desc, yea: 3, nay: 1, nv: 0, absent: 0, passed, legislatorVotes: [],
  ...(billId ? { billId, billNumber } : {}),
})

describe('the Actions panel with a companion’s roll calls', () => {
  const ACTIONS = {
    lastAction: 'Introduced', lastActionDate: '2026-02-01',
    history: [{ date: '2026-02-01', action: 'Introduced', chamber: 'A' }],
    groupActions: [
      { billId: 'b2', billNumber: 'SB 2', date: '2026-03-01', action: 'Third reading', chamber: 'S' },
      { billId: '42', billNumber: 'AB 1', date: '2026-02-01', action: 'Introduced', chamber: 'A' },
    ],
    groupActionSources: [
      { billId: '42', billNumber: 'AB 1', lastAction: 'Introduced', lastActionDate: '2026-02-01' },
      { billId: 'b2', billNumber: 'SB 2', lastAction: 'Third reading', lastActionDate: '2026-03-01' },
    ],
  }

  it('renders a companion’s roll call after that bill’s actions on its date, with its badge and tally', async () => {
    renderBillDetail({
      ...GROUPED, ...ACTIONS,
      voteSummary: [rc('Own motion', '2026-02-01', 1)],
      groupSupplements: { ...GROUPED.groupSupplements, votes: [rc('Companion motion', '2026-03-01', 1, 'b2', 'SB 2')] },
    })
    await screen.findByText('Companion motion')
    const rows = rowsOf('section-actions')
    expect(rows[0]).toContain('Third reading')
    expect(rows[1]).toContain('Companion motion')
    expect(rows[1]).toContain('SB 2')
    expect(rows[2]).toContain('Introduced')
    expect(rows[3]).toContain('Own motion')
    expect(rows[3]).not.toContain('AB 1')
    expect(badgeLinks('section-actions')).toEqual([['SB 2'], ['SB 2'], [], []])
    expect(within(section('section-actions')).getByText('4')).toBeInTheDocument()
  })

  it('does not show the Actions panel for a companion whose last action has no date and no actions', async () => {
    renderBillDetail({
      billNumber: 'AB 1', lastAction: null, lastActionDate: null, history: [],
      groupBills: [link('42', 'AB 1'), link('b2', 'SB 2')],
      groupActions: [],
      groupActionSources: [
        { billId: '42', billNumber: 'AB 1', lastAction: null, lastActionDate: null },
        { billId: 'b2', billNumber: 'SB 2', lastAction: 'Referred to committee', lastActionDate: null },
      ],
    })
    await screen.findByText('AB 1', { selector: 'h1 *, h1' }).catch(() => undefined)
    expect(document.getElementById('section-actions')).toBeNull()
  })
})

describe('the badge column across the lists of a grouped bill page', () => {
  // A group of the page's bill and one companion, the companion numbered `companion`, with a row in every list.
  const withCompanion = (companion: string) => ({
    ...GROUPED,
    groupBills: [link('42', 'AB 1'), link('b2', companion)],
    groupSupplements: {
      ...GROUPED.groupSupplements,
      amendments: [tag(am(3, '2026-03-10', 'Companion amendment'), 'b2', companion)],
      calendar: [tag(hearing('h2', '2026-06-01', 'Companion hearing'), 'b2', companion)],
      supplements: [tag(doc(3, '2026-05-01', 'Companion document'), 'b2', companion)],
    },
    lastAction: 'Introduced', lastActionDate: '2026-02-01',
    history: [{ date: '2026-02-01', action: 'Introduced', chamber: 'A' }],
    groupActions: [{ billId: 'b2', billNumber: companion, date: '2026-03-01', action: 'Third reading', chamber: 'S' }],
    groupActionSources: [{ billId: '42', billNumber: 'AB 1', lastAction: 'Introduced', lastActionDate: '2026-02-01' }, { billId: 'b2', billNumber: companion, lastAction: 'Third reading', lastActionDate: '2026-03-01' }],
  })
  const templatesIn = (id: string) => within(section(id)).getAllByTestId('tabular-row').map(r => r.style.gridTemplateColumns)

  it.each([['SB 2'], ['HB11143']])('gives the Actions, Hearings, and Documents rows one grid, sized to the longest number (%s)', async (companion) => {
    renderBillDetail(withCompanion(companion))
    await screen.findByText('Companion hearing')
    const all = ['section-actions', 'section-hearings', 'section-documents'].flatMap(templatesIn)
    expect(all.length).toBeGreaterThan(5)
    expect(new Set(all).size).toBe(1)
    expect(all[0]).toBe(tabularRowGrid(badgeColumnWidth(['AB 1', companion])))
  })

  it('widens the grid for a longer number and not for a shorter one', async () => {
    const { unmount } = renderBillDetail(withCompanion('SB 2'))
    await screen.findByText('Companion hearing')
    const short = templatesIn('section-hearings')[0]
    unmount()
    renderBillDetail(withCompanion('HB11143'))
    await screen.findByText('Companion hearing')
    expect(templatesIn('section-hearings')[0]).not.toBe(short)
  })

  it('gives an amendment row’s badge the same column width, right after the date', async () => {
    renderBillDetail(withCompanion('HB11143'))
    await screen.findByText('Companion amendment')
    const rows = Array.from(section('section-amendments').querySelectorAll('[data-testid="amendment-row"]')) as HTMLElement[]
    const widths = rows.map(r => (r.querySelector('[data-testid="amendment-badge"]') as HTMLElement).style.width)
    expect(new Set(widths)).toEqual(new Set([badgeColumnWidth(['AB 1', 'HB11143'])]))
    expect(rows[0].children[1]).toHaveAttribute('data-testid', 'amendment-badge')
  })

  it('keeps an amendment row’s date cell at a 80px minimum, on a grouped page and an ungrouped one alike', async () => {
    const { unmount } = renderBillDetail(withCompanion('SB 2'))
    await screen.findByText('Companion amendment')
    const grouped = section('section-amendments').querySelector('[data-testid="amendment-row"]')!.children[0] as HTMLElement
    expect(grouped.style.minWidth).toBe('80px')
    expect(grouped.style.width).toBe('')
    unmount()
    renderBillDetail({ amendments: GROUPED.amendments, groupBills: [link('42', 'AB 1')] })
    await screen.findByText('Own tied amendment')
    const ungrouped = section('section-amendments').querySelector('[data-testid="amendment-row"]')!.children[0] as HTMLElement
    expect(ungrouped.style.minWidth).toBe('80px')
    expect(ungrouped.style.width).toBe('')
  })

  it('makes room for the state prefix in every list on a multi-state instance, amendments included', async () => {
    renderBillDetail(withCompanion('SB929'), {}, [], true)
    await screen.findByText('Companion hearing')
    const want = badgeColumnWidth(['AB 1', 'SB929'], true)
    const all = ['section-actions', 'section-hearings', 'section-documents'].flatMap(templatesIn)
    expect(new Set(all)).toEqual(new Set([tabularRowGrid(want)]))
    const slots = Array.from(section('section-amendments').querySelectorAll('[data-testid="amendment-badge"]')) as HTMLElement[]
    expect(new Set(slots.map(x => x.style.width))).toEqual(new Set([want]))
    expect(want).not.toBe(badgeColumnWidth(['AB 1', 'SB929']))
  })
})

describe('the companion badge in the Amendments, Hearings, and Documents panels', () => {
  const shown = (text: string) => screen.queryAllByText(text).filter(el => el.getAttribute('aria-hidden') === 'true')
  it.each([
    ['section-amendments', 'Companion newest amendment', 'This amendment is to SB 2, a companion bill in this group.'],
    ['section-hearings', 'Companion hearing', 'This hearing is for SB 2, a companion bill in this group.'],
    ['section-documents', 'Companion tied document', 'This document is from SB 2, a companion bill in this group.'],
  ])('links the companion’s badge in %s and says at once on hover and on focus what the row is', async (id, text, sentence) => {
    const user = userEvent.setup()
    renderBillDetail(GROUPED)
    await screen.findByText(text)
    const links = within(section(id)).getAllByRole('link', { name: 'SB 2', hidden: true })
    expect(links[0]).toHaveAttribute('href', '/RI/2025-2026/SB 2')
    expect(shown(sentence)).toHaveLength(0)
    await user.hover(links[0])
    expect(shown(sentence)).toHaveLength(1)
    await user.unhover(links[0])
    expect(shown(sentence)).toHaveLength(0)
    act(() => links[0].focus())
    expect(shown(sentence)).toHaveLength(1)
  })

  it('shows no link for the page’s own bill in any of the three panels', async () => {
    renderBillDetail(GROUPED)
    await screen.findByText('Companion hearing')
    for (const id of ['section-amendments', 'section-hearings', 'section-documents']) {
      expect(within(section(id)).queryAllByRole('link', { name: 'AB 1', hidden: true })).toHaveLength(0)
    }
  })

  it('shows the state before a companion’s number on a multi-state instance', async () => {
    renderBillDetail(GROUPED, {}, [], true)
    await screen.findByText('Companion hearing')
    expect((await within(section('section-hearings')).findAllByRole('link', { hidden: true }))[0]).toHaveTextContent('RI SB 2')
  })
})
