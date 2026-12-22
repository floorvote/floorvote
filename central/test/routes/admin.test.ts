import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'

// backfill-stub-actions re-pulls getMasterListBySession; mock it. (reingest-tenant tests below
// don't touch the legiscan lib, so this mock is inert for them.)
vi.mock('../../src/providers/legiscan/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/legiscan/client')>('../../src/providers/legiscan/client')
  return { ...actual, getMasterListBySession: vi.fn() }
})
import * as legiscan from '../../src/providers/legiscan/client'
import { clearDb } from '../helpers/migrations'

beforeEach(async () => {
  await clearDb()
})

async function seedTenantWithBills(opts: {
  tenantId: string
  keywordBillIds?: number[]
  manualBillIds?: number[]
  nullBillIds?: number[]
}) {
  const db = drizzle(env.DB, { schema })
  await db.insert(schema.tenants).values({
    tenantId: opts.tenantId,
    name: opts.tenantId,
    active: true,
    stateCoverage: '["RI"]',
  })
  await db.insert(schema.sessions).values({
    sessionId: 1, state: 'RI', stateId: 0,
    yearStart: 2026, yearEnd: 2026,
    sessionName: '2026', sessionTitle: '2026', sessionTag: '',
    prefile: 0, sineDie: 0, prior: 0, special: 0,
  })

  const all = [
    ...(opts.keywordBillIds ?? []).map(id => ({ id, mt: 'keyword' as const })),
    ...(opts.manualBillIds ?? []).map(id => ({ id, mt: 'manual' as const })),
    ...(opts.nullBillIds ?? []).map(id => ({ id, mt: null })),
  ]
  for (const { id, mt } of all) {
    await db.insert(schema.bills).values({
      billId: id, sessionId: 1, state: 'RI', stateId: 0,
      billNumber: `H${id}`, title: `Bill ${id}`,
      changeHash: 'hash', status: 1,
    })
    await db.insert(schema.billTenants).values({
      billId: id, tenantId: opts.tenantId, matchType: mt,
    })
  }
}

function envWithMockedQueue() {
  const sendBatch = vi.fn().mockResolvedValue(undefined)
  const send = vi.fn().mockResolvedValue(undefined)
  return {
    env: { ...(env as any), INGESTOR_QUEUE: { sendBatch, send } },
    sendBatch,
    send,
  }
}

