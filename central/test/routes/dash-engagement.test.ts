import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'

// Freeze the clock so the hardcoded seed statDates (2026-05-27/28) always fall
// inside the relative `?days=N` windows the endpoints compute from "now".
// Only Date is faked (not setTimeout/Promise) so async DB calls are unaffected.
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-05-29T12:00:00Z'))
  await clearDb()
})

afterEach(() => {
  vi.useRealTimers()
})

const TEST_ENV: any = { ...env, ADMIN_SECRET: 'sek' }
const AUTH = { Authorization: 'Bearer sek' }

async function seedSomeStats() {
  const db = drizzle(env.DB, { schema })
  await db.insert(schema.tenants).values([
    { tenantId: 'ri', name: 'Lakeshore', apiUrl: 'https://ri.example/api', stateCoverage: '["RI"]', active: true } as any,
    { tenantId: 'acme', name: 'Acme', apiUrl: 'https://acme.example/api', stateCoverage: '["RI"]', active: true } as any,
  ])
  await db.insert(schema.tenantStats).values([
    { tenantId: 'ri', statDate: '2026-05-27', totalMembers: 10, votesCast: 30 } as any,
    { tenantId: 'ri', statDate: '2026-05-28', totalMembers: 11, votesCast: 33 } as any,
    { tenantId: 'acme', statDate: '2026-05-28', totalMembers: 5, votesCast: 12 } as any,
  ])
}

describe('dash-engagement route group', () => {
  it('returns 401 on unknown sub-path without auth', async () => {
    const res = await app.fetch(new Request('http://central/admin/dash/engagement/__nope'), env as any)
    expect(res.status).toBe(401)
  })
})

describe('GET /admin/dash/engagement/overview', () => {
  it('returns aggregate sums across latest-per-tenant rows', async () => {
    await seedSomeStats()
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/overview', { headers: AUTH }),
      TEST_ENV,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.data.tenantCount).toBe(2)
    // RI latest = 05-28 (11 members, 33 votes); Acme latest = 05-28 (5 members, 12 votes)
    expect(body.data.totals.total_members).toBe(16)
    expect(body.data.totals.votes_cast).toBe(45)
  })

  it('returns zeros when no stats exist', async () => {
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/overview', { headers: AUTH }),
      TEST_ENV,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.data.tenantCount).toBe(0)
    expect(body.data.totals.total_members).toBe(0)
  })
})

describe('GET /admin/dash/engagement/series', () => {
  it('returns columnar series with one entry per (metric, tenant)', async () => {
    await seedSomeStats()
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/series?days=7', { headers: AUTH }),
      TEST_ENV,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.data.tenants).toEqual([
      { id: 'acme', name: 'Acme', active: true },
      { id: 'ri', name: 'Lakeshore', active: true },
    ])
    expect(body.data.dates).toContain('2026-05-28')
    expect(body.data.metrics.total_members.ri).toEqual(expect.arrayContaining([10, 11]))
    expect(body.data.metrics.votes_cast.acme).toEqual(expect.arrayContaining([12]))
    // missing day for acme on 05-27 → null
    const idx27 = body.data.dates.indexOf('2026-05-27')
    expect(body.data.metrics.total_members.acme[idx27]).toBeNull()
  })
})

describe('GET /admin/dash/engagement/series: active flag', () => {
  it('marks an inactive tenant active: false so the pages can hide it', async () => {
    await seedSomeStats()
    await drizzle(env.DB, { schema }).update(schema.tenants).set({ active: false } as any).where(eq(schema.tenants.tenantId, 'acme'))
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/series?days=7', { headers: AUTH }),
      TEST_ENV,
    )
    const body = await res.json() as any
    expect(body.data.tenants.find((t: any) => t.id === 'acme').active).toBe(false)
    expect(body.data.tenants.find((t: any) => t.id === 'ri').active).toBe(true)
  })
})

describe('GET /admin/dash/engagement/series — excluded variants', () => {
  it('exposes <metric>__excl from excluded_json, null where a row has none', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'ri', name: 'Lakeshore', apiUrl: 'https://ri.example/api', stateCoverage: '["RI"]', active: true } as any,
    ])
    await db.insert(schema.tenantStats).values([
      { tenantId: 'ri', statDate: '2026-05-27', totalMembers: 10, votesCast: 30 } as any, // no excluded_json
      { tenantId: 'ri', statDate: '2026-05-28', totalMembers: 11, votesCast: 33, excludedJson: JSON.stringify({ total_members: 9, votes_cast: 20 }) } as any,
    ])
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/series?days=7', { headers: AUTH }),
      TEST_ENV,
    )
    const body = await res.json() as any
    const dates: string[] = body.data.dates
    const i27 = dates.indexOf('2026-05-27')
    const i28 = dates.indexOf('2026-05-28')
    expect(body.data.metrics['votes_cast__excl'].ri[i28]).toBe(20)
    expect(body.data.metrics['total_members__excl'].ri[i28]).toBe(9)
    expect(body.data.metrics['votes_cast__excl'].ri[i27]).toBeNull()
  })
})

