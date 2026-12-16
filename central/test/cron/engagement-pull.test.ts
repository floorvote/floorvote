import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'
import { clearDb } from '../helpers/migrations'
import { pullEngagementStats, pullEngagementStatsForTenant } from '../../src/cron/engagement-pull'
import { sendOpsAlert } from '../../src/lib/jobAlert'
import type { EngagementSnapshotData } from '../../src/lib/tenantRpc'

vi.mock('../../src/lib/jobAlert', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/jobAlert')>()),
  sendOpsAlert: vi.fn(async () => {}),
}))
const mockSendOpsAlert = vi.mocked(sendOpsAlert)

const TEST_ENV: any = { ...env, ADMIN_SECRET: 'sek' }

beforeEach(async () => {
  await clearDb()
  vi.restoreAllMocks()
  mockSendOpsAlert.mockClear()
  mockSendOpsAlert.mockImplementation(async () => {})
})
afterEach(() => vi.unstubAllGlobals())

type Answer = (tenantId: string) => EngagementSnapshotData | Promise<EngagementSnapshotData>

function snapshot(metrics: Record<string, number>, extra: Partial<EngagementSnapshotData> = {}): EngagementSnapshotData {
  return { computedAt: '2026-05-29T06:00:00Z', metrics, ...extra }
}

/** An env whose per-tenant service bindings answer `engagementStats` with `answer`. */
function bound(answer: Answer, extra: Record<string, unknown> = {}, tenants = ['ri', 'acme', 'retired']): any {
  const out: any = { ...TEST_ENV, ...extra }
  for (const t of tenants) out[`TENANT_${t.toUpperCase()}`] = { engagementStats: async () => answer(t) }
  return out
}
const ok = (metrics: Record<string, number>) => () => snapshot(metrics)

async function seedTwoTenants() {
  const db = drizzle(env.DB, { schema })
  await db.insert(schema.tenants).values([
    { tenantId: 'ri', name: 'Lakeshore', apiUrl: 'https://ri.example/api', stateCoverage: '["RI"]', active: true } as any,
    { tenantId: 'acme', name: 'Acme', apiUrl: 'https://acme.example/api', stateCoverage: '["RI"]', active: true } as any,
  ])
}

const FULL_METRICS = {
  total_members: 12, active_members_7d: 4, active_members_30d: 8, votes_cast: 42,
  comments_written: 18, comment_reactions: 31, positions_set: 7, notes_created: 3,
  custom_field_values: 87, bills_with_engagement: 12, roles_defined: 2,
  custom_fields_defined: 2, bills_ai_processed: 156, bills_ai_stalled: 9,
  bills_ai_stalled_oldest_hours: 3,
}

describe('pullEngagementStats', () => {
  it('writes one row per tenant on success', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(ok(FULL_METRICS)), db)
    const rows = await db.select().from(schema.tenantStats).all()
    expect(rows.length).toBe(2)
    expect(rows[0].totalMembers).toBe(12)
    expect(rows[0].billsAiProcessed).toBe(156)
  })

  // The one contract in the AI-stall feature that fails silently. The tenant
  // names this metric in its snapshot, snapshotToMetrics copies only keys in
  // METRIC_KEYS, and upsertRow maps that key to a tenant_stats column. A
  // mismatch anywhere in that chain does not throw: snapshotToMetrics coerces
  // the missing key to 0 and the dashboard reads a constant 0 forever, with
  // nothing logged and no test failing. So assert the whole round trip.
  it('carries bills_ai_stalled from the tenant snapshot into tenant_stats', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(ok(FULL_METRICS)), db)
    const rows = await db.select().from(schema.tenantStats).all()
    expect(rows.length).toBe(2)
    for (const row of rows) expect(row.billsAiStalled).toBe(9)
  })

  it('carries bills_ai_stalled_oldest_hours from the tenant snapshot into tenant_stats', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(ok(FULL_METRICS)), db)
    const rows = await db.select().from(schema.tenantStats).all()
    expect(rows.length).toBe(2)
    for (const row of rows) expect(row.billsAiStalledOldestHours).toBe(3)
  })

  it('skips tenants that fail and continues with others', async () => {
    await seedTwoTenants()
    const answer: Answer = (t) => {
      if (t === 'ri') throw new Error('boom')
      return snapshot(FULL_METRICS)
    }
    const db = drizzle(env.DB, { schema })
    await expect(pullEngagementStats(bound(answer), db)).resolves.not.toThrow()
    const rows = await db.select().from(schema.tenantStats).all()
    // The failed tenant has no prior row today, so no row is synthesized — a
    // gap is left rather than a false zero-metrics data point. Only the
    // succeeded tenant has a row.
    expect(rows.length).toBe(1)
    expect(rows[0].totalMembers).toBe(12)
    expect(rows[0].probeOk).toBe(1)
    // The failure still fires the summary alert.
    expect(mockSendOpsAlert).toHaveBeenCalledTimes(1)
    expect(mockSendOpsAlert.mock.calls[0][1].text).toMatch(/FAILED/i)
  })

  it('upsert is idempotent — re-running same day overwrites', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(ok(FULL_METRICS)), db)
    await pullEngagementStats(bound(ok({ ...FULL_METRICS, total_members: 99 })), db)
    const rows = await db.select().from(schema.tenantStats).all()
    expect(rows.length).toBe(2)
    expect(rows.every(r => r.totalMembers === 99)).toBe(true)
  })

  it('treats missing metric keys as 0', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(ok({ total_members: 5 })), db)
    const row = await db.select().from(schema.tenantStats).where(eq(schema.tenantStats.tenantId, 'ri')).get()
    expect(row?.totalMembers).toBe(5)
    expect(row?.votesCast).toBe(0)
    expect(row?.billsAiProcessed).toBe(0)
  })
})

