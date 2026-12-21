import { describe, it, expect, vi, beforeEach } from 'vitest'
import { env, SELF } from 'cloudflare:test'
import { eq, inArray } from 'drizzle-orm'
import { clearDb, seedBill, seedUser, seedSession, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { processCentralNotification } from '../../src/queue/processor'
import { runDigest } from '../../src/lib/digest'
import { associationConfig, bills, feedEvents, teamEvents } from '../../src/db/schema'
import { MAX_COMPANION_ANALYSES_PER_DELIVERY } from '../../src/lib/companionAnalysis'
import { groupByHand } from '../../src/lib/companionGroups'
import { addToNewMatchesRow } from '../../src/lib/newMatch'
import { rowidOf } from '../../src/db/rowid'
import type { TenantQueueMessage } from '../../src/types'

// A companion that didn't match the instance's keywords is analyzed anyway once
// it's in a group with a tracked bill, so every bill in a group has its own
// summary and text. It joins by group membership, not keyword match: it stays
// untracked (match_type null), and never becomes a new match.

vi.mock('../../src/lib/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/llm')>()
  return { ...actual, processBill: vi.fn() }
})

type Related = { identifier: string; sastBillId: number; kind: string }

// What central serves for each bill, keyed by its handle.
const central = new Map<string, { number: string; relatedBills: Related[]; text?: boolean; updatedAt?: string; lastAction?: string; statusRank?: number }>()

function centralBill(handle: string) {
  const b = central.get(handle)!
  return {
    billId: handle,
    sessionId: '1',
    state: 'NJ',
    number: b.number,
    title: `${b.number} title`,
    abstract: null,
    status: 'Introduced',
    ...(b.statusRank !== undefined ? { statusRank: b.statusRank } : {}),
    statusDate: null,
    lastAction: b.lastAction ?? null,
    updatedAt: b.updatedAt ?? '2026-10-01T00:00:00Z',
    stateUrl: null,
    textHash: b.text ? `hash-${handle}` : null,
    textR2Key: b.text ? `bills/${handle}.html` : null,
    texts: b.text ? [{ docId: `doc-${handle}`, note: 'Introduced', date: '2026-01-01', links: [{ url: `https://njleg.gov/${handle}.html`, mediaType: 'text/html' }] }] : [],
    actions: [],
    sponsors: [],
    votes: [],
    relatedBills: b.relatedBills.map(r => ({ ...r, session: '1', relationType: 'same-as' })),
  }
}

const identical = (identifier: string, sastBillId: number): Related => ({ identifier, sastBillId, kind: 'identical' })

// The instance's own queue, and what the instance asked central for.
const queued: TenantQueueMessage[] = []
const fetchRequests: { path: string; body: { billIds: number[] } }[] = []
const queue = { send: vi.fn(async (m: TenantQueueMessage) => { queued.push(m) }) }

function testEnv(extra: Record<string, unknown> = {}) {
  return { ...env, TENANT_ID: 'test-org', CENTRAL_API_URL: 'https://central.test', BILL_QUEUE: queue, ...extra } as never
}

async function deliver(handle: string, flags: Partial<TenantQueueMessage> = { metadataOnly: true }, extra: Record<string, unknown> = {}) {
  await processCentralNotification({ tenantId: 'test-org', billId: handle, ...flags }, testEnv(extra), getDb(env.DB))
}

/** Run the instance's own queue, as the consumer does, until it's empty. */
async function drain(extra: Record<string, unknown> = {}) {
  while (queued.length > 0) await processCentralNotification(queued.shift()!, testEnv(extra), getDb(env.DB))
}

async function billRow(id: string) {
  return (await getDb(env.DB).select().from(bills).where(eq(bills.id, id)).get())!
}

/** What each test below starts from: the companion was analyzed. Without it, "doesn't count" would hold of a bill nothing was done to. */
async function expectCompanionAnalyzed() {
  expect((await billRow('b1713')).aiProcessedAt).not.toBeNull()
}

