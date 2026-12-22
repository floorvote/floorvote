import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'
import { eq } from 'drizzle-orm'
import { loadTrackedStates } from '../../src/cron/sync'

const AUTH = { 'x-admin-secret': 'sek', 'content-type': 'application/json' }
const TEST_ENV: any = { ...env, ADMIN_SECRET: 'sek' }

beforeEach(async () => { await clearDb() })

async function seedReproc() {
  const db = drizzle(env.DB, { schema })
  // bills table: NOT NULL = changeHash, sessionId, state, stateId, billNumber, title, status
  await db.insert(schema.bills).values([
    { billId: 101, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H1', title: 'A', changeHash: 'h1', status: 1 },
    { billId: 102, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H2', title: 'B', changeHash: 'h2', status: 1 },
  ])
  // billTenants table: NOT NULL = billId, tenantId (via composite PK)
  await db.insert(schema.billTenants).values([
    { billId: 101, tenantId: 'ri', matchType: 'keyword' },
    { billId: 102, tenantId: 'ri', matchType: 'keyword' },
  ])
  // billCalendar table: NOT NULL = id, billId (rest nullable)
  await db.insert(schema.billCalendar).values([
    { id: 'c1', billId: 101, typeId: 1, type: 'Hearing', date: '2026-06-04', time: '14:00:00', location: 'R35', description: 'Cmte', eventHash: 'h1' },
  ])
}

function queueEnv() {
  const sent: any[] = []
  const env2: any = {
    ...TEST_ENV,
    TENANT_QUEUE_RI: {
      send: async (m: any) => sent.push(m),
      sendBatch: async (ms: any[]) => sent.push(...ms.map((x: any) => x.body)),
    },
  }
  return { env2, sent }
}

describe('POST /tenants/reprocess/:tenantId — targeted billIds', () => {
  it('filters old links before pagination and in targeted reprocessing', async () => {
    await seedReproc()
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({ tenantId: 'ri', name: 'Team', stateCoverage: '["RI"]', coverageStartYear: 2027 })
    await db.insert(schema.sessions).values({
      sessionId: 1, state: 'RI', stateId: 44, yearStart: 2025, yearEnd: 2026, sessionName: 'Test', sessionTitle: 'Test',
    })
    await db.update(schema.billTenants).set({ matchType: 'manual' }).where(eq(schema.billTenants.billId, 102))
    for (const body of [{ limit: 1 }, { billIds: [101, 102] }]) {
      const { env2, sent } = queueEnv()
      const res = await app.fetch(new Request('http://central/api/tenants/reprocess/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify(body),
      }), env2)
      expect(res.status).toBe(200)
      expect(sent.map(m => m.billId)).toEqual(['legiscan:102'])
    }
  })

  it('queues only the listed bills, each with a calendar block', async () => {
    await seedReproc()
    const { env2, sent } = queueEnv()
    const res = await app.fetch(
      new Request('http://central/api/tenants/reprocess/ri', {
        method: 'POST',
        headers: AUTH,
        body: JSON.stringify({ billIds: [101] }),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.hasMore).toBe(false)
    expect(sent).toHaveLength(1)
    expect(sent[0].billId).toBe('legiscan:101')
    expect(sent[0].calendar).toBeTruthy()
    expect(sent[0].calendar.events).toHaveLength(1)
    expect(sent[0].calendar.changes).toEqual([])
  })

  it('empty billIds array queues nothing (does NOT fall back to full reprocess)', async () => {
    await seedReproc()
    const { env2, sent } = queueEnv()
    const res = await app.fetch(new Request('http://central/api/tenants/reprocess/ri', { method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: [] }) }), env2)
    expect(res.status).toBe(200)
    expect(sent).toHaveLength(0)
  })

  it('drops billIds not linked to the tenant', async () => {
    await seedReproc() // tenant 'ri' has bills 101, 102
    const { env2, sent } = queueEnv()
    const res = await app.fetch(new Request('http://central/api/tenants/reprocess/ri', { method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: [101, 999999] }) }), env2)
    expect(res.status).toBe(200)
    expect(sent).toHaveLength(1)
    expect(sent[0].billId).toBe('legiscan:101')
  })

  it('untargeted reprocess queues all bills WITHOUT a calendar block', async () => {
    await seedReproc()
    const { env2, sent } = queueEnv()
    const res = await app.fetch(
      new Request('http://central/api/tenants/reprocess/ri', {
        method: 'POST',
        headers: AUTH,
        body: JSON.stringify({}),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.queued).toBe(2)
    expect(body.targeted).toBe(false)
    expect(body.hasMore).toBe(false)
    expect(body.nextOffset).toBe(2)
    expect(sent).toHaveLength(2)
    expect(sent.every(m => m.calendar === undefined)).toBe(true)
  })
})

// D1 binds at most 100 parameters per statement, and the tenant id takes one of them.
describe('POST /tenants/reprocess/:tenantId — more ids than one statement can bind', () => {
  /** Links `count` bills (ids 1000..) to tenant `ri`, each with a hearing, a few rows per statement. */
  async function seedMany(count: number) {
    const db = drizzle(env.DB, { schema })
    const ids = Array.from({ length: count }, (_, i) => 1000 + i)
    const stmts: any[] = []
    for (const id of ids) {
      stmts.push(
        db.insert(schema.bills).values({ billId: id, sessionId: 1, state: 'RI', stateId: 44, billNumber: `H${id}`, title: `Bill ${id}`, changeHash: `h${id}`, status: 1 }),
        db.insert(schema.billTenants).values({ billId: id, tenantId: 'ri', matchType: 'keyword' }),
        db.insert(schema.billCalendar).values({ id: `c${id}`, billId: id, typeId: 1, type: 'Hearing', date: '2026-06-04', time: '14:00:00', location: 'R35', description: 'Cmte', eventHash: `e${id}` }),
      )
    }
    for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90) as [any, ...any[]])
    return ids
  }
  const post = (env2: any, billIds: number[]) => app.fetch(
    new Request('http://central/api/tenants/reprocess/ri', { method: 'POST', headers: AUTH, body: JSON.stringify({ billIds }) }), env2)

  it('queues all 150 ids of a targeted reprocess, each with its calendar block', async () => {
    const ids = await seedMany(150)
    const { env2, sent } = queueEnv()
    const res = await post(env2, ids)
    expect(res.status).toBe(200)
    expect((await res.json() as any).queued).toBe(150)
    expect(sent.map(m => m.billId).sort()).toEqual(ids.map(id => `legiscan:${id}`).sort())
    expect(sent.every(m => m.calendar?.events?.length === 1)).toBe(true)
  })

  it('queues exactly 100 ids, the edge of one chunk', async () => {
    const ids = await seedMany(100)
    const { env2, sent } = queueEnv()
    const res = await post(env2, ids)
    expect(res.status).toBe(200)
    expect(sent).toHaveLength(100)
  })

  it('queues 101 ids, one past a chunk', async () => {
    const ids = await seedMany(101)
    const { env2, sent } = queueEnv()
    expect((await post(env2, ids)).status).toBe(200)
    expect(sent).toHaveLength(101)
  })

  it('queues 250 ids, and skips the ones the tenant is not linked to', async () => {
    const ids = await seedMany(250)
    const { env2, sent } = queueEnv()
    const res = await post(env2, [...ids, 900001, 900002, 900003])
    expect(res.status).toBe(200)
    expect((await res.json() as any).queued).toBe(250)
    expect(sent).toHaveLength(250)
    expect(sent.some(m => m.billId === 'legiscan:900001')).toBe(false)
  })

  it('does not queue another tenant\'s bills among many ids', async () => {
    const ids = await seedMany(120)
    const db = drizzle(env.DB, { schema })
    await db.update(schema.billTenants).set({ tenantId: 'nj' }).where(eq(schema.billTenants.billId, 1000))
    const { env2, sent } = queueEnv()
    expect((await post(env2, ids)).status).toBe(200)
    expect(sent).toHaveLength(119)
    expect(sent.some(m => m.billId === 'legiscan:1000')).toBe(false)
  })
})

