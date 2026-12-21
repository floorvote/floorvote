import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { clearDb, seedUser, seedBill, seedSession, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig, bills, users } from '../../src/db/schema'
import { buildViewSections } from '../../src/lib/digestViews'
import { runDigest } from '../../src/lib/digest'
import { processCentralNotification, processQueue } from '../../src/queue/processor'
import { processBill } from '../../src/lib/llm'
import { mail, resetMail } from '../mail'
import type { TenantQueueMessage } from '../../src/types'

// #1222: a saved view's "New in view" announces a keyword-matched bill when its first analysis lands
// (bills.new_match_at), not when the bill was stored (bills.created_at). An unanalyzed keyword bill is
// not new yet. Every other bill (manual adds, companions, untracked bills) keeps created_at.
// Seams: the view news itself (buildViewSections over real D1), the processor storing and analyzing a
// bill across windows, and the digest job for daily and weekly cadence.

vi.mock('../../src/lib/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/llm')>()
  return { ...actual, processBill: vi.fn() }
})
vi.mock('../../src/lib/email', async (importOriginal) =>
  (await import('../mail')).withFakeSender(await importOriginal<typeof import('../../src/lib/email')>()))

const db = () => getDb(env.DB)

// Three fixed, back-to-back digest windows: (W0, W1], (W1, W2], (W2, W3].
const W0 = '2026-06-08 08:00:00'
const W1 = '2026-06-09 08:00:00'
const W2 = '2026-06-10 08:00:00'
const W3 = '2026-06-11 08:00:00'
const IN_1 = '2026-06-08 20:00:00'
const IN_2 = '2026-06-09 20:00:00'
const IN_3 = '2026-06-10 20:00:00'

let ada: string

async function makeView(id: string, query: string) {
  await env.DB.prepare('INSERT INTO saved_views (id, name, query, slug, created_by, display_order) VALUES (?, ?, ?, ?, ?, 0)')
    .bind(id, `View ${id}`, query, id, ada).run()
  await env.DB.prepare('INSERT INTO saved_view_subscriptions (user_id, view_id) VALUES (?, ?)').bind(ada, id).run()
}

/** The bills a view lists as new for Ada in the window (since, now], by bill number, with their summaries. */
async function newIn(viewId: string, since: string, now: string): Promise<Array<{ billNumber: string; summary: string | null }>> {
  const sections = await buildViewSections(env, db(), { userIds: [ada], since, now, shownKeys: () => new Set() })
  const section = (sections.get(ada) ?? []).find(s => s.viewId === viewId)
  return (section?.newBills ?? []).map(b => ({ billNumber: b.billNumber, summary: b.summary ?? null })).sort((a, b) => a.billNumber.localeCompare(b.billNumber))
}
const numbersIn = async (viewId: string, since: string, now: string) => (await newIn(viewId, since, now)).map(b => b.billNumber)

/**
 * A bill seeded with a fixed stored time, stamped new in views as the processor stamps it: a keyword match when its
 * analysis landed (newMatchAt here), any other bill when stored. `viewNewAt` overrides.
 */
async function bill(over: Parameters<typeof seedBill>[0] & { createdAt: string }) {
  const { createdAt, ...rest } = over
  const keyword = !('matchType' in over) || over.matchType === 'keyword'
  const viewNewAt = 'viewNewAt' in over ? over.viewNewAt : keyword ? (over.newMatchAt ?? null) : createdAt
  const id = await seedBill({ state: 'RI', session: '2026', ...rest, viewNewAt })
  await db().update(bills).set({ createdAt }).where(eq(bills.id, id))
  return id
}

