import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BillDetail } from './BillDetail'
import * as api from '../lib/api'
import { billHtmlToText } from '../../../shared/billHtmlToText'
import type { BillQuoteSource } from '../lib/billQuoteMatch'

// Bill quotes (#1347): the comment composer matches a paste against the bill
// text the panel has loaded, so the page hands the composer the bill's versions,
// newest first, with each one's text once the panel has loaded it. Nothing is
// fetched for it. Invented bill A100; the scaffolding is BillDetail.passageLinks.test.tsx's.

const routerMock = vi.hoisted(() => ({
  params: { billId: '42' } as Record<string, string | undefined>,
  location: { state: null as unknown, pathname: '/bills/42', hash: '', search: '' } as {
    state: unknown; pathname: string; hash: string; search: string
  },
  loaderData: null as unknown,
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
vi.mock('../lib/scrollUtils', () => ({ getScrollContainer: () => ({ scrollTo: vi.fn(), scrollTop: 0 }) }))
const composer = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }))
vi.mock('../components/RichTextEditor', () => ({
  RichTextEditor: (props: Record<string, unknown>) => {
    if (props.placeholder === 'Add a comment…') composer.props.push(props)
    return null
  },
}))
vi.mock('../components/PositionBadge', () => ({ PositionBadge: ({ position }: { position: string }) => <span>{position}</span> }))
vi.mock('../context/DemoContext', () => ({ useDemo: () => ({ demoLocked: false }) }))
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'u1', email: 'a@b.c', name: 'Alice', role: 'member', canVote: true }, loading: false }),
}))
vi.mock('../context/SidebarRefreshContext', () => ({ useSidebarRefresh: () => vi.fn() }))
vi.mock('../context/NotificationsContext', () => ({ useNotifications: () => ({ unreadCount: 0, notifications: [], refresh: vi.fn() }) }))
vi.mock('../hooks/usePolling', () => ({ usePolling: () => {} }))
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => {} }))

// ── Fixtures ────────────────────────────────────────────────────────────────

const A_HTML = '<!DOCTYPE html><html><body><p>A100. Section 1.</p><p>Each county shall have a drop box.</p><p>Boxes are emptied daily.</p></body></html>'
// S200's text differs from A100's: other front matter, and its passages are worded differently.
const S_HTML = '<!DOCTYPE html><html><body><p>S200. Section 1.</p><p>Front matter only S200 has.</p><p>Each county shall have one drop box, emptied daily.</p><p>Two employees empty each box.</p></body></html>'

function passageIn(html: string, text: string) {
  const t = billHtmlToText(html)
  const start = t.indexOf(text)
  if (start === -1) throw new Error('fixture')
  return { quoteAt: { start, end: start + text.length }, matched: text }
}

const SUMMARY = '- Requires a drop box in each county.\n- Boxes are emptied by two employees.\n- Something the text never says.'
const TEXT_A = { docId: '9001', type: 'Introduced', date: '2026-01-01', mime: 'text/html', stateLink: null, altStateLink: null }

const OWN_SOURCES = {
  billId: '42',
  document: TEXT_A,
  items: [
    { claim: 'Requires a drop box in each county.', status: 'exact', ...passageIn(A_HTML, 'Each county shall have a drop box.') },
    { claim: 'Boxes are emptied by two employees.', status: 'fuzzy', ...passageIn(A_HTML, 'Boxes are emptied daily.') },
    { claim: 'Something the text never says.', status: 'ungrounded' },
  ],
}
// Page 42 is A100, showing its own analysis.
const BILL = {
  id: '42', externalId: 'legiscan:100', billNumber: 'A100', title: 'Drop Boxes', state: 'RI', status: 'Introduced',
  statusDate: null, session: '2025-2026', sessionId: '1', sessionSlug: '2025-2026', yearStart: 2025, yearEnd: 2026,
  description: null, billType: null, body: null, currentBody: null, abstract: null, stateLink: null, stateUrl: null,
  url: null, legiscanUrl: null, committee: null, referrals: [],
  tenantSummary: SUMMARY, tags: [], relevanceScore: 7, priority: null, textR2Key: 'bills/100.html',
  sponsor: null, sponsorParty: null, sponsorUrl: null, coSponsors: [], lastAction: null, lastActionDate: null,
  history: [], voteSummary: [], subjects: [], relatedBillIds: [], companionBillIds: [],
  texts: [TEXT_A], calendar: [], supplements: [], amendments: [], customFieldValues: {},
  matchType: 'keyword' as const, isDraft: false, draftText: null,
  createdAt: '2025-01-01 00:00:00', updatedAt: '2025-01-01 00:00:00', centralSyncedAt: null,
  aiProcessedAt: '2026-01-01 10:00:00', aiSkipReason: null,
  analysisBillId: '42', analysisBillExternalId: 'legiscan:100', analysisBillNumber: 'A100',
  analysisAiProcessedAt: '2026-01-01 10:00:00', analysisAiSkipReason: null, analysisTextStatus: 'in_r2',
  claimLinksEnabled: true, claimSources: OWN_SOURCES,
  lastAiTextDocId: null, textStatus: 'in_r2' as const, myVote: null, myNote: null, priorityMeta: null, position: null,
  voteCounts: { support: 0, oppose: 0, neutral: 0, total: 0 }, memberVotes: [], comments: [], commentsTotal: 0,
}