describe('POST /tenants/reprocess/:tenantId — dynamic delivery (no static binding)', () => {
  afterEach(() => vi.restoreAllMocks())

  async function seedDynamicTenant() {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      { billId: 201, sessionId: 1, state: 'NJ', stateId: 31, billNumber: 'A1', title: 'NJ bill', changeHash: 'n1', status: 1 },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 201, tenantId: 'nj', matchType: 'manual' },
    ])
    await db.insert(schema.tenants).values({
      tenantId: 'nj', name: 'NJ', stateCoverage: 'NJ', queueId: 'qid-nj-1',
    })
  }

  it('HTTP-publishes to the tenant queueId instead of returning 400', async () => {
    await seedDynamicTenant()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    // No TENANT_QUEUE_NJ binding; REST creds present so deliverBatchToTenant takes the HTTP path.
    const env2: any = { ...TEST_ENV, CF_QUEUES_TOKEN: 'tok', CF_ACCOUNT_ID: 'acct' }

    const res = await app.fetch(
      new Request('http://central/api/tenants/reprocess/nj', { method: 'POST', headers: AUTH, body: JSON.stringify({}) }),
      env2,
    )

    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.queued).toBe(1)
    expect(fetchSpy).toHaveBeenCalled()
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/queues/qid-nj-1/messages/batch')
  })

  it('still 400s when there is neither a binding nor a queueId + REST path', async () => {
    await seedDynamicTenant() // tenant nj has queueId, but env below has no REST creds and no binding
    const env2: any = { ...TEST_ENV } // no CF_QUEUES_TOKEN / CF_ACCOUNT_ID, no TENANT_QUEUE_NJ
    const res = await app.fetch(
      new Request('http://central/api/tenants/reprocess/nj', { method: 'POST', headers: AUTH, body: JSON.stringify({}) }),
      env2,
    )
    expect(res.status).toBe(400)
  })
})

describe('POST /tenants/reprocess/:tenantId — untargeted offset pagination', () => {
  it('offset=0 returns queued=3, hasMore=false, nextOffset=3 for 3-bill tenant', async () => {
    // Seed 3 bills for tenant 'ri'
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      { billId: 201, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'S1', title: 'C', changeHash: 'h3', status: 1 },
      { billId: 202, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'S2', title: 'D', changeHash: 'h4', status: 1 },
      { billId: 203, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'S3', title: 'E', changeHash: 'h5', status: 1 },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 201, tenantId: 'ri', matchType: 'keyword' },
      { billId: 202, tenantId: 'ri', matchType: 'keyword' },
      { billId: 203, tenantId: 'ri', matchType: 'keyword' },
    ])

    const { env2, sent } = queueEnv()
    const res = await app.fetch(
      new Request('http://central/api/tenants/reprocess/ri', {
        method: 'POST',
        headers: AUTH,
        body: JSON.stringify({}),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.queued).toBe(3)
    expect(body.hasMore).toBe(false)
    expect(body.nextOffset).toBe(3)
    expect(sent).toHaveLength(3)
    expect(sent.every(m => m.calendar === undefined)).toBe(true)
  })

  it('offset past the end returns queued=0, hasMore=false', async () => {
    // Seed 3 bills for tenant 'ri'
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      { billId: 301, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'T1', title: 'F', changeHash: 'h6', status: 1 },
      { billId: 302, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'T2', title: 'G', changeHash: 'h7', status: 1 },
      { billId: 303, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'T3', title: 'H', changeHash: 'h8', status: 1 },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 301, tenantId: 'ri', matchType: 'keyword' },
      { billId: 302, tenantId: 'ri', matchType: 'keyword' },
      { billId: 303, tenantId: 'ri', matchType: 'keyword' },
    ])

    const { env2, sent } = queueEnv()
    const res = await app.fetch(
      new Request('http://central/api/tenants/reprocess/ri', {
        method: 'POST',
        headers: AUTH,
        body: JSON.stringify({ offset: 3 }),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.queued).toBe(0)
    expect(body.hasMore).toBe(false)
    expect(body.nextOffset).toBe(3)
    expect(sent).toHaveLength(0)
  })

  it('paginates with a small limit: hasMore true then false across pages', async () => {
    // beforeEach resets the DB so only what this test seeds exists
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      { billId: 401, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'U1', title: 'I', changeHash: 'h9', status: 1 },
      { billId: 402, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'U2', title: 'J', changeHash: 'h10', status: 1 },
      { billId: 403, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'U3', title: 'K', changeHash: 'h11', status: 1 },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 401, tenantId: 'ri', matchType: 'keyword' },
      { billId: 402, tenantId: 'ri', matchType: 'keyword' },
      { billId: 403, tenantId: 'ri', matchType: 'keyword' },
    ])

    // page 1: limit 2 → 2 queued, hasMore true, nextOffset 2
    const { env2, sent } = queueEnv()
    const r1 = await app.fetch(
      new Request('http://central/api/tenants/reprocess/ri', {
        method: 'POST',
        headers: AUTH,
        body: JSON.stringify({ limit: 2 }),
      }),
      env2,
    )
    expect(r1.status).toBe(200)
    const b1 = await r1.json() as any
    expect(b1.queued).toBe(2)
    expect(b1.hasMore).toBe(true)
    expect(b1.nextOffset).toBe(2)
    expect(sent).toHaveLength(2)

    // page 2: offset 2, limit 2 → 1 queued, hasMore false
    const { env2: env2b, sent: sent2 } = queueEnv()
    const r2 = await app.fetch(
      new Request('http://central/api/tenants/reprocess/ri', {
        method: 'POST',
        headers: AUTH,
        body: JSON.stringify({ offset: 2, limit: 2 }),
      }),
      env2b,
    )
    expect(r2.status).toBe(200)
    const b2 = await r2.json() as any
    expect(b2.queued).toBe(1)
    expect(b2.hasMore).toBe(false)
    expect(sent2).toHaveLength(1)
  })
})

