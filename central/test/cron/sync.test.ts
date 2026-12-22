import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'
import { sessions, bills, billTenants, tenants, keywordRegistry } from '../../src/db/schema'

// Mock the legiscan module — runFullPass uses getMasterListBySession + refreshSessions
// (which calls getSessionList); runRawPass uses getMasterListRaw.
vi.mock('../../src/providers/legiscan/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/legiscan/client')>('../../src/providers/legiscan/client')
  return {
    ...actual,
    getMasterListBySession: vi.fn(),
    getMasterListRaw: vi.fn(),
    getSessionList: vi.fn().mockResolvedValue([]),
  }
})

vi.mock('../../src/lib/queuesRest', () => ({
  publishBatch: vi.fn().mockResolvedValue(undefined),
  publishMessage: vi.fn().mockResolvedValue(undefined),
  queuesRestEnabled: () => true,
}))

import { runSync } from '../../src/cron/sync'
import * as legiscan from '../../src/providers/legiscan/client'
import * as queuesRest from '../../src/lib/queuesRest'
import { clearDb } from '../helpers/migrations'
import { limsSessionId } from '../../src/providers/lims/ids'

function getCurrentEtHour(): number {
  return parseInt(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(new Date()),
    10,
  )
}

beforeEach(async () => {
  await clearDb()
  vi.clearAllMocks()
  // Re-establish the default for getSessionList after clearAllMocks wipes implementations.
  vi.mocked(legiscan.getSessionList).mockResolvedValue([])
})

