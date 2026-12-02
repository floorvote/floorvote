import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'

const TEST_ENV: any = { ...env, ADMIN_SECRET: 'sek' }
const AUTH = { Authorization: 'Bearer sek' }

beforeEach(async () => { await clearDb() })

async function seed() {
  const db = drizzle(env.DB, { schema })
  await db.insert(schema.tenants).values([
    { tenantId: 'ri', name: 'RI', stateCoverage: '["RI"]', active: true, aiContextPersonalized: true } as any,
  ])
  await db.insert(schema.bills).values([
    { billId: 1, sessionId: 1, state: 'RI', stateId: 41, billNumber: 'H1', changeHash: 'h', title: 'Election day registration', createdAt: '2026-05-28T00:00:00Z', updatedAt: '2026-05-28T10:00:00Z' } as any,
    { billId: 2, sessionId: 1, state: 'RI', stateId: 41, billNumber: 'H2', changeHash: 'h', title: 'Ballot drop boxes', createdAt: '2026-05-28T01:00:00Z', updatedAt: '2026-05-28T11:00:00Z' } as any,
    { billId: 3, sessionId: 1, state: 'RI', stateId: 41, billNumber: 'H3', changeHash: 'h', title: 'Unrelated', createdAt: '2026-05-28T02:00:00Z', updatedAt: '2026-05-28T12:00:00Z' } as any,
  ])
  await db.insert(schema.billTenants).values([
    { billId: 1, tenantId: 'ri', matchType: 'keyword' },
    { billId: 2, tenantId: 'ri', matchType: 'manual' },
    { billId: 3, tenantId: 'ri', matchType: null },
  ])
  await db.insert(schema.keywordRegistry).values([
    { tenantId: 'ri', keyword: 'election' } as any,
    { tenantId: 'ri', keyword: 'ballot' } as any,
  ])
}

describe('GET /admin/dash/tenants', () => {
  it('returns one row per tenant with match-type breakdown', async () => {
    await seed()
    const res = await app.fetch(new Request('http://central/admin/dash/tenants', { headers: AUTH }), TEST_ENV)
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.data.tenants.length).toBe(1)
    const t = body.data.tenants[0]
    expect(t.id).toBe('ri')
    expect(t.billCounts).toEqual({ keyword: 1, manual: 1, null: 1, total: 3 })
    expect(t.keywordCount).toBe(2)
    expect(t.lastBillIngestedAt).toBe('2026-05-28T02:00:00Z')
  })
})

describe('GET /admin/dash/tenants: pipeline columns', () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
  const getTenants = async () => {
    const res = await app.fetch(new Request('http://central/admin/dash/tenants', { headers: AUTH }), TEST_ENV)
    expect(res.status).toBe(200)
    return ((await res.json()) as any).data.tenants as any[]
  }

  it('reports each tenant\'s active flag and AI instructions state', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'a', name: 'A', stateCoverage: '["RI"]', active: true, aiContextPersonalized: true } as any,
      { tenantId: 'b', name: 'B', stateCoverage: '["RI"]', active: false, aiContextPersonalized: false } as any,
    ])
    const [a, b] = await getTenants()
    expect(a).toMatchObject({ id: 'a', active: true, aiContextPersonalized: true })
    expect(b).toMatchObject({ id: 'b', active: false, aiContextPersonalized: false })
  })

  it('reports the latest stats pull with its stalled-analysis count and oldest age', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([{ tenantId: 'a', name: 'A', stateCoverage: '["RI"]', active: true } as any])
    const pulled = hoursAgo(2)
    await db.insert(schema.tenantStats).values([
      { tenantId: 'a', statDate: '2026-06-04', pulledAt: hoursAgo(30), billsAiStalled: 9, billsAiStalledOldestHours: 70 } as any,
      { tenantId: 'a', statDate: '2026-06-05', pulledAt: pulled, billsAiStalled: 3, billsAiStalledOldestHours: 50 } as any,
    ])
    const [a] = await getTenants()
    expect(a.lastStatsPullAt).toBe(pulled)
    expect(a.stalledAi).toBe(3)
    expect(a.stalledAiOldestHours).toBe(50)
  })

  it('reports no stats pull and zero stalled analyses for a tenant that never answered', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([{ tenantId: 'new', name: 'New', stateCoverage: '["RI"]', active: true } as any])
    const [t] = await getTenants()
    expect(t.lastStatsPullAt).toBeNull()
    expect(t.stalledAi).toBe(0)
    expect(t.stalledAiOldestHours).toBe(0)
  })

  it('keeps one tenant\'s stats off another tenant\'s row', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'a', name: 'A', stateCoverage: '["RI"]', active: true } as any,
      { tenantId: 'b', name: 'B', stateCoverage: '["RI"]', active: true } as any,
    ])
    await db.insert(schema.tenantStats).values([
      { tenantId: 'a', statDate: '2026-06-05', pulledAt: hoursAgo(2), billsAiStalled: 4, billsAiStalledOldestHours: 12 } as any,
    ])
    const rows = await getTenants()
    expect(rows.find(r => r.id === 'a').stalledAi).toBe(4)
    expect(rows.find(r => r.id === 'b').stalledAi).toBe(0)
    expect(rows.find(r => r.id === 'b').lastStatsPullAt).toBeNull()
  })

  it('no longer serves the ops-health endpoint', async () => {
    const res = await app.fetch(new Request('http://central/admin/dash/ops-health', { headers: AUTH }), TEST_ENV)
    expect(res.status).toBe(404)
  })
})