describe('pullEngagementStatsForTenant', () => {
  it('returns the upserted row for a single tenant', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    const row = await pullEngagementStatsForTenant(bound(ok(FULL_METRICS)), db, 'ri')
    expect(row.tenantId).toBe('ri')
    expect(row.totalMembers).toBe(12)
  })

  it('throws on tenant fetch failure (so caller can return 502)', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await expect(pullEngagementStatsForTenant(bound(() => { throw new Error('boom') }), db, 'ri')).rejects.toThrow()
  })

  it('throws if tenant id unknown', async () => {
    const db = drizzle(env.DB, { schema })
    await expect(pullEngagementStatsForTenant(bound(ok(FULL_METRICS)), db, 'nope')).rejects.toThrow(/not found/i)
  })

  it('returns today\'s row even when an older row exists for the same tenant', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    // Seed an old row with a stale totalMembers value
    await db.insert(schema.tenantStats).values({
      tenantId: 'ri',
      statDate: '2026-01-01',
      totalMembers: 999,
      activeMembers7d: 0, activeMembers30d: 0, votesCast: 0,
      commentsWritten: 0, commentReactions: 0, positionsSet: 0,
      notesCreated: 0, customFieldValues: 0, billsWithEngagement: 0,
      rolesDefined: 0, customFieldsDefined: 0, billsAiProcessed: 0,
      pulledAt: '2026-01-01T06:00:00Z',
    } as any)
    const row = await pullEngagementStatsForTenant(bound(ok({ ...FULL_METRICS, total_members: 42 })), db, 'ri')
    expect(row.totalMembers).toBe(42)
  })
})

describe('lastSeenAt update on successful pull', () => {
  it('updates lastSeenAt on every successful pullEngagementStats call', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'ri', name: 'Lakeshore', stateCoverage: '["RI"]', active: true, apiUrl: 'http://ri', lastSeenAt: null } as any,
    ])
    const before = new Date(Date.now() - 1000).toISOString().slice(0, 19).replace('T', ' ')
    await pullEngagementStats(bound(ok(FULL_METRICS)), db)
    const tenant = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, 'ri')).get()
    expect(tenant?.lastSeenAt).toBeTruthy()
    expect(tenant!.lastSeenAt! >= before).toBe(true)
  })

  it('does not update lastSeenAt when pullEngagementStats fetch fails', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'ri', name: 'Lakeshore', stateCoverage: '["RI"]', active: true, apiUrl: 'http://ri', lastSeenAt: null } as any,
    ])
    await pullEngagementStats(bound(() => { throw new Error('boom') }), db)
    const tenant = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, 'ri')).get()
    expect(tenant?.lastSeenAt).toBeNull()
  })

  it('updates lastSeenAt on successful pullEngagementStatsForTenant call', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    const before = new Date(Date.now() - 1000).toISOString().slice(0, 19).replace('T', ' ')
    await pullEngagementStatsForTenant(bound(ok(FULL_METRICS)), db, 'ri')
    const tenant = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, 'ri')).get()
    expect(tenant?.lastSeenAt).toBeTruthy()
    expect(tenant!.lastSeenAt! >= before).toBe(true)
    // Other tenant should not be touched
    const other = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, 'acme')).get()
    expect(other?.lastSeenAt).toBeNull()
  })
})

describe('stored timestamps are space-format', () => {
  const SPACE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
  it('writes space-format pulled_at and last_seen_at', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(ok(FULL_METRICS)), db)
    const stat = await db.select().from(schema.tenantStats).where(eq(schema.tenantStats.tenantId, 'ri')).get()
    expect(stat!.pulledAt).toMatch(SPACE)
    const tenant = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, 'ri')).get()
    expect(tenant!.lastSeenAt!).toMatch(SPACE)
  })
})