describe('POST /tenants/reprocess/:tenantId — operatorAi (demo AI opt-in)', () => {
  const post = (env2: any, body: unknown, headers: Record<string, string> = AUTH) =>
    app.fetch(new Request('http://central/api/tenants/reprocess/ri', { method: 'POST', headers, body: JSON.stringify(body) }), env2)

  it('a direct operator call with operatorAi queues messages carrying the flag', async () => {
    await seedReproc()
    const { env2, sent } = queueEnv()
    const res = await post(env2, { billIds: [101], operatorAi: true })
    expect(res.status).toBe(200)
    expect(sent).toHaveLength(1)
    expect(sent[0].operatorAi).toBe(true)
    expect(sent[0].forceAI).toBe(true)
  })

  it('without operatorAi the messages carry neither flag', async () => {
    await seedReproc()
    const { env2, sent } = queueEnv()
    await post(env2, { billIds: [101] })
    expect(sent[0].operatorAi).toBeUndefined()
    expect(sent[0].forceAI).toBeUndefined()
  })

  it('a call carrying a caller-tenant header drops the flag', async () => {
    await seedReproc()
    const { env2, sent } = queueEnv()
    await post(env2, { billIds: [101], operatorAi: true }, { ...AUTH, 'x-caller-tenant': 'ri' })
    expect(sent).toHaveLength(1)
    expect(sent[0].operatorAi).toBeUndefined()
    expect(sent[0].forceAI).toBeUndefined()
  })

  it('an untargeted reprocess (no billIds) drops the flag', async () => {
    await seedReproc()
    const { env2, sent } = queueEnv()
    await post(env2, { operatorAi: true })
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.every(m => m.operatorAi === undefined && m.forceAI === undefined)).toBe(true)
  })

  it('only the literal true counts', async () => {
    await seedReproc()
    const { env2, sent } = queueEnv()
    await post(env2, { billIds: [101], operatorAi: 'true' })
    expect(sent[0].operatorAi).toBeUndefined()
  })
})

describe('POST /tenants/promote-bills/:tenantId — bulk promote', () => {
  async function seedTwoBills() {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      { billId: 501, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H501', title: 'A', changeHash: 'h1', status: 1 },
      { billId: 502, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H502', title: 'B', changeHash: 'h2', status: 1 },
    ])
  }
  function ingestorEnv() {
    const sent: any[] = []
    const env2: any = {
      ...TEST_ENV,
      INGESTOR_QUEUE: {
        send: async (m: any) => sent.push(m),
        sendBatch: async (ms: any[]) => sent.push(...ms.map((x: any) => x.body)),
      },
    }
    return { env2, sent }
  }

  it('upserts match_type=manual and queues forceAI for each bill', async () => {
    await seedTwoBills()
    const { env2, sent } = ingestorEnv()
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: [501, 502] }),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    expect((await res.json() as any).promoted).toBe(2)

    const db = drizzle(env.DB, { schema })
    const rows = await db.select().from(schema.billTenants).all()
    const ri = rows.filter(r => r.tenantId === 'ri')
    expect(ri.map(r => r.matchType).sort()).toEqual(['manual', 'manual'])
    expect(sent).toHaveLength(2)
    expect(sent.every(m => m.forceAI === true)).toBe(true)
    expect(sent.map(m => m.billId).sort()).toEqual([501, 502])
  })

  it('names the asking instance on each forced ingest', async () => {
    await seedTwoBills()
    const { env2, sent } = ingestorEnv()
    await app.fetch(new Request('http://central/api/tenants/promote-bills/ri', {
      method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: [501, 502] }),
    }), env2)
    await app.fetch(new Request('http://central/api/tenants/promote-bill/ri/501', {
      method: 'POST', headers: AUTH, body: JSON.stringify({ interactive: true }),
    }), env2)
    expect(sent).toHaveLength(3)
    expect(sent.every(m => m.requester === 'ri')).toBe(true)
  })

  it('rejects a billIds that isn\'t a list', async () => {
    const { env2, sent } = ingestorEnv()
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: '501' }),
      }),
      env2,
    )
    expect(res.status).toBe(400)
    expect(sent).toHaveLength(0)
  })

  it('empty billIds queues nothing', async () => {
    const { env2, sent } = ingestorEnv()
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: [] }),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    expect((await res.json() as any).promoted).toBe(0)
    expect(sent).toHaveLength(0)
  })

  it('rejects over-limit billIds with 400 and queues nothing (H4 quota guard)', async () => {
    // Each promoted bill drives one getBill() in the ingestor against the shared
    // monthly LegiScan quota — so the per-request count is capped at 1000.
    const { env2, sent } = ingestorEnv()
    const billIds = Array.from({ length: 1001 }, (_, i) => i + 1)
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds }),
      }),
      env2,
    )
    expect(res.status).toBe(400)
    const body = await res.json() as any
    expect(body.error).toMatch(/too many billIds/i)
    expect(sent).toHaveLength(0)
    // Nothing written to bill_tenants either.
    const db = drizzle(env.DB, { schema })
    const rows = await db.select().from(schema.billTenants).all()
    expect(rows.filter(r => r.tenantId === 'ri')).toHaveLength(0)
  })

  it('does NOT reject an under-limit batch (cap fires only above the limit)', async () => {
    const { env2, sent } = ingestorEnv()
    const billIds = Array.from({ length: 30 }, (_, i) => i + 1)
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds }),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    expect((await res.json() as any).promoted).toBe(30)
    expect(sent).toHaveLength(30)
  })

  // D1 binds at most 100 parameters per statement and the upsert binds 3 per row, so one
  // statement breaks above 33 rows. These sizes straddle the chunk boundaries.
  async function promoteN(n: number) {
    const { env2, sent } = ingestorEnv()
    const billIds = Array.from({ length: n }, (_, i) => i + 1)
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds }),
      }),
      env2,
    )
    return { res, sent, billIds }
  }
  async function riRows() {
    const db = drizzle(env.DB, { schema })
    return (await db.select().from(schema.billTenants).all()).filter(r => r.tenantId === 'ri')
  }

  it.each([30, 33, 34, 150, 1000])('promotes %i bills: every row upserted, every bill queued', async (n) => {
    const { res, sent, billIds } = await promoteN(n)
    expect(res.status).toBe(200)
    expect((await res.json() as any).promoted).toBe(n)
    const rows = await riRows()
    expect(rows).toHaveLength(n)
    expect(rows.every(r => r.matchType === 'manual')).toBe(true)
    expect(rows.map(r => r.billId).sort((a, b) => a - b)).toEqual(billIds)
    expect(sent).toHaveLength(n)
    expect(sent.every(m => m.forceAI === true)).toBe(true)
    expect(sent.map(m => m.billId).sort((a, b) => a - b)).toEqual(billIds)
  })

  it('upgrades existing keyword links to manual across chunks and leaves other tenants alone', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.billTenants).values([
      { billId: 5, tenantId: 'ri', matchType: 'keyword' },
      { billId: 80, tenantId: 'ri', matchType: 'keyword' },
      { billId: 5, tenantId: 'nj', matchType: 'keyword' },
    ])
    const { res } = await promoteN(100)
    expect(res.status).toBe(200)
    const rows = await riRows()
    expect(rows).toHaveLength(100)
    expect(rows.every(r => r.matchType === 'manual')).toBe(true)
    const nj = (await db.select().from(schema.billTenants).all()).filter(r => r.tenantId === 'nj')
    expect(nj).toEqual([expect.objectContaining({ billId: 5, matchType: 'keyword' })])
  })

  it('is idempotent: a second identical request leaves the same rows and succeeds', async () => {
    const first = await promoteN(150)
    expect(first.res.status).toBe(200)
    const second = await promoteN(150)
    expect(second.res.status).toBe(200)
    expect((await second.res.json() as any).promoted).toBe(150)
    expect(await riRows()).toHaveLength(150)
    expect(second.sent).toHaveLength(150)
  })

  it('treats repeated billIds as one: each row once, each bill queued once, promoted counts distinct bills', async () => {
    const { env2, sent } = ingestorEnv()
    const billIds = [...Array.from({ length: 40 }, (_, i) => i + 1), ...Array.from({ length: 40 }, (_, i) => i + 1), 7, 7]
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds }),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    expect((await res.json() as any).promoted).toBe(40)
    expect(await riRows()).toHaveLength(40)
    expect(sent).toHaveLength(40)
    expect(new Set(sent.map(m => m.billId)).size).toBe(40)
  })

  it('rolls the whole batch back when a later chunk fails, and queues nothing', async () => {
    // A trigger makes the insert of bill 95 (in the fourth chunk) fail.
    await env.DB.exec("CREATE TRIGGER fail_bill_95 BEFORE INSERT ON bill_tenants WHEN NEW.bill_id = 95 BEGIN SELECT RAISE(ABORT, 'boom'); END")
    try {
      const { res, sent } = await promoteN(100)
      expect(res.status).toBe(500)
      expect(sent).toHaveLength(0)
      expect(await riRows()).toHaveLength(0)
    } finally {
      await env.DB.exec('DROP TRIGGER IF EXISTS fail_bill_95')
    }
  })

  it('still refuses 1001 bills with nothing written', async () => {
    const { res, sent } = await promoteN(1001)
    expect(res.status).toBe(400)
    expect(sent).toHaveLength(0)
    expect(await riRows()).toHaveLength(0)
  })
})