describe('companions that didn\'t match are analyzed through their group', () => {
  beforeEach(async () => {
    await clearDb()
    vi.clearAllMocks()
    central.clear()
    queued.length = 0
    fetchRequests.length = 0
    const llm = await import('../../src/lib/llm')
    vi.mocked(llm.processBill).mockResolvedValue({ summary: 'AI summary', tags: [], relevanceScore: 5, affectedCitations: [] })
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/tenants/fetch-bills/')) {
        fetchRequests.push({ path: String(url), body: JSON.parse(String(init?.body)) })
        return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '' }
      }
      if (String(url).includes('/text')) return { ok: true, json: async () => ({ type: 'html', content: '<p>text</p>' }) }
      const handle = decodeURIComponent(String(url).split('/bills/')[1] ?? '')
      return { ok: true, json: async () => centralBill(handle) }
    }))
    // A190 matched the keywords and is analyzed. S1713 is its identical companion, which didn't match.
    await seedBill({ id: 'a190', billNumber: 'A190', state: 'NJ', externalId: 'legiscan:190', matchType: 'keyword', tenantSummary: 'A190 summary', aiProcessedAt: '2026-09-01 00:00:00', newMatchAt: '2026-09-01 00:00:00', triagedAt: '2026-09-02 00:00:00' })
    await seedBill({ id: 'b1713', billNumber: 'S1713', state: 'NJ', externalId: 'legiscan:1713', matchType: null })
    central.set('legiscan:190', { number: 'A190', text: true, relatedBills: [identical('S1713', 1713)] })
    central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [identical('A190', 190)] })
  })

  describe('a companion that didn\'t match is fetched and analyzed once it\'s in a group', () => {
    it('analyzes the companion when central already holds its text', async () => {
      await getDb(env.DB).update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await deliver('legiscan:190')
      await drain()
      const llm = await import('../../src/lib/llm')
      const companion = await billRow('b1713')
      expect(companion.aiProcessedAt).not.toBeNull()
      expect(companion.tenantSummary).toBe('AI summary')
      expect(vi.mocked(llm.processBill)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(llm.processBill).mock.calls[0][0].billNumber).toBe('S1713')
    })

    it('asks central to fetch a companion whose text the instance doesn\'t hold', async () => {
      await deliver('legiscan:190')
      expect(fetchRequests.map(r => [r.path, r.body.billIds])).toEqual([['https://central.test/api/tenants/fetch-bills/test-org', [1713]]])
      expect(queued).toEqual([])
      expect((await billRow('b1713')).aiProcessedAt).toBeNull()
    })

    it('analyzes the companion when the fetch arrives', async () => {
      await deliver('legiscan:190')
      // Central ingested S1713 and sent it on, with its text and no match for this instance.
      await deliver('legiscan:1713', { matchType: null })
      await drain()
      const companion = await billRow('b1713')
      expect(companion.aiProcessedAt).not.toBeNull()
      expect(companion.tenantSummary).toBe('AI summary')
    })

    it('doesn\'t ask again for the ingest it asked for, even if that arrives with no text', async () => {
      central.set('legiscan:1713', { number: 'S1713', text: false, relatedBills: [identical('A190', 190)] })
      await deliver('legiscan:190')
      fetchRequests.length = 0
      await deliver('legiscan:1713', { matchType: null })
      expect(fetchRequests).toEqual([])
      expect(queued).toEqual([])
    })

    it('asks again when the companion changes at central, since it may have text now', async () => {
      await deliver('legiscan:190')
      fetchRequests.length = 0
      central.set('legiscan:1713', { number: 'S1713', text: false, relatedBills: [identical('A190', 190)], updatedAt: '2026-10-02T00:00:00Z' })
      await deliver('legiscan:1713', { stubOnly: true })
      expect(fetchRequests.map(r => r.body.billIds)).toEqual([[1713]])
    })

    it('leaves alone a group with no tracked bill', async () => {
      await getDb(env.DB).update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await getDb(env.DB).update(bills).set({ matchType: null }).where(eq(bills.id, 'a190'))
      await deliver('legiscan:190')
      expect(fetchRequests).toEqual([])
      expect(queued).toEqual([])
    })

    it('leaves alone a bill with no companion', async () => {
      central.set('legiscan:190', { number: 'A190', text: true, relatedBills: [] })
      await deliver('legiscan:190')
      expect(fetchRequests).toEqual([])
      expect(queued).toEqual([])
    })

    it('queues one analysis, however often the group is delivered while it waits', async () => {
      await getDb(env.DB).update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await deliver('legiscan:190')
      await deliver('legiscan:190')
      await deliver('legiscan:1713')
      expect(queued).toHaveLength(1)
      expect(queued[0]).toMatchObject({ tenantId: 'test-org', billId: 'legiscan:1713', groupAnalysis: true })
    })

    it('queues one analysis when two deliveries of the group race', async () => {
      await getDb(env.DB).update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await Promise.all([deliver('legiscan:190'), deliver('legiscan:190'), deliver('legiscan:190')])
      expect(queued).toHaveLength(1)
    })

    it('leaves a tracked bill to its own analysis, whatever its group', async () => {
      await getDb(env.DB).update(bills).set({ matchType: 'keyword', textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await deliver('legiscan:190')
      expect(fetchRequests).toEqual([])
      expect(queued).toEqual([])
    })

    it('leaves alone a companion that is already analyzed', async () => {
      await getDb(env.DB).update(bills).set({ aiProcessedAt: '2026-09-03 00:00:00', tenantSummary: 'Its own', textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await deliver('legiscan:190')
      expect(fetchRequests).toEqual([])
      expect(queued).toEqual([])
    })

    it('never pulls on a demo instance, which never calls the model', async () => {
      await getDb(env.DB).update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await deliver('legiscan:190', { metadataOnly: true }, { DEMO_MODE: 'true' })
      expect(fetchRequests).toEqual([])
      expect(queued).toEqual([])
    })
  })

  describe('it doesn\'t count as a new match', () => {
    // A190 is a tracked bill that isn't a new match (a manual add), so the group has none to show: any
    // new match the surfaces below report would be S1713's.
    beforeEach(async () => {
      await getDb(env.DB).update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await getDb(env.DB).update(bills).set({ matchType: 'manual', newMatchAt: null, triagedAt: null }).where(eq(bills.id, 'a190'))
      await deliver('legiscan:190')
      await drain()
    })

    it('stays untracked and unflagged even when its own text matches the keywords', async () => {
      // The bill would be a keyword match on its own. Joining through its group isn't one.
      await getDb(env.DB).update(bills).set({ tenantSummary: null, aiProcessedAt: null, lastAiTextHash: null }).where(eq(bills.id, 'b1713'))
      await getDb(env.DB).insert(associationConfig).values({ key: 'keywords', value: JSON.stringify(['S1713']) })
      await deliver('legiscan:190')
      await drain()
      const companion = await billRow('b1713')
      expect(companion.aiProcessedAt).not.toBeNull()
      expect(companion.matchType).toBeNull()
      expect(companion.newMatchAt).toBeNull()
    })

    it('isn\'t in the triage list', async () => {
      await expectCompanionAnalyzed()
      const token = await seedSession(await seedUser({ role: 'admin', email: 'admin@example.com' }))
      const res = await SELF.fetch('http://localhost/api/bills?newMatches=1', { headers: { Cookie: `session=${token}` } })
      expect((await res.json() as { bills: unknown[]; pagination: { total: number } })).toMatchObject({ bills: [], pagination: { total: 0 } })
    })

    it('isn\'t in the N new chip', async () => {
      await expectCompanionAnalyzed()
      const token = await seedSession(await seedUser({ role: 'admin', email: 'admin@example.com' }))
      const res = await SELF.fetch('http://localhost/api/bills/facets', { headers: { Cookie: `session=${token}` } })
      expect((await res.json() as { newMatchesCount: number }).newMatchesCount).toBe(0)
    })

    it('isn\'t in the dashboard count', async () => {
      await expectCompanionAnalyzed()
      const token = await seedSession(await seedUser({ role: 'admin', email: 'admin@example.com' }))
      const res = await SELF.fetch('http://localhost/api/stats', { headers: { Cookie: `session=${token}` } })
      expect((await res.json() as { newMatchesCount: number }).newMatchesCount).toBe(0)
    })

    it('writes no new-match feed event', async () => {
      await expectCompanionAnalyzed()
      const events = await getDb(env.DB).select().from(feedEvents).where(eq(feedEvents.type, 'bill_matched')).all()
      expect(events).toEqual([])
    })

    it('isn\'t in the digest', async () => {
      await expectCompanionAnalyzed()
      const db = getDb(env.DB)
      await seedSession(await seedUser({ role: 'admin', email: 'admin@example.com' }))
      const sent: unknown[] = []
      vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response('{}', { status: 200 }) }))
      await runDigest(env as never, db)
      expect(sent).toEqual([])
    })
  })

  // #550: the digest stack (#364 provenance, #366 member digest, #367 feed row) keys on match_type = 'keyword'.
  // A group analysis never sets that, so a pulled companion stays out of all three without a filter of its own.
  // These pin it, so a change to either stack that loosened the key would show here.
  describe('a pulled companion stays out of match provenance, the digest, and the feed\'s new matches (#550)', () => {
    // A190 is a tracked bill that isn't a new match (a manual add), so anything flagged below is S1713's.
    async function pull(extraBeforeDelivery?: () => Promise<void>) {
      await getDb(env.DB).update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await getDb(env.DB).update(bills).set({ matchType: 'manual', newMatchAt: null, triagedAt: null }).where(eq(bills.id, 'a190'))
      await extraBeforeDelivery?.()
      await deliver('legiscan:190')
      await drain()
    }
    /** The pulled companion as it is stored when its analysis is queued again: unanalyzed, so the next message analyzes it. */
    async function unanalyze() {
      await getDb(env.DB).update(bills).set({ tenantSummary: null, aiProcessedAt: null, lastAiTextHash: null, aiAttemptedAt: null }).where(eq(bills.id, 'b1713'))
    }
    const matchedEvents = async () => (await getDb(env.DB).select().from(feedEvents).where(eq(feedEvents.type, 'bill_matched')).all()).filter(e => e.billId === 'b1713')
    const newMatchRows = async () => await getDb(env.DB).select().from(feedEvents).where(eq(feedEvents.type, 'new_matches')).all()
    const rowBillIds = (row: { metadata: string | null }) => (JSON.parse(row.metadata!) as { billIds: string[] }).billIds
    const feedFor = async (token: string) => {
      const res = await SELF.fetch('http://localhost/api/feed', { headers: { Cookie: `session=${token}` } })
      expect(res.status).toBe(200)
      return await res.json() as { events: Array<{ type: string }>; latestEventAt: string | null }
    }

    describe('#364: match provenance', () => {
      beforeEach(async () => { await pull() })

      it('ends with no match provenance and no new-match time', async () => {
        await expectCompanionAnalyzed()
        const companion = await billRow('b1713')
        expect(companion.matchType).toBeNull()
        expect(companion.matchProvenance).toBeNull()
        expect(companion.newMatchAt).toBeNull()
      })

      it('ignores a routine declaration on a group analysis', async () => {
        await unanalyze()
        await deliver('legiscan:1713', { groupAnalysis: true, matchProvenance: 'routine' })
        const companion = await billRow('b1713')
        expect(companion.aiProcessedAt).not.toBeNull()
        expect(companion.matchType).toBeNull()
        expect(companion.matchProvenance).toBeNull()
        expect(companion.newMatchAt).toBeNull()
        expect(await matchedEvents()).toEqual([])
      })

      it('ignores a bulk declaration on a group analysis', async () => {
        await unanalyze()
        await deliver('legiscan:1713', { groupAnalysis: true, matchProvenance: 'bulk' })
        expect((await billRow('b1713')).matchProvenance).toBeNull()
      })

      it('ignores a declaration on a group analysis that is forced, as the heal and the reprocess route send it', async () => {
        await unanalyze()
        await deliver('legiscan:1713', { groupAnalysis: true, forceAI: true, matchProvenance: 'routine' })
        const companion = await billRow('b1713')
        expect(companion.aiProcessedAt).not.toBeNull()
        expect(companion.matchProvenance).toBeNull()
      })

      it('ignores a declaration on a group analysis of a companion that is already analyzed', async () => {
        await expectCompanionAnalyzed()
        await deliver('legiscan:1713', { groupAnalysis: true, forceAI: true, matchProvenance: 'routine' })
        expect((await billRow('b1713')).matchProvenance).toBeNull()
      })

      it('does not let a declaration on a group analysis become the provenance of its later match', async () => {
        await unanalyze()
        await deliver('legiscan:1713', { groupAnalysis: true, matchProvenance: 'routine' })
        // Central then says it matches on its own, with no declaration: that is a bulk match, and no routine one.
        await deliver('legiscan:1713', { matchType: 'keyword' })
        const companion = await billRow('b1713')
        expect(companion.matchType).toBe('keyword')
        expect(companion.matchProvenance).toBeNull()
        expect(JSON.parse((await matchedEvents())[0].metadata!)).toEqual({})
        expect(await newMatchRows()).toEqual([])
      })

      it('takes the provenance central declares when it later matches on its own, and keeps it', async () => {
        await deliver('legiscan:1713', { matchType: 'keyword', matchProvenance: 'routine' })
        const companion = await billRow('b1713')
        expect(companion.matchType).toBe('keyword')
        expect(companion.matchProvenance).toBe('routine')
        expect(companion.newMatchAt).not.toBeNull()
        expect(JSON.parse((await matchedEvents())[0].metadata!)).toEqual({ matchProvenance: 'routine' })
        // A later declaration changes nothing: the match is recorded.
        await deliver('legiscan:1713', { matchType: 'keyword', forceAI: true, matchProvenance: 'bulk' })
        expect((await billRow('b1713')).matchProvenance).toBe('routine')
      })

      it('takes a bulk declaration the same way, as a match that is new to the list but not to the digest or the feed', async () => {
        await deliver('legiscan:1713', { matchType: 'keyword', matchProvenance: 'bulk' })
        const companion = await billRow('b1713')
        expect(companion.matchProvenance).toBe('bulk')
        expect(companion.newMatchAt).not.toBeNull()
        expect(await newMatchRows()).toEqual([])
      })

      it('takes none when central declares none, which is bulk', async () => {
        await deliver('legiscan:1713', { matchType: 'keyword' })
        const companion = await billRow('b1713')
        expect(companion.matchProvenance).toBeNull()
        expect(companion.newMatchAt).not.toBeNull()
      })

      it('records one match, and one place in the day\'s row, however often central says it matches', async () => {
        await deliver('legiscan:1713', { matchType: 'keyword', matchProvenance: 'routine' })
        const first = await billRow('b1713')
        await deliver('legiscan:1713', { matchType: 'keyword', matchProvenance: 'routine' })
        await deliver('legiscan:1713', { matchType: 'keyword', forceMetadata: true, matchProvenance: 'routine' })
        const companion = await billRow('b1713')
        expect(companion.newMatchAt).toBe(first.newMatchAt)
        expect(await matchedEvents()).toHaveLength(1)
        const rows = await newMatchRows()
        expect(rows).toHaveLength(1)
        expect(rowBillIds(rows[0])).toEqual(['b1713'])
      })

      it('gets no new-match time, and joins no row, when it was added by hand, since the admin who added it knows', async () => {
        await deliver('legiscan:1713', { matchType: 'manual', matchProvenance: 'routine' })
        const companion = await billRow('b1713')
        expect(companion.matchType).toBe('manual')
        expect(companion.newMatchAt).toBeNull()
        expect(await newMatchRows()).toEqual([])
      })
    })

    describe('a group formed by hand', () => {
      beforeEach(async () => {
        // Central names no relationship: the admin grouped the two.
        central.set('legiscan:190', { number: 'A190', text: true, relatedBills: [] })
        central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [] })
        const admin = await seedUser({ role: 'admin', email: 'grouper@example.com' })
        await pull(async () => { await groupByHand(getDb(env.DB), 'a190', 'b1713', admin) })
      })

      it('pulls the companion and leaves it with no match type, provenance, or new-match time', async () => {
        expect((await billRow('a190')).groupKey).toBe((await billRow('b1713')).groupKey)
        await expectCompanionAnalyzed()
        const companion = await billRow('b1713')
        expect(companion.matchType).toBeNull()
        expect(companion.matchProvenance).toBeNull()
        expect(companion.newMatchAt).toBeNull()
        expect(await matchedEvents()).toEqual([])
        expect(await newMatchRows()).toEqual([])
      })

      it('ignores a declaration on its group analysis', async () => {
        await unanalyze()
        await deliver('legiscan:1713', { groupAnalysis: true, matchProvenance: 'routine' })
        const companion = await billRow('b1713')
        expect(companion.aiProcessedAt).not.toBeNull()
        expect(companion.matchProvenance).toBeNull()
        expect(companion.newMatchAt).toBeNull()
        expect(await newMatchRows()).toEqual([])
      })

      it('is not in the digest', async () => {
        await expectCompanionAnalyzed()
        const db = getDb(env.DB)
        await seedSession(await seedUser({ role: 'admin', email: 'admin@example.com' }))
        const sent: unknown[] = []
        stubFetch((_u, init) => { sent.push(JSON.parse(String(init?.body))); return new Response('{}', { status: 200 }) })
        await runDigest(env as never, db)
        expect(sent).toEqual([])
      })
    })

    describe('#366: the member digest', () => {
      it('has no new-match section for a pulled companion, for an admin or a member', async () => {
        await pull()
        await expectCompanionAnalyzed()
        const db = getDb(env.DB)
        await seedSession(await seedUser({ role: 'admin', email: 'admin@example.com' }))
        await seedSession(await seedUser({ role: 'member', email: 'member@example.com', emailDigestEnabled: true, emailDigestMatchesEnabled: true }))
        const sent: Array<{ html: string }> = []
        stubFetch((_u, init) => { sent.push(JSON.parse(String(init?.body))); return new Response('{}', { status: 200 }) })
        await runDigest(env as never, db)
        expect(sent).toEqual([])
      })

      it('lists the companion once it matches on its own with a routine declaration, and not before', async () => {
        await pull()
        const db = getDb(env.DB)
        await seedSession(await seedUser({ role: 'member', email: 'member@example.com', emailDigestEnabled: true, emailDigestMatchesEnabled: true }))
        const sent: Array<{ html: string }> = []
        // Mail is captured, and central's answers to the delivery below still come from the suite's own stub.
        const central = globalThis.fetch
        stubFetch((u, init) => {
          if (u.includes('central.test')) return central(u, init)
          sent.push(JSON.parse(String(init?.body))); return new Response('{}', { status: 200 })
        })
        await runDigest(env as never, db)
        expect(sent).toEqual([])

        await deliver('legiscan:1713', { matchType: 'keyword', matchProvenance: 'routine' })
        // The first run stamped the window, which would start after a match made in the same second.
        await db.update(associationConfig).set({ value: '2020-01-01 00:00:00' }).where(eq(associationConfig.key, 'last_digest_at'))
        await runDigest(env as never, db)
        expect(sent).toHaveLength(1)
        expect(sent[0].html).toContain('>1 new bill matches your keywords</td>')
        expect(sent[0].html).toContain('S1713')
      })
    })

    describe('#367: the feed\'s new-matches row', () => {
      let memberToken: string
      // The row is one per day, so a row written earlier today is the one a match is added to.
      const earlier = `${new Date().toISOString().slice(0, 10)} 00:00:00`
      beforeEach(async () => {
        memberToken = await seedSession(await seedUser({ role: 'member', email: 'member@example.com' }))
      })

      it('writes no row, and lights no dot, when the companion is analyzed through its group', async () => {
        await pull()
        await expectCompanionAnalyzed()
        expect(await newMatchRows()).toEqual([])
        expect(await feedFor(memberToken)).toMatchObject({ events: [], latestEventAt: null })
      })

      it('adds nothing to the day\'s row, and leaves it where it was, when the companion is analyzed through its group', async () => {
        const db = getDb(env.DB)
        // The day's row already holds another match, written earlier in the day.
        await db.insert(feedEvents).values({ id: 'row', type: 'new_matches', billId: null, userId: 'system', metadata: JSON.stringify({ billIds: ['a190'] }), createdAt: earlier })
        await pull()
        await unanalyze()
        await deliver('legiscan:1713', { groupAnalysis: true, forceAI: true, matchProvenance: 'routine' })
        await expectCompanionAnalyzed()
        const rows = await newMatchRows()
        expect(rows).toHaveLength(1)
        expect(rowBillIds(rows[0])).toEqual(['a190'])
        expect(rows[0].createdAt).toBe(earlier)
        expect((await feedFor(memberToken)).latestEventAt).toBe(earlier)
      })

      it('adds the companion to the row only once it matches on its own with a routine declaration, and brings the row forward then', async () => {
        const db = getDb(env.DB)
        await db.insert(feedEvents).values({ id: 'row', type: 'new_matches', billId: null, userId: 'system', metadata: JSON.stringify({ billIds: ['a190'] }), createdAt: earlier })
        await pull()
        expect(rowBillIds((await newMatchRows())[0])).toEqual(['a190'])

        await deliver('legiscan:1713', { matchType: 'keyword', matchProvenance: 'routine' })
        const rows = await newMatchRows()
        expect(rows).toHaveLength(1)
        expect(rowBillIds(rows[0])).toEqual(['a190', 'b1713'])
        expect(rows[0].createdAt > earlier).toBe(true)
        expect((await feedFor(memberToken)).latestEventAt).toBe(rows[0].createdAt)
      })

      it('doesn\'t add a companion to the row when asked to, since it isn\'t a keyword match', async () => {
        await pull()
        await expectCompanionAnalyzed()
        await addToNewMatchesRow(getDb(env.DB), 'b1713')
        expect(await newMatchRows()).toEqual([])
      })

      it('doesn\'t add it even if a declaration had leaked onto its row, since the match type is what the row asks for', async () => {
        await pull()
        await getDb(env.DB).update(bills).set({ matchProvenance: 'routine', newMatchAt: '2026-10-01 09:00:00' }).where(eq(bills.id, 'b1713'))
        await addToNewMatchesRow(getDb(env.DB), 'b1713')
        expect(await newMatchRows()).toEqual([])
      })
    })
  })

  describe('the group shows its lead\'s analysis', () => {
    // A group's summary and tags are its lead bill's (groupSummaryLead.test.ts). A190 is further along, so it
    // leads, and the pulled companion's newer analysis never replaces A190's on any member's page, the group's
    // row, the tag filter, or the counts, whether or not the companion matches on its own. It shows on the
    // group only when A190 has no analysis, or the companion leads.
    let cookie: string
    type Page = { tenantSummary: string | null; tags: string[] }
    type ListBody = { bills: Page[]; pagination: { total: number } }
    const page = async (id: string) => (await (await SELF.fetch(`http://localhost/api/bills/${id}`, { headers: { Cookie: cookie } })).json()) as Page
    const list = async (qs = '') => (await (await SELF.fetch(`http://localhost/api/bills?${qs}`, { headers: { Cookie: cookie } })).json()) as ListBody
    const tagCounts = async () => ((await (await SELF.fetch('http://localhost/api/bills/facets', { headers: { Cookie: cookie } })).json()) as { tag: Record<string, number> }).tag

    beforeEach(async () => {
      const db = getDb(env.DB)
      await db.insert(associationConfig).values({ key: 'tag_taxonomy', value: JSON.stringify([{ name: 'Energy' }, { name: 'Labor' }]) })
      await db.update(bills).set({ tags: JSON.stringify(['Labor']) }).where(eq(bills.id, 'a190'))
      await db.update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      const llm = await import('../../src/lib/llm')
      vi.mocked(llm.processBill).mockResolvedValue({ summary: 'S1713 summary', tags: ['Energy'], relevanceScore: 5, affectedCitations: [] })
      cookie = `session=${await seedSession(await seedUser({ role: 'admin', email: 'admin@example.com' }))}`
      central.set('legiscan:190', { ...central.get('legiscan:190')!, statusRank: 300 })
      await deliver('legiscan:190')
      await drain()
      // The companion was analyzed after the lead. Without it, nothing below would be tested.
      const companion = await billRow('b1713')
      expect(companion).toMatchObject({ tenantSummary: 'S1713 summary', matchType: null })
      expect(companion.aiProcessedAt! > (await billRow('a190')).aiProcessedAt!).toBe(true)
    })

    it('keeps the tracked bill\'s summary and tags on the tracked bill\'s page', async () => {
      expect(await page('a190')).toMatchObject({ tenantSummary: 'A190 summary', tags: ['Labor'] })
    })

    it('shows the tracked bill\'s summary and tags on the companion\'s page too', async () => {
      expect(await page('b1713')).toMatchObject({ tenantSummary: 'A190 summary', tags: ['Labor'] })
    })

    it('keeps them on the group\'s row in the list', async () => {
      const body = await list()
      expect(body.pagination.total).toBe(1)
      expect(body.bills[0]).toMatchObject({ tenantSummary: 'A190 summary', tags: ['Labor'] })
    })

    it('filters by the tracked bill\'s tags, not the companion\'s', async () => {
      expect((await list('tag=Labor')).pagination.total).toBe(1)
      expect((await list('tag=Energy')).pagination.total).toBe(0)
    })

    it('counts the tracked bill\'s tags, not the companion\'s', async () => {
      const tags = await tagCounts()
      expect(tags.Labor).toBe(1)
      expect(tags.Energy ?? 0).toBe(0)
    })

    it('records no change to the group\'s tags for the companion\'s analysis', async () => {
      const events = await getDb(env.DB).select().from(teamEvents).where(eq(teamEvents.type, 'field_changed')).all()
      expect(events.filter(e => (JSON.parse(e.metadata!) as { field: string }).field === 'tags')).toEqual([])
    })

    it('shows the tracked bill\'s analysis alone when the group splits, the companion\'s cleared (#1296)', async () => {
      expect(await page('b1713')).toMatchObject({ tenantSummary: 'A190 summary', tags: ['Labor'] })
      central.set('legiscan:190', { number: 'A190', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      await deliver('legiscan:190')
      await deliver('legiscan:1713')
      expect(await page('a190')).toMatchObject({ tenantSummary: 'A190 summary', tags: ['Labor'] })
      expect(await page('b1713')).toMatchObject({ tenantSummary: null, tags: [] })
      expect((await list('tag=Energy')).pagination.total).toBe(0)
      expect((await list('tag=Labor')).pagination.total).toBe(1)
    })

    it('keeps the lead\'s analysis when the companion matches on its own, with no new analysis', async () => {
      const llm = await import('../../src/lib/llm')
      const analyses = vi.mocked(llm.processBill).mock.calls.length
      expect(await page('a190')).toMatchObject({ tenantSummary: 'A190 summary', tags: ['Labor'] })
      // Central's delivery of the companion, changed and now matching the keywords. Its text is unchanged, so
      // the analysis is deduplicated: only its match type changes.
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [identical('A190', 190)], updatedAt: '2026-10-02T00:00:00Z' })
      await deliver('legiscan:1713', { matchType: 'keyword' })
      expect(vi.mocked(llm.processBill).mock.calls.length).toBe(analyses)
      expect((await billRow('b1713')).matchType).toBe('keyword')
      expect(await page('a190')).toMatchObject({ tenantSummary: 'A190 summary', tags: ['Labor'] })
      expect((await list('tag=Labor')).pagination.total).toBe(1)
      expect((await list('tag=Energy')).pagination.total).toBe(0)
    })

    it('shows the companion\'s analysis once it moves further along and leads, with no new analysis', async () => {
      const llm = await import('../../src/lib/llm')
      const analyses = vi.mocked(llm.processBill).mock.calls.length
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [identical('A190', 190)], updatedAt: '2026-10-02T00:00:00Z', statusRank: 400 })
      await deliver('legiscan:1713', { metadataOnly: true })
      expect(vi.mocked(llm.processBill).mock.calls.length).toBe(analyses)
      expect(await page('a190')).toMatchObject({ tenantSummary: 'S1713 summary', tags: ['Energy'] })
      expect((await list('tag=Energy')).pagination.total).toBe(1)
      expect((await list('tag=Labor')).pagination.total).toBe(0)
      expect((await tagCounts()).Energy).toBe(1)
    })

    it('shows the companion\'s analysis when the lead has none', async () => {
      expect((await list('tag=Energy')).pagination.total).toBe(0)
      await getDb(env.DB).update(bills).set({ tenantSummary: null, tags: '[]', aiProcessedAt: null }).where(eq(bills.id, 'a190'))
      expect(await page('a190')).toMatchObject({ tenantSummary: 'S1713 summary', tags: ['Energy'] })
      expect((await list('tag=Energy')).pagination.total).toBe(1)
    })
  })

  describe('a split companion is cleared and untracked unless it matches on its own', () => {
    beforeEach(async () => {
      await getDb(env.DB).update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await deliver('legiscan:190')
      await drain()
    })

    it('clears its analysis and isn\'t tracked once the group splits with no tracked bill left', async () => {
      await expectCompanionAnalyzed()
      central.set('legiscan:190', { number: 'A190', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      await deliver('legiscan:190')
      await deliver('legiscan:1713', { metadataOnly: true })
      const split = await billRow('b1713')
      expect(split.groupKey).toBeNull()
      expect(split.aiProcessedAt).toBeNull()
      expect(split.tenantSummary).toBeNull()
      expect(split.matchType).toBeNull()
      expect((await billRow('a190')).matchType).toBe('keyword')
    })

    it('runs no analysis for a group analysis claimed before the split, and leaves the bill cleared', async () => {
      await expectCompanionAnalyzed()
      const llm = await import('../../src/lib/llm')
      central.set('legiscan:190', { number: 'A190', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      await deliver('legiscan:190')
      await deliver('legiscan:1713', { metadataOnly: true })
      expect((await billRow('b1713')).tenantSummary).toBeNull()
      const analyses = vi.mocked(llm.processBill).mock.calls.length
      // The message queued before the split, claimed by `ai_attempted_at`, arrives now.
      await getDb(env.DB).update(bills).set({ aiAttemptedAt: '2026-10-02 00:00:00' }).where(eq(bills.id, 'b1713'))
      await deliver('legiscan:1713', { groupAnalysis: true })
      const after = await billRow('b1713')
      expect(vi.mocked(llm.processBill).mock.calls.length).toBe(analyses)
      expect(after).toMatchObject({ tenantSummary: null, aiProcessedAt: null, aiAttemptedAt: null, matchType: null })
    })

    it('discards a group analysis whose model call outlasted a split, leaving the bill cleared', async () => {
      const llm = await import('../../src/lib/llm')
      const { syncIdenticalCompanions } = await import('../../src/lib/companionGroups')
      await getDb(env.DB).update(bills).set({ tenantSummary: null, aiProcessedAt: null, lastAiTextHash: null, lastAiTextDocId: null }).where(eq(bills.id, 'b1713'))
      // Central no longer lists the pair as identical when the model call returns, as when an admin split them.
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      vi.mocked(llm.processBill).mockImplementationOnce(async () => {
        await syncIdenticalCompanions(getDb(env.DB), 'legiscan:190', [])
        await syncIdenticalCompanions(getDb(env.DB), 'legiscan:1713', [])
        return { summary: 'Late summary', tags: ['Late'], relevanceScore: 5, affectedCitations: [] }
      })
      await deliver('legiscan:1713', { groupAnalysis: true })
      expect(vi.mocked(llm.processBill)).toHaveBeenCalled()
      expect(await billRow('b1713')).toMatchObject({ groupKey: null, tenantSummary: null, aiProcessedAt: null, tags: '[]', matchType: null })
    })

    it('is tracked once central says it matches on its own', async () => {
      await expectCompanionAnalyzed()
      central.set('legiscan:190', { number: 'A190', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      await deliver('legiscan:190')
      // What central sends when the bill newly matches the keywords: its match type, and the analysis forced.
      await deliver('legiscan:1713', { matchType: 'keyword', forceAI: true })
      const companion = await billRow('b1713')
      expect(companion.matchType).toBe('keyword')
      expect(companion.newMatchAt).not.toBeNull()
    })
  })

  describe('a pulled companion that newly matches through an ordinary central notification', () => {
    // Central's keyword edit sends forceAI with the match type. Its cron sync sends neither: a title or description
    // change that newly matches arrives as the match type alone, for a bill whose text hash hasn't changed, so the
    // analysis is deduped and nothing else runs. The companion must still become tracked, and a new match.
    beforeEach(async () => {
      await getDb(env.DB).update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      await deliver('legiscan:190')
      await drain()
      await expectCompanionAnalyzed()
      vi.mocked((await import('../../src/lib/llm')).processBill).mockClear()
    })

    const matchedEvents = async () => (await getDb(env.DB).select().from(feedEvents).where(eq(feedEvents.type, 'bill_matched')).all()).filter(e => e.billId === 'b1713')

    it('is tracked and flagged as a new match, without the model running again', async () => {
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [identical('A190', 190)], updatedAt: '2026-10-02T00:00:00Z' })
      await deliver('legiscan:1713', { matchType: 'keyword' })
      const companion = await billRow('b1713')
      expect(companion.matchType).toBe('keyword')
      expect(companion.newMatchAt).not.toBeNull()
      expect(await matchedEvents()).toHaveLength(1)
      expect(vi.mocked((await import('../../src/lib/llm')).processBill)).not.toHaveBeenCalled()
    })

    it('is tracked and flagged even when central\'s updated-at hasn\'t moved, which the unchanged-bill check would otherwise skip', async () => {
      await deliver('legiscan:1713', { matchType: 'keyword' })
      const companion = await billRow('b1713')
      expect(companion.matchType).toBe('keyword')
      expect(companion.newMatchAt).not.toBeNull()
      expect(await matchedEvents()).toHaveLength(1)
    })

    it('is tracked and flagged after its group has split', async () => {
      central.set('legiscan:190', { number: 'A190', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      await deliver('legiscan:190')
      await deliver('legiscan:1713', { matchType: 'keyword' })
      expect((await billRow('b1713')).groupKey).toBeNull()
      const companion = await billRow('b1713')
      expect(companion.matchType).toBe('keyword')
      expect(companion.newMatchAt).not.toBeNull()
    })

    it('is not flagged a second time when it matched before, was dismissed, and matches again', async () => {
      await getDb(env.DB).insert(feedEvents).values({ id: 'earlier', type: 'bill_matched', billId: 'b1713', userId: 'system', metadata: '{}' })
      await deliver('legiscan:1713', { matchType: 'keyword' })
      const companion = await billRow('b1713')
      expect(companion.matchType).toBe('keyword')
      expect(companion.newMatchAt).toBeNull()
      expect(await matchedEvents()).toHaveLength(1)
    })

    it('leaves a companion central still says doesn\'t match as it was, untracked and unflagged', async () => {
      await deliver('legiscan:1713', { matchType: null })
      const companion = await billRow('b1713')
      expect(companion.matchType).toBeNull()
      expect(companion.newMatchAt).toBeNull()
      expect(await matchedEvents()).toEqual([])
    })

    it('is tracked but not flagged when central says it was added by hand, since the admin who added it knows', async () => {
      await deliver('legiscan:1713', { matchType: 'manual' })
      const companion = await billRow('b1713')
      expect(companion.matchType).toBe('manual')
      expect(companion.newMatchAt).toBeNull()
    })
  })

  describe('a companion that starts matching records no event for the change it makes to its group\'s tags (#562)', () => {
    // Since #554 a group's tags come from a bill the team tracks, so a match type written alone can move them:
    // the companion becomes tracked, and its analysis (which the model made earlier) now speaks for the group.
    // The bill's comment thread shows only changes people made, so no event records the move.
    type TagsEvent = { billId: string; actorUserId: string | null; field: string; label: string; old: string[]; new: string[] }
    const tagsEvents = async (): Promise<TagsEvent[]> => {
      const rows = await getDb(env.DB).select().from(teamEvents).where(eq(teamEvents.type, 'field_changed')).orderBy(teamEvents.createdAt, rowidOf(teamEvents)).all()
      return rows
        .map(r => ({ billId: r.billId, actorUserId: r.actorUserId, ...JSON.parse(r.metadata!) as Omit<TagsEvent, 'billId' | 'actorUserId'> }))
        .filter(e => e.field === 'tags')
    }
    const analyzedCalls = async () => vi.mocked((await import('../../src/lib/llm')).processBill).mock.calls.length
    const becomesMatching = (flags: Partial<TenantQueueMessage> = { matchType: 'keyword' }) => {
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [identical('A190', 190), identical('S9', 9)], updatedAt: '2026-10-02T00:00:00Z' })
      return deliver('legiscan:1713', flags)
    }

    beforeEach(async () => {
      const db = getDb(env.DB)
      await seedBill({ id: 'l9', billNumber: 'S9', state: 'NJ', externalId: 'legiscan:9', matchType: 'keyword', statusRank: 900 })
      central.set('legiscan:9', { number: 'S9', relatedBills: [identical('A190', 190), identical('S1713', 1713)], statusRank: 900 })
      central.set('legiscan:190', { ...central.get('legiscan:190')!, relatedBills: [identical('S1713', 1713), identical('S9', 9)] })
      central.set('legiscan:1713', { ...central.get('legiscan:1713')!, relatedBills: [identical('A190', 190), identical('S9', 9)] })
      await db.insert(associationConfig).values({ key: 'tag_taxonomy', value: JSON.stringify([{ name: 'Energy' }, { name: 'Labor' }]) })
      await db.update(bills).set({ tags: JSON.stringify(['Labor']) }).where(eq(bills.id, 'a190'))
      await db.update(bills).set({ textR2Key: 'bills/legiscan:1713.html' }).where(eq(bills.id, 'b1713'))
      const llm = await import('../../src/lib/llm')
      vi.mocked(llm.processBill).mockResolvedValue({ summary: 'S1713 summary', tags: ['Energy'], relevanceScore: 5, affectedCitations: [] })
      await deliver('legiscan:190')
      await drain()
      // The companion was analyzed through the group, after the tracked bill, and records nothing: the group's tags are still Labor.
      expect(await billRow('b1713')).toMatchObject({ tenantSummary: 'S1713 summary', matchType: null })
      expect(await tagsEvents()).toEqual([])
    })

    it('records no event when no new analysis runs, though the companion starts matching', async () => {
      const analyses = await analyzedCalls()
      await becomesMatching()
      expect(await analyzedCalls()).toBe(analyses)
      expect((await billRow('b1713')).matchType).toBe('keyword')
      expect(await tagsEvents()).toEqual([])
    })

    it('records none when central says the companion was added by hand', async () => {
      await becomesMatching({ matchType: 'manual' })
      expect(await tagsEvents()).toEqual([])
    })

    it('records none on a metadata-only refresh that carries the match type', async () => {
      await becomesMatching({ matchType: 'keyword', metadataOnly: true })
      expect((await billRow('b1713')).matchType).toBe('keyword')
      expect(await tagsEvents()).toEqual([])
    })

    it('records none on a stub refresh that carries the match type', async () => {
      await becomesMatching({ matchType: 'keyword', stubOnly: true })
      expect((await billRow('b1713')).matchType).toBe('keyword')
      expect(await tagsEvents()).toEqual([])
    })

    it('records none when the delivery also runs a new analysis', async () => {
      const llm = await import('../../src/lib/llm')
      vi.mocked(llm.processBill).mockResolvedValue({ summary: 'S1713 summary again', tags: ['Energy'], relevanceScore: 5, affectedCitations: [] })
      const analyses = await analyzedCalls()
      await becomesMatching({ matchType: 'keyword', forceAI: true })
      expect(await analyzedCalls()).toBe(analyses + 1)
      expect(await tagsEvents()).toEqual([])
    })

    it('records nothing when the group\'s tags are the same after the companion matches', async () => {
      // The tracked bill carries the same tags the companion's analysis has, so the group shows Energy either way.
      await getDb(env.DB).update(bills).set({ tags: JSON.stringify(['Energy']) }).where(eq(bills.id, 'a190'))
      await becomesMatching()
      expect((await billRow('b1713')).matchType).toBe('keyword')
      expect(await tagsEvents()).toEqual([])
    })

    it('records nothing when the companion matches but the tracked bill\'s analysis is more recent', async () => {
      // Both are tracked then, and the most recent analysis wins: the tracked bill's, so the group's tags don't move.
      await getDb(env.DB).update(bills).set({ aiProcessedAt: '2099-01-01 00:00:00' }).where(eq(bills.id, 'a190'))
      await becomesMatching()
      expect(await tagsEvents()).toEqual([])
    })

    it('records nothing when the companion was already matching', async () => {
      await getDb(env.DB).update(bills).set({ matchType: 'keyword' }).where(eq(bills.id, 'b1713'))
      await becomesMatching({ matchType: 'keyword', metadataOnly: true })
      expect(await tagsEvents()).toEqual([])
    })

    it('records nothing when the companion still doesn\'t match', async () => {
      await becomesMatching({ matchType: null, metadataOnly: true })
      expect((await billRow('b1713')).matchType).toBeNull()
      expect(await tagsEvents()).toEqual([])
    })

    it('records nothing for a bill in no group, whose tags are its own either way', async () => {
      central.set('legiscan:190', { number: 'A190', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [], updatedAt: '2026-10-02T00:00:00Z' })
      await deliver('legiscan:190')
      await deliver('legiscan:1713', { metadataOnly: true })
      expect((await billRow('b1713')).groupKey).toBeNull()
      const before = await tagsEvents()
      await deliver('legiscan:1713', { matchType: 'keyword' })
      expect((await billRow('b1713')).matchType).toBe('keyword')
      expect(await tagsEvents()).toEqual(before)
    })
  })

  describe('one delivery can queue only so many companion analyses', () => {
    const COUNT = MAX_COMPANION_ANALYSES_PER_DELIVERY * 2 + 5
    const handleOf = (i: number) => `legiscan:${2000 + i}`
    beforeEach(async () => {
      const members = Array.from({ length: COUNT }, (_, i) => i)
      for (const i of members) {
        await seedBill({ id: `c${i}`, billNumber: `C${i}`, state: 'NJ', externalId: handleOf(i), matchType: null })
        await getDb(env.DB).update(bills).set({ textR2Key: `bills/${handleOf(i)}.html` }).where(eq(bills.id, `c${i}`))
        central.set(handleOf(i), { number: `C${i}`, text: true, relatedBills: [identical('A190', 190)] })
      }
      central.set('legiscan:190', { number: 'A190', text: true, relatedBills: members.map(i => identical(`C${i}`, 2000 + i)) })
    })

    it('queues no more than the cap from one delivery of a large group', async () => {
      await deliver('legiscan:190')
      expect(queued).toHaveLength(MAX_COMPANION_ANALYSES_PER_DELIVERY)
      expect(new Set(queued.map(m => m.billId)).size).toBe(MAX_COMPANION_ANALYSES_PER_DELIVERY)
      expect(queued.every(m => m.groupAnalysis === true)).toBe(true)
    })

    it('doesn\'t queue more by delivering the group again while those are still waiting their turn', async () => {
      await deliver('legiscan:190')
      await deliver('legiscan:190')
      await deliver('legiscan:2003')
      expect(queued).toHaveLength(MAX_COMPANION_ANALYSES_PER_DELIVERY)
    })

    it('analyzes the rest on a later pass, as each analysis finishes, never with more than the cap waiting', async () => {
      const llm = await import('../../src/lib/llm')
      await deliver('legiscan:190')
      let mostWaiting = queued.length
      while (queued.length > 0) {
        await processCentralNotification(queued.shift()!, testEnv(), getDb(env.DB))
        mostWaiting = Math.max(mostWaiting, queued.length)
      }
      expect(mostWaiting).toBe(MAX_COMPANION_ANALYSES_PER_DELIVERY)
      const rows = await getDb(env.DB).select({ id: bills.id, at: bills.aiProcessedAt, matchType: bills.matchType }).from(bills).all()
      const companions = rows.filter(r => r.id.startsWith('c'))
      expect(companions).toHaveLength(COUNT)
      expect(companions.every(r => r.at !== null && r.matchType === null)).toBe(true)
      expect(vi.mocked(llm.processBill)).toHaveBeenCalledTimes(COUNT)
    })

    it('picks the rest up when a later delivery of the group finds the first ones done', async () => {
      await deliver('legiscan:190')
      await drain()
      await deliver('legiscan:190')
      await drain()
      const rows = await getDb(env.DB).select({ id: bills.id, at: bills.aiProcessedAt }).from(bills).all()
      expect(rows.filter(r => r.id.startsWith('c') && r.at === null)).toEqual([])
    })

    it('counts an analysis that has been waiting more than an hour as stalled, for the heal, rather than as holding a place', async () => {
      await deliver('legiscan:190')
      const stuck = queued.splice(0, queued.length)
      expect(stuck).toHaveLength(MAX_COMPANION_ANALYSES_PER_DELIVERY)
      // The messages were lost. Their claims are old enough that the hourly heal owns them.
      await getDb(env.DB).update(bills).set({ aiAttemptedAt: '2026-01-01 00:00:00' }).where(inArray(bills.externalId, stuck.map(m => m.billId)))
      await deliver('legiscan:190')
      expect(queued).toHaveLength(MAX_COMPANION_ANALYSES_PER_DELIVERY)
      expect(queued.some(m => stuck.some(o => o.billId === m.billId))).toBe(false)
    })
  })

  describe('an analyzed companion keeps its metadata current', () => {
    it('takes a stub delivery\'s update while it\'s in a group with a tracked bill', async () => {
      await getDb(env.DB).update(bills).set({ aiProcessedAt: '2026-09-03 00:00:00', tenantSummary: 'Its own', textR2Key: 'bills/legiscan:1713.html', lastAction: 'Introduced' }).where(eq(bills.id, 'b1713'))
      await deliver('legiscan:190')
      central.set('legiscan:1713', { number: 'S1713', text: true, relatedBills: [identical('A190', 190)], updatedAt: '2026-10-02T00:00:00Z', lastAction: 'Passed Senate' })
      await deliver('legiscan:1713', { stubOnly: true })
      expect((await billRow('b1713')).lastAction).toBe('Passed Senate')
    })

    it('still leaves an analyzed bill that is in no group alone, as before', async () => {
      await seedBill({ id: 'solo', billNumber: 'S9', state: 'NJ', externalId: 'legiscan:9', matchType: null, tenantSummary: 'Its own', aiProcessedAt: '2026-09-03 00:00:00', lastAction: 'Introduced' })
      central.set('legiscan:9', { number: 'S9', text: true, relatedBills: [], lastAction: 'Passed Senate' })
      await deliver('legiscan:9', { stubOnly: true })
      expect((await billRow('solo')).lastAction).toBe('Introduced')
    })
  })
})