describe('POST /admin/reingest-tenant/:tenantId', () => {
  it('returns 401 without admin secret', async () => {
    const res = await app.request(
      '/api/admin/reingest-tenant/test-tenant',
      { method: 'POST' },
      env,
    )
    expect(res.status).toBe(401)
  })

  it('returns 404 for unknown tenant', async () => {
    const res = await app.request(
      '/api/admin/reingest-tenant/does-not-exist',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      env,
    )
    expect(res.status).toBe(404)
  })

  it('defaults to dry run: returns count, does NOT queue', async () => {
    await seedTenantWithBills({
      tenantId: 'test-tenant',
      keywordBillIds: [1, 2, 3],
      manualBillIds: [4],
      nullBillIds: [5, 6],
    })
    const { env: mockEnv, sendBatch } = envWithMockedQueue()

    const res = await app.request(
      '/api/admin/reingest-tenant/test-tenant',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({
      tenantId: 'test-tenant',
      matched: 4,           // 3 keyword + 1 manual, NOT the 2 null
      wouldQueue: 4,
      dryRun: true,
    })
    expect(body.note).toContain('confirm=true')
    expect(sendBatch).not.toHaveBeenCalled()
  })

  it('with confirm=true: actually queues matched bills', async () => {
    await seedTenantWithBills({
      tenantId: 'test-tenant',
      keywordBillIds: [10, 20],
      manualBillIds: [30],
      nullBillIds: [40],  // should be excluded
    })
    const { env: mockEnv, sendBatch } = envWithMockedQueue()

    const res = await app.request(
      '/api/admin/reingest-tenant/test-tenant?confirm=true',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({
      tenantId: 'test-tenant',
      matched: 3,
      queued: 3,
      dryRun: false,
    })

    expect(sendBatch).toHaveBeenCalledTimes(1)
    const messages = sendBatch.mock.calls[0][0]
    expect(messages).toHaveLength(3)
    for (const m of messages) {
      expect(m.body.forceAI).toBeUndefined()  // never re-run AI
    }
    const queuedIds = messages.map((m: any) => m.body.billId).sort((a: number, b: number) => a - b)
    expect(queuedIds).toEqual([10, 20, 30])
  })

  it('with confirm=true on a tenant with no matched bills: queues nothing, returns 0', async () => {
    await seedTenantWithBills({
      tenantId: 'test-tenant',
      nullBillIds: [1, 2, 3],
    })
    const { env: mockEnv, sendBatch } = envWithMockedQueue()

    const res = await app.request(
      '/api/admin/reingest-tenant/test-tenant?confirm=true',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({ matched: 0, queued: 0, dryRun: false })
    expect(sendBatch).not.toHaveBeenCalled()
  })

  it('batches sends in chunks of 100', async () => {
    // Cloudflare queue sendBatch max is 100; the endpoint must chunk.
    const ids = Array.from({ length: 250 }, (_, i) => i + 1)
    await seedTenantWithBills({ tenantId: 'big-tenant', keywordBillIds: ids })
    const { env: mockEnv, sendBatch } = envWithMockedQueue()

    const res = await app.request(
      '/api/admin/reingest-tenant/big-tenant?confirm=true',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    expect(sendBatch).toHaveBeenCalledTimes(3) // 100 + 100 + 50
    const batchSizes = sendBatch.mock.calls.map(c => c[0].length).sort((a, b) => b - a)
    expect(batchSizes).toEqual([100, 100, 50])
  })

  it('only includes bills for the requested tenant, not bills from other tenants', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 't1', name: 't1', active: true, stateCoverage: '["RI"]' },
      { tenantId: 't2', name: 't2', active: true, stateCoverage: '["RI"]' },
    ])
    await db.insert(schema.sessions).values({
      sessionId: 1, state: 'RI', stateId: 0,
      yearStart: 2026, yearEnd: 2026,
      sessionName: '2026', sessionTitle: '2026', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    for (const id of [100, 200, 300]) {
      await db.insert(schema.bills).values({
        billId: id, sessionId: 1, state: 'RI', stateId: 0,
        billNumber: `H${id}`, title: `Bill ${id}`, changeHash: 'h', status: 1,
      })
    }
    // t1 tracks 100 and 200; t2 tracks 300
    await db.insert(schema.billTenants).values([
      { billId: 100, tenantId: 't1', matchType: 'keyword' },
      { billId: 200, tenantId: 't1', matchType: 'manual' },
      { billId: 300, tenantId: 't2', matchType: 'keyword' },
    ])
    const { env: mockEnv, sendBatch } = envWithMockedQueue()

    const res = await app.request(
      '/api/admin/reingest-tenant/t1?confirm=true',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.matched).toBe(2)
    const queuedIds = sendBatch.mock.calls[0][0].map((m: any) => m.body.billId).sort()
    expect(queuedIds).toEqual([100, 200])
  })
})

describe('POST /admin/backfill-stub-actions/:tenantId', () => {
  it('returns 401 without admin secret', async () => {
    const res = await app.request('/api/admin/backfill-stub-actions/bf', { method: 'POST' }, env)
    expect(res.status).toBe(401)
  })

  it('refreshes central + notifies only stale stubs; leaves matched bills and current stubs alone', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({
      tenantId: 'bf', name: 'bf', active: true, stateCoverage: '["RI"]',
    })
    await db.insert(schema.sessions).values({
      sessionId: 1, state: 'RI', stateId: 0,
      yearStart: 2026, yearEnd: 2026,
      sessionName: '2026', sessionTitle: '2026', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })

    // 500: stale stub — masterlist hash already matches (the swallow), but last_action is newer.
    // 501: matched (keyword) — must be ignored by the backfill.
    // 502: stub whose action already matches the masterlist — must be ignored (not stale).
    await db.insert(schema.bills).values([
      { billId: 500, sessionId: 1, state: 'RI', stateId: 0, billNumber: 'H500', title: 'Bill 500',
        changeHash: 'same-hash', status: 1, statusDate: '2026-01-01',
        lastAction: 'Introduced', lastActionDate: '2026-01-01' },
      { billId: 501, sessionId: 1, state: 'RI', stateId: 0, billNumber: 'H501', title: 'Bill 501',
        changeHash: 'h501', status: 1, statusDate: '2026-01-01',
        lastAction: 'Introduced', lastActionDate: '2026-01-01' },
      { billId: 502, sessionId: 1, state: 'RI', stateId: 0, billNumber: 'H502', title: 'Bill 502',
        changeHash: 'h502', status: 1, statusDate: '2026-02-02',
        lastAction: 'Already current', lastActionDate: '2026-02-02' },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 500, tenantId: 'bf', matchType: null },
      { billId: 501, tenantId: 'bf', matchType: 'keyword' },
      { billId: 502, tenantId: 'bf', matchType: null },
    ])

    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 500, number: 'H500', change_hash: 'same-hash', title: 'Bill 500',
        description: null, status: 7, status_date: '2026-06-04',
        last_action: 'Reported out of committee', last_action_date: '2026-06-04',
        url: 'https://legiscan.com/RI/bill/H500' },
      { bill_id: 501, number: 'H501', change_hash: 'h501-new', title: 'Bill 501',
        description: null, status: 7, status_date: '2026-06-04',
        last_action: 'Matched bill moved', last_action_date: '2026-06-04', url: null },
      { bill_id: 502, number: 'H502', change_hash: 'h502', title: 'Bill 502',
        description: null, status: 1, status_date: '2026-02-02',
        last_action: 'Already current', last_action_date: '2026-02-02', url: null },
    ] as any)

    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = {
      ...(env as any),
      TENANT_QUEUE_BF: { sendBatch: tenantSendBatch, send: vi.fn() },
    }

    const res = await app.request(
      '/api/admin/backfill-stub-actions/bf',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    // refreshed=1 (only 500 was stale); notified=2 (both stubs 500 and 502 notified,
    // regardless of staleness — decoupled refresh/notify fixes the second-tenant problem).
    expect(body).toMatchObject({ tenantId: 'bf', sessionsChecked: 1, refreshed: 1, notified: 2 })

    // Stale stub 500 was refreshed in central.
    const b500 = await db.select().from(schema.bills).where(eq(schema.bills.billId, 500)).get()
    expect(b500?.lastAction).toBe('Reported out of committee')
    expect(b500?.lastActionDate).toBe('2026-06-04')
    expect(b500?.status).toBe(7)

    // Matched bill 501 and current stub 502 were left untouched in central.
    const b501 = await db.select().from(schema.bills).where(eq(schema.bills.billId, 501)).get()
    expect(b501?.lastAction).toBe('Introduced')
    const b502 = await db.select().from(schema.bills).where(eq(schema.bills.billId, 502)).get()
    expect(b502?.lastAction).toBe('Already current')

    // Both stubs (500 and 502) receive stubOnly notifications; matched bill 501 does not.
    expect(tenantSendBatch).toHaveBeenCalledTimes(1)
    const messages = tenantSendBatch.mock.calls[0][0]
    expect(messages).toHaveLength(2)
    const sentIds = messages.map((m: any) => m.body.billId).sort()
    expect(sentIds).toEqual(['legiscan:500', 'legiscan:502'])
    for (const m of messages) {
      expect(m.body.stubOnly).toBe(true)
      expect(m.body.tenantId).toBe('bf')
    }
  })

  it('rejects wildcard tenants without an explicit sessionId', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({
      tenantId: 'wild', name: 'wild', active: true, stateCoverage: '["*"]',
    })
    const mockEnv = { ...(env as any), TENANT_QUEUE_WILD: { sendBatch: vi.fn(), send: vi.fn() } }

    const res = await app.request(
      '/api/admin/backfill-stub-actions/wild',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )
    expect(res.status).toBe(400)
    const body = await res.json() as any
    expect(body.error).toContain('sessionId')
  })

  it('returns typed 500 when getMasterListBySession throws', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({
      tenantId: 'bf-err', name: 'bf-err', active: true, stateCoverage: '["RI"]',
    })
    await db.insert(schema.sessions).values({
      sessionId: 10, state: 'RI', stateId: 0,
      yearStart: 2026, yearEnd: 2026,
      sessionName: '2026', sessionTitle: '2026', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    vi.mocked(legiscan.getMasterListBySession).mockRejectedValue(new Error('LegiScan timeout'))
    const mockEnv = { ...(env as any), TENANT_QUEUE_BF_ERR: { sendBatch: vi.fn(), send: vi.fn() } }

    const res = await app.request(
      '/api/admin/backfill-stub-actions/bf-err?sessionId=10',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(500)
    const body = await res.json() as any
    expect(body).toMatchObject({ ok: false, error: 'masterlist_fetch_failed', sessionId: 10 })
  })

  it('returns 404 without calling LegiScan for a sessionId central has no row for', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({
      tenantId: 'bf-none', name: 'bf-none', active: true, stateCoverage: '["RI"]',
    })
    vi.mocked(legiscan.getMasterListBySession).mockReset()
    const mockEnv = { ...(env as any), TENANT_QUEUE_BF_NONE: { sendBatch: vi.fn(), send: vi.fn() } }

    const res = await app.request(
      '/api/admin/backfill-stub-actions/bf-none?sessionId=999',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(404)
    expect(legiscan.getMasterListBySession).not.toHaveBeenCalled()
  })

  it("asks LegiScan only for its own sessions, by each session's provider", async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({
      tenantId: 'bf-dc', name: 'bf-dc', active: true, stateCoverage: '["DC"]',
    })
    const session = { state: 'DC', stateId: 51, yearStart: 2026, yearEnd: 2026, sessionName: '2026', sessionTitle: '2026' }
    // A LIMS session whose id is a LegiScan-sized number: only its provider
    // column says LegiScan has never heard of it.
    await db.insert(schema.sessions).values([
      { sessionId: 40, ...session },
      { sessionId: 41, ...session, provider: 'lims', sessionTag: 'CP26' },
    ])
    vi.mocked(legiscan.getMasterListBySession).mockReset().mockResolvedValue([])
    const mockEnv = { ...(env as any), TENANT_QUEUE_BF_DC: { sendBatch: vi.fn(), send: vi.fn() } }

    const res = await app.request(
      '/api/admin/backfill-stub-actions/bf-dc',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    expect(vi.mocked(legiscan.getMasterListBySession).mock.calls.map(c => c[0])).toEqual([40])
  })

  it('returns typed 429 with Retry-After header when queue.sendBatch throws', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({
      tenantId: 'bf-q', name: 'bf-q', active: true, stateCoverage: '["RI"]',
    })
    await db.insert(schema.sessions).values({
      sessionId: 20, state: 'RI', stateId: 0,
      yearStart: 2026, yearEnd: 2026,
      sessionName: '2026', sessionTitle: '2026', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    await db.insert(schema.bills).values({
      billId: 600, sessionId: 20, state: 'RI', stateId: 0,
      billNumber: 'H600', title: 'Bill 600', changeHash: 'h600', status: 1,
      lastAction: 'Introduced', lastActionDate: '2026-01-01',
    })
    await db.insert(schema.billTenants).values({
      billId: 600, tenantId: 'bf-q', matchType: null,
    })

    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 600, number: 'H600', change_hash: 'h600-new', title: 'Bill 600',
        description: null, status: 2, status_date: '2026-06-01',
        last_action: 'Passed committee', last_action_date: '2026-06-01', url: null },
    ] as any)

    // Queue throws on sendBatch — simulates backpressure / throttling.
    const tenantSendBatch = vi.fn().mockRejectedValue(new Error('Queue capacity exceeded'))
    const mockEnv = { ...(env as any), TENANT_QUEUE_BF_Q: { sendBatch: tenantSendBatch, send: vi.fn() } }

    const res = await app.request(
      '/api/admin/backfill-stub-actions/bf-q?sessionId=20',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('30')
    const body = await res.json() as any
    expect(body).toMatchObject({ ok: false, error: 'queue_backpressure', refreshed: 1 })
  })

  it('notifies tenant for all in-scope stubs even when central is already fresh (second-tenant scenario)', async () => {
    // Simulates: first tenant ran backfill-stub-actions and freshened central.
    // Now second tenant runs the same route. central is already up-to-date, so
    // refreshed=0 — but the tenant must still receive stubOnly notifications for
    // its own stubs so its local bill rows get updated from central.
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({
      tenantId: 'tenant2', name: 'tenant2', active: true, stateCoverage: '["RI"]',
    })
    await db.insert(schema.sessions).values({
      sessionId: 30, state: 'RI', stateId: 0,
      yearStart: 2026, yearEnd: 2026,
      sessionName: '2026', sessionTitle: '2026', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    // Bills are ALREADY fresh in central (first tenant already updated them).
    await db.insert(schema.bills).values([
      { billId: 700, sessionId: 30, state: 'RI', stateId: 0, billNumber: 'H700', title: 'Bill 700',
        changeHash: 'new-hash', status: 3, lastAction: 'Passed committee', lastActionDate: '2026-06-01' },
      { billId: 701, sessionId: 30, state: 'RI', stateId: 0, billNumber: 'H701', title: 'Bill 701',
        changeHash: 'new-hash-2', status: 4, lastAction: 'Senate referred', lastActionDate: '2026-06-05' },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 700, tenantId: 'tenant2', matchType: null },
      { billId: 701, tenantId: 'tenant2', matchType: null },
    ])

    // Masterlist exactly matches central — no stale bills at all.
    vi.mocked(legiscan.getMasterListBySession).mockResolvedValue([
      { bill_id: 700, number: 'H700', change_hash: 'new-hash', title: 'Bill 700',
        description: null, status: 3, status_date: '2026-06-01',
        last_action: 'Passed committee', last_action_date: '2026-06-01', url: null },
      { bill_id: 701, number: 'H701', change_hash: 'new-hash-2', title: 'Bill 701',
        description: null, status: 4, status_date: '2026-06-05',
        last_action: 'Senate referred', last_action_date: '2026-06-05', url: null },
    ] as any)

    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), TENANT_QUEUE_TENANT2: { sendBatch: tenantSendBatch, send: vi.fn() } }

    const res = await app.request(
      '/api/admin/backfill-stub-actions/tenant2?sessionId=30',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    // Nothing was stale in central — refreshed stays 0.
    expect(body).toMatchObject({ ok: true, tenantId: 'tenant2', refreshed: 0, notified: 2 })

    // But the tenant still received stubOnly notifications for both its stubs.
    expect(tenantSendBatch).toHaveBeenCalledTimes(1)
    const messages = tenantSendBatch.mock.calls[0][0]
    expect(messages).toHaveLength(2)
    const sentIds = messages.map((m: any) => m.body.billId).sort()
    expect(sentIds).toEqual(['legiscan:700', 'legiscan:701'])
    for (const m of messages) {
      expect(m.body.stubOnly).toBe(true)
      expect(m.body.tenantId).toBe('tenant2')
    }
  })
})