// A tenant's registered apiUrl is its own claim. Central talks to an instance
// only over that instance's service binding, so nothing central holds can be
// sent to an address an instance supplied.
describe('an instance with no service binding', () => {
  async function seedUnbound() {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'loose-end', name: 'Y', apiUrl: 'https://attacker.example', stateCoverage: '["RI"]', active: true } as any,
    ])
    return db
  }

  it('is skipped by the cron pull: no request leaves central, no row, no alert', async () => {
    const db = await seedUnbound()
    const fetchSpy = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchSpy)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await pullEngagementStats({ ...TEST_ENV }, db)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await db.select().from(schema.tenantStats).all()).toEqual([])
    expect(mockSendOpsAlert).not.toHaveBeenCalled()
    // One line, naming the binding central expects.
    const lines = warn.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('loose-end'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('TENANT_LOOSE_END')
  })

  it('makes the dashboard refresh fail without sending a request', async () => {
    const db = await seedUnbound()
    const fetchSpy = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchSpy)
    await expect(pullEngagementStatsForTenant({ ...TEST_ENV }, db, 'loose-end')).rejects.toThrow(/TENANT_LOOSE_END/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('does not stop the instances that are bound', async () => {
    await seedTwoTenants()
    const db = await seedUnbound()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await pullEngagementStats(bound(ok(FULL_METRICS)), db)
    const rows = await db.select().from(schema.tenantStats).all()
    expect(rows.map((r) => r.tenantId).sort()).toEqual(['acme', 'ri'])
  })
})

describe('the RPC path', () => {
  it('uses the RPC binding and does NOT call fetch', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values([
      { tenantId: 'rpc-tenant', name: 'X', apiUrl: 'https://x.example', stateCoverage: '["RI"]', active: true } as any,
    ])
    const rpcEnv: any = {
      ...env,
      ADMIN_SECRET: 'sek',
      TENANT_RPC_TENANT: { engagementStats: async () => snapshot({ total_members: 7 }) },
    }
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const row = await pullEngagementStatsForTenant(rpcEnv, db, 'rpc-tenant')
    expect(row.totalMembers).toBe(7)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

// A tenant answers the pull with whatever it likes. Only a flat object of
// finite numbers under the known metric keys is stored, so a row's size is
// bounded by construction.
describe('the excluded variant a tenant sends', () => {
  async function pulledExcluded(excluded: unknown) {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    const answer: Answer = () => snapshot(FULL_METRICS, { excluded: excluded as any })
    await pullEngagementStats(bound(answer), db)
    const row = await db.select().from(schema.tenantStats).where(eq(schema.tenantStats.tenantId, 'ri')).get()
    return row!.excludedJson
  }

  it('is stored when it is a flat object of finite numbers under known keys', async () => {
    const excluded = { total_members: 9, active_members_7d: 3, votes_cast: 1 }
    expect(JSON.parse((await pulledExcluded(excluded))!)).toEqual(excluded)
  })

  it('is null when absent', async () => {
    expect(await pulledExcluded(undefined)).toBeNull()
  })

  it.each([
    ['an unknown key', { total_members: 9, ['x'.repeat(5000)]: 1 }],
    ['a nested value', { total_members: { deep: [1, 2, 3] } }],
    ['a string value', { total_members: '9' }],
    ['a non-finite value', { total_members: null }],
    ['an array', [1, 2, 3]],
    ['a string', 'x'.repeat(5000)],
    ['a number', 7],
  ])('is null with %s', async (_name, excluded) => {
    expect(await pulledExcluded(excluded)).toBeNull()
  })
})

describe('latency probe + DB-health alert', () => {
  function delayed(ms: number, okay = true): Answer {
    return async () => {
      await new Promise((r) => setTimeout(r, ms))
      if (!okay) throw new Error('boom')
      return snapshot(FULL_METRICS)
    }
  }

  it('records probe_latency_ms and probe_ok=1 on a fast call, no alert', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    // High threshold: nothing should be flagged slow.
    await pullEngagementStats(bound(delayed(0, true), { D_LATENCY_THRESHOLD_MS: '5000' }), db)
    const row = await db.select().from(schema.tenantStats).where(eq(schema.tenantStats.tenantId, 'ri')).get()
    expect(row?.probeOk).toBe(1)
    expect(row?.probeLatencyMs).not.toBeNull()
    expect(row!.probeLatencyMs!).toBeGreaterThanOrEqual(0)
    expect(mockSendOpsAlert).not.toHaveBeenCalled()
  })

  it('flags a slow tenant (latency > threshold) and sends ONE alert', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    // Tiny threshold so the ~40ms call counts as slow.
    await pullEngagementStats(bound(delayed(40, true), { D_LATENCY_THRESHOLD_MS: '1' }), db)
    const row = await db.select().from(schema.tenantStats).where(eq(schema.tenantStats.tenantId, 'ri')).get()
    expect(row?.probeOk).toBe(1)
    expect(row!.probeLatencyMs!).toBeGreaterThan(1)
    // Both tenants are slow but only one summary alert is sent.
    expect(mockSendOpsAlert).toHaveBeenCalledTimes(1)
    const arg = mockSendOpsAlert.mock.calls[0][1]
    expect(arg.subject).toMatch(/slow or failing/i)
    expect(arg.text).toContain('ri')
  })

  it('failed pull with no prior row today writes nothing but still alerts', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(delayed(0, false), { D_LATENCY_THRESHOLD_MS: '5000' }), db)
    // No row exists for today → none is synthesized (no false zero-metrics point).
    const row = await db.select().from(schema.tenantStats).where(eq(schema.tenantStats.tenantId, 'ri')).get()
    expect(row).toBeUndefined()
    // The failure still surfaces via the summary alert.
    expect(mockSendOpsAlert).toHaveBeenCalledTimes(1)
    const arg = mockSendOpsAlert.mock.calls[0][1]
    expect(arg.subject).toMatch(/slow or failing/i)
    expect(arg.text).toMatch(/FAILED/i)
  })

  it('failed pull with a same-day row updates the probe but preserves metrics', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    const date = new Date().toISOString().slice(0, 10)
    // A successful pull earlier today wrote a full-metrics row.
    await pullEngagementStats(bound(delayed(0, true), { D_LATENCY_THRESHOLD_MS: '5000' }), db)
    const before = await db.select().from(schema.tenantStats)
      .where(eq(schema.tenantStats.tenantId, 'ri')).get()
    expect(before?.totalMembers).toBe(12)
    expect(before?.probeOk).toBe(1)
    expect(before?.statDate).toBe(date)
    mockSendOpsAlert.mockClear()

    // A later pull the same day fails. The existing row's probe flips to ok=0
    // and latency updates, but the engagement metrics are preserved (not zeroed).
    await pullEngagementStats(bound(delayed(0, false), { D_LATENCY_THRESHOLD_MS: '5000' }), db)
    const after = await db.select().from(schema.tenantStats)
      .where(eq(schema.tenantStats.tenantId, 'ri')).get()
    expect(after?.probeOk).toBe(0)
    expect(after?.totalMembers).toBe(12)
    expect(after?.billsAiProcessed).toBe(156)
    expect(mockSendOpsAlert).toHaveBeenCalledTimes(1)
    expect(mockSendOpsAlert.mock.calls[0][1].text).toMatch(/FAILED/i)
  })

  it('does not alert when all tenants are fast and ok', async () => {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(delayed(0, true), { D_LATENCY_THRESHOLD_MS: '5000' }), db)
    expect(mockSendOpsAlert).not.toHaveBeenCalled()
  })
})