describe('view news: a keyword bill is new when its first analysis lands', () => {
  beforeEach(async () => {
    await clearDb()
    ada = await seedUser({ email: 'ada@example.com', role: 'member' })
    await makeView('v-all', 'state=RI')
  })

  it('lists a keyword bill stored unanalyzed in one window in the next, where it is analyzed, with its summary, and not in the first', async () => {
    const id = await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: IN_1 })
    expect(await numbersIn('v-all', W0, W1)).toEqual([])

    await db().update(bills).set({ newMatchAt: IN_2, viewNewAt: IN_2, aiProcessedAt: IN_2, tenantSummary: 'Moves the filing deadline' }).where(eq(bills.id, id))
    expect(await newIn('v-all', W1, W2)).toEqual([{ billNumber: 'H 101', summary: 'Moves the filing deadline' }])
    expect(await numbersIn('v-all', W0, W1)).toEqual([])
  })

  it('does not list a keyword bill that has never been analyzed, in any window', async () => {
    await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: IN_1 })
    expect(await numbersIn('v-all', W0, W1)).toEqual([])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
    expect(await numbersIn('v-all', W2, W3)).toEqual([])
  })

  it('lists a keyword bill analyzed on its first delivery once, in its first window', async () => {
    await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: IN_1, newMatchAt: IN_1, tenantSummary: 'Moves the filing deadline' })
    expect(await newIn('v-all', W0, W1)).toEqual([{ billNumber: 'H 101', summary: 'Moves the filing deadline' }])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
  })

  it('lists a manually added bill by when it was stored, analyzed or not', async () => {
    await bill({ billNumber: 'H 101', matchType: 'manual', createdAt: IN_1 })
    expect(await numbersIn('v-all', W0, W1)).toEqual(['H 101'])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
  })

  it('lists an untracked bill by when it was stored', async () => {
    await bill({ billNumber: 'H 101', matchType: null, createdAt: IN_1 })
    expect(await numbersIn('v-all', W0, W1)).toEqual(['H 101'])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
  })

  it('lists a companion pulled in through its group by when it was stored', async () => {
    const lead = await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: IN_1, newMatchAt: IN_1 })
    const companion = await bill({ billNumber: 'S 201', matchType: null, createdAt: IN_2 })
    await db().update(bills).set({ groupKey: lead }).where(eq(bills.id, lead))
    await db().update(bills).set({ groupKey: lead }).where(eq(bills.id, companion))
    expect(await numbersIn('v-all', W0, W1)).toEqual(['H 101'])
    expect(await numbersIn('v-all', W1, W2)).toEqual(['S 201'])
  })

  it('lists a bill once that was keyword-matched and analyzed, then manually added, in its analysis window', async () => {
    // Protected or promoted to manual after its analysis stamped it: the stamp stays.
    await bill({ billNumber: 'H 101', matchType: 'manual', createdAt: IN_1, newMatchAt: IN_2, viewNewAt: IN_2 })
    expect(await numbersIn('v-all', W0, W1)).toEqual([])
    expect(await numbersIn('v-all', W1, W2)).toEqual(['H 101'])
    expect(await numbersIn('v-all', W2, W3)).toEqual([])
  })

  it('counts a keyword bill analyzed exactly at a window\'s end in that window, not the next', async () => {
    await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: IN_1, newMatchAt: W2 })
    expect(await numbersIn('v-all', W1, W2)).toEqual(['H 101'])
    expect(await numbersIn('v-all', W2, W3)).toEqual([])
  })

  it('counts a keyword bill analyzed exactly at a window\'s start in the window before', async () => {
    await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: IN_1, newMatchAt: W1 })
    expect(await numbersIn('v-all', W0, W1)).toEqual(['H 101'])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
  })

  it('lists a bill in a tag-filtered view in the window its analysis assigns the tag', async () => {
    await makeView('v-tag', 'state=RI&tag=Elections')
    const id = await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: IN_1 })
    expect(await numbersIn('v-tag', W0, W1)).toEqual([])

    await db().update(bills).set({ newMatchAt: IN_2, viewNewAt: IN_2, aiProcessedAt: IN_2, tags: JSON.stringify(['Elections']), tenantSummary: 'Changes voter rolls' }).where(eq(bills.id, id))
    expect(await newIn('v-tag', W1, W2)).toEqual([{ billNumber: 'H 101', summary: 'Changes voter rolls' }])
  })

  it('lists a bill in a view with a relevance floor in the window its analysis scores it above the floor', async () => {
    await makeView('v-rel', 'state=RI&minRelevance=7')
    const id = await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: IN_1 })
    await bill({ billNumber: 'H 102', matchType: 'keyword', createdAt: IN_1, newMatchAt: IN_2, relevanceScore: 3 })
    expect(await numbersIn('v-rel', W0, W1)).toEqual([])

    await db().update(bills).set({ newMatchAt: IN_2, viewNewAt: IN_2, aiProcessedAt: IN_2, relevanceScore: 8 }).where(eq(bills.id, id))
    expect(await numbersIn('v-rel', W1, W2)).toEqual(['H 101'])
  })
})

// ── Through the processor: the bill is stored, then analyzed, as deliveries arrive ──
// The clock is pinned inside each window in turn, so the processor's own stamps land where the test says.