// Shared seed for /refresh-stubs and /refresh-metadata: a tenant tracking bills
// across two states, both matched (keyword) and unmatched (null match_type).
async function seedTenantWithStatesAndMatch(tenantId: string) {
  const db = drizzle(env.DB, { schema })
  await db.insert(schema.tenants).values({
    tenantId, name: tenantId, active: true, stateCoverage: '["AZ","RI"]',
  })
  await db.insert(schema.sessions).values([
    { sessionId: 1, state: 'AZ', stateId: 0, yearStart: 2026, yearEnd: 2026,
      sessionName: '2026', sessionTitle: '2026', sessionTag: '', prefile: 0, sineDie: 0, prior: 0, special: 0 },
    { sessionId: 2, state: 'RI', stateId: 0, yearStart: 2026, yearEnd: 2026,
      sessionName: '2026', sessionTitle: '2026', sessionTag: '', prefile: 0, sineDie: 0, prior: 0, special: 0 },
  ])
  // 10, 11: AZ, unmatched stubs. 12: RI, unmatched stub.
  // 20, 21: AZ, matched. 22: RI, matched.
  await db.insert(schema.bills).values([
    { billId: 10, sessionId: 1, state: 'AZ', stateId: 0, billNumber: 'H10', title: 'Bill 10', changeHash: 'h', status: 1 },
    { billId: 11, sessionId: 1, state: 'AZ', stateId: 0, billNumber: 'H11', title: 'Bill 11', changeHash: 'h', status: 1 },
    { billId: 12, sessionId: 2, state: 'RI', stateId: 0, billNumber: 'H12', title: 'Bill 12', changeHash: 'h', status: 1 },
    { billId: 20, sessionId: 1, state: 'AZ', stateId: 0, billNumber: 'H20', title: 'Bill 20', changeHash: 'h', status: 1 },
    { billId: 21, sessionId: 1, state: 'AZ', stateId: 0, billNumber: 'H21', title: 'Bill 21', changeHash: 'h', status: 1 },
    { billId: 22, sessionId: 2, state: 'RI', stateId: 0, billNumber: 'H22', title: 'Bill 22', changeHash: 'h', status: 1 },
  ])
  await db.insert(schema.billTenants).values([
    { billId: 10, tenantId, matchType: null },
    { billId: 11, tenantId, matchType: null },
    { billId: 12, tenantId, matchType: null },
    { billId: 20, tenantId, matchType: 'keyword' },
    { billId: 21, tenantId, matchType: 'manual' },
    { billId: 22, tenantId, matchType: 'keyword' },
  ])
}