describe('POST /tenants/fetch-bills/:tenantId — fetch bills without tracking them', () => {
  // An instance asks for a bill's text when it analyzes a companion that didn't match its keywords.
  // The bill is fetched and sent on like any ingest, and stays as untracked as it was.
  async function seedLinked() {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      { billId: 601, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H601', title: 'A', changeHash: 'h1', status: 1 },
      { billId: 602, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H602', title: 'B', changeHash: 'h2', status: 1 },
      { billId: 603, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H603', title: 'C', changeHash: 'h3', status: 1 },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 601, tenantId: 'ri', matchType: null },
      { billId: 602, tenantId: 'ri', matchType: 'keyword' },
      { billId: 603, tenantId: 'nj', matchType: null },
    ])
  }
  function ingestorEnv() {
    const sent: any[] = []
    const env2: any = {
      ...TEST_ENV,
      INGESTOR_QUEUE: {
        send: async (m: any) => sent.push(m),
        sendBatch: async (ms: any[]) => sent.push(...ms.map((x: any) => x.body)),
      },
    }
    return { env2, sent }
  }
  const post = (env2: any, billIds: number[], tenant = 'ri') => app.fetch(
    new Request(`http://central/api/tenants/fetch-bills/${tenant}`, { method: 'POST', headers: AUTH, body: JSON.stringify({ billIds }) }),
    env2,
  )

  it.each(['fetch-bills', 'renew-fetch-requests'])('skips old links before %s can stamp or spend quota', async route => {
    await seedLinked()
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({ tenantId: 'ri', name: 'Team', stateCoverage: '["RI"]', coverageStartYear: 2027 })
    await db.insert(schema.sessions).values({
      sessionId: 1, state: 'RI', stateId: 44, yearStart: 2025, yearEnd: 2026, sessionName: 'Test', sessionTitle: 'Test',
    })
    const { env2, sent } = ingestorEnv()
    const res = await app.fetch(new Request('http://central/api/tenants/' + route + '/ri', {
      method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: [601, 602] }),
    }), env2)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject(route === 'fetch-bills' ? { queued: 0 } : { renewed: 0, fetched: 0 })
    expect(sent).toEqual([])
    expect((await db.select().from(schema.billTenants)).every(r => r.fetchRequestedAt === null)).toBe(true)
    expect((await db.select().from(schema.bills)).every(r => r.textsRequestedAt === null)).toBe(true)
  })

  it('queues the ingestor for each bill the tenant is linked to, with no AI forced', async () => {
    await seedLinked()
    const { env2, sent } = ingestorEnv()
    const res = await post(env2, [601, 602])
    expect(res.status).toBe(200)
    expect((await res.json() as any).queued).toBe(2)
    expect(sent).toEqual([{ billId: 601 }, { billId: 602 }])
  })

  it('leaves every match type as it was', async () => {
    await seedLinked()
    const { env2, sent } = ingestorEnv()
    expect((await post(env2, [601, 602])).status).toBe(200)
    expect(sent).toHaveLength(2)
    const db = drizzle(env.DB, { schema })
    const rows = await db.select().from(schema.billTenants).all()
    expect(rows.map(r => [r.billId, r.tenantId, r.matchType]).sort()).toEqual([[601, 'ri', null], [602, 'ri', 'keyword'], [603, 'nj', null]])
  })

  const FRESH = () => new Date().toISOString().slice(0, 19).replace('T', ' ')
  const STALE = () => new Date(Date.now() - 25 * 3600_000).toISOString().slice(0, 19).replace('T', ' ')

  it('queues nothing for a bill fetched within the last day, whose fetch already notified every instance', async () => {
    await seedLinked()
    const db = drizzle(env.DB, { schema })
    await db.update(schema.bills).set({ textsFetchedAt: FRESH() }).where(eq(schema.bills.billId, 601))
    const { env2, sent } = ingestorEnv()
    expect((await post(env2, [601])).status).toBe(200)
    expect(sent).toEqual([])
  })

  it('queues a bill fetched more than a day ago', async () => {
    await seedLinked()
    const db = drizzle(env.DB, { schema })
    await db.update(schema.bills).set({ textsFetchedAt: STALE() }).where(eq(schema.bills.billId, 601))
    const { env2, sent } = ingestorEnv()
    await post(env2, [601])
    expect(sent).toEqual([{ billId: 601 }])
  })

  it('sends a bill whose texts central already holds on without a provider call', async () => {
    await seedLinked()
    const db = drizzle(env.DB, { schema })
    // Its detail, texts included, was fetched at the change the bill is at.
    await db.update(schema.bills).set({ detailHash: 'h1' }).where(eq(schema.bills.billId, 601))
    await db.insert(schema.billTexts).values({ docId: 9001, billId: 601, date: '2026-01-01', type: 'Introduced' })
    const { env2, sent } = ingestorEnv()
    await post(env2, [601, 602])
    expect(sent).toEqual([{ billId: 601, skipFetch: true }, { billId: 602 }])
  })

  // #801: a bill central holds texts for, whose change hash moved past its last fetch, may have a newer text.
  describe('a held bill the provider has a newer version of', () => {
    async function seedMoved() {
      await seedLinked()
      const db = drizzle(env.DB, { schema })
      await db.insert(schema.billTexts).values({ docId: 9001, billId: 601, date: '2026-01-01', type: 'Introduced' })
      // The sync moved the bill to h1; its detail, texts included, was fetched at h0.
      await db.update(schema.bills).set({ detailHash: 'h0' }).where(eq(schema.bills.billId, 601))
      return db
    }
    async function setBudget(limit: number, used: number) {
      await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('legiscan_monthly_limit', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(String(limit)).run()
      const at = new Date().toISOString().slice(0, 19).replace('T', ' ')
      for (let i = 0; i < used; i++) {
        await drizzle(env.DB, { schema }).insert(schema.apiCallLog).values({ callType: 'getBill', params: `{"id":${i}}`, loggedAt: at })
      }
    }

    it('is fetched from the provider rather than sent on with the texts central holds', async () => {
      await seedMoved()
      const { env2, sent } = ingestorEnv()
      const res = await post(env2, [601])
      expect((await res.json() as any).queued).toBe(1)
      expect(sent).toEqual([{ billId: 601, queuedBy: 'legiscan' }])
    })

    it('fetches 150 such bills in one ask without a D1 parameter error, stamping each one asked for', async () => {
      await seedLinked()
      const db = drizzle(env.DB, { schema })
      const ids = Array.from({ length: 150 }, (_, i) => 2000 + i)
      const stmts: any[] = []
      for (const id of ids) {
        stmts.push(
          db.insert(schema.bills).values({ billId: id, sessionId: 1, state: 'RI', stateId: 44, billNumber: `H${id}`, title: `T${id}`, changeHash: 'h1', detailHash: 'h0', status: 1 }),
          db.insert(schema.billTenants).values({ billId: id, tenantId: 'ri', matchType: null }),
          db.insert(schema.billTexts).values({ docId: id, billId: id, date: '2026-01-01', type: 'Introduced' }),
        )
      }
      for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90) as [any, ...any[]])
      const { env2, sent } = ingestorEnv()
      const res = await post(env2, ids)
      expect(res.status).toBe(200)
      expect((await res.json() as any).queued).toBe(150)
      expect(sent).toHaveLength(150)
      const stamped = await env.DB.prepare('SELECT COUNT(*) AS n FROM bills WHERE bill_id >= 2000 AND texts_requested_at IS NOT NULL').first<{ n: number }>()
      expect(stamped!.n).toBe(150)
    })

    it('is still held off for a day after its last fetch', async () => {
      const db = await seedMoved()
      await db.update(schema.bills).set({ textsFetchedAt: FRESH() }).where(eq(schema.bills.billId, 601))
      const { env2, sent } = ingestorEnv()
      await post(env2, [601])
      expect(sent).toEqual([])
      await db.update(schema.bills).set({ textsFetchedAt: STALE() }).where(eq(schema.bills.billId, 601))
      await post(env2, [601])
      expect(sent).toEqual([{ billId: 601, queuedBy: 'legiscan' }])
    })

    it('spends only the budget untracked bills share, sending the rest on with the texts central holds', async () => {
      const db = await seedMoved()
      await db.insert(schema.bills).values({ billId: 604, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H604', title: 'D', changeHash: 'h4', detailHash: 'h0', status: 1 })
      await db.insert(schema.billTenants).values({ billId: 604, tenantId: 'ri', matchType: null })
      await db.insert(schema.billTexts).values({ docId: 9004, billId: 604, date: '2026-01-01', type: 'Introduced' })
      // A limit of 4 leaves a floor of 1 call, and a fetch spends 1, so at most 2 may be used: 2 are, so one more fetch fits.
      // The first fetch queued counts against the budget until it lands, so the second finds none left.
      await setBudget(4, 2)
      const { env2, sent } = ingestorEnv()
      await post(env2, [601, 604])
      expect(sent).toEqual([{ billId: 601, queuedBy: 'legiscan' }, { billId: 604, skipFetch: true }])
    })
  })

  it('records each ask on the asking instance\'s link, so the sync keeps the bill\'s texts current', async () => {
    await seedLinked()
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.billTenants).values({ billId: 601, tenantId: 'nj', matchType: null })
    const { env2 } = ingestorEnv()
    await post(env2, [601])
    const links = await db.select({ tenantId: schema.billTenants.tenantId, at: schema.billTenants.fetchRequestedAt })
      .from(schema.billTenants).where(eq(schema.billTenants.billId, 601)).all()
    expect(Object.fromEntries(links.map(l => [l.tenantId, l.at !== null]))).toEqual({ ri: true, nj: false })
  })

  it('ends the cycle of two instances each tracking one bill of a pair, after one round', async () => {
    // ri tracks 601 and nj tracks 602, each holding the other bill as a stub, and neither has text.
    // Each fetch notifies both instances, and the one tracking that bill asks for its companion.
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      { billId: 601, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H601', title: 'A', changeHash: 'h1', status: 1 },
      { billId: 602, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H602', title: 'B', changeHash: 'h2', status: 1 },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 601, tenantId: 'ri', matchType: 'keyword' }, { billId: 602, tenantId: 'ri', matchType: null },
      { billId: 601, tenantId: 'nj', matchType: null }, { billId: 602, tenantId: 'nj', matchType: 'keyword' },
    ])
    const { env2, sent } = ingestorEnv()
    // ri is delivered 601 and asks for 602, nj is delivered 602 and asks for 601, and so on while the ingests keep notifying.
    const asks = [['ri', 602], ['nj', 601], ['ri', 602], ['nj', 601], ['ri', 602], ['nj', 601]] as const
    for (const [tenant, bill] of asks) await post(env2, [bill], tenant)
    expect(sent).toEqual([{ billId: 602 }, { billId: 601 }])
  })

  it('leaves a bill unstamped when the queue send fails, so the next ask isn\'t held off', async () => {
    await seedLinked()
    const failing: any = { ...TEST_ENV, INGESTOR_QUEUE: { sendBatch: async () => { throw new Error('queue down') } } }
    const res = await post(failing, [601])
    expect(res.status).toBe(500)
    const db = drizzle(env.DB, { schema })
    const row = (await db.select({ requested: schema.bills.textsRequestedAt, fetched: schema.bills.textsFetchedAt }).from(schema.bills).where(eq(schema.bills.billId, 601)).get())!
    expect(row).toEqual({ requested: null, fetched: null })
    const { env2, sent } = ingestorEnv()
    await post(env2, [601])
    expect(sent).toEqual([{ billId: 601 }])
  })

  describe('a fetch that is queued but hasn\'t succeeded', () => {
    // texts_fetched_at is the ingest's: stamped once a fetch succeeds, and read as "central looked and found no texts".
    // Asking must not stamp it, or a fetch that fails (or hasn't run yet) reads as a bill with no texts.
    const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString().slice(0, 19).replace('T', ' ')
    const stamps = async (billId: number) => (await drizzle(env.DB, { schema }).select({ requested: schema.bills.textsRequestedAt, fetched: schema.bills.textsFetchedAt }).from(schema.bills).where(eq(schema.bills.billId, billId)).get())!

    it('stamps the request, in the format every stored timestamp uses, and leaves texts_fetched_at to the ingest', async () => {
      await seedLinked()
      const { env2, sent } = ingestorEnv()
      await post(env2, [601])
      expect(sent).toEqual([{ billId: 601 }])
      const row = await stamps(601)
      expect(row.fetched).toBeNull()
      expect(row.requested).toMatch(STAMP)
    })

    it('still reads as not checked, not as having no texts', async () => {
      await seedLinked()
      const { env2 } = ingestorEnv()
      await post(env2, [601])
      const res = await app.request('/api/bills/601', { headers: { 'x-admin-secret': 'sek' } }, TEST_ENV)
      expect(res.status).toBe(200)
      expect((await res.json() as any).textStatus).toBe('not_checked')
    })

    it('is held off for an hour, so a bill whose fetch is still running isn\'t queued again', async () => {
      await seedLinked()
      await drizzle(env.DB, { schema }).update(schema.bills).set({ textsRequestedAt: hoursAgo(0.5) }).where(eq(schema.bills.billId, 601))
      const { env2, sent } = ingestorEnv()
      await post(env2, [601])
      expect(sent).toEqual([])
    })

    it('is asked for again after an hour, since its fetch never completed', async () => {
      await seedLinked()
      await drizzle(env.DB, { schema }).update(schema.bills).set({ textsRequestedAt: hoursAgo(2) }).where(eq(schema.bills.billId, 601))
      const { env2, sent } = ingestorEnv()
      await post(env2, [601])
      expect(sent).toEqual([{ billId: 601 }])
      expect((await stamps(601)).fetched).toBeNull()
    })

    it('is not asked for again within a day once the ingest has fetched it, however old the request', async () => {
      await seedLinked()
      await drizzle(env.DB, { schema }).update(schema.bills).set({ textsRequestedAt: hoursAgo(5), textsFetchedAt: hoursAgo(4) }).where(eq(schema.bills.billId, 601))
      const { env2, sent } = ingestorEnv()
      await post(env2, [601])
      expect(sent).toEqual([])
    })
  })

  it('rejects a billIds that isn\'t a list', async () => {
    const { env2, sent } = ingestorEnv()
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: '501' }),
      }),
      env2,
    )
    expect(res.status).toBe(400)
    expect(sent).toHaveLength(0)
  })

  it('empty billIds queues nothing', async () => {
    const { env2, sent } = ingestorEnv()
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: [] }),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    expect((await res.json() as any).promoted).toBe(0)
    expect(sent).toHaveLength(0)
  })

  it('rejects over-limit billIds with 400 and queues nothing (H4 quota guard)', async () => {
    // Each promoted bill drives one getBill() in the ingestor against the shared
    // monthly LegiScan quota — so the per-request count is capped at 1000.
    const { env2, sent } = ingestorEnv()
    const billIds = Array.from({ length: 1001 }, (_, i) => i + 1)
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds }),
      }),
      env2,
    )
    expect(res.status).toBe(400)
    const body = await res.json() as any
    expect(body.error).toMatch(/too many billIds/i)
    expect(sent).toHaveLength(0)
    // Nothing written to bill_tenants either.
    const db = drizzle(env.DB, { schema })
    const rows = await db.select().from(schema.billTenants).all()
    expect(rows.filter(r => r.tenantId === 'ri')).toHaveLength(0)
  })

  it('does NOT reject an under-limit batch (cap fires only above the limit)', async () => {
    // A batch under REPROCESS_LIMIT must pass the cap and queue normally. (Kept
    // small — well under D1's per-statement bound-parameter ceiling. The route
    // upserts all links in a single statement, so it independently breaks for
    // very large batches; chunking that insert is a separate latent bug, out of
    // scope for the quota cap added here.)
    const { env2, sent } = ingestorEnv()
    const billIds = Array.from({ length: 30 }, (_, i) => i + 1)
    const res = await app.fetch(
      new Request('http://central/api/tenants/promote-bills/ri', {
        method: 'POST', headers: AUTH, body: JSON.stringify({ billIds }),
      }),
      env2,
    )
    expect(res.status).toBe(200)
    expect((await res.json() as any).promoted).toBe(30)
    expect(sent).toHaveLength(30)
  })
})