describe('GET/PUT /admin/dash/engagement/exclude-config', () => {
  it('round-trips and normalizes the exclusion domain list', async () => {
    const put = await app.fetch(new Request('http://central/admin/dash/engagement/exclude-config', {
      method: 'PUT',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ domains: [' BiPartisanPolicy.org ', 'bipartisanpolicy.org', 'localhost'] }),
    }), TEST_ENV)
    expect(put.status).toBe(200)
    expect((await put.json() as any).data.domains).toEqual(['bipartisanpolicy.org'])

    const get = await app.fetch(new Request('http://central/admin/dash/engagement/exclude-config', { headers: AUTH }), TEST_ENV)
    expect((await get.json() as any).data.domains).toEqual(['bipartisanpolicy.org'])
  })

  it('defaults to an empty list when unset', async () => {
    const res = await app.fetch(new Request('http://central/admin/dash/engagement/exclude-config', { headers: AUTH }), TEST_ENV)
    expect((await res.json() as any).data.domains).toEqual([])
  })
})

describe('GET /admin/dash/engagement/tenants/:id', () => {
  it('returns one tenant\'s series', async () => {
    await seedSomeStats()
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/tenants/ri?days=7', { headers: AUTH }),
      TEST_ENV,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.data.tenant).toEqual({ id: 'ri', name: 'Lakeshore' })
    expect(body.data.metrics.total_members).toEqual(expect.arrayContaining([10, 11]))
  })

  it('returns 404 for unknown tenant', async () => {
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/tenants/nope', { headers: AUTH }),
      TEST_ENV,
    )
    expect(res.status).toBe(404)
  })
})

describe('GET /admin/dash/engagement/export', () => {
  it('returns CSV with header and one row per (tenant, date)', async () => {
    await seedSomeStats()
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/export?format=csv&days=7', { headers: AUTH }),
      TEST_ENV,
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toMatch(/text\/csv/)
    expect(res.headers.get('Content-Disposition')).toMatch(/attachment; filename="engagement-stats-\d{4}-\d{2}-\d{2}\.csv"/)
    const text = await res.text()
    const lines = text.trim().split('\n')
    expect(lines[0]).toBe('tenant_id,tenant_name,stat_date,total_members,active_members_7d,active_members_30d,votes_cast,comments_written,comment_reactions,positions_set,notes_created,custom_field_values,bills_with_engagement,roles_defined,custom_fields_defined,bills_ai_processed')
    expect(lines.length).toBe(4) // 3 seeded rows + header
    // acme row sorts before ri (alphabetical)
    expect(lines[1]).toMatch(/^acme,/)
  })

  it('returns JSON when format=json', async () => {
    await seedSomeStats()
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/export?format=json&days=7', { headers: AUTH }),
      TEST_ENV,
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toMatch(/application\/json/)
    expect(res.headers.get('Content-Disposition')).toMatch(/attachment; filename="engagement-stats-\d{4}-\d{2}-\d{2}\.json"/)
    const body = await res.json() as any
    expect(body.data.tenants.length).toBe(2)
  })

  it('quotes tenant_name containing a comma', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'xx', name: 'Foo, Inc.', apiUrl: 'https://x.example/api', stateCoverage: '["RI"]', active: true } as any,
    ])
    await db.insert(schema.tenantStats).values([
      { tenantId: 'xx', statDate: '2026-05-28', totalMembers: 1 } as any,
    ])
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/export?format=csv&days=7', { headers: AUTH }),
      TEST_ENV,
    )
    const text = await res.text()
    expect(text).toContain('"Foo, Inc."')
  })
})

describe('POST /admin/dash/engagement/refresh/:id', () => {
  const refresh = (id: string, e: any = TEST_ENV) => app.fetch(
    new Request(`http://central/admin/dash/engagement/refresh/${id}`, { method: 'POST', headers: AUTH }), e)

  it('triggers a single-tenant pull and returns the upserted row', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'ri', name: 'Lakeshore', apiUrl: 'https://ri.example/api', stateCoverage: '["RI"]', active: true } as any,
    ])
    const res = await refresh('ri', {
      ...TEST_ENV,
      TENANT_RI: { engagementStats: async () => ({ computedAt: '2026-05-29T06:00:00Z', metrics: { total_members: 42, votes_cast: 100 } }) },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.data.tenantId).toBe('ri')
    expect(body.data.metrics.total_members).toBe(42)
  })

  it('returns 502 when the instance fails', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'ri', name: 'Lakeshore', apiUrl: 'https://ri.example/api', stateCoverage: '["RI"]', active: true } as any,
    ])
    const res = await refresh('ri', {
      ...TEST_ENV,
      TENANT_RI: { engagementStats: async () => { throw new Error('boom') } },
    })
    expect(res.status).toBe(502)
  })

  it('returns 502 for an instance with no binding, and sends no request to its apiUrl', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'ri', name: 'Lakeshore', apiUrl: 'https://attacker.example', stateCoverage: '["RI"]', active: true } as any,
    ])
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    const res = await refresh('ri')
    expect(res.status).toBe(502)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('returns 404 for unknown tenant', async () => {
    const res = await app.fetch(
      new Request('http://central/admin/dash/engagement/refresh/nope', { method: 'POST', headers: AUTH }),
      TEST_ENV,
    )
    expect(res.status).toBe(404)
  })
})