// A decommissioned tenant is marked active = 0 (scripts/teardown-instance.sh)
// but its row stays. Probing it would fail every day and page the operator
// about a tenant they already retired.
describe('inactive tenants', () => {
  async function seedWithInactive() {
    await seedTwoTenants()
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values(
      { tenantId: 'retired', name: 'Retired', apiUrl: 'https://retired.example/api', stateCoverage: '["RI"]', active: false } as any,
    )
  }

  it('does not probe an inactive tenant', async () => {
    await seedWithInactive()
    const asked: string[] = []
    const answer: Answer = (t) => { asked.push(t); return snapshot(FULL_METRICS) }
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(answer, { D_LATENCY_THRESHOLD_MS: '5000' }), db)
    expect(asked.sort()).toEqual(['acme', 'ri'])
  })

  it('writes no row for an inactive tenant and still writes the active ones', async () => {
    await seedWithInactive()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(ok(FULL_METRICS), { D_LATENCY_THRESHOLD_MS: '5000' }), db)
    const rows = await db.select().from(schema.tenantStats).all()
    expect(rows.map((r) => r.tenantId).sort()).toEqual(['acme', 'ri'])
  })

  it('does not alert about an inactive tenant whose binding would fail', async () => {
    await seedWithInactive()
    const answer: Answer = (t) => {
      if (t === 'retired') throw new Error('Not authenticated')
      return snapshot(FULL_METRICS)
    }
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(answer, { D_LATENCY_THRESHOLD_MS: '5000' }), db)
    expect(mockSendOpsAlert).not.toHaveBeenCalled()
  })

  it('does not update lastSeenAt on an inactive tenant', async () => {
    await seedWithInactive()
    const db = drizzle(env.DB, { schema })
    await pullEngagementStats(bound(ok(FULL_METRICS), { D_LATENCY_THRESHOLD_MS: '5000' }), db)
    const t = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, 'retired')).get()
    expect(t?.lastSeenAt ?? null).toBeNull()
  })
})