describe('POST /tenants/fetch-bills/:tenantId — fetch bills without tracking them', () => {
  // An instance asks for a bill's text when it analyzes a companion that didn't match its keywords.
  // The bill is fetched and sent on like any ingest, and stays as untracked as it was.
  async function seedLinked() {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      { billId: 601, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H601', title: 'A', changeHash: 'h1', status: 1 },
      { billId: 602, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H602', title: 'B', changeHash: 'h2', status: 1 },
      { billId: 603, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H603', title: 'C', changeHash: 'h3', status: 1 },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 601, tenantId: 'ri', matchType: null },
      { billId: 602, tenantId: 'ri', matchType: 'keyword' },
      { billId: 603, tenantId: 'nj', matchType: null },
    ])
  }
  function ingestorEnv() {
    const sent: any[] = []
    const env2: any = {
      ...TEST_ENV,
      INGESTOR_QUEUE: {
        send: async (m: any) => sent.push(m),
        sendBatch: async (ms: any[]) => sent.push(...ms.map((x: any) => x.body)),
      },
    }
    return { env2, sent }
  }
  const post = (env2: any, billIds: number[], tenant = 'ri') => app.fetch(
    new Request(`http://central/api/tenants/fetch-bills/${tenant}`, { method: 'POST', headers: AUTH, body: JSON.stringify({ billIds }) }),
    env2,
  )

  it('queues the ingestor for each bill the tenant is linked to, with no AI forced', async () => {
    await seedLinked()
    const { env2, sent } = ingestorEnv()
    const res = await post(env2, [601, 602])
    expect(res.status).toBe(200)
    expect((await res.json() as any).queued).toBe(2)
    expect(sent).toEqual([{ billId: 601 }, { billId: 602 }])
  })

  it('leaves every match type as it was', async () => {
    await seedLinked()
    const { env2, sent } = ingestorEnv()
    expect((await post(env2, [601, 602])).status).toBe(200)
    expect(sent).toHaveLength(2)
    const db = drizzle(env.DB, { schema })
    const rows = await db.select().from(schema.billTenants).all()
    expect(rows.map(r => [r.billId, r.tenantId, r.matchType]).sort()).toEqual([[601, 'ri', null], [602, 'ri', 'keyword'], [603, 'nj', null]])
  })

  const FRESH = () => new Date().toISOString().slice(0, 19).replace('T', ' ')
  const STALE = () => new Date(Date.now() - 25 * 3600_000).toISOString().slice(0, 19).replace('T', ' ')

  it('queues nothing for a bill fetched within the last day, whose fetch already notified every instance', async () => {
    await seedLinked()
    const db = drizzle(env.DB, { schema })
    await db.update(schema.bills).set({ textsFetchedAt: FRESH() }).where(eq(schema.bills.billId, 601))
    const { env2, sent } = ingestorEnv()
    expect((await post(env2, [601])).status).toBe(200)
    expect(sent).toEqual([])
  })

  it('queues a bill fetched more than a day ago', async () => {
    await seedLinked()
    const db = drizzle(env.DB, { schema })
    await db.update(schema.bills).set({ textsFetchedAt: STALE() }).where(eq(schema.bills.billId, 601))
    const { env2, sent } = ingestorEnv()
    await post(env2, [601])
    expect(sent).toEqual([{ billId: 601 }])
  })

  it('sends a bill whose texts central already holds on without a provider call', async () => {
    await seedLinked()
    const db = drizzle(env.DB, { schema })
    // Its detail, texts included, was fetched at the change the bill is at.
    await db.update(schema.bills).set({ detailHash: 'h1' }).where(eq(schema.bills.billId, 601))
    await db.insert(schema.billTexts).values({ docId: 9001, billId: 601, date: '2026-01-01', type: 'Introduced' })
    const { env2, sent } = ingestorEnv()
    await post(env2, [601, 602])
    expect(sent).toEqual([{ billId: 601, skipFetch: true }, { billId: 602 }])
  })

  it('ends the cycle of two instances each tracking one bill of a pair, after one round', async () => {
    // ri tracks 601 and nj tracks 602, each holding the other bill as a stub, and neither has text.
    // Each fetch notifies both instances, and the one tracking that bill asks for its companion.
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      { billId: 601, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H601', title: 'A', changeHash: 'h1', status: 1 },
      { billId: 602, sessionId: 1, state: 'RI', stateId: 44, billNumber: 'H602', title: 'B', changeHash: 'h2', status: 1 },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 601, tenantId: 'ri', matchType: 'keyword' }, { billId: 602, tenantId: 'ri', matchType: null },
      { billId: 601, tenantId: 'nj', matchType: null }, { billId: 602, tenantId: 'nj', matchType: 'keyword' },
    ])
    const { env2, sent } = ingestorEnv()
    // ri is delivered 601 and asks for 602, nj is delivered 602 and asks for 601, and so on while the ingests keep notifying.
    const asks = [['ri', 602], ['nj', 601], ['ri', 602], ['nj', 601], ['ri', 602], ['nj', 601]] as const
    for (const [tenant, bill] of asks) await post(env2, [bill], tenant)
    expect(sent).toEqual([{ billId: 602 }, { billId: 601 }])
  })

  it('leaves a bill unstamped when the queue send fails, so the next ask isn\'t held off for a day', async () => {
    await seedLinked()
    const failing: any = { ...TEST_ENV, INGESTOR_QUEUE: { sendBatch: async () => { throw new Error('queue down') } } }
    const res = await post(failing, [601])
    expect(res.status).toBe(500)
    const db = drizzle(env.DB, { schema })
    expect((await db.select({ at: schema.bills.textsFetchedAt }).from(schema.bills).where(eq(schema.bills.billId, 601)).get())!.at).toBeNull()
    const { env2, sent } = ingestorEnv()
    await post(env2, [601])
    expect(sent).toEqual([{ billId: 601 }])
  })

  it('rejects a billIds that isn\'t a list', async () => {
    const { env2, sent } = ingestorEnv()
    const res = await app.fetch(new Request('http://central/api/tenants/fetch-bills/ri', { method: 'POST', headers: AUTH, body: JSON.stringify({ billIds: '601' }) }), env2)
    expect(res.status).toBe(400)
    expect(sent).toEqual([])
  })

  it('ignores a bill the tenant isn\'t linked to', async () => {
    await seedLinked()
    const { env2, sent } = ingestorEnv()
    const res = await post(env2, [603, 999])
    expect((await res.json() as any).queued).toBe(0)
    expect(sent).toEqual([])
  })

  it('queues nothing for an empty list', async () => {
    const { env2, sent } = ingestorEnv()
    const res = await post(env2, [])
    expect(res.status).toBe(200)
    expect(sent).toEqual([])
  })

  it('rejects more bills than one request may ingest, since each costs a provider call', async () => {
    const { env2, sent } = ingestorEnv()
    const res = await post(env2, Array.from({ length: 1001 }, (_, i) => i + 1))
    expect(res.status).toBe(400)
    expect((await res.json() as any).error).toMatch(/too many billIds/i)
    expect(sent).toEqual([])
  })
})

