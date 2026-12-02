import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BillDetail } from './BillDetail'
import * as api from '../lib/api'

// ── Scaffolding copied from BillDetail.readOnly.test.tsx ──────────────────────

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
    user: { id: 'u1', email: 'a@b.c', name: 'Alice', role: authState.role, title: null, canVote: authState.canVote },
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


const EXPLAINER = 'Passed by the Council and sent to the Mayor, who has 10 working days to sign or veto it.'
const DC_LABELS = {
  state: 'DC',
  statuses: [{ label: 'Under Mayoral Review', stage: 'passed', rank: 401, explainer: EXPLAINER }],
  billTypes: [], eventTypes: [], calendarName: 'DC Council calendar', hasEvents: false,
}

const VA_LABELS = {
  ...DC_LABELS, state: 'VA', calendarName: null,
  statuses: [{ label: 'Introduced', stage: 'introduced', rank: 101, explainer: 'Introduced and sent to a committee.' }],
}

const DEADLINE_EXPLAINER = 'A date the law sets for the measure\'s next step.'
const TYPE_EXPLAINER = 'Emergency act: takes effect once signed and lasts no more than 90 days.'
const HEARING_EXPLAINER = 'A committee hearing, where the public can testify.'
// Another state again, since each state's labels are fetched once per page load.
const MD_LABELS = {
  ...DC_LABELS, state: 'MD', calendarName: null, statuses: [],
  billTypes: [{ value: 'Emergency Bill', label: 'Emergency Bill', explainer: TYPE_EXPLAINER }],
  eventTypes: [
    { typeId: 1, label: 'Hearing', kind: 'hearing', explainer: HEARING_EXPLAINER },
    { typeId: 10, label: 'Deadline', kind: 'deadline', explainer: DEADLINE_EXPLAINER },
  ],
}

// Lets any labels request a bill page makes finish, so a hover that would only
// appear once they arrive has had its chance.
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })

// A state whose labels list no bill types.
const NJ_LABELS = { ...DC_LABELS, state: 'NJ', calendarName: null, statuses: [] }

function renderBillDetail(overrides: Record<string, unknown>) {
  const bill = { ...BILL, ...overrides }
  routerMock.loaderData = bill
  const spy = vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
    if (path === '/bills/42') return bill as never
    if (path === '/config') return { ...CONFIG } as never
    if (path === '/bills/labels?state=DC') return DC_LABELS as never
    if (path === '/bills/labels?state=VA') return VA_LABELS as never
    if (path === '/bills/labels?state=MD') return MD_LABELS as never
    if (path === '/bills/labels?state=NJ') return NJ_LABELS as never
    if (path === '/config/custom-fields') return [] as never
    return {} as never
  })
  render(<MemoryRouter><BillDetail /></MemoryRouter>)
  return spy
}

beforeEach(() => {
  resetRouterMock()
  vi.restoreAllMocks()
})

// An older central may still send a status or bill type description. FloorVote
// writes no text explaining legislative procedure, so the page neither asks for
// them nor shows one.
describe('the status chip on a bill page', () => {
  it('shows the status with no hover bubble and no description, even if the labels carry one', async () => {
    renderBillDetail({ state: 'DC', billNumber: 'B26-0400', status: 'Under Mayoral Review' })
    const chip = await screen.findByRole('button', { name: 'Under Mayoral Review' })
    await settle()
    expect(chip).not.toHaveAttribute('aria-describedby')
    expect(chip).not.toHaveAccessibleDescription()
    fireEvent.pointerEnter(chip, { pointerType: 'mouse' })
    expect(screen.queryByText(EXPLAINER)).toBeNull()
    expect(document.getElementById('bill-status-explainer')).toBeNull()
  })

  it('opens nothing when the status chip is clicked, apart from its filter link', async () => {
    renderBillDetail({ state: 'DC', billNumber: 'B26-0406', status: 'Under Mayoral Review' })
    const chip = await screen.findByRole('button', { name: 'Under Mayoral Review' })
    await settle()
    fireEvent.click(chip)
    expect(screen.queryByText(EXPLAINER)).toBeNull()
  })

  it('shows a status the state\'s labels don\'t list the same way', async () => {
    renderBillDetail({ state: 'VA', billNumber: 'HB 1', status: 'Something new' })
    await screen.findByText('Something new')
    await settle()
    fireEvent.pointerEnter(screen.getByText('Something new'), { pointerType: 'mouse' })
    expect(screen.queryByText('Introduced and sent to a committee.')).toBeNull()
  })

  it.each([
    ['a draft', { billNumber: 'D1', status: '', isDraft: true }],
    ['a filed bill', { billNumber: 'HB 407', status: 'Introduced' }],
  ])('asks for no labels for %s: the page has no description to show from them', async (_name, overrides) => {
    const spy = renderBillDetail({ state: 'DC', ...overrides })
    await screen.findByText('Test Bill')
    await settle()
    expect(spy).not.toHaveBeenCalledWith(expect.stringMatching(/^\/bills\/labels/))
  })
})