describe('runSync → runFullPass', () => {
  it('uses each instance’s fixed first coverage year against the session end, including wildcard coverage', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(tenants).values([
      { tenantId: 'all', name: 'All', stateCoverage: '["DC"]' },
      { tenantId: 'new', name: 'New', stateCoverage: '["*"]', coverageStartYear: 2027 },
    ])
    for (const yearEnd of [2026, 2027, 2029]) {
      await db.insert(sessions).values({
        sessionId: yearEnd, state: 'DC', stateId: 51, yearStart: yearEnd - 1, yearEnd,
        sessionTitle: 'Test', sessionName: 'Test', fullSyncHoursEt: JSON.stringify([getCurrentEtHour()]),
      })
    }
    vi.mocked(legiscan.getMasterListBySession).mockImplementation(async (id) => [{
      bill_id: Number(id), number: 'B1', change_hash: 'h', title: 'Roads', description: '',
      status: 1, status_date: '', last_action: '', last_action_date: '', url: '',
    }])
    await runSync({ ...env, INGESTOR_QUEUE: { sendBatch: vi.fn() } } as any, db)
    const links = await db.select().from(billTenants).all()
    const ids = (tenant: string) => links.filter(l => l.tenantId === tenant).map(l => l.billId).sort()
    expect(ids('all')).toEqual([2026, 2027, 2029])
    expect(ids('new')).toEqual([2027, 2029])
  })

  it('writes matchType=keyword for matching tenants, null for non-matching, queues only newly-matched', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()

    await db.insert(sessions).values({
      sessionId: 9001,
      state: 'DC',
      stateId: 51,
      yearStart: 2025,
      yearEnd: 2026,
      sessionTitle: 'Test',
      sessionName: 'Test',
      fullSyncHoursEt: JSON.stringify([etHour]),
      rawSyncHoursEt: JSON.stringify([]),
    })

    await db.insert(tenants).values({
      tenantId: 'test-t',
      name: 'Test',
      stateCoverage: JSON.stringify(['DC']),
      active: true,
    })

    await db.insert(keywordRegistry).values({ tenantId: 'test-t', keyword: 'voter' })

    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      {
        bill_id: 1,
        number: 'B26-0001',
        change_hash: 'h1',
        title: 'Voter ID Act',
        description: 'requires identification',
        status: 1,
        status_date: '2025-01-01',
        last_action: 'introduced',
        last_action_date: '2025-01-01',
        url: 'https://example.com/1',
      },
      {
        bill_id: 2,
        number: 'B26-0002',
        change_hash: 'h2',
        title: 'Bridge Naming',
        description: 'rename a bridge',
        status: 1,
        status_date: '2025-01-01',
        last_action: 'introduced',
        last_action_date: '2025-01-01',
        url: 'https://example.com/2',
      },
    ] as any)

    const sendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), INGESTOR_QUEUE: { sendBatch, send: vi.fn() } }

    await runSync(mockEnv, db)

    const links = await db.select().from(billTenants).all()
    const linkMap = new Map(links.map(l => [l.billId, l.matchType]))
    expect(linkMap.get(1)).toBe('keyword')
    expect(linkMap.get(2)).toBe(null)

    expect(sendBatch).toHaveBeenCalledTimes(1)
    const queued = sendBatch.mock.calls[0][0].map((m: any) => m.body.billId)
    expect(queued).toEqual([1])

    const bill1 = await db.select().from(bills).where(eq(bills.billId, 1)).get()
    expect(bill1?.title).toBe('Voter ID Act')
    expect(bill1?.description).toBe('requires identification')
    expect(bill1?.lastAction).toBe('introduced')
  })

  it('syncs for a good instance while others hold stored coverage that is not a list', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(sessions).values({
      sessionId: 9001, state: 'DC', stateId: 51, yearStart: 2025, yearEnd: 2026, sessionTitle: 'Test', sessionName: 'Test',
      fullSyncHoursEt: JSON.stringify([getCurrentEtHour()]), rawSyncHoursEt: JSON.stringify([]),
    })
    await db.insert(tenants).values([
      { tenantId: 'good-t', name: 'Good', stateCoverage: JSON.stringify(['DC']), active: true },
      { tenantId: 'bad-obj', name: 'Bad', stateCoverage: '{}', active: true },
      { tenantId: 'bad-null', name: 'Bad', stateCoverage: 'null', active: true },
      { tenantId: 'bad-num', name: 'Bad', stateCoverage: '5', active: true },
    ])
    await db.insert(keywordRegistry).values({ tenantId: 'good-t', keyword: 'voter' })
    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 1, number: 'B26-0001', change_hash: 'h1', title: 'Voter ID Act', description: 'x', status: 1,
        status_date: '2025-01-01', last_action: 'introduced', last_action_date: '2025-01-01', url: 'https://example.com/1' },
    ] as any)
    const sendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), INGESTOR_QUEUE: { sendBatch, send: vi.fn() } }

    await expect(runSync(mockEnv, db)).resolves.not.toThrow()

    const links = await db.select().from(billTenants).all()
    expect(links.map(l => [l.billId, l.tenantId, l.matchType])).toEqual([[1, 'good-t', 'keyword']])
  })

  it('preserves matchType=manual across keyword re-evaluation', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()

    await db.insert(sessions).values({
      sessionId: 9001,
      state: 'DC',
      stateId: 51,
      yearStart: 2025,
      yearEnd: 2026,
      sessionTitle: 'Test',
      sessionName: 'Test',
      fullSyncHoursEt: JSON.stringify([etHour]),
      rawSyncHoursEt: JSON.stringify([]),
    })

    await db.insert(tenants).values({
      tenantId: 'test-t',
      name: 'Test',
      stateCoverage: JSON.stringify(['DC']),
      active: true,
    })

    await db.insert(keywordRegistry).values({ tenantId: 'test-t', keyword: 'voter' })

    // Pre-existing: bill 3 is manually added for this tenant, even though it doesn't match keywords.
    await db.insert(bills).values({
      billId: 3,
      changeHash: 'old',
      sessionId: 9001,
      state: 'DC',
      stateId: 51,
      billNumber: 'B26-0003',
      title: 'Bridge Naming',
    })
    await db.insert(billTenants).values({
      billId: 3,
      tenantId: 'test-t',
      matchType: 'manual',
    })

    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      {
        bill_id: 3,
        number: 'B26-0003',
        change_hash: 'new',
        title: 'Bridge Naming',
        description: 'rename a bridge',
        status: 1,
        status_date: '2025-01-01',
        last_action: 'introduced',
        last_action_date: '2025-01-01',
        url: 'https://example.com/3',
      },
    ] as any)

    const sendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), INGESTOR_QUEUE: { sendBatch, send: vi.fn() } }

    await runSync(mockEnv, db)

    const link = await db.select().from(billTenants).where(eq(billTenants.billId, 3)).get()
    expect(link?.matchType).toBe('manual') // unchanged despite keyword non-match
  })

  it('sends stubOnly to tenant queue when bill_tenants exists with match_type=null AND bill changed', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()

    // Session in full mode for this hour
    await db.insert(sessions).values({
      sessionId: 9010, state: 'DC', stateId: 51,
      yearStart: 2025, yearEnd: 2026,
      sessionTitle: 'Test', sessionName: 'Test',
      fullSyncHoursEt: JSON.stringify([etHour]),
      rawSyncHoursEt: JSON.stringify([]),
    })

    await db.insert(tenants).values({
      tenantId: 'test-stub', name: 'Test',
      stateCoverage: JSON.stringify(['DC']),
      active: true,
    })

    // Tenant has NO keywords — so no bill will keyword-match
    // Pre-existing bill + bill_tenants link with match_type=null
    await db.insert(bills).values({
      billId: 30, changeHash: 'old-hash', sessionId: 9010, state: 'DC', stateId: 51,
      billNumber: 'B30', title: 'Pre-existing bill',
    })
    await db.insert(billTenants).values({
      billId: 30, tenantId: 'test-stub', matchType: null,
    })

    // Masterlist: bill 30 with a NEW change_hash
    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 30, number: 'B30', change_hash: 'new-hash',
        title: 'Pre-existing bill — updated',
        description: 'no election keywords here',
        status: 1, status_date: '2026-05-20',
        last_action: 'Committee report', last_action_date: '2026-05-20',
        url: 'https://example.com/30' },
    ] as any)

    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const ingestorSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = {
      ...(env as any),
      INGESTOR_QUEUE: { sendBatch: ingestorSendBatch, send: vi.fn() },
      TENANT_QUEUE_TEST_STUB: { sendBatch: tenantSendBatch, send: vi.fn() },
    }

    await runSync(mockEnv, db)

    // Ingestor should NOT have been called (no matched bill)
    expect(ingestorSendBatch).not.toHaveBeenCalled()

    // Tenant queue should have received exactly one stubOnly message
    expect(tenantSendBatch).toHaveBeenCalledTimes(1)
    const messages = tenantSendBatch.mock.calls[0][0]
    expect(messages).toHaveLength(1)
    expect(messages[0].body).toEqual({
      tenantId: 'test-stub',
      billId: 'legiscan:30',
      stubOnly: true,
    })
  })

  it('delivers stubOnly when a null link is newly created (new non-match bill)', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()

    await db.insert(sessions).values({
      sessionId: 9200, state: 'DC', stateId: 51, yearStart: 2025, yearEnd: 2026,
      sessionTitle: 'T', sessionName: 'T',
      fullSyncHoursEt: JSON.stringify([etHour]), rawSyncHoursEt: JSON.stringify([]),
    })
    // Tenant covers DC, has NO keywords → bill cannot keyword-match.
    await db.insert(tenants).values({
      tenantId: 'test-mon', name: 'T', stateCoverage: JSON.stringify(['DC']), active: true,
    })

    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 50, number: 'B50', change_hash: 'h', title: 'Bridge Naming',
        description: 'rename a bridge', status: 1, status_date: '2025-01-01',
        last_action: 'introduced', last_action_date: '2025-01-01', url: 'https://x/50' },
    ] as any)

    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = {
      ...(env as any),
      INGESTOR_QUEUE: { sendBatch: vi.fn(), send: vi.fn() },
      TENANT_QUEUE_TEST_MON: { sendBatch: tenantSendBatch, send: vi.fn() },
    }

    await runSync(mockEnv, db)

    const link = await db.select().from(billTenants).where(eq(billTenants.billId, 50)).get()
    expect(link?.matchType).toBe(null)

    expect(tenantSendBatch).toHaveBeenCalledTimes(1)
    const messages = tenantSendBatch.mock.calls[0][0]
    expect(messages).toHaveLength(1)
    expect(messages[0].body).toEqual({ tenantId: 'test-mon', billId: 'legiscan:50', stubOnly: true })
  })

  // Release 2 of the neutral handle rename (#305): the stub names the bill by
  // its neutral handle to an instance whose binding reports neutral handles.
  it('names a new stub by the neutral handle to an instance that reads neutral handles', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()
    await db.insert(sessions).values({
      sessionId: 9200, state: 'DC', stateId: 51, yearStart: 2025, yearEnd: 2026,
      sessionTitle: 'T', sessionName: 'T',
      fullSyncHoursEt: JSON.stringify([etHour]), rawSyncHoursEt: JSON.stringify([]),
    })
    await db.insert(tenants).values({ tenantId: 'test-mon', name: 'T', stateCoverage: JSON.stringify(['DC']), active: true })
    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 50, number: 'B50', change_hash: 'h', title: 'Bridge Naming',
        description: 'rename a bridge', status: 1, status_date: '2025-01-01',
        last_action: 'introduced', last_action_date: '2025-01-01', url: 'https://x/50' },
    ] as any)
    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = {
      ...(env as any),
      INGESTOR_QUEUE: { sendBatch: vi.fn(), send: vi.fn() },
      TENANT_QUEUE_TEST_MON: { sendBatch: tenantSendBatch, send: vi.fn() },
      TENANT_TEST_MON: { capabilities: async () => ({ neutralHandles: true }) },
    }

    await runSync(mockEnv, db)

    expect(tenantSendBatch.mock.calls[0][0][0].body).toEqual({ tenantId: 'test-mon', billId: 'bill:50', stubOnly: true })
  })

  it('does not deliver a stub for an existing null link that did not change', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()
    await db.insert(sessions).values({
      sessionId: 9201, state: 'DC', stateId: 51, yearStart: 2025, yearEnd: 2026,
      sessionTitle: 'T', sessionName: 'T',
      fullSyncHoursEt: JSON.stringify([etHour]), rawSyncHoursEt: JSON.stringify([]),
    })
    await db.insert(tenants).values({
      tenantId: 'test-mon2', name: 'T', stateCoverage: JSON.stringify(['DC']), active: true,
    })
    await db.insert(bills).values({
      billId: 51, changeHash: 'h', sessionId: 9201, state: 'DC', stateId: 51,
      billNumber: 'B51', title: 'Bridge Naming',
    })
    await db.insert(billTenants).values({ billId: 51, tenantId: 'test-mon2', matchType: null })

    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 51, number: 'B51', change_hash: 'h', title: 'Bridge Naming',
        description: 'rename', status: 1, status_date: '2025-01-01',
        last_action: 'introduced', last_action_date: '2025-01-01', url: 'https://x/51' },
    ] as any)

    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = {
      ...(env as any),
      INGESTOR_QUEUE: { sendBatch: vi.fn(), send: vi.fn() },
      TENANT_QUEUE_TEST_MON2: { sendBatch: tenantSendBatch, send: vi.fn() },
    }
    await runSync(mockEnv, db)
    expect(tenantSendBatch).not.toHaveBeenCalled()
  })

  it('stubs and does not queue changed unmatched bills, fully ingested or not (LegiScan declares no ingestAll)', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()
    await db.insert(sessions).values({
      sessionId: 9202, state: 'DC', stateId: 51, yearStart: 2025, yearEnd: 2026,
      sessionTitle: 'T', sessionName: 'T',
      fullSyncHoursEt: JSON.stringify([etHour]), rawSyncHoursEt: JSON.stringify([]),
    })
    await db.insert(tenants).values({
      tenantId: 'test-mon3', name: 'T', stateCoverage: JSON.stringify(['DC']), active: true,
    })
    // 53 has had a full ingest, 54 never has, and 55 is new to central.
    await db.insert(bills).values([
      { billId: 53, changeHash: 'old', sessionId: 9202, state: 'DC', stateId: 51, billNumber: 'B53', title: 'Bridge Naming',
        textsFetchedAt: '2026-01-01 00:00:00', detailHash: 'old' },
      { billId: 54, changeHash: 'old', sessionId: 9202, state: 'DC', stateId: 51, billNumber: 'B54', title: 'Road Naming' },
    ])
    await db.insert(billTenants).values([
      { billId: 53, tenantId: 'test-mon3', matchType: null },
      { billId: 54, tenantId: 'test-mon3', matchType: null },
    ])
    const entry = (id: number, title: string) => ({ bill_id: id, number: `B${id}`, change_hash: 'new', title,
      description: 'rename', status: 1, status_date: '2025-01-01',
      last_action: 'reported', last_action_date: '2025-02-01', url: `https://x/${id}` })
    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue(
      [entry(53, 'Bridge Naming'), entry(54, 'Road Naming'), entry(55, 'Tunnel Naming')] as any)

    const ingestorSendBatch = vi.fn().mockResolvedValue(undefined)
    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = {
      ...(env as any),
      INGESTOR_QUEUE: { sendBatch: ingestorSendBatch, send: vi.fn() },
      TENANT_QUEUE_TEST_MON3: { sendBatch: tenantSendBatch, send: vi.fn() },
    }
    await runSync(mockEnv, db)

    const queued = ingestorSendBatch.mock.calls.flatMap(c => c[0].map((m: any) => m.body))
      .filter((b: any) => b.calendarRecheck === undefined)
    expect(queued).toEqual([])
    const stubs = tenantSendBatch.mock.calls.flatMap(c => c[0].map((m: any) => m.body))
    expect(stubs.map((m: any) => m.billId).sort()).toEqual(['legiscan:53', 'legiscan:54', 'legiscan:55'])
    expect(stubs.every((m: any) => m.stubOnly)).toBe(true)
  })

  it('delivers stubs via HTTP for a tenant without a static binding (dynamic queueId)', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()
    await db.insert(sessions).values({
      sessionId: 9202, state: 'DC', stateId: 51, yearStart: 2025, yearEnd: 2026,
      sessionTitle: 'T', sessionName: 'T',
      fullSyncHoursEt: JSON.stringify([etHour]), rawSyncHoursEt: JSON.stringify([]),
    })
    // Tenant has a queueId but NO static TENANT_QUEUE_* binding in mockEnv.
    await db.insert(tenants).values({
      tenantId: 'test-dyn', name: 'T', stateCoverage: JSON.stringify(['DC']),
      active: true, queueId: 'q-123',
    })

    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 52, number: 'B52', change_hash: 'h', title: 'Bridge Naming',
        description: 'rename', status: 1, status_date: '2025-01-01',
        last_action: 'introduced', last_action_date: '2025-01-01', url: 'https://x/52' },
    ] as any)

    const mockEnv = {
      ...(env as any),
      CF_QUEUES_TOKEN: 'tok', CF_ACCOUNT_ID: 'acct',
      INGESTOR_QUEUE: { sendBatch: vi.fn(), send: vi.fn() },
    }
    await runSync(mockEnv, db)

    expect(vi.mocked(queuesRest.publishBatch)).toHaveBeenCalledTimes(1)
    const call = vi.mocked(queuesRest.publishBatch).mock.calls[0]
    expect(call[1]).toBe('q-123') // queueId
    expect(call[2]).toEqual([{ tenantId: 'test-dyn', billId: 'legiscan:52', stubOnly: true }])
  })
})