describe('state_coverage maintenance (register merges, seed-session adds state)', () => {
  it('register merges new coverage with existing instead of overwriting', async () => {
    const env2: any = { ...TEST_ENV }
    const reg = (sc: string[]) => app.fetch(new Request('http://central/api/tenants/register', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ tenantId: 'cov', name: 'Cov', apiUrl: 'https://cov.example.com', stateCoverage: sc }),
    }), env2)
    expect((await reg(['NJ', 'RI'])).status).toBe(200)
    expect((await reg(['CA'])).status).toBe(200)
    const db = drizzle(env.DB, { schema })
    const row = await db.select({ sc: schema.tenants.stateCoverage })
      .from(schema.tenants).where(eq(schema.tenants.tenantId, 'cov')).get()
    expect(JSON.parse(row!.sc)).toEqual(['NJ', 'RI', 'CA'])
  })

  // An instance's coverage feeds the one set of states central syncs for every
  // instance, so only a known state code, or the wildcard, gets in.
  describe('register and the coverage an instance sends', () => {
    const register = (tenantId: string, stateCoverage: unknown) => app.fetch(new Request('http://central/api/tenants/register', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ tenantId, name: 'Cov', apiUrl: `https://${tenantId}.example.com`, stateCoverage }),
    }), { ...TEST_ENV })
    const stored = async (tenantId: string) => {
      const db = drizzle(env.DB, { schema })
      const row = await db.select({ sc: schema.tenants.stateCoverage })
        .from(schema.tenants).where(eq(schema.tenants.tenantId, tenantId)).get()
      return JSON.parse(row!.sc)
    }

    it('preserves an operator-set year across first registration and later changes', async () => {
      const db = drizzle(env.DB, { schema })
      await db.insert(schema.tenants).values({ tenantId: 'early', name: 'Early', stateCoverage: '[]', coverageStartYear: 2027 })
      await register('early', ['RI'])
      await register('early', ['NJ'])
      expect(await stored('early')).toEqual(['RI', 'NJ'])
      expect((await db.select().from(schema.tenants).get())?.coverageStartYear).toBe(2027)
    })

    it('keeps the known state codes and drops everything else, logging the count', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const flood = Array.from({ length: 120 }, (_, i) => `ZZ${i}`)
      const res = await register('cov-bad', ['RI', 'US', 'DC', { evil: 1 }, 7, null, 'ri', 'Rhode Island', ' RI', 'RI', ...flood])
      expect(res.status).toBe(200)
      expect(await stored('cov-bad')).toEqual(['RI', 'US', 'DC'])
      const line = warn.mock.calls.map((c) => c.join(' ')).find((l) => l.includes('cov-bad') && l.includes('stateCoverage'))
      expect(line).toContain('ignored 126 ')
    })

    it('stores no coverage when none of it is a known state, or it is not an array', async () => {
      expect((await register('cov-none', ['ZZ', 'x'.repeat(5000)])).status).toBe(200)
      expect(await stored('cov-none')).toEqual([])
      expect((await register('cov-obj', { RI: true })).status).toBe(200)
      expect(await stored('cov-obj')).toEqual([])
      expect((await register('cov-str', 'RI')).status).toBe(200)
      expect(await stored('cov-str')).toEqual([])
    })

    it('still takes the wildcard', async () => {
      expect((await register('cov-star', ['*', 'ZZ'])).status).toBe(200)
      expect(await stored('cov-star')).toEqual(['*'])
    })

    it('leaves stored coverage unchanged when a later call sends only bad values', async () => {
      await register('cov-keep', ['NJ'])
      await register('cov-keep', [{ a: 1 }, 'ZZ'])
      expect(await stored('cov-keep')).toEqual(['NJ'])
    })

    it('reads stored coverage that is not a list of strings without throwing', async () => {
      await register('cov-fine', ['PA'])
      const db = drizzle(env.DB, { schema })
      const row = (stateCoverage: string) => ({ stateCoverage })
      const tracked = await loadTrackedStates(db, [
        row('{}'), row('null'), row('5'), row('"RI"'), row('[{"a":1},"ZZ","NJ"]'), row('not json'), row('["PA"]'),
      ])
      expect([...tracked].sort()).toEqual(['NJ', 'PA', 'ZZ'])
      // A wildcard is read the same way: only a list holding '*' counts.
      await db.insert(schema.sessions).values({ sessionId: 6000, state: 'OH', stateId: 35, yearStart: 2025, yearEnd: 2026, sessionTitle: 'T', sessionName: 'T' })
      expect([...await loadTrackedStates(db, [row('{"includes":1}'), row('"*"'), row('["PA"]')])]).toEqual(['PA'])
      expect([...await loadTrackedStates(db, [row('null'), row('["*"]')])]).toEqual(['OH'])
    })

    it('lets the sync read every instance: one bad instance adds no state to the tracked set', async () => {
      await register('cov-good', ['PA'])
      await register('cov-evil', Array.from({ length: 150 }, (_, i) => `ZZ${i}`))
      const db = drizzle(env.DB, { schema })
      const rows = await db.select().from(schema.tenants).all()
      expect([...await loadTrackedStates(db, rows)]).toEqual(['PA'])
    })
  })

  it('seed-session adds the session state to the tenant coverage', async () => {
    const env2: any = { ...TEST_ENV }
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 5000, state: 'PA', stateId: 39, yearStart: 2025, yearEnd: 2026,
      sessionTitle: 'T', sessionName: 'T',
    })
    await db.insert(schema.bills).values({
      billId: 700, sessionId: 5000, state: 'PA', stateId: 39,
      billNumber: 'HB1', title: 'X', changeHash: 'h', status: 1,
    })
    // tenant covers only NJ
    await app.fetch(new Request('http://central/api/tenants/register', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ tenantId: 'cov2', name: 'C', apiUrl: 'https://cov2.example.com', stateCoverage: ['NJ'] }),
    }), env2)
    // seed the PA session for cov2 — should add 'PA' to coverage
    const res = await app.fetch(new Request('http://central/api/tenants/seed-session/cov2?sessionId=5000', {
      method: 'POST', headers: AUTH,
    }), env2)
    expect(res.status).toBe(200)
    const row = await db.select({ sc: schema.tenants.stateCoverage })
      .from(schema.tenants).where(eq(schema.tenants.tenantId, 'cov2')).get()
    expect(JSON.parse(row!.sc)).toEqual(['NJ', 'PA'])
  })
})

