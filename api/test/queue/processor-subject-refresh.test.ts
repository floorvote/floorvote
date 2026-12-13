import { describe, it, expect, beforeEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { processCentralNotification } from '../../src/queue/processor'
import { getDb } from '../../src/db/client'
import { bills, feedEvents } from '../../src/db/schema'
import { processBill } from '../../src/lib/llm'
import { clearDb, seedBill, seedBillText, stubFetch } from '../helpers'
import type { TenantQueueMessage } from '../../src/types'

// A bill whose subjects changed at central with nothing else (#1201). Central
// moves the bill's updated_at for a subject change and delivers it with no
// changes. The unchanged-bill skip compares that version, so the moved one
// must be stored, subjects and all, with no feed event and no model call. A
// delivery whose version didn't move is still skipped, which is why central
// has to move it.

vi.mock('../../src/lib/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/llm')>()
  return { ...actual, processBill: vi.fn().mockResolvedValue({ summary: 'Changes school funding.', tags: [], relevanceScore: 7 }) }
})

const testEnv = { ...env, TENANT_ID: 'acme', CENTRAL_API_URL: 'https://central.test', CENTRAL_ADMIN_SECRET: 'x' }
const HANDLE = 'bill:9301'
const OLD_VERSION = '2026-12-01 09:00:00'
const NEW_VERSION = '2026-12-11 03:20:00'

const text = { docId: '5101', note: 'Prefiled', date: '2026-12-01', textHash: 'h1', links: [{ url: 'https://legislature.example/hb1.htm', mediaType: 'text/html' }] }
const centralBill = {
  billId: HANDLE, sessionId: 'zz:2027', sessionName: '2027 Regular Session', yearStart: 2027, yearEnd: 2027,
  state: 'ZZ', number: 'HB 1', title: 'School Funding', abstract: 'Changes school funding.',
  status: 'Prefiled', statusDate: '2026-12-01', updatedAt: OLD_VERSION, stateUrl: null,
  textHash: 'h1', textR2Key: 'texts/5101.htm', textStatus: 'in_r2' as const, texts: [text],
  actions: [{ description: 'Prefiled', date: '2026-12-01', chamber: 'lower', classification: [], order: 1 }],
  sponsors: [], votes: [], relatedBills: [], referrals: [],
  subjects: ['Schools'],
}

function serve(bill: Record<string, unknown>) {
  stubFetch((url) => new Response(JSON.stringify(
    url.includes('/text') ? { type: 'html', content: '<p>School funding.</p>', docId: '5101', textHash: 'h1' } : bill,
  ), { status: 200, headers: { 'Content-Type': 'application/json' } }))
}

describe('processCentralNotification: a bill whose only change is its subjects (#1201)', () => {
  const db = () => getDb(env.DB)
  const deliver = () =>
    processCentralNotification({ tenantId: 'acme', billId: HANDLE, forceMetadata: false, forceAI: false, matchType: 'keyword' } as TenantQueueMessage, testEnv as never, db())
  const subjects = async () =>
    (await env.DB.prepare('SELECT subject_name AS name FROM bill_subjects ORDER BY subject_name').all<{ name: string }>()).results.map(r => r.name)
  const billRow = () => db().select().from(bills).where(eq(bills.externalId, HANDLE)).get()
  const feed = () => db().select().from(feedEvents).all()

  beforeEach(async () => {
    await clearDb()
    vi.mocked(processBill).mockClear()
    // An analyzed keyword bill, stored at the old version with one subject.
    serve(centralBill)
    const id = await seedBill({
      externalId: HANDLE, billNumber: 'HB 1', state: 'ZZ', matchType: 'keyword', relevanceScore: 6,
      aiProcessedAt: '2026-12-01 09:05:00', providerUpdatedAt: OLD_VERSION, textR2Key: 'texts/5101.htm', status: 'Prefiled',
    })
    await env.DB.prepare(`UPDATE bills SET last_ai_text_hash = 'h1' WHERE id = ?`).bind(id).run()
    await seedBillText(id, { docId: '5101', textHash: 'h1', date: '2026-12-01' })
    await env.DB.prepare(`INSERT INTO bill_subjects (bill_id, state, subject_name) VALUES (?, 'ZZ', 'Schools')`).bind(id).run()
  })

  it('stores the new subjects when central moved the version, with no feed event and no model call', async () => {
    serve({ ...centralBill, updatedAt: NEW_VERSION, subjects: ['Schools', 'Taxes', 'Roads'] })
    const feedBefore = (await feed()).length

    await deliver()

    expect(await subjects()).toEqual(['Roads', 'Schools', 'Taxes'])
    expect((await billRow())!.providerUpdatedAt).toBe(NEW_VERSION)
    expect(JSON.parse((await billRow())!.subjects!)).toEqual(['Schools', 'Taxes', 'Roads'])
    expect(processBill).not.toHaveBeenCalled()
    expect((await feed()).length).toBe(feedBefore)
  })

  it('removes a subject central dropped', async () => {
    serve({ ...centralBill, updatedAt: NEW_VERSION, subjects: [] })
    await deliver()
    expect(await subjects()).toEqual([])
  })

  it('skips a delivery whose version did not move, new subjects or not', async () => {
    serve({ ...centralBill, subjects: ['Schools', 'Taxes'] })
    await deliver()
    expect(await subjects()).toEqual(['Schools'])
    expect(processBill).not.toHaveBeenCalled()
  })
})