describe('runSync → runRawPass', () => {
  it('skips both bill lists when no instance covers the year', async () => {
    const db = drizzle(env.DB, { schema })
    const hours = JSON.stringify([getCurrentEtHour()])
    await db.insert(tenants).values({ tenantId: 'new', name: 'New', stateCoverage: '["DC"]', coverageStartYear: 2027 })
    for (const sessionId of [1, 2]) {
      await db.insert(sessions).values({
        sessionId, state: 'DC', stateId: 51, yearStart: 2025, yearEnd: 2026,
        sessionTitle: 'Test', sessionName: 'Test', fullSyncHoursEt: sessionId === 1 ? hours : '[]', rawSyncHoursEt: hours,
      })
    }
    await runSync(env as any, db)
    expect(legiscan.getMasterListRaw).not.toHaveBeenCalled()
    expect(legiscan.getMasterListBySession).not.toHaveBeenCalled()
  })

  it('advances change_hash + queues only matched bills; leaves unmatched stub hash stale', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()

    await db.insert(sessions).values({
      sessionId: 9002,
      state: 'DC',
      stateId: 51,
      yearStart: 2025,
      yearEnd: 2026,
      sessionTitle: 'Test',
      sessionName: 'Test',
      fullSyncHoursEt: JSON.stringify([]),
      rawSyncHoursEt: JSON.stringify([etHour]),
    })

    await db.insert(tenants).values({
      tenantId: 'test-t2',
      name: 'Test',
      stateCoverage: JSON.stringify(['DC']),
      active: true,
    })

    // Seed two bills: 10 is matched (keyword), 11 is not (null matchType).
    await db.insert(bills).values([
      {
        billId: 10,
        changeHash: 'old-10',
        sessionId: 9002,
        state: 'DC',
        stateId: 51,
        billNumber: 'B10',
        title: 'Matched bill',
      },
      {
        billId: 11,
        changeHash: 'old-11',
        sessionId: 9002,
        state: 'DC',
        stateId: 51,
        billNumber: 'B11',
        title: 'Unmatched bill',
      },
    ])

    await db.insert(billTenants).values([
      { billId: 10, tenantId: 'test-t2', matchType: 'keyword' },
      { billId: 11, tenantId: 'test-t2', matchType: null },
    ])

    vi.mocked(legiscan.getMasterListRaw).mockResolvedValue([
      { bill_id: 10, number: 'B10', change_hash: 'new-10' },
      { bill_id: 11, number: 'B11', change_hash: 'new-11' },
    ] as any)

    const sendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), INGESTOR_QUEUE: { sendBatch, send: vi.fn() } }

    await runSync(mockEnv, db)

    expect(sendBatch).toHaveBeenCalledTimes(1)
    const queued = sendBatch.mock.calls[0][0].map((m: any) => m.body.billId)
    expect(queued).toEqual([10])

    const updatedBills = await db.select().from(bills).all()
    const billMap = new Map(updatedBills.map(b => [b.billId, b.changeHash]))
    expect(billMap.get(10)).toBe('new-10') // matched: hash advanced + queued to ingestor
    // Unmatched stub: hash deliberately NOT advanced. The raw masterlist carries no
    // last_action/status, and the raw pass never notifies stub tenants — so if it bumped
    // the hash here, the next full pass (the only pass that refreshes last_action and sends
    // stubOnly) would see no delta and silently swallow the change. Leaving it stale lets
    // the full pass detect and propagate it.
    expect(billMap.get(11)).toBe('old-11')
  })

  it('does not queue new bills (no title to match), but writes a stub row', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()

    await db.insert(sessions).values({
      sessionId: 9003,
      state: 'DC',
      stateId: 51,
      yearStart: 2025,
      yearEnd: 2026,
      sessionTitle: 'Test',
      sessionName: 'Test',
      fullSyncHoursEt: JSON.stringify([]),
      rawSyncHoursEt: JSON.stringify([etHour]),
    })

    await db.insert(tenants).values({
      tenantId: 'test-t3',
      name: 'Test',
      stateCoverage: JSON.stringify(['DC']),
      active: true,
    })

    vi.mocked(legiscan.getMasterListRaw).mockResolvedValue([
      { bill_id: 20, number: 'B20', change_hash: 'fresh' },
    ] as any)

    const sendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), INGESTOR_QUEUE: { sendBatch, send: vi.fn() } }

    await runSync(mockEnv, db)

    // No queue messages — new bill on raw doesn't get queued.
    expect(sendBatch).not.toHaveBeenCalled()

    // But the stub row exists.
    const stub = await db.select().from(bills).where(eq(bills.billId, 20)).get()
    expect(stub).toBeDefined()
    expect(stub?.billNumber).toBe('B20')
    expect(stub?.title).toBe('B20') // title defaults to billNumber for raw stubs
  })
})