describe('seed-session and state ownership', () => {
  // A LegiScan session for DC, while LIMS owns DC (after a claim or a cutover).
  async function seedDc() {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values([
      { sessionId: 2150, state: 'DC', stateId: 9, yearStart: 2025, yearEnd: 2026, sessionTitle: 'T', sessionName: 'T' },
      { sessionId: 1000000026, state: 'DC', stateId: 9, yearStart: 2025, yearEnd: 2026, sessionTitle: 'L', sessionName: 'L', provider: 'lims' },
    ])
    await db.insert(schema.bills).values([
      { billId: 800, sessionId: 2150, state: 'DC', stateId: 9, billNumber: 'B26-0001', title: 'X', changeHash: 'h', status: 1 },
      { billId: 1012600001, sessionId: 1000000026, state: 'DC', stateId: 9, billNumber: 'B26-0001', title: 'X', changeHash: 'h', status: 1, provider: 'lims' },
    ])
    await db.insert(schema.tenants).values({ tenantId: 'dc', name: 'DC', stateCoverage: '["DC"]', active: true })
    await db.insert(schema.stateProviders).values({ state: 'DC', provider: 'lims', previousProvider: 'legiscan' })
  }
  const seed = (sessionId: number) => app.fetch(new Request(`http://central/api/tenants/seed-session/dc?sessionId=${sessionId}&skipQueue=true`, {
    method: 'POST', headers: AUTH,
  }), TEST_ENV)
  const links = async () => (await drizzle(env.DB, { schema }).select().from(schema.billTenants).all()).map(l => l.billId)

  it('rejects an older seed even when queueing is disabled', async () => {
    await seedDc()
    await env.DB.prepare("UPDATE tenants SET coverage_start_year = 2027 WHERE tenant_id = 'dc'").run()
    expect((await seed(1000000026)).status).toBe(409)
    expect(await links()).toEqual([])
  })

  it('refuses a session whose provider doesn\'t own its state, and links nothing', async () => {
    await seedDc()
    const res = await seed(2150)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ owner: 'lims' })
    expect(await links()).toEqual([])
  })

  it('links the owner\'s session', async () => {
    await seedDc()
    expect((await seed(1000000026)).status).toBe(200)
    expect(await links()).toEqual([1012600001])
  })

  it('404s for a session central doesn\'t have', async () => {
    expect((await seed(4242)).status).toBe(404)
  })
})