it.each([
  ['refresh-stubs', ['legiscan:12']],
  ['refresh-metadata', ['legiscan:21', 'legiscan:22']],
  ['refresh-metadata?state=AZ', ['legiscan:21']],
] as const)('respects coverage and manual picks on %s', async (route, expected) => {
  await seedTenantWithStatesAndMatch('limited')
  await env.DB.prepare("UPDATE tenants SET coverage_start_year = 2027 WHERE tenant_id = 'limited'").run()
  await env.DB.prepare('UPDATE sessions SET year_end = 2027 WHERE session_id = 2').run()
  const sendBatch = vi.fn().mockResolvedValue(undefined)
  const [action, query] = route.split('?')
  const res = await app.request('/api/admin/' + action + '/limited' + (query ? '?' + query : ''),
    { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
    { ...(env as any), TENANT_QUEUE_LIMITED: { sendBatch, send: vi.fn() } })
  expect(res.status).toBe(200)
  expect(sendBatch.mock.calls.flatMap(([batch]) => batch.map((m: any) => m.body.billId)).sort()).toEqual(expected)
})

describe('POST /admin/refresh-stubs/:tenantId', () => {
  it('returns 401 without admin secret', async () => {
    const res = await app.request('/api/admin/refresh-stubs/test-tenant', { method: 'POST' }, env)
    expect(res.status).toBe(401)
  })

  it('returns 404 for unknown tenant', async () => {
    const res = await app.request(
      '/api/admin/refresh-stubs/does-not-exist',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      env,
    )
    expect(res.status).toBe(404)
  })

  it('with no state param, queues every unmatched bill regardless of state', async () => {
    await seedTenantWithStatesAndMatch('rs-all')
    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), TENANT_QUEUE_RS_ALL: { sendBatch: tenantSendBatch, send: vi.fn() } }

    const res = await app.request(
      '/api/admin/refresh-stubs/rs-all',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({ ok: true, tenantId: 'rs-all', queued: 3, state: null })
    expect(tenantSendBatch).toHaveBeenCalledTimes(1)
    const messages = tenantSendBatch.mock.calls[0][0]
    const ids = messages.map((m: any) => m.body.billId).sort()
    expect(ids).toEqual(['legiscan:10', 'legiscan:11', 'legiscan:12'])
    for (const m of messages) {
      expect(m.body.stubOnly).toBe(true)
      expect(m.body.metadataOnly).toBeUndefined()
    }
  })

  it('with ?state=AZ, queues only unmatched Arizona bills', async () => {
    await seedTenantWithStatesAndMatch('rs-az')
    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), TENANT_QUEUE_RS_AZ: { sendBatch: tenantSendBatch, send: vi.fn() } }

    const res = await app.request(
      '/api/admin/refresh-stubs/rs-az?state=AZ',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({ ok: true, tenantId: 'rs-az', queued: 2, state: 'AZ' })
    const messages = tenantSendBatch.mock.calls[0][0]
    const ids = messages.map((m: any) => m.body.billId).sort()
    expect(ids).toEqual(['legiscan:10', 'legiscan:11'])
  })

  it('treats a lowercase ?state=az the same as AZ', async () => {
    await seedTenantWithStatesAndMatch('rs-lc')
    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), TENANT_QUEUE_RS_LC: { sendBatch: tenantSendBatch, send: vi.fn() } }

    const res = await app.request(
      '/api/admin/refresh-stubs/rs-lc?state=az',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({ tenantId: 'rs-lc', queued: 2, state: 'AZ' })
  })
})