describe('runSync → raw-then-full handoff for stub bills (swallow regression)', () => {
  // Regression for the "raw pass swallows stub changes" bug: a match_type=null bill
  // changes; a raw pass runs first and (pre-fix) advanced the stored change_hash, which
  // hid the change from the subsequent full pass — the only pass that refreshes last_action
  // and notifies stub tenants. After the fix, the raw pass leaves the stub hash stale so the
  // full pass still detects the change, refreshes central, and sends stubOnly.
  it('raw pass leaves stub hash stale → next full pass refreshes last_action and sends stubOnly', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()

    await db.insert(sessions).values({
      sessionId: 9100, state: 'NJ', stateId: 30,
      yearStart: 2026, yearEnd: 2027,
      sessionTitle: 'NJ Test', sessionName: 'NJ Test',
      // Phase 1: raw mode this hour.
      fullSyncHoursEt: JSON.stringify([]),
      rawSyncHoursEt: JSON.stringify([etHour]),
    })

    // Tenant has NO keywords, so bill 40 never keyword-matches — it stays a stub.
    await db.insert(tenants).values({
      tenantId: 'test-swallow', name: 'Test',
      stateCoverage: JSON.stringify(['NJ']),
      active: true,
    })

    // Pre-existing stub bill + null link, with an old action.
    await db.insert(bills).values({
      billId: 40, changeHash: 'old-40', sessionId: 9100, state: 'NJ', stateId: 30,
      billNumber: 'A5048', title: 'Prohibits sale of certain products',
      status: 1, statusDate: '2026-05-11',
      lastAction: 'Introduced, Referred to Assembly Consumer Affairs Committee',
      lastActionDate: '2026-05-11',
    })
    await db.insert(billTenants).values({ billId: 40, tenantId: 'test-swallow', matchType: null })

    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const ingestorSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = {
      ...(env as any),
      INGESTOR_QUEUE: { sendBatch: ingestorSendBatch, send: vi.fn() },
      TENANT_QUEUE_TEST_SWALLOW: { sendBatch: tenantSendBatch, send: vi.fn() },
    }

    // --- Phase 1: RAW pass sees the new hash ---
    vi.mocked(legiscan.getMasterListRaw).mockResolvedValue([
      { bill_id: 40, number: 'A5048', change_hash: 'new-40' },
    ] as any)

    await runSync(mockEnv, db)

    // The fix: stub hash is left stale, nothing queued, no tenant notification.
    const afterRaw = await db.select().from(bills).where(eq(bills.billId, 40)).get()
    expect(afterRaw?.changeHash).toBe('old-40')
    expect(ingestorSendBatch).not.toHaveBeenCalled()
    expect(tenantSendBatch).not.toHaveBeenCalled()

    // --- Phase 2: FULL pass later in the day, carrying the real last_action ---
    await db.update(sessions)
      .set({ fullSyncHoursEt: JSON.stringify([etHour]), rawSyncHoursEt: JSON.stringify([]) })
      .where(eq(sessions.sessionId, 9100))

    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 40, number: 'A5048', change_hash: 'new-40',
        title: 'Prohibits sale of certain products',
        description: 'no election keywords here',
        status: 7, status_date: '2026-06-04',
        last_action: 'Reported out of Assembly Comm. with Amendments, 2nd Reading',
        last_action_date: '2026-06-04',
        url: 'https://legiscan.com/NJ/bill/A5048/2026' },
    ] as any)

    await runSync(mockEnv, db)

    // Central bills row is now refreshed with the latest action and hash.
    const afterFull = await db.select().from(bills).where(eq(bills.billId, 40)).get()
    expect(afterFull?.changeHash).toBe('new-40')
    expect(afterFull?.lastAction).toBe('Reported out of Assembly Comm. with Amendments, 2nd Reading')
    expect(afterFull?.lastActionDate).toBe('2026-06-04')

    // And the stub tenant got a stubOnly notification so it can re-fetch the fresh metadata.
    expect(ingestorSendBatch).not.toHaveBeenCalled()
    expect(tenantSendBatch).toHaveBeenCalledTimes(1)
    const messages = tenantSendBatch.mock.calls[0][0]
    expect(messages).toHaveLength(1)
    expect(messages[0].body).toEqual({
      tenantId: 'test-swallow',
      billId: 'legiscan:40',
      stubOnly: true,
    })
  })
})

