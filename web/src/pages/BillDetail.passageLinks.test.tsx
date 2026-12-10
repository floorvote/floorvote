import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { BillDetail } from './BillDetail'
import * as api from '../lib/api'
import { billHtmlToText } from '../../../shared/billHtmlToText'
import { PASSAGE_ID } from '../lib/claimLinks'

// Passage deep links (#1129). Each summary citation's href names its document
// and passage, #text-{docId}:{start}-{end} (or :p{page} for a PDF), so the link
// works wherever it is pasted: arriving on the bill page with that hash opens
// the bill text on that document with the passage highlighted, derived from the
// offsets alone. Invented bills A100 and S200; the scaffolding is
// BillDetail.claimLinks.test.tsx's.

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
vi.mock('../components/RichTextEditor', () => ({ RichTextEditor: () => null }))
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
const DOC_S = { docId: '9002', type: 'Engrossed', date: '2026-01-02', mime: 'text/html', stateLink: null, altStateLink: null }

const OWN_SOURCES = {
  billId: '42',
  document: TEXT_A,
  items: [
    { claim: 'Requires a drop box in each county.', status: 'exact', ...passageIn(A_HTML, 'Each county shall have a drop box.') },
    { claim: 'Boxes are emptied by two employees.', status: 'fuzzy', ...passageIn(A_HTML, 'Boxes are emptied daily.') },
    { claim: 'Something the text never says.', status: 'ungrounded' },
  ],
}
const S_SOURCES = {
  billId: 's200',
  document: DOC_S,
  items: [
    { claim: 'Requires a drop box in each county.', status: 'normalized', ...passageIn(S_HTML, 'Each county shall have one drop box, emptied daily.') },
    { claim: 'Boxes are emptied by two employees.', status: 'anchored', ...passageIn(S_HTML, 'Two employees empty each box.') },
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

// Page 42 is A100, a pulled companion: the group shows S200's analysis.
const BORROWED = {
  matchType: null, aiProcessedAt: '2026-01-03 10:00:00',
  analysisBillId: 's200', analysisBillExternalId: 'legiscan:200', analysisBillNumber: 'S200',
  analysisAiProcessedAt: '2026-01-02 10:00:00', claimSources: S_SOURCES,
}

const CONFIG = { associationName: 'Test Assoc', positionVocabulary: ['support', 'oppose', 'neutral'], states: ['RI'], instanceDomains: {}, orgNoun: 'association' }

let fetched: string[]
let blobs: Blob[]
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

const summaryBox = async () => {
  await screen.findByText('AI Summary')
  return document.querySelector('.markdown-summary') as HTMLElement
}
const claimLink = (name: string) => screen.findByRole('link', { name })
const passageFrame = async () => {
  await waitFor(() => expect((screen.getByTitle(/^Bill text/) as HTMLIFrameElement).title).toMatch(/passage highlighted/), { timeout: 3000 })
  return screen.getByTitle(/^Bill text/) as HTMLIFrameElement
}
const highlighted = async () => {
  const doc = new DOMParser().parseFromString(((screen.getByTitle(/passage highlighted/) as HTMLIFrameElement).getAttribute('srcdoc') ?? ''), 'text/html')
  return doc.getElementById(PASSAGE_ID)?.textContent ?? null
}

beforeEach(() => {
  vi.restoreAllMocks()
  routerMock.params = { billId: '42' }
  routerMock.location = { state: null, pathname: '/bills/42', hash: '', search: '' }
  fetched = []
  blobs = []
  URL.createObjectURL = vi.fn((b: Blob | MediaSource) => { blobs.push(b as Blob); return `blob:test/${blobs.length}` })
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const at = (hash: string) => { routerMock.location = { state: null, pathname: '/bills/42', hash, search: '' } }
const PDF_A = { docId: '9101', type: 'Printed', date: '2026-01-03', mime: 'application/pdf', stateLink: null, altStateLink: null }
const range = (html: string, text: string) => { const p = passageIn(html, text).quoteAt; return `${p.start}-${p.end}` }
const plainFrame = async () => {
  await waitFor(() => expect(screen.getByTitle('Bill text')).toBeInTheDocument(), { timeout: 3000 })
  return screen.getByTitle('Bill text') as HTMLIFrameElement
}

describe('the summary citation href', () => {
  it('names the document and the passage\'s offsets, not a placeholder', async () => {
    setup()
    const link = await claimLink('Requires a drop box in each county.')
    expect(link.getAttribute('href')).toBe(`#text-9001:${range(A_HTML, 'Each county shall have a drop box.')}`)
  })

  it('names the analyzed member\'s document on a companion\'s page', async () => {
    setup(BORROWED)
    const link = await claimLink('Boxes are emptied by two employees.')
    expect(link.getAttribute('href')).toBe(`#text-9002:${range(S_HTML, 'Two employees empty each box.')}`)
  })

  it('leaves a click in the summary in place: same passage, no navigation', async () => {
    const user = userEvent.setup()
    setup()
    const link = await claimLink('Requires a drop box in each county.')
    const click = fireEvent.click(link)
    expect(click).toBe(false) // default prevented: the browser never follows the href
    await user.click(link)
    await passageFrame()
    expect(await highlighted()).toBe('Each county shall have a drop box.')
  })
})

describe('arriving with a passage deep link', () => {
  it('opens the bill text with the passage highlighted', async () => {
    at(`#text-9001:${range(A_HTML, 'Boxes are emptied daily.')}`)
    setup()
    await passageFrame()
    expect(fetched).toContain('/api/bills/42/text/9001')
    expect(await highlighted()).toBe('Boxes are emptied daily.')
  })

  it('highlights the same passage after a re-analysis replaced the claim sources', async () => {
    at(`#text-9001:${range(A_HTML, 'Each county shall have a drop box.')}`)
    setup({ claimSources: { ...OWN_SOURCES, items: [{ claim: 'Something else entirely.', status: 'ungrounded' }] } })
    await passageFrame()
    expect(await highlighted()).toBe('Each county shall have a drop box.')
  })

  it('opens another member\'s document on a companion\'s page', async () => {
    at(`#text-9002:${range(S_HTML, 'Two employees empty each box.')}`)
    setup(BORROWED)
    await passageFrame()
    expect(fetched).toContain('/api/bills/s200/text/9002')
    expect(fetched.filter(u => u.startsWith('/api/bills/42/text/'))).toEqual([])
    expect(await highlighted()).toBe('Two employees empty each box.')
  })

  it('opens the bill text with no highlight for a range that does not fit', async () => {
    at('#text-9001:5000-5010')
    setup()
    const f = await plainFrame()
    await waitFor(() => expect(fetched).toContain('/api/bills/42/text/9001'))
    expect(f.getAttribute('srcdoc') ?? '').not.toContain(PASSAGE_ID)
    expect(screen.queryByText(/Couldn't find the passage/)).toBeNull()
  })

  it('opens the bill text with no highlight for a malformed range', async () => {
    at('#text-9001:20-5')
    setup()
    const f = await plainFrame()
    await waitFor(() => expect(f.getAttribute('srcdoc') ?? '').toContain('drop box'))
    expect(f.getAttribute('srcdoc')).not.toContain(PASSAGE_ID)
  })

  it('opens the bill text with no highlight and no error for a document the bill does not have', async () => {
    at('#text-7777:0-10')
    setup()
    await summaryBox()
    expect(screen.queryByTitle(/passage highlighted/)).toBeNull()
  })

  it('opens a PDF at the cited page', async () => {
    at('#text-9101:p3')
    setup({ texts: [TEXT_A, PDF_A] })
    await waitFor(() => expect((screen.queryByTitle('Bill text') as HTMLIFrameElement | null)?.getAttribute('src')).toBe('blob:test/1#page=3'), { timeout: 3000 })
    expect(fetched).toContain('/api/bills/42/text/9101')
    // A page link carries no quote, so there is no quote box.
    expect(screen.queryByRole('group', { name: /quote behind the claim/i })).toBeNull()
  })
})