describe('POST /admin/refresh-metadata/:tenantId', () => {
  it('returns 401 without admin secret', async () => {
    const res = await app.request('/api/admin/refresh-metadata/test-tenant', { method: 'POST' }, env)
    expect(res.status).toBe(401)
  })

  it('returns 404 for unknown tenant', async () => {
    const res = await app.request(
      '/api/admin/refresh-metadata/does-not-exist',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      env,
    )
    expect(res.status).toBe(404)
  })

  it('queues only matched (match_type IS NOT NULL) bills, with metadataOnly set and stubOnly absent', async () => {
    await seedTenantWithStatesAndMatch('rm-all')
    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), TENANT_QUEUE_RM_ALL: { sendBatch: tenantSendBatch, send: vi.fn() } }

    const res = await app.request(
      '/api/admin/refresh-metadata/rm-all',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({ ok: true, tenantId: 'rm-all', queued: 3, state: null })
    const messages = tenantSendBatch.mock.calls[0][0]
    const ids = messages.map((m: any) => m.body.billId).sort()
    expect(ids).toEqual(['legiscan:20', 'legiscan:21', 'legiscan:22'])
    for (const m of messages) {
      expect(m.body.metadataOnly).toBe(true)
      expect(m.body.stubOnly).toBeUndefined()
    }
  })

  it('respects ?state=, queuing only matched bills in that state', async () => {
    await seedTenantWithStatesAndMatch('rm-az')
    const tenantSendBatch = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), TENANT_QUEUE_RM_AZ: { sendBatch: tenantSendBatch, send: vi.fn() } }

    const res = await app.request(
      '/api/admin/refresh-metadata/rm-az?state=AZ',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({ ok: true, tenantId: 'rm-az', queued: 2, state: 'AZ' })
    const messages = tenantSendBatch.mock.calls[0][0]
    const ids = messages.map((m: any) => m.body.billId).sort()
    expect(ids).toEqual(['legiscan:20', 'legiscan:21'])
  })
})