describe('runSync → wildcard stateCoverage', () => {
  it('syncs all session states when a tenant has stateCoverage ["*"]', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()

    // Two sessions in different states, both already in central DB
    await db.insert(sessions).values([
      {
        sessionId: 7001,
        state: 'DC',
        stateId: 51,
        yearStart: 2025,
        yearEnd: 2026,
        sessionTitle: 'DC Test',
        sessionName: 'DC Test',
        fullSyncHoursEt: JSON.stringify([etHour]),
        rawSyncHoursEt: JSON.stringify([]),
      },
      {
        sessionId: 7002,
        state: 'PA',
        stateId: 39,
        yearStart: 2025,
        yearEnd: 2026,
        sessionTitle: 'PA Test',
        sessionName: 'PA Test',
        fullSyncHoursEt: JSON.stringify([etHour]),
        rawSyncHoursEt: JSON.stringify([]),
      },
    ])

    // A single tenant with wildcard coverage — no explicit states listed
    await db.insert(tenants).values({
      tenantId: 'wildcard-t',
      name: 'Wildcard Tenant',
      stateCoverage: JSON.stringify(['*']),
      active: true,
    })

    // getMasterListBySession returns empty list for both sessions
    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([])

    await runSync(env as any, db)

    // Both sessions must have been synced — verified via session_sync_log rows
    const logRows = await db.select().from(schema.sessionSyncLog).all()
    const syncedSessionIds = logRows.map(r => r.sessionId)
    expect(syncedSessionIds).toContain(7001)
    expect(syncedSessionIds).toContain(7002)
    // A LegiScan pass names no status, so its rows read ok (0045).
    expect(logRows.every(r => r.status === 'ok' && r.error === null)).toBe(true)
  })

  it('still fails a LegiScan pass when its log row cannot be written (only snapshot passes tolerate that)', async () => {
    const db = drizzle(env.DB, { schema })
    await env.DB.exec(`CREATE TRIGGER no_log BEFORE INSERT ON session_sync_log BEGIN SELECT RAISE(ABORT, 'log refused'); END`)
    try {
      const { applyMasterList } = await import('../../src/cron/sync')
      await expect(applyMasterList(
        { sessionId: 7101, state: 'PA', sessionName: 'PA', provider: 'legiscan' }, [], [], env as any, db,
      )).rejects.toThrow()
      // And with the opt-in, the same write failing is noted and the pass returns.
      await expect(applyMasterList(
        { sessionId: 7101, state: 'PA', sessionName: 'PA', provider: 'legiscan' }, [], [], env as any, db, undefined, { tolerateLogFailure: true },
      )).resolves.toEqual([])
    } finally {
      // clearDb() empties tables but keeps triggers; the next test must log freely.
      await env.DB.exec('DROP TRIGGER IF EXISTS no_log')
    }
  })

  it('does not sync sessions when no sessions exist in DB even with wildcard tenant', async () => {
    const db = drizzle(env.DB, { schema })

    // No sessions in DB at all
    await db.insert(tenants).values({
      tenantId: 'wildcard-t2',
      name: 'Wildcard Tenant 2',
      stateCoverage: JSON.stringify(['*']),
      active: true,
    })

    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([])
    vi.mocked(legiscan.getMasterListRaw).mockResolvedValue([])

    await runSync(env as any, db)

    // No sync log entries — nothing to sync
    const logRows = await db.select().from(schema.sessionSyncLog).all()
    expect(logRows).toHaveLength(0)
  })
})