const BILL_ID = 'ocd-bill/test-uuid-00000000-1222'
const centralBill = (over: Record<string, unknown> = {}) => ({
  billId: BILL_ID, sessionId: 'ri:2026', state: 'RI', number: 'HB 100', title: 'Election Administration Act',
  abstract: 'An act relating to election administration', status: 'introduced', statusDate: '2026-01-01',
  updatedAt: '2026-01-10T12:00:00Z', stateUrl: 'https://example.test/HB100', textHash: 'hash-abc123',
  textR2Key: 'bills/x/ver-001.html', providerData: null,
  texts: [{ docId: 'ver-uuid-001', note: 'Introduced', date: '2026-01-01', links: [{ url: 'https://example.test/HB100.html', mediaType: 'text/html' }] }],
  documents: [], actions: [], sponsors: [], votes: [], relatedBills: [], ...over,
})
const NEW_MATCH: TenantQueueMessage = { tenantId: 'test-org', billId: BILL_ID, matchType: 'keyword', matchProvenance: 'routine' }
const SHED = () => Object.assign(new Error('This model is currently experiencing high demand.'), { status: 503 })
const ANALYSIS = { summary: 'Changes absentee ballot handling', tags: ['Elections'], relevanceScore: 8 }
const at = (dbTime: string) => vi.setSystemTime(new Date(`${dbTime.replace(' ', 'T')}Z`))

function procEnv() {
  return {
    ...env, TENANT_ID: 'test-org', CENTRAL_API_URL: 'https://central.test',
    BILL_QUEUE: { send: async () => {}, sendBatch: async () => {} },
  } as never
}
/** One delivery through the queue consumer, as the queue hands it over. */
async function deliver(body: TenantQueueMessage, attempts = 1) {
  await processQueue([{ body, attempts, ack: () => {}, retry: () => {} } as never], procEnv(), db())
}
function serve(bill: ReturnType<typeof centralBill>) {
  stubFetch(url => url.includes('/text') ? Response.json({ type: 'html', content: '<p>Bill text</p>' }) : Response.json(bill))
}
const stored = async () => (await db().select().from(bills).where(eq(bills.externalId, BILL_ID)).get())!