describe('GET /admin/dash/tenants/:id', () => {
  it('returns full drilldown for a tenant', async () => {
    await seed()
    // Add a second tenant tracking the same bill so cross-tenant interest is non-empty
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'acme', name: 'Acme', stateCoverage: '["RI"]', active: true } as any,
    ])
    await db.insert(schema.billTenants).values([
      { billId: 1, tenantId: 'acme', matchType: 'keyword' },
    ])

    const res = await app.fetch(new Request('http://central/admin/dash/tenants/ri', { headers: AUTH }), TEST_ENV)
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.data.tenant.id).toBe('ri')
    expect(body.data.tenant.aiContextPersonalized).toBe(true)
    expect(body.data.matchTypeBreakdown).toEqual({ keyword: 1, manual: 1, null: 1 })
    expect(Array.isArray(body.data.keywordEffectiveness)).toBe(true)
    expect(body.data.crossTenantBills.length).toBe(1)
    expect(body.data.crossTenantBills[0].alsoTrackedBy).toEqual(['acme'])
  })

  it('computes textStatusBreakdown via aggregate (not per-bill inArray)', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'ri', name: 'RI', stateCoverage: '["RI"]', active: true } as any,
    ])
    await db.insert(schema.bills).values([
      { billId: 1, sessionId: 1, state: 'RI', stateId: 41, billNumber: 'H1', changeHash: 'h', title: 'A', createdAt: '2026-05-28T00:00:00Z', updatedAt: '2026-05-28T00:00:00Z' } as any, // not_checked (no textsFetchedAt)
      { billId: 2, sessionId: 1, state: 'RI', stateId: 41, billNumber: 'H2', changeHash: 'h', title: 'B', textsFetchedAt: '2026-05-28T01:00:00Z', createdAt: '2026-05-28T00:00:00Z', updatedAt: '2026-05-28T00:00:00Z' } as any, // available (fetched + has a text row)
      { billId: 3, sessionId: 1, state: 'RI', stateId: 41, billNumber: 'H3', changeHash: 'h', title: 'C', textsFetchedAt: '2026-05-28T02:00:00Z', createdAt: '2026-05-28T00:00:00Z', updatedAt: '2026-05-28T00:00:00Z' } as any, // no_texts (fetched, no text row)
    ])
    await db.insert(schema.billTenants).values([
      { billId: 1, tenantId: 'ri', matchType: 'keyword' },
      { billId: 2, tenantId: 'ri', matchType: 'keyword' },
      { billId: 3, tenantId: 'ri', matchType: 'manual' },
    ])
    await db.insert(schema.billTexts).values([{ docId: 1, billId: 2, date: '2026-05-28', type: 'Introduced' } as any])

    const res = await app.fetch(new Request('http://central/admin/dash/tenants/ri', { headers: AUTH }), TEST_ENV)
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.data.textStatusBreakdown).toEqual({ not_checked: 1, available: 1, no_texts: 1 })
  })

  it('returns 404 for unknown tenant', async () => {
    const res = await app.fetch(new Request('http://central/admin/dash/tenants/nope', { headers: AUTH }), TEST_ENV)
    expect(res.status).toBe(404)
  })
})