// POST /admin/resend-bills: a metadataOnly message for exactly the named bills, to
// every tenant linked to them, whatever the link's match type. It is how a repair
// of central's child rows (scripts/dedupe-seed-child-rows.ts) reaches tenants
// without a sweep of each tenant's links.
describe('POST /admin/resend-bills', () => {
  const post = (body: unknown, mockEnv: unknown = env, headers: Record<string, string> = { 'x-admin-secret': 'test-secret' }) =>
    app.request('/api/admin/resend-bills', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }, mockEnv as never)

  async function seed() {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'rb-a', name: 'A', active: true, stateCoverage: '["RI"]' },
      { tenantId: 'rb-b', name: 'B', active: true, stateCoverage: '["RI"]' },
    ])
    await db.insert(schema.sessions).values({
      sessionId: 1, state: 'RI', stateId: 0, yearStart: 2026, yearEnd: 2026,
      sessionName: '2026', sessionTitle: '2026', sessionTag: '', prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    await db.insert(schema.bills).values([10, 11, 12, 13].map(id => (
      { billId: id, sessionId: 1, state: 'RI', stateId: 0, billNumber: `H${id}`, title: `Bill ${id}`, changeHash: 'h', status: 1 })))
    await db.insert(schema.billTenants).values([
      { billId: 10, tenantId: 'rb-a', matchType: null },       // a stub on A
      { billId: 10, tenantId: 'rb-b', matchType: 'keyword' },  // matched on B
      { billId: 11, tenantId: 'rb-a', matchType: 'manual' },
      { billId: 12, tenantId: 'rb-a', matchType: null },       // not in the list
    ])
    const a = vi.fn().mockResolvedValue(undefined), b = vi.fn().mockResolvedValue(undefined)
    const mockEnv = { ...(env as any), TENANT_QUEUE_RB_A: { sendBatch: a, send: vi.fn() }, TENANT_QUEUE_RB_B: { sendBatch: b, send: vi.fn() } }
    return { a, b, mockEnv }
  }
  const sent = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.flatMap(c => c[0]).map((m: any) => m.body)

  it('returns 401 without the admin secret', async () => {
    expect((await post({ billIds: [10] }, env, {})).status).toBe(401)
  })

  it.each([
    ['no billIds', {}],
    ['an empty list', { billIds: [] }],
    ['a non-array', { billIds: 'x' }],
    ['a non-integer id', { billIds: [10, 'x'] }],
    ['a non-positive id', { billIds: [0] }],
  ])('rejects %s with 400', async (_n, body) => {
    expect((await post(body)).status).toBe(400)
  })

  it('sends metadataOnly for the named bills to every linked tenant, whatever the match type', async () => {
    const { a, b, mockEnv } = await seed()
    const res = await post({ billIds: [10, 11] }, mockEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, bills: 2, queued: { 'rb-a': 2, 'rb-b': 1 } })
    expect(sent(a).map(m => m.billId).sort()).toEqual(['legiscan:10', 'legiscan:11'])
    expect(sent(b).map(m => m.billId)).toEqual(['legiscan:10'])
    for (const m of [...sent(a), ...sent(b)]) {
      expect(m.metadataOnly).toBe(true)
      expect(m.stubOnly).toBeUndefined()
      expect(m.tenantId === 'rb-a' || m.tenantId === 'rb-b').toBe(true)
      // A resend never changes a link's match type: the message carries none.
      expect(m.matchType).toBeUndefined()
    }
  })

  it('skips a tenant that is not active', async () => {
    const { a, b, mockEnv } = await seed()
    await drizzle(env.DB, { schema }).update(schema.tenants).set({ active: false }).where(eq(schema.tenants.tenantId, 'rb-b'))
    const res = await post({ billIds: [10, 11] }, mockEnv)
    expect(await res.json()).toMatchObject({ queued: { 'rb-a': 2 } })
    expect(b).not.toHaveBeenCalled()
    expect(sent(a)).toHaveLength(2)
  })

  it('sends nothing for a bill that is not in the list, or that no tenant links', async () => {
    const { a, b, mockEnv } = await seed()
    const res = await post({ billIds: [13] }, mockEnv)
    expect(await res.json()).toMatchObject({ ok: true, queued: {} })
    expect(a).not.toHaveBeenCalled()
    expect(b).not.toHaveBeenCalled()
  })

  it('leaves a linked bill outside the list unsent', async () => {
    const { a, mockEnv } = await seed()
    await post({ billIds: [11] }, mockEnv)
    expect(sent(a).map(m => m.billId)).toEqual(['legiscan:11'])
  })

  it('counts a bill once per tenant when the list repeats it', async () => {
    const { a, mockEnv } = await seed()
    await post({ billIds: [11, 11] }, mockEnv)
    expect(sent(a)).toHaveLength(1)
  })

  it('names a tenant it has no delivery path for, and still sends to the others', async () => {
    const { b, mockEnv } = await seed()
    const { TENANT_QUEUE_RB_A: _drop, ...noA } = mockEnv as any
    const res = await post({ billIds: [10] }, noA)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ queued: { 'rb-b': 1 }, dropped: ['rb-a'] })
    expect(sent(b)).toHaveLength(1)
  })

  it('handles more ids than one query can bind', async () => {
    const { a, mockEnv } = await seed()
    const many = Array.from({ length: 250 }, (_, i) => 1000 + i)
    const res = await post({ billIds: [...many, 10, 11] }, mockEnv)
    expect(res.status).toBe(200)
    expect(sent(a).map(m => m.billId).sort()).toEqual(['legiscan:10', 'legiscan:11'])
  })
})