describe('POST /tenants/redownload-texts/:tenantId', () => {
  // Regression: this endpoint used to re-derive the keyword match from
  // `title + bill_number`, while seed-session classifies on
  // `title + description + bill_number`. A bill that qualified on its
  // description alone was stored as match_type='keyword' but was invisible here,
  // so its text could never be re-downloaded and the endpoint just reported
  // `total: 0`. Indiana hit this on 16 of 40 bills.
  async function seedTextsMissingR2() {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values([
      // Keyword is in the title — found by the old filter too.
      { billId: 201, sessionId: 1, state: 'IN', stateId: 14, billNumber: 'HB1019',
        title: 'Constitutional amendment ballot question.', changeHash: 'h', status: 1 },
      // Keyword is ONLY in the description, like Indiana's "Gaming matters."
      { billId: 202, sessionId: 1, state: 'IN', stateId: 14, billNumber: 'HB1038',
        title: 'Gaming matters.', description: 'Concerns absentee voting procedures.',
        changeHash: 'h', status: 1 },
      // Not a keyword bill at all — must stay out regardless.
      { billId: 203, sessionId: 1, state: 'IN', stateId: 14, billNumber: 'HB9999',
        title: 'Bridge naming.', changeHash: 'h', status: 1 },
      // Keyword bill whose text is already in R2 — nothing to re-download.
      { billId: 204, sessionId: 1, state: 'IN', stateId: 14, billNumber: 'HB1050',
        title: 'Ballot access.', changeHash: 'h', status: 1 },
    ])
    await db.insert(schema.billTenants).values([
      { billId: 201, tenantId: 'ri', matchType: 'keyword' },
      { billId: 202, tenantId: 'ri', matchType: 'keyword' },
      { billId: 203, tenantId: 'ri', matchType: null },
      { billId: 204, tenantId: 'ri', matchType: 'keyword' },
    ])
    await db.insert(schema.billTexts).values([
      { docId: 9001, billId: 201, date: '2026-01-01', type: 'Introduced', mime: 'application/pdf', stateLink: 'https://x/1.pdf' },
      { docId: 9002, billId: 202, date: '2026-01-01', type: 'Introduced', mime: 'application/pdf', stateLink: 'https://x/2.pdf' },
      { docId: 9003, billId: 203, date: '2026-01-01', type: 'Introduced', mime: 'application/pdf', stateLink: 'https://x/3.pdf' },
      { docId: 9004, billId: 204, date: '2026-01-01', type: 'Introduced', mime: 'application/pdf', stateLink: 'https://x/4.pdf', r2Key: 'bills/legiscan-204/texts/9004.pdf' },
    ])
    // Present specifically to prove the endpoint no longer consults them: bill
    // 202's title matches none of these.
    await db.insert(schema.keywordRegistry).values([
      { tenantId: 'ri', keyword: 'ballot' },
      { tenantId: 'ri', keyword: 'absentee' },
    ])
  }

  function ingestorEnv() {
    const sent: any[] = []
    const env2: any = {
      ...TEST_ENV,
      INGESTOR_QUEUE: {
        send: async (m: any) => sent.push(m),
        sendBatch: async (ms: any[]) => sent.push(...ms.map((x: any) => x.body)),
      },
    }
    return { env2, sent }
  }

  it('queues every keyword bill missing an r2_key, including description-only matches', async () => {
    await seedTextsMissingR2()
    const { env2, sent } = ingestorEnv()

    const res = await app.fetch(
      new Request('http://central/api/tenants/redownload-texts/ri', { method: 'POST', headers: AUTH }),
      env2,
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, queued: 2, total: 2 })

    const ids = sent.map((m: any) => m.billId).sort()
    // 202 is the one the old title-only re-match dropped.
    expect(ids).toEqual([201, 202])
    // 203 is not a keyword bill; 204 already has its text.
    expect(ids).not.toContain(203)
    expect(ids).not.toContain(204)
    // Zero LegiScan API calls: the ingestor must not re-fetch the bill.
    expect(sent.every((m: any) => m.skipFetch === true)).toBe(true)
  })
})