describe('view news through the processor', () => {
  beforeEach(async () => {
    await clearDb()
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    at(IN_1)
    ada = await seedUser({ email: 'ada@example.com', role: 'member' })
    await makeView('v-all', 'state=RI')
    await makeView('v-tag', 'state=RI&tag=Elections')
    await makeView('v-rel', 'state=RI&minRelevance=7')
    await db().insert(associationConfig).values([
      { key: 'keywords', value: JSON.stringify(['election']) },
      { key: 'tag_taxonomy', value: JSON.stringify([{ name: 'Elections' }]) },
    ])
    serve(centralBill())
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('announces a new bill whose first analysis is shed in the window the retry analyzes it, in every matching view, and not before', async () => {
    vi.mocked(processBill).mockRejectedValue(SHED())
    await deliver(NEW_MATCH, 1)
    const first = await stored()
    expect(first.aiProcessedAt).toBeNull()
    expect(first.newMatchAt).toBeNull()
    for (const view of ['v-all', 'v-tag', 'v-rel']) expect(await numbersIn(view, W0, W1)).toEqual([])

    at(IN_2)
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as never)
    await deliver(NEW_MATCH, 2)

    for (const view of ['v-all', 'v-tag', 'v-rel']) {
      expect(await newIn(view, W1, W2)).toEqual([{ billNumber: 'HB 100', summary: ANALYSIS.summary }])
    }
    expect(await numbersIn('v-all', W0, W1)).toEqual([])
  })

  it('announces a bill whose analysis fails, then succeeds two windows later, in that window only', async () => {
    vi.mocked(processBill).mockRejectedValue(new Error('upstream 500'))
    await processCentralNotification(NEW_MATCH, procEnv(), db())
    expect((await stored()).aiError).not.toBeNull()

    at(IN_2)
    await processCentralNotification({ ...NEW_MATCH, forceAI: true }, procEnv(), db())
    expect((await stored()).newMatchAt).toBeNull()

    at(IN_3)
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as never)
    await processCentralNotification({ ...NEW_MATCH, forceAI: true }, procEnv(), db())

    expect(await numbersIn('v-all', W0, W1)).toEqual([])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
    expect(await newIn('v-all', W2, W3)).toEqual([{ billNumber: 'HB 100', summary: ANALYSIS.summary }])
    expect(await numbersIn('v-tag', W2, W3)).toEqual(['HB 100'])
    expect(await numbersIn('v-rel', W2, W3)).toEqual(['HB 100'])
  })

  it('does not announce a bill again when a later analysis rewrites its summary', async () => {
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as never)
    await processCentralNotification(NEW_MATCH, procEnv(), db())
    const matchedAt = (await stored()).newMatchAt
    expect(await numbersIn('v-all', W0, W1)).toEqual(['HB 100'])

    at(IN_2)
    vi.mocked(processBill).mockResolvedValue({ summary: 'A rewritten summary', tags: ['Elections'], relevanceScore: 9 } as never)
    serve(centralBill({ updatedAt: '2026-01-12T12:00:00Z', textHash: 'hash-new' }))
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID }, procEnv(), db())
    at(IN_3)
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, forceAI: true }, procEnv(), db())

    const row = await stored()
    expect(row.tenantSummary).toBe('A rewritten summary')
    expect(row.newMatchAt).toBe(matchedAt)
    for (const view of ['v-all', 'v-tag', 'v-rel']) {
      expect(await numbersIn(view, W1, W2)).toEqual([])
      expect(await numbersIn(view, W2, W3)).toEqual([])
    }
  })

  it('announces a keyword bill whose analysis is permanently skipped once, in the window the skip is recorded', async () => {
    vi.mocked(processBill).mockRejectedValue(new Error('upstream 500'))
    await processCentralNotification(NEW_MATCH, procEnv(), db())
    at(IN_2)
    vi.mocked(processBill).mockRejectedValue(Object.assign(new Error('The document has no pages.'), { status: 400 }))
    await processCentralNotification({ ...NEW_MATCH, forceAI: true }, procEnv(), db())
    const row = await stored()
    expect(row.aiSkipReason).toBe('unreadable_document')
    expect(row.newMatchAt).toBeNull()
    at(IN_3)
    await processCentralNotification({ ...NEW_MATCH, forceAI: true }, procEnv(), db())
    expect(await numbersIn('v-all', W0, W1)).toEqual([])
    expect(await numbersIn('v-all', W1, W2)).toEqual(['HB 100'])
    expect(await numbersIn('v-all', W2, W3)).toEqual([])
  })

  it('announces a skipped bill once, in the skip window, when a later text is analyzed', async () => {
    vi.mocked(processBill).mockRejectedValue(Object.assign(new Error('The document has no pages.'), { status: 400 }))
    await processCentralNotification(NEW_MATCH, procEnv(), db())
    expect((await stored()).aiSkipReason).toBe('unreadable_document')

    at(IN_2)
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as never)
    serve(centralBill({ updatedAt: '2026-01-12T12:00:00Z', textHash: 'hash-new' }))
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID }, procEnv(), db())
    expect((await stored()).tenantSummary).toBe(ANALYSIS.summary)

    expect(await numbersIn('v-all', W0, W1)).toEqual(['HB 100'])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
  })

  it('announces an untracked bill once, when stored, though it keyword-matches later', async () => {
    await db().update(associationConfig).set({ value: JSON.stringify(['zoning']) }).where(eq(associationConfig.key, 'keywords'))
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID }, procEnv(), db())
    expect((await stored()).matchType).toBeNull()

    at(IN_2)
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as never)
    serve(centralBill({ updatedAt: '2026-01-12T12:00:00Z' }))
    await processCentralNotification(NEW_MATCH, procEnv(), db())
    const row = await stored()
    expect(row.matchType).toBe('keyword')
    expect(row.newMatchAt).not.toBeNull()

    expect(await numbersIn('v-all', W0, W1)).toEqual(['HB 100'])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
  })

  it('announces a bill analyzed before it matched once, when stored, though it keyword-matches later with no new analysis', async () => {
    // A companion pulled in through its group is analyzed without matching. When it later matches with its text
    // unchanged, the model doesn't run again and the match is recorded from the earlier analysis (priorMatchEvent).
    await db().update(associationConfig).set({ value: JSON.stringify(['zoning']) }).where(eq(associationConfig.key, 'keywords'))
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as never)
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, forceAI: true }, procEnv(), db())
    const before = await stored()
    expect(before.matchType).toBeNull()
    expect(before.aiProcessedAt).not.toBeNull()
    expect(processBill).toHaveBeenCalledTimes(1)

    at(IN_2)
    serve(centralBill({ updatedAt: '2026-01-12T12:00:00Z' }))
    await processCentralNotification(NEW_MATCH, procEnv(), db())
    const row = await stored()
    expect(row.matchType).toBe('keyword')
    expect(row.newMatchAt).not.toBeNull()
    expect(processBill).toHaveBeenCalledTimes(1)

    expect(await numbersIn('v-all', W0, W1)).toEqual(['HB 100'])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
  })

  it('announces a manually added bill once, when stored, though central later sends it as a keyword match', async () => {
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as never)
    await processCentralNotification({ tenantId: 'test-org', billId: BILL_ID, matchType: 'manual' }, procEnv(), db())
    expect((await stored()).matchType).toBe('manual')

    at(IN_2)
    serve(centralBill({ updatedAt: '2026-01-12T12:00:00Z', textHash: 'hash-new' }))
    await processCentralNotification(NEW_MATCH, procEnv(), db())
    expect((await stored()).matchType).toBe('manual')

    expect(await numbersIn('v-all', W0, W1)).toEqual(['HB 100'])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
  })

  it('stamps the bill new when its analysis commits, so one that started before a digest and lands after it is in the next window', async () => {
    at('2026-06-09 07:59:58')
    vi.mocked(processBill).mockImplementation(async () => { at('2026-06-09 08:00:03'); return ANALYSIS as never })
    await processCentralNotification(NEW_MATCH, procEnv(), db())
    expect(await numbersIn('v-all', W0, W1)).toEqual([])
    expect(await newIn('v-all', W1, W2)).toEqual([{ billNumber: 'HB 100', summary: ANALYSIS.summary }])
  })

  it('announces a keyword bill analyzed on its first delivery in that window only', async () => {
    vi.mocked(processBill).mockResolvedValue(ANALYSIS as never)
    await processCentralNotification(NEW_MATCH, procEnv(), db())
    expect(await newIn('v-all', W0, W1)).toEqual([{ billNumber: 'HB 100', summary: ANALYSIS.summary }])
    expect(await numbersIn('v-all', W1, W2)).toEqual([])
  })
})

