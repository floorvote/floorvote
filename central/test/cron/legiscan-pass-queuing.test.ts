import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'
import { sessions, bills, billTenants, tenants, keywordRegistry } from '../../src/db/schema'
import { applyMasterList } from '../../src/cron/sync'
import type { SyncEntry } from '../../src/providers/types'
import { clearDb } from '../helpers/migrations'

// A regression guard for #1082, which gave GovInfo its own ingest queue and
// first-ingests only a tracked moved bill. LegiScan's full pass runs
// applyMasterList with no options and the shared queue (cron/sync.ts runSync),
// and its queuing must not change: a tracked or changed-and-matched bill is
// queued on INGESTOR_QUEUE, a moved bill an instance tracks gets its first
// ingest, and an untracked moved bill gets a stub and no getBill.

vi.mock('../../src/lib/queuesRest', () => ({
  publishBatch: vi.fn().mockResolvedValue(undefined),
  publishMessage: vi.fn().mockResolvedValue(undefined),
  queuesRestEnabled: () => true,
}))

const SESSION = { sessionId: 9200, state: 'NJ', sessionName: 'Test', provider: 'legiscan' }
const covering = [{ tenantId: 't-a', stateCoverage: '["NJ"]', queueId: null }]

const entry = (billId: number, title: string, hash: string): SyncEntry =>
  ({ bill_id: billId, number: `A${billId}`, change_hash: hash, title, description: '' })

function stored(billId: number, title: string, o: Record<string, unknown> = {}) {
  return {
    billId, changeHash: `h${billId}`, sessionId: SESSION.sessionId, state: 'NJ', provider: 'legiscan',
    stateId: 0, billNumber: `A${billId}`, title, status: 1, ...o,
  }
}

const mockQueue = () => ({ sendBatch: vi.fn().mockResolvedValue(undefined), send: vi.fn().mockResolvedValue(undefined) })

beforeEach(async () => {
  await clearDb()
  vi.clearAllMocks()
  const db = drizzle(env.DB, { schema })
  await db.insert(sessions).values({
    sessionId: SESSION.sessionId, state: 'NJ', stateId: 0, yearStart: 2026, yearEnd: 2027, sessionTitle: 'Test', sessionName: 'Test',
  })
  await db.insert(tenants).values({ tenantId: 't-a', name: 't-a', stateCoverage: '["NJ"]', active: true })
  await db.insert(keywordRegistry).values({ tenantId: 't-a', keyword: 'voter' })
})

describe('a LegiScan full pass, with GovInfo\'s queue bound', () => {
  it('queues what it always did, on the shared queue, and stubs an untracked moved bill', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(bills).values(stored(1, 'Voter Rolls Act'))
    await db.insert(bills).values(stored(2, 'Voter ID Act', { carriedFrom: 'govinfo' }))
    await db.insert(bills).values(stored(3, 'Bridge Naming', { carriedFrom: 'govinfo' }))
    await db.insert(bills).values(stored(4, 'Voter Access Act'))
    await db.insert(billTenants).values([
      { billId: 1, tenantId: 't-a', matchType: 'keyword' },
      { billId: 2, tenantId: 't-a', matchType: 'keyword' },
      { billId: 3, tenantId: 't-a', matchType: null },
      { billId: 4, tenantId: 't-a', matchType: 'keyword' },
    ])
    const shared = mockQueue()
    const govinfoQueue = mockQueue()
    const tenantQueue = mockQueue()
    const runEnv = { ...(env as any), INGESTOR_QUEUE: shared, GOVINFO_INGESTOR_QUEUE: govinfoQueue, TENANT_QUEUE_T_A: tenantQueue }

    const ids = await applyMasterList(SESSION,
      [entry(1, 'Voter Rolls Act', 'h1-new'), entry(2, 'Voter ID Act', 'h2-new'), entry(3, 'Bridge Naming', 'h3-new'), entry(4, 'Voter Access Act', 'h4')],
      covering, runEnv, db)

    const sent = shared.sendBatch.mock.calls.flatMap(c => c[0].map((m: any) => m.body))
    // The changed tracked bill, and the tracked moved bill's first ingest. Not
    // the unchanged tracked bill, nor the untracked moved one.
    expect(ids.sort()).toEqual([1, 2])
    expect(sent).toContainEqual({ billId: 1 })
    expect(sent).toContainEqual({ billId: 2, queuedBy: 'legiscan' })
    expect(govinfoQueue.sendBatch).not.toHaveBeenCalled()
    expect(await db.select({ carriedFrom: bills.carriedFrom }).from(bills).where(eq(bills.billId, 3)).get()).toEqual({ carriedFrom: 'govinfo' })
    const stubs = tenantQueue.sendBatch.mock.calls.flatMap(c => c[0].map((m: any) => m.body)).filter((m: any) => m.stubOnly)
    expect(stubs.map((m: any) => m.billId)).toEqual([expect.stringMatching(/:3$/)])
  })

  // After an undo (lib/cutover.ts), bills GovInfo had ingested are LegiScan's again, with
  // carried_from 'govinfo' and the "Identical bill" rows GovInfo wrote. A moved bill's labels are
  // read with both vocabularies (#1083), so LegiScan's pass finds a tracked bill's companion in
  // them: it takes a getBill (one per such companion) for its quiet first ingest, and no stub,
  // whose status would be the undo's move, not the bill's.
  it('after an undo, queues the changed companion of a tracked bill whose label is GovInfo\'s, and stubs it not', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(bills).values(stored(1, 'Voter Rolls Act'))
    await db.insert(bills).values(stored(5, 'Bridge Naming', { carriedFrom: 'govinfo' }))
    await db.insert(billTenants).values([
      { billId: 1, tenantId: 't-a', matchType: 'keyword' },
      { billId: 5, tenantId: 't-a', matchType: null },
    ])
    await db.insert(schema.billSasts).values({ id: 'gi-5-1', billId: 5, typeId: 0, type: 'Identical bill', sastBillNumber: 'A1', sastBillId: 1 })
    const shared = mockQueue()
    const tenantQueue = mockQueue()
    const runEnv = { ...(env as any), INGESTOR_QUEUE: shared, TENANT_QUEUE_T_A: tenantQueue }

    const ids = await applyMasterList(SESSION,
      [entry(1, 'Voter Rolls Act', 'h1'), entry(5, 'Bridge Naming', 'h5-new')], covering, runEnv, db)

    expect(ids).toEqual([5])
    const stubs = tenantQueue.sendBatch.mock.calls.flatMap(c => c[0].map((m: any) => m.body)).filter((m: any) => m.stubOnly)
    expect(stubs).toEqual([])
  })
})
