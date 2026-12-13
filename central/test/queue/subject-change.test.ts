// A re-ingest whose only difference is the bill's subjects (#1201). LegiScan
// adds subjects to a bill without moving its change_hash, and an instance
// stores a bill again only when its `updated_at` moved, so a subject change
// must move it. It is no change a member is told about: no change record, and
// nothing on the delivery but the bill itself.
import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'

vi.mock('../../src/providers/legiscan/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/legiscan/client')>('../../src/providers/legiscan/client')
  return { ...actual, getBill: vi.fn(), getBillText: vi.fn() }
})

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { processIngestorQueue } from '../../src/queue/processor'
import * as legiscan from '../../src/providers/legiscan/client'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'

const db = drizzle(env.DB, { schema })
const STALE = '2026-01-01 00:00:00'
const tenantSend = vi.fn()

type Subject = { subject_id: number; subject_name: string }
const SCHOOLS = { subject_id: 100, subject_name: 'Schools' }
const TAXES = { subject_id: 200, subject_name: 'Taxes' }
const WATER = { subject_id: 300, subject_name: 'Water' }

function bill(subjects: Subject[], overrides: Record<string, unknown> = {}) {
  return {
    bill_id: 9101, change_hash: 'same-hash', session_id: 3100, state: 'ZZ', state_id: 60,
    bill_number: 'HB1', bill_type: 'B', bill_type_id: '1', body: 'H', body_id: 1,
    current_body: 'H', current_body_id: 1, title: 'A prefiled bill', description: 'A prefiled bill',
    status: 1, status_date: '2026-12-01', completed: 0, pending_committee_id: 0,
    url: 'https://legiscan.com/ZZ/bill/HB1/2027', state_link: 'https://legislature.example/hb1',
    progress: [{ date: '2026-12-01', event: 1 }],
    sponsors: [], history: [{ date: '2026-12-01', action: 'Prefiled', chamber: 'H', chamber_id: 1, importance: 1 }],
    sasts: [], subjects, votes: [], texts: [], calendar: [], amendments: [], supplements: [], referrals: [],
    ...overrides,
  }
}

function batch(billId: number) {
  return {
    messages: [{ body: { billId }, ack: vi.fn(), retry: vi.fn(), id: 'm', timestamp: new Date(), attempts: 1 }],
    queue: 'central-legiscan-ingestor', ackAll: vi.fn(), retryAll: vi.fn(),
  } as unknown as MessageBatch<any>
}

const mockEnv = () => ({
  ...(env as any),
  INGESTOR_QUEUE: { send: vi.fn(), sendBatch: vi.fn() },
  TENANT_QUEUE_ACME: { send: tenantSend, sendBatch: tenantSend },
  LEGISCAN_API_KEY: 'test-key',
})

async function ingest(subjects: Subject[], overrides: Record<string, unknown> = {}) {
  vi.mocked(legiscan.getBill).mockResolvedValue(bill(subjects, overrides) as any)
  const b = batch(9101)
  await processIngestorQueue(b, mockEnv(), db)
  expect(b.messages[0].ack).toHaveBeenCalled()
}

const updatedAt = async () =>
  (await env.DB.prepare('SELECT updated_at FROM bills WHERE bill_id = 9101').first<{ updated_at: string }>())!.updated_at
const changeLog = async () =>
  (await env.DB.prepare('SELECT change_type FROM bill_change_log WHERE bill_id = 9101').all()).results.map(r => r.change_type)
async function servedSubjects() {
  const res = await app.request('/api/bills/9101', { headers: { 'x-admin-secret': 'test-secret' } }, env)
  const body = await res.json() as { subjects: unknown[] }
  return body.subjects
}

beforeEach(async () => {
  await clearDb()
  fetchMock.mockReset()
  tenantSend.mockReset()
  vi.mocked(legiscan.getBill).mockReset()
  await db.insert(schema.sessions).values({
    sessionId: 3100, state: 'ZZ', stateId: 60, yearStart: 2027, yearEnd: 2027,
    sessionName: '2027 Regular', sessionTitle: '2027 Regular', sessionTag: '', prefile: 1, sineDie: 0, prior: 0, special: 0,
  })
  await db.insert(schema.tenants).values({ tenantId: 'acme', name: 'Acme', stateCoverage: JSON.stringify(['ZZ']), active: true })
  await ingest([SCHOOLS])
  await db.insert(schema.billTenants).values({ billId: 9101, tenantId: 'acme', matchType: 'keyword' })
  await env.DB.prepare('UPDATE bills SET updated_at = ? WHERE bill_id = 9101').bind(STALE).run()
  tenantSend.mockReset()
})

describe('ingest: a change only to the bill\'s subjects', () => {
  it('moves updated_at when subjects are added under the same change_hash', async () => {
    await ingest([SCHOOLS, TAXES, WATER])
    expect(await updatedAt()).not.toBe(STALE)
    expect(await servedSubjects()).toHaveLength(3)
  })

  it('moves updated_at when a subject is removed', async () => {
    await ingest([])
    expect(await updatedAt()).not.toBe(STALE)
    expect(await servedSubjects()).toEqual([])
  })

  it('moves updated_at when a subject is renamed under the same id', async () => {
    await ingest([{ subject_id: 100, subject_name: 'Public Schools' }])
    expect(await updatedAt()).not.toBe(STALE)
  })

  it('leaves updated_at alone when the subjects are the same', async () => {
    await ingest([SCHOOLS])
    expect(await updatedAt()).toBe(STALE)
  })

  it('leaves updated_at alone when the subjects only come in another order', async () => {
    await ingest([SCHOOLS, TAXES])
    await env.DB.prepare('UPDATE bills SET updated_at = ? WHERE bill_id = 9101').bind(STALE).run()
    await ingest([TAXES, SCHOOLS])
    expect(await updatedAt()).toBe(STALE)
  })

  it('leaves updated_at alone on a second identical ingest of a bill that lists a subject twice', async () => {
    await ingest([SCHOOLS, TAXES, TAXES])
    await env.DB.prepare('UPDATE bills SET updated_at = ? WHERE bill_id = 9101').bind(STALE).run()
    await ingest([SCHOOLS, TAXES, TAXES])
    expect(await updatedAt()).toBe(STALE)
    const rows = await env.DB.prepare('SELECT COUNT(*) AS n FROM bill_subjects WHERE bill_id = 9101').first<{ n: number }>()
    expect(rows!.n).toBe(2)
  })

  it('writes no change record and sends no changes, but still delivers the bill to its instance', async () => {
    const before = await changeLog()
    await ingest([SCHOOLS, TAXES])
    expect(await changeLog()).toEqual(before)
    expect(tenantSend).toHaveBeenCalledTimes(1)
    expect(tenantSend.mock.calls[0][0]).not.toHaveProperty('changes')
    expect(tenantSend.mock.calls[0][0]).toMatchObject({ tenantId: 'acme', forceAI: false, forceMetadata: false })
  })
})