describe('deadlines and explainers on a bill page', () => {
  const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10)
  const calendar = [
    { eventHash: 'd-past', typeId: 10, type: 'Deadline', kind: 'deadline', date: day(-3), time: null, location: null, description: 'Mayor\'s response due' },
    { eventHash: 'd-later', typeId: 10, type: 'Deadline', kind: 'deadline', date: day(40), time: null, location: null, description: 'Act expires' },
    { eventHash: 'd-next', typeId: 10, type: 'Deadline', kind: 'deadline', date: day(9), time: null, location: null, description: 'Congressional review ends' },
    { eventHash: 'h1', typeId: 1, type: 'Hearing', kind: 'hearing', date: day(2), time: null, location: 'Room 412', description: 'Public Hearing' },
  ]

  it('shows the next deadline under the title with no hover, and lists deadlines with the hearings', async () => {
    renderBillDetail({ state: 'MD', billNumber: 'B26-0400', billType: 'Emergency Bill', status: 'Introduced', calendar })
    const chip = await screen.findByTestId('next-deadline')
    expect(chip).toHaveTextContent('Congressional review ends')
    // The event type's definition ("a date the law sets...") restated what the label says: no hover, no description, no control.
    expect(within(chip).queryByRole('button')).toBeNull()
    expect(within(chip).getByText(/Congressional review ends/)).not.toHaveAttribute('aria-describedby')
    fireEvent.pointerEnter(within(chip).getByText(/Congressional review ends/), { pointerType: 'mouse' })
    expect(screen.queryByText(DEADLINE_EXPLAINER)).toBeNull()
    expect(screen.getByText('Hearings and deadlines')).toBeInTheDocument()
  })

  it('shows the bill type as plain text, even if the labels carry a description, and each calendar entry too', async () => {
    renderBillDetail({ state: 'MD', billNumber: 'B26-0400', body: 'C', billType: 'Emergency Bill', status: 'Introduced', calendar })
    const label = await screen.findByText('Council Emergency Bill')
    await settle()
    expect(screen.queryByRole('button', { name: 'Council Emergency Bill' })).toBeNull()
    expect(label).not.toHaveAttribute('aria-describedby')
    expect(document.getElementById('bill-type-explainer')).toBeNull()
    fireEvent.pointerEnter(label, { pointerType: 'mouse' })
    fireEvent.click(label)
    expect(screen.queryByText(TYPE_EXPLAINER)).toBeNull()
    // The hearing's definition ("a committee meeting on the bill, where the public can usually...") is gone too.
    const hearing = screen.getByText('Public Hearing')
    expect(screen.queryByRole('button', { name: 'Public Hearing' })).toBeNull()
    expect(hearing).not.toHaveAttribute('aria-describedby')
    fireEvent.pointerEnter(hearing, { pointerType: 'mouse' })
    expect(screen.queryByText(HEARING_EXPLAINER)).toBeNull()
    expect(Array.from(document.body.querySelectorAll('span')).some(el => el.style.position === 'fixed')).toBe(false)
  })

  it('opens nothing when the next deadline or a calendar entry is clicked', async () => {
    renderBillDetail({ state: 'MD', billNumber: 'B26-0405', body: 'C', billType: 'Emergency Bill', status: 'Introduced', calendar })
    const chip = await screen.findByTestId('next-deadline')
    fireEvent.click(within(chip).getByText(/Congressional review ends/))
    fireEvent.click(screen.getByText('Public Hearing'))
    expect(screen.queryByText(DEADLINE_EXPLAINER)).toBeNull()
    expect(screen.queryByText(HEARING_EXPLAINER)).toBeNull()
  })

  it('renders a bill type the labels carry no description for as plain text: no hover bubble, no description', async () => {
    renderBillDetail({ state: 'NJ', billNumber: 'HB 2', body: 'C', billType: 'B', status: 'Introduced' })
    const label = await screen.findByText('Council bill')
    await settle()
    expect(label).not.toHaveAttribute('aria-describedby')
    expect(document.getElementById('bill-type-explainer')).toBeNull()
    fireEvent.pointerEnter(label, { pointerType: 'mouse' })
    expect(Array.from(document.body.querySelectorAll('span')).some(el => el.style.position === 'fixed')).toBe(false)
  })

  it('shows no deadline chip for a bill without upcoming deadlines', async () => {
    renderBillDetail({ state: 'MD', billNumber: 'B26-0401', status: 'Introduced', calendar: calendar.filter(e => e.eventHash === 'd-past' || e.eventHash === 'h1') })
    await screen.findByText('Test Bill')
    expect(screen.queryByTestId('next-deadline')).toBeNull()
  })
})