// POST /admin/refetch-fragment-texts
//
// The endpoint describes the defect rather than the state: it selects stored
// documents whose state_link selects a version with a URL fragment, which the
// server never sees. Every assertion below is about that selection.
describe('POST /admin/refetch-fragment-texts', () => {
  const FRAGMENT_LINK =
    'https://leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id=202520260AB2230#96AMD'
  const PLAIN_LINK = 'https://capitol.texas.gov/tlodocs/89R/billtext/html/HB00376I.htm'

  async function seedText(opts: {
    docId: number
    billId: number
    stateLink: string | null
    r2Key: string | null
  }) {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values({
      billId: opts.billId, sessionId: 1, state: 'CA', stateId: 5,
      billNumber: `AB${opts.billId}`, title: `Bill ${opts.billId}`,
      changeHash: 'hash', status: 1,
    }).onConflictDoNothing()
    await db.insert(schema.billTexts).values({
      docId: opts.docId, billId: opts.billId,
      date: '2026-04-23', type: 'Amended', typeId: 2,
      mime: 'text/html', mimeId: 1,
      stateLink: opts.stateLink, r2Key: opts.r2Key,
    })
  }

  async function seedSession() {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 1, state: 'CA', stateId: 5,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026', sessionTitle: '2025-2026', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
  }

  it('returns 401 without admin secret', async () => {
    const res = await app.request(
      '/api/admin/refetch-fragment-texts',
      { method: 'POST' },
      env,
    )
    expect(res.status).toBe(401)
  })

  it('queues only bills whose stored documents carry a fragment state_link', async () => {
    await seedSession()
    await seedText({ docId: 3000, billId: 9001, stateLink: FRAGMENT_LINK, r2Key: 'r2/3000.html' })
    await seedText({ docId: 3001, billId: 9002, stateLink: PLAIN_LINK, r2Key: 'r2/3001.html' })
    await seedText({ docId: 3002, billId: 9003, stateLink: null, r2Key: 'r2/3002.html' })

    const { env: mockEnv, sendBatch } = envWithMockedQueue()
    const res = await app.request(
      '/api/admin/refetch-fragment-texts',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({ ok: true, rows: 1, bills: 1, queued: 1, dryRun: false })

    expect(sendBatch).toHaveBeenCalledTimes(1)
    const messages = sendBatch.mock.calls[0][0]
    expect(messages.map((m: any) => m.body.billId)).toEqual([9001])
    // skipFetch keeps the backfill to one getBillText per document, with no
    // getBill metadata call; forceTextRefetch defeats the stored-r2_key guard.
    expect(messages[0].body).toMatchObject({ forceTextRefetch: true, skipFetch: true })
  })

  it('excludes a fragment row that has no r2_key', async () => {
    // Those documents have never been stored, so the ordinary download path
    // will pick them up. Re-queueing them here would spend quota twice.
    await seedSession()
    await seedText({ docId: 3003, billId: 9004, stateLink: FRAGMENT_LINK, r2Key: null })

    const { env: mockEnv, sendBatch } = envWithMockedQueue()
    const res = await app.request(
      '/api/admin/refetch-fragment-texts',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body).toMatchObject({ ok: true, rows: 0, bills: 0, queued: 0 })
    expect(sendBatch).not.toHaveBeenCalled()
  })

  it('reports the counts and queues nothing under dryRun', async () => {
    await seedSession()
    await seedText({ docId: 3004, billId: 9005, stateLink: FRAGMENT_LINK, r2Key: 'r2/3004.html' })
    await seedText({ docId: 3005, billId: 9005, stateLink: FRAGMENT_LINK, r2Key: 'r2/3005.html' })

    const { env: mockEnv, sendBatch } = envWithMockedQueue()
    const res = await app.request(
      '/api/admin/refetch-fragment-texts?dryRun=true',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    // Two documents on one bill: the spend is per document, the queue is per bill.
    expect(body).toMatchObject({ ok: true, rows: 2, bills: 1, queued: 0, dryRun: true })
    expect(sendBatch, 'dryRun must not queue anything').not.toHaveBeenCalled()
  })
})

// POST /admin/refetch-bill-text/:billId
describe('POST /admin/refetch-bill-text/:billId', () => {
  it('returns 401 without admin secret', async () => {
    const { env: mockEnv, send } = envWithMockedQueue()
    const res = await app.request('/api/admin/refetch-bill-text/9001', { method: 'POST' }, mockEnv)
    expect(res.status).toBe(401)
    expect(send).not.toHaveBeenCalled()
  })

  it('returns 400 for a non-numeric bill id', async () => {
    const { env: mockEnv, send } = envWithMockedQueue()
    const res = await app.request(
      '/api/admin/refetch-bill-text/abc',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )
    expect(res.status).toBe(400)
    expect(send).not.toHaveBeenCalled()
  })

  it('queues the bill with forceTextRefetch and without skipFetch, so it fetches the bill and ignores the retry cap', async () => {
    const { env: mockEnv, send } = envWithMockedQueue()
    const res = await app.request(
      '/api/admin/refetch-bill-text/9001',
      { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } },
      mockEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, billId: 9001, queued: true })
    expect(send).toHaveBeenCalledTimes(1)
    const body = send.mock.calls[0][0]
    expect(body).toMatchObject({ billId: 9001, forceTextRefetch: true })
    expect(body.skipFetch).toBeUndefined()
  })
})