const CONFIG = { associationName: 'Test Assoc', positionVocabulary: ['support', 'oppose', 'neutral'], states: ['RI'], instanceDomains: {}, orgNoun: 'association' }

let fetched: string[]
function setup(page: Record<string, unknown> = {}) {
  const bill = { ...BILL, ...page }
  routerMock.loaderData = bill
  vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
    if (path.startsWith('/bills/')) return bill as never
    if (path === '/config') return { ...CONFIG } as never
    if (path === '/config/custom-fields') return [] as never
    if (path === '/roles' || path === '/users') return [] as never
    return {} as never
  })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input)
    fetched.push(url)
    if (url === '/api/bills/42/text/9101') return new Response('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF', { status: 200, headers: { 'Content-Type': 'text/html' } })
    const html = url === '/api/bills/42/text/9001' ? A_HTML : url === '/api/bills/s200/text/9002' ? S_HTML : null
    if (html !== null) return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return render(<MemoryRouter><BillDetail /></MemoryRouter>)
}

const TEXT_A2 = { docId: '9003', type: 'Amended', date: '2026-01-05', mime: 'text/html', stateLink: null, altStateLink: null }
const PDF_A = { docId: '9101', type: 'Printed', date: '2026-01-03', mime: 'application/pdf', stateLink: null, altStateLink: null }