describe('runSync: LIMS sessions', () => {
  it('never asks LegiScan for the masterlist of a LIMS session', async () => {
    const db = drizzle(env.DB, { schema })
    const etHour = getCurrentEtHour()
    const both = { state: 'DC', stateId: 51, yearStart: 2025, yearEnd: 2026, sessionTitle: 'T', sessionName: 'T',
      fullSyncHoursEt: JSON.stringify([etHour]), rawSyncHoursEt: JSON.stringify([]) }
    await db.insert(sessions).values([
      { sessionId: 9300, ...both },
      { sessionId: limsSessionId(26), ...both, provider: 'lims' },
    ])
    await db.insert(tenants).values({ tenantId: 'test-lims', name: 'T', stateCoverage: JSON.stringify(['DC']), active: true })
    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([])

    await runSync({ ...(env as any), INGESTOR_QUEUE: { sendBatch: vi.fn(), send: vi.fn() } }, db)

    const asked = vi.mocked(legiscan.getMasterListBySession).mock.calls.map(c => c[0])
    expect(asked).toEqual([9300])
  })
})

// #637: a bill an instance didn't match, whose identical companion it tracks, is in a companion group
// there, so its changes are a full ingest (changes and calendar), not a stub, which carries neither.
describe('runSync → runFullPass: a companion of a tracked bill', () => {
  const db = () => drizzle(env.DB, { schema })

  async function setup(opts: { relation?: string; companionLink?: 'keyword' | null }) {
    const etHour = getCurrentEtHour()
    await db().insert(sessions).values({
      sessionId: 9100, state: 'DC', stateId: 51, yearStart: 2025, yearEnd: 2026,
      sessionTitle: 'Test', sessionName: 'Test',
      fullSyncHoursEt: JSON.stringify([etHour]), rawSyncHoursEt: JSON.stringify([]),
    })
    await db().insert(tenants).values({ tenantId: 'test-comp', name: 'Test', stateCoverage: JSON.stringify(['DC']), active: true })
    for (const [billId, hash] of [[60, 'old'], [61, 'old']] as const) {
      await db().insert(bills).values({ billId, changeHash: hash, sessionId: 9100, state: 'DC', stateId: 51, billNumber: `B${billId}`, title: `Bill ${billId}` })
    }
    // Bill 60 is the tracked bill (or not, per the case); bill 61 is the companion the instance didn't match.
    await db().insert(billTenants).values({ billId: 60, tenantId: 'test-comp', matchType: opts.companionLink === undefined ? 'keyword' : opts.companionLink })
    await db().insert(billTenants).values({ billId: 61, tenantId: 'test-comp', matchType: null })
    await db().insert(schema.billSasts).values({
      id: crypto.randomUUID(), billId: 61, typeId: 1, type: opts.relation ?? 'Same As', sastBillNumber: 'B60', sastBillId: 60,
    })
  }
  const entry = (billId: number, hash: string) => ({
    bill_id: billId, number: `B${billId}`, change_hash: hash, title: `Bill ${billId}`, description: 'nothing relevant',
    status: 1, status_date: '2026-05-20', last_action: 'Referred', last_action_date: '2026-05-20', url: 'https://example.com',
  })
  async function run(entries: ReturnType<typeof entry>[]) {
    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue(entries as any)
    const ingestorSendBatch = vi.fn().mockResolvedValue(undefined)
    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    await runSync({ ...(env as any), INGESTOR_QUEUE: { sendBatch: ingestorSendBatch, send: vi.fn() }, TENANT_QUEUE_TEST_COMP: { sendBatch: tenantSendBatch, send: vi.fn() } }, db())
    return ingestorSendBatch.mock.calls.flatMap(c => c[0].map((m: any) => m.body.billId as number))
  }

  it('queues a changed companion for a full ingest, so it is delivered its changes and calendar', async () => {
    await setup({})
    expect(await run([entry(60, 'old'), entry(61, 'new')])).toEqual([61])
  })

  it('finds the tracked bill from either side of the relation', async () => {
    await setup({})
    // The relation is stored on the companion pointing at the tracked bill; here the tracked bill is the one that changes.
    await db().update(billTenants).set({ matchType: 'keyword' }).where(eq(billTenants.billId, 61))
    await db().update(billTenants).set({ matchType: null }).where(eq(billTenants.billId, 60))
    expect(await run([entry(60, 'new'), entry(61, 'old')])).toEqual([60])
  })

  it('looks up no relations on a pass that changed no bill an instance doesn\'t hold by hand, and some on one that did', async () => {
    await setup({})
    const prepare = vi.spyOn(env.DB, 'prepare')
    const lookups = () => prepare.mock.calls.filter(c => String(c[0]).includes('bill_sasts'))
    // Bill 60 is held by hand and changed, bill 61 is unmatched and unchanged: nothing needs a companion check.
    await db().update(billTenants).set({ matchType: 'manual' }).where(eq(billTenants.billId, 60))
    await run([entry(60, 'new'), entry(61, 'old')])
    expect(lookups()).toHaveLength(0)
    // The unmatched bill changes: now it does.
    await run([entry(60, 'new'), entry(61, 'new')])
    expect(lookups().length).toBeGreaterThan(0)
    prepare.mockRestore()
  })

  it('still queues a keyword-linked bill whose changed title drops its match, when the instance tracks its companion', async () => {
    await setup({})
    // Bill 61 matched before; the tenant has no keyword for its new title, so this pass drops the link to null.
    await db().update(billTenants).set({ matchType: 'keyword' }).where(eq(billTenants.billId, 61))
    expect(await run([entry(60, 'old'), entry(61, 'new')])).toEqual([61])
  })

  it('does not queue an unchanged companion', async () => {
    await setup({})
    expect(await run([entry(60, 'old'), entry(61, 'old')])).toEqual([])
  })

  it('does not queue a companion when the instance tracks neither bill', async () => {
    await setup({ companionLink: null })
    expect(await run([entry(60, 'old'), entry(61, 'new')])).toEqual([])
  })

  it('does not queue a bill whose relation is not an identical one', async () => {
    await setup({ relation: 'Related' })
    expect(await run([entry(60, 'old'), entry(61, 'new')])).toEqual([])
  })
})