// POST /admin/fetch-missing-texts/:tenantId
describe('POST /admin/fetch-missing-texts/:tenantId', () => {
  const ADMIN = { method: 'POST', headers: { 'x-admin-secret': 'test-secret' } }

  /** A tenant, its session, and its bills, each with the detail hash the case needs. */
  async function seed(rows: Array<{
    billId: number
    detailHash: string | null
    matchType?: 'keyword' | 'manual' | null
    storedText?: boolean
  }>) {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({ tenantId: 'test-tenant', name: 'test-tenant', active: true, stateCoverage: '["RI"]' })
    await db.insert(schema.sessions).values({
      sessionId: 1, state: 'RI', stateId: 0, yearStart: 2026, yearEnd: 2026,
      sessionName: '2026', sessionTitle: '2026', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    for (const r of rows) {
      await db.insert(schema.bills).values({
        billId: r.billId, sessionId: 1, state: 'RI', stateId: 0,
        billNumber: `H${r.billId}`, title: `Bill ${r.billId}`,
        changeHash: 'current', detailHash: r.detailHash, status: 1,
      })
      await db.insert(schema.billTenants).values({
        billId: r.billId, tenantId: 'test-tenant', matchType: r.matchType === undefined ? 'manual' : r.matchType,
      })
      await db.insert(schema.billTexts).values({
        docId: r.billId * 10, billId: r.billId, date: '2026-03-01', type: 'Introduced', typeId: 1,
        mime: 'application/pdf', mimeId: 2, stateLink: `https://example.test/${r.billId}.pdf`,
        r2Key: r.storedText ? `bills/legiscan-${r.billId}/texts/${r.billId * 10}.pdf` : null,
      })
    }
  }

  async function run(query = '') {
    const { env: mockEnv, sendBatch } = envWithMockedQueue()
    const res = await app.request(`/api/admin/fetch-missing-texts/test-tenant${query}`, ADMIN, mockEnv)
    const messages = sendBatch.mock.calls.flatMap(c => c[0].map((m: any) => m.body))
    return { res, body: await res.json() as any, messages, sendBatch }
  }

  it('returns 404 for an unknown tenant', async () => {
    const { env: mockEnv, sendBatch } = envWithMockedQueue()
    const res = await app.request('/api/admin/fetch-missing-texts/nobody', ADMIN, mockEnv)
    expect(res.status).toBe(404)
    expect(sendBatch).not.toHaveBeenCalled()
  })

  it('queues a bill whose stored detail is current to download its texts without a provider call', async () => {
    await seed([{ billId: 101, detailHash: 'current' }])
    const { res, messages } = await run()
    expect(res.status).toBe(200)
    expect(messages).toEqual([{ billId: 101, forceMetadata: true, skipFetch: true }])
  })

  it('fetches the bill first when its stored detail is stale', async () => {
    await seed([{ billId: 102, detailHash: 'older' }])
    const { messages } = await run()
    expect(messages).toEqual([{ billId: 102, forceMetadata: true }])
  })

  it('fetches the bill first when its detail was never fetched', async () => {
    await seed([{ billId: 103, detailHash: null }])
    const { messages } = await run()
    expect(messages).toEqual([{ billId: 103, forceMetadata: true }])
  })

  it('fetches a linked bill central has no row for', async () => {
    // The join gives it no hashes at all, which must not read as current detail.
    await seed([])
    await drizzle(env.DB, { schema }).insert(schema.billTenants).values({ billId: 113, tenantId: 'test-tenant', matchType: 'manual' })
    const { messages } = await run()
    expect(messages).toEqual([{ billId: 113, forceMetadata: true }])
  })

  it('counts the text-only messages apart from the rest', async () => {
    await seed([
      { billId: 104, detailHash: 'current' },
      { billId: 105, detailHash: 'current' },
      { billId: 106, detailHash: 'older' },
    ])
    const { body } = await run()
    expect(body).toMatchObject({ ok: true, tenantId: 'test-tenant', queued: 3, total: 3, textOnly: 2 })
  })

  it('leaves out a bill that already has stored text', async () => {
    await seed([
      { billId: 107, detailHash: 'current', storedText: true },
      { billId: 108, detailHash: 'current' },
    ])
    const { messages, body } = await run()
    expect(messages.map(m => m.billId)).toEqual([108])
    expect(body).toMatchObject({ queued: 1, total: 1, textOnly: 1 })
  })

  it('leaves out a bill with no match type unless allBills is set', async () => {
    await seed([
      { billId: 109, detailHash: 'current', matchType: null },
      { billId: 110, detailHash: 'current', matchType: 'keyword' },
    ])
    expect((await run()).messages.map(m => m.billId)).toEqual([110])
  })

  it('includes a bill with no match type under allBills, choosing its message the same way', async () => {
    await seed([
      { billId: 111, detailHash: 'current', matchType: null },
      { billId: 112, detailHash: null, matchType: null },
    ])
    const { messages } = await run('?allBills=true')
    expect(messages).toEqual(expect.arrayContaining([
      { billId: 111, forceMetadata: true, skipFetch: true },
      { billId: 112, forceMetadata: true },
    ]))
    expect(messages).toHaveLength(2)
  })

  it('sends more than 100 bills in batches of at most 100, each with its own message', async () => {
    await seed(Array.from({ length: 150 }, (_, i) => ({ billId: 1000 + i, detailHash: i % 2 === 0 ? 'current' : 'older' })))
    const { messages, sendBatch, body } = await run()
    expect(sendBatch).toHaveBeenCalledTimes(2)
    for (const call of sendBatch.mock.calls) expect(call[0].length).toBeLessThanOrEqual(100)
    expect(messages).toHaveLength(150)
    for (const m of messages) {
      if ((m.billId - 1000) % 2 === 0) expect(m).toEqual({ billId: m.billId, forceMetadata: true, skipFetch: true })
      else expect(m).toEqual({ billId: m.billId, forceMetadata: true })
    }
    expect(body).toMatchObject({ queued: 150, total: 150, textOnly: 75 })
  }, 30_000)
})