beforeEach(() => {
  vi.restoreAllMocks()
  composer.props.length = 0
  routerMock.params = { billId: '42' }
  routerMock.location = { state: null, pathname: '/bills/42', hash: '', search: '' }
  fetched = []
  URL.createObjectURL = vi.fn(() => 'blob:test/1')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => { vi.restoreAllMocks() })

const latestSource = () => (composer.props[composer.props.length - 1].billQuoteSource as () => BillQuoteSource | null)()

describe('the composer\'s bill quote source', () => {
  it('lists the bill\'s versions newest first, HTML with no text before the panel loads any, and a PDF that is not read left bare (#1348)', async () => {
    setup({ texts: [TEXT_A2, PDF_A, TEXT_A] })
    await waitFor(() => expect(composer.props.length).toBeGreaterThan(0))
    expect(latestSource()).toEqual({
      billNumber: 'A100',
      versions: [
        { docId: '9003', label: 'Amended', html: null },
        { docId: '9101', label: 'Printed', html: null },
        { docId: '9001', label: 'Introduced', html: null },
      ],
    })
  })

  it('carries a version\'s text once the bill text panel has loaded it', async () => {
    routerMock.location = { state: null, pathname: '/bills/42', hash: '#text-9001', search: '' }
    setup()
    await waitFor(() => expect(screen.getByTitle('Bill text')).toBeInTheDocument(), { timeout: 3000 })
    await waitFor(() => expect(latestSource()?.versions[0]).toEqual({ docId: '9001', label: 'Introduced', html: A_HTML }))
  })

  it('fetches nothing of its own: only the panel\'s request for the text it shows', async () => {
    routerMock.location = { state: null, pathname: '/bills/42', hash: '#text-9001', search: '' }
    setup()
    await waitFor(() => expect(latestSource()?.versions[0].html).toBe(A_HTML), { timeout: 3000 })
    latestSource()
    expect(fetched.filter(u => u.includes('/text/'))).toEqual(['/api/bills/42/text/9001'])
  })
})

describe('opening a PDF bill quote (#1348)', () => {
  it('opens the PDF at the quote\'s page, with the quoted text in the box above it', async () => {
    routerMock.location = { state: { billQuote: { text: 'Each county shall have a drop box.' } }, pathname: '/bills/42', hash: '#text-9101:p3', search: '' }
    setup({ texts: [PDF_A] })
    const frame = await screen.findByTitle('Bill text', undefined, { timeout: 3000 })
    expect(frame.getAttribute('src')).toBe('blob:test/1#page=3')
    const box = screen.getByRole('group', { name: /quote behind the claim/i })
    expect(box.textContent).toContain('Page 3')
    expect(box.textContent).toContain('Each county shall have a drop box.')
  })

  it('opens the PDF at the page with no quote box when the link has no quote, as a copied link does', async () => {
    routerMock.location = { state: null, pathname: '/bills/42', hash: '#text-9101:p3', search: '' }
    setup({ texts: [PDF_A] })
    const frame = await screen.findByTitle('Bill text', undefined, { timeout: 3000 })
    expect(frame.getAttribute('src')).toBe('blob:test/1#page=3')
    expect(screen.queryByRole('group', { name: /quote behind the claim/i })).toBeNull()
  })

  it('shows no quote that is not text, or is far too long to be one', async () => {
    routerMock.location = { state: { billQuote: { text: 42 } }, pathname: '/bills/42', hash: '#text-9101:p3', search: '' }
    setup({ texts: [PDF_A] })
    await screen.findByTitle('Bill text', undefined, { timeout: 3000 })
    expect(screen.queryByRole('group', { name: /quote behind the claim/i })).toBeNull()
  })
})

describe('which PDFs the composer may read (#1348)', () => {
  const PDF_B = { docId: '9102', type: 'Enrolled', date: '2026-01-04', mime: 'application/pdf', stateLink: null, altStateLink: null }
  const PDF_C = { docId: '9103', type: 'Engrossed', date: '2026-01-02', mime: 'application/pdf', stateLink: null, altStateLink: null }

  it('offers the newest version when it is a PDF, and no older PDF the panel is not showing', async () => {
    setup({ texts: [PDF_B, PDF_A, PDF_C, TEXT_A] })
    await waitFor(() => expect(composer.props.length).toBeGreaterThan(0))
    const versions = latestSource()!.versions
    expect(versions.map(v => [v.docId, v.pdf !== undefined])).toEqual([['9102', true], ['9101', false], ['9103', false], ['9001', false]])
    expect(versions[0].pdf).toEqual({ url: '/api/bills/42/text/9102' })
  })

  it('offers no PDF when the newest version is HTML and the panel shows that', async () => {
    setup({ texts: [TEXT_A2, PDF_A, TEXT_A] })
    await waitFor(() => expect(composer.props.length).toBeGreaterThan(0))
    expect(latestSource()!.versions.some(v => v.pdf)).toBe(false)
  })

  it('offers the PDF the panel shows as well as the newest PDF', async () => {
    routerMock.location = { state: null, pathname: '/bills/42', hash: '#text-9103', search: '' }
    setup({ texts: [PDF_B, PDF_A, PDF_C, TEXT_A] })
    await waitFor(() => expect(latestSource()!.versions.filter(v => v.pdf).map(v => v.docId)).toEqual(['9102', '9103']), { timeout: 3000 })
  })

  it('still offers the PDF the panel shows after the page moves to another bill', async () => {
    const PDF_X = { docId: '9201', type: 'Printed', date: '2026-01-03', mime: 'application/pdf', stateLink: null, altStateLink: null }
    const PDF_Y = { docId: '9202', type: 'Enrolled', date: '2026-01-04', mime: 'application/pdf', stateLink: null, altStateLink: null }
    const PDF_Z = { docId: '9203', type: 'Engrossed', date: '2026-01-02', mime: 'application/pdf', stateLink: null, altStateLink: null }
    const first = setup({ texts: [PDF_B, PDF_A] })
    await waitFor(() => expect(composer.props.length).toBeGreaterThan(0))
    // The next bill: its newest PDF is another, and the panel opens on the older one by the hash.
    const next = { ...BILL, id: '43', billNumber: 'A101', claimSources: null, texts: [PDF_Y, PDF_X, PDF_Z] }
    routerMock.params = { billId: '43' }
    routerMock.loaderData = next
    routerMock.location = { state: null, pathname: '/bills/43', hash: '#text-9203', search: '' }
    first.rerender(<MemoryRouter><BillDetail key="same" /></MemoryRouter>)
    await waitFor(() => expect(latestSource()?.versions.some(v => v.docId === '9202')).toBe(true), { timeout: 3000 })
    await waitFor(() => expect(latestSource()!.versions.filter(v => v.pdf).map(v => v.docId)).toEqual(['9202', '9203']), { timeout: 3000 })
  })
})

describe('a posted bill quote on the bill page', () => {
  const quote = (bill: string) => `<blockquote data-doc-id="9001" data-start="5" data-end="40" data-bill="${bill}" data-version="Introduced"><p>${bill}, Introduced</p><p>Each county shall have a drop box.</p></blockquote>`
  const comment = (id: string, content: string) => ({
    id, userId: 'u2', userName: 'Bo', userTitle: null, content, createdAt: '2026-01-02 10:00:00', updatedAt: '2026-01-02 10:00:00', attachments: [], reactions: [],
  })

  it('drops the bill number from the header of its own bill\'s quote, and shows the chip for another bill\'s', async () => {
    setup({ comments: [comment('c1', quote('A100')), comment('c2', quote('S200'))], commentsTotal: 2 })
    await waitFor(() => expect(screen.getAllByText(/^From the bill text/)).toHaveLength(2))
    const [own, other] = screen.getAllByText(/^From the bill text/)
    expect(own.textContent).toBe('From the bill text (Introduced)')
    expect(other.textContent).toBe('From the bill text of S200 (Introduced)')
    expect(other.querySelector('[data-bill-chip]')!.textContent).toBe('S200')
  })
})