// ── Through the digest job, for each cadence ──

const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
const hoursAgo = (h: number) => fmt(Date.now() - h * 3600_000)

describe('view news in daily and weekly digests', () => {
  const daysAgo = (d: number) => fmt(Date.now() - d * 86400_000)
  const sent = () => mail.sent() as Array<{ to: string[]; subject: string; html: string }>
  const textOf = (addr: string) => sent().filter(m => m.to[0] === addr).map(m => m.html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')).join('\n')
  async function setStamp(key: string, value: string) {
    await db().insert(associationConfig).values({ key, value }).onConflictDoUpdate({ target: associationConfig.key, set: { value } })
  }
  async function subscriber(email: string, weeklyDay: number | null) {
    const id = await seedUser({ email, role: 'member', emailDigestMatchesEnabled: false })
    await db().update(users).set({ emailDigestWeeklyDay: weeklyDay }).where(eq(users.id, id))
    await seedSession(id)
    await env.DB.prepare('INSERT INTO saved_view_subscriptions (user_id, view_id) VALUES (?, ?)').bind(id, 'v-all').run()
    return id
  }

  beforeEach(async () => {
    await clearDb()
    resetMail()
    mail.sendBatch.mockResolvedValue({ sent: 1, failed: 0, skipped: 0, results: [] })
    ada = await seedUser({ email: 'owner@example.com', role: 'admin', emailDigestEnabled: false })
    await env.DB.prepare('INSERT INTO saved_views (id, name, query, slug, created_by, display_order) VALUES (?, ?, ?, ?, ?, 0)')
      .bind('v-all', 'Everything', 'state=RI', 'everything', ada).run()
  })

  it('gives a daily reader a keyword bill stored days ago and analyzed today, with its summary', async () => {
    await setStamp('last_digest_at', daysAgo(1))
    await subscriber('daily@example.com', null)
    await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: daysAgo(3), newMatchAt: hoursAgo(2), tenantSummary: 'Moves the filing deadline' })
    await bill({ billNumber: 'H 102', matchType: 'keyword', createdAt: hoursAgo(2) })

    await runDigest(env as never, db())

    const t = textOf('daily@example.com')
    expect(t).toContain('H 101')
    expect(t).toContain('Moves the filing deadline')
    expect(t).not.toContain('H 102')
  })

  it('gives a weekly reader a keyword bill analyzed in the week, and not one analyzed before it', async () => {
    const today = new Date().getUTCDay()
    await setStamp('last_digest_at', daysAgo(1))
    await setStamp(`last_weekly_digest_at_${today}`, daysAgo(7))
    await subscriber('weekly@example.com', today)
    await bill({ billNumber: 'H 101', matchType: 'keyword', createdAt: daysAgo(10), newMatchAt: daysAgo(4), tenantSummary: 'Moves the filing deadline' })
    await bill({ billNumber: 'H 102', matchType: 'keyword', createdAt: daysAgo(5), newMatchAt: daysAgo(9) })

    await runDigest(env as never, db())

    const t = textOf('weekly@example.com')
    expect(t).toContain('H 101')
    expect(t).toContain('Moves the filing deadline')
    expect(t).not.toContain('H 102')
  })
})
