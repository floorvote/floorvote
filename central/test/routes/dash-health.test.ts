import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'

// GET /admin/dash/health: the warnings an operator should act on. Three kinds, each with a
// false-alarm case. Fixture names and state codes are synthetic.
const TEST_ENV: any = { ...env, ADMIN_SECRET: 'sek' }
const AUTH = { Authorization: 'Bearer sek' }
const db = () => drizzle(env.DB, { schema })
const H = 3_600_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
/** The sync log's own format: space-separated UTC. */
const agoDb = (ms: number) => ago(ms).slice(0, 19).replace('T', ' ')

const warnings = async (): Promise<Array<{ kind: string; sentence: string; link: string }>> => {
  const res = await app.fetch(new Request('http://central/admin/dash/health', { headers: AUTH }), TEST_ENV)
  expect(res.status).toBe(200)
  return ((await res.json()) as any).data.warnings
}

let sessionSeq = 0
async function session(state: string, o: Record<string, unknown> = {}) {
  const id = ++sessionSeq
  await db().insert(schema.sessions).values({
    sessionId: id, state, stateId: id, yearStart: 2026, yearEnd: 2026, prefile: 0, sineDie: 0, prior: 0, special: 0,
    sessionTag: '', sessionTitle: `${state} 2026`, sessionName: `${state} 2026`, syncEnabled: true, lastSyncedAt: null, ...o,
  } as any)
  return id
}
const pass = (sessionId: number, state: string, msAgo: number, status: 'ok' | 'failed' = 'ok') =>
  db().insert(schema.sessionSyncLog).values({
    sessionId, sessionName: `${state} 2026`, state, syncedAt: agoDb(msAgo), status,
    error: status === 'failed' ? 'boom' : null, billsChecked: 5, billsChanged: 0, billsQueued: 0,
  } as any)
async function tenant(id: string, o: Record<string, unknown> = {}) {
  await db().insert(schema.tenants).values({
    tenantId: id, name: `Tenant ${id}`, stateCoverage: '["AA"]', active: true, apiUrl: `http://${id}`,
    registeredAt: agoDb(90 * 24 * H), lastSeenAt: ago(H), ...o,
  } as any)
}
const stats = (tenantId: string, msAgo: number, stalled = 0, oldestHours = 0, statDate = '2026-12-01') =>
  db().insert(schema.tenantStats).values({
    tenantId, statDate, pulledAt: ago(msAgo), billsAiStalled: stalled, billsAiStalledOldestHours: oldestHours,
  } as any)

beforeEach(async () => { sessionSeq = 0; await clearDb() })

describe('GET /admin/dash/health: access', () => {
  it('requires admin auth', async () => {
    const res = await app.fetch(new Request('http://central/admin/dash/health'), TEST_ENV)
    expect(res.status).toBe(401)
  })

  it('returns an empty list when nothing needs the operator', async () => {
    expect(await warnings()).toEqual([])
  })
})

describe('health: state sync', () => {
  // An active tenant covering the states used below, with a fresh stats pull so it raises nothing itself.
  beforeEach(async () => {
    await tenant('cov', { stateCoverage: '["AA","BB"]' })
    await stats('cov', H)
  })

  it('returns no warning for a state whose only sessions are concluded, however old its last sync', async () => {
    const s = await session('AA', { sineDie: 1 })
    await pass(s, 'AA', 400 * H)
    expect(await warnings()).toEqual([])
  })

  it('returns no warning for a state whose live session has sync turned off', async () => {
    const s = await session('AA', { syncEnabled: false })
    await pass(s, 'AA', 400 * H)
    expect(await warnings()).toEqual([])
  })

  it('returns one warning linking to the state when a live session has no successful pass in 48 hours', async () => {
    const s = await session('AA')
    await pass(s, 'AA', 60 * H)
    const w = await warnings()
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ kind: 'state_sync', link: '/states?state=AA' })
    expect(w[0].sentence).toContain('AA')
    expect(w[0].sentence).toMatch(/48 hours/)
  })

  it('returns one warning for a state with two live sessions, not two', async () => {
    const a = await session('AA')
    await session('AA', { sessionName: 'AA 2026 special' })
    await pass(a, 'AA', 60 * H)
    expect(await warnings()).toHaveLength(1)
  })

  it('does not warn just inside 48 hours, and warns just past it', async () => {
    const s = await session('AA')
    await pass(s, 'AA', 48 * H - 120_000)
    expect(await warnings()).toEqual([])
    await db().delete(schema.sessionSyncLog)
    await pass(s, 'AA', 48 * H + 120_000)
    expect(await warnings()).toHaveLength(1)
  })

  it('a failed pass is not a sync: only failures in the window still warn', async () => {
    const s = await session('AA')
    await pass(s, 'AA', 100 * H)
    await pass(s, 'AA', 1 * H, 'failed')
    expect(await warnings()).toHaveLength(1)
  })

  it('warns when the last three passes all failed, though an older pass was ok', async () => {
    const s = await session('AA')
    await pass(s, 'AA', 10 * H)
    await pass(s, 'AA', 3 * H, 'failed')
    await pass(s, 'AA', 2 * H, 'failed')
    await pass(s, 'AA', 1 * H, 'failed')
    const w = await warnings()
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ kind: 'state_sync', link: '/states?state=AA' })
    expect(w[0].sentence).toMatch(/failed/)
  })

  it('does not warn for one failed pass followed by a successful one', async () => {
    const s = await session('AA')
    await pass(s, 'AA', 3 * H, 'failed')
    await pass(s, 'AA', 1 * H)
    expect(await warnings()).toEqual([])
  })

  it('does not warn for two failed passes then a successful one', async () => {
    const s = await session('AA')
    await pass(s, 'AA', 4 * H, 'failed')
    await pass(s, 'AA', 3 * H, 'failed')
    await pass(s, 'AA', 1 * H)
    expect(await warnings()).toEqual([])
  })

  it('does not warn for two failed passes after an ok one', async () => {
    const s = await session('AA')
    await pass(s, 'AA', 4 * H)
    await pass(s, 'AA', 3 * H, 'failed')
    await pass(s, 'AA', 1 * H, 'failed')
    expect(await warnings()).toEqual([])
  })

  it('counts failures across a state\'s sessions when judging the last three', async () => {
    const a = await session('AA')
    const b = await session('AA', { sessionName: 'AA 2026 special' })
    await pass(a, 'AA', 3 * H, 'failed')
    await pass(b, 'AA', 2 * H, 'failed')
    await pass(a, 'AA', 1 * H, 'failed')
    expect(await warnings()).toHaveLength(1)
  })

  it('warns for a live session that has never had a pass, and not when its session stamp is recent', async () => {
    await session('AA')
    expect(await warnings()).toHaveLength(1)
    await db().update(schema.sessions).set({ lastSyncedAt: ago(H) })
    expect(await warnings()).toEqual([])
  })

  it('returns no warning for a live session in a state covered only by an inactive tenant', async () => {
    await db().delete(schema.tenantStats); await db().delete(schema.tenants)
    await tenant('off', { active: false, stateCoverage: '["AA"]' })
    const s = await session('AA', { lastSyncedAt: ago(400 * H) })
    await pass(s, 'AA', 400 * H)
    expect(await warnings()).toEqual([])
  })

  it('returns no warning for a live session in a state no tenant covers', async () => {
    const s = await session('CC', { lastSyncedAt: ago(400 * H) })
    await pass(s, 'CC', 400 * H)
    expect(await warnings()).toEqual([])
  })

  it('warns for the same stale state once an active tenant covers it', async () => {
    const s = await session('AA', { lastSyncedAt: ago(400 * H) })
    await pass(s, 'AA', 400 * H)
    expect(await warnings()).toHaveLength(1)
  })

  it('warns for any state with a live session when an active tenant covers every state', async () => {
    await db().delete(schema.tenantStats); await db().delete(schema.tenants)
    await tenant('all', { stateCoverage: '["*"]' }); await stats('all', H)
    const s = await session('CC', { lastSyncedAt: ago(400 * H) })
    await pass(s, 'CC', 400 * H)
    const w = await warnings()
    expect(w).toHaveLength(1)
    expect(w[0].link).toBe('/states?state=CC')
  })

  it('ignores a live session whose provider does not own the state', async () => {
    const s = await session('AA', { provider: 'lims', lastSyncedAt: ago(400 * H) })
    await pass(s, 'AA', 400 * H)
    expect(await warnings()).toEqual([])
  })

  it('counts a session of the provider a state is claimed by', async () => {
    await db().insert(schema.stateProviders).values({ state: 'AA', provider: 'lims' } as any)
    const s = await session('AA', { provider: 'lims', lastSyncedAt: ago(400 * H) })
    await pass(s, 'AA', 400 * H)
    expect(await warnings()).toHaveLength(1)
  })

  it('says a covered live session with no successful pass ever has never had one', async () => {
    await session('AA')
    const w = await warnings()
    expect(w).toHaveLength(1)
    expect(w[0].sentence).toContain('never had a successful sync pass')
    expect(w[0].sentence).not.toMatch(/48 hours/)
  })

  it('lists states in alphabetical order', async () => {
    const b = await session('BB'); const a = await session('AA')
    await pass(b, 'BB', 90 * H); await pass(a, 'AA', 90 * H)
    expect((await warnings()).map(w => w.link)).toEqual(['/states?state=AA', '/states?state=BB'])
  })
})

describe('health: stats pull', () => {
  it('returns one warning, not two, for an active tenant whose last stats pull is over 36 hours old and not seen either', async () => {
    await tenant('a', { lastSeenAt: ago(200 * H) })
    await stats('a', 40 * H)
    const w = await warnings()
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ kind: 'stats_pull', link: '/tenants/a' })
    expect(w[0].sentence).toContain('Tenant a')
  })

  it('does not warn just inside 36 hours', async () => {
    await tenant('a')
    await stats('a', 36 * H - 120_000)
    expect(await warnings()).toEqual([])
  })

  it('uses the latest pull, not an older one', async () => {
    await tenant('a')
    await stats('a', 100 * H, 0, 0, '2026-11-25')
    await stats('a', 2 * H)
    expect(await warnings()).toEqual([])
  })

  it('returns no warning for an inactive tenant with old stats and no deliveries', async () => {
    await tenant('off', { active: false, lastSeenAt: ago(300 * H) })
    await stats('off', 300 * H, 4, 90)
    const s = await session('AA', { lastSyncedAt: ago(400 * H) })
    await pass(s, 'AA', 400 * H)
    expect(await warnings()).toEqual([])
  })

  it('returns no warning for an active tenant in a live state with no bills delivered for weeks and a fresh pull', async () => {
    await tenant('quiet')
    await stats('quiet', 2 * H)
    const s = await session('AA')
    await pass(s, 'AA', 2 * H)
    expect(await warnings()).toEqual([])
  })

  it('does not warn for a tenant never seen and never pulled that registered a day ago', async () => {
    await tenant('new', { registeredAt: agoDb(24 * H), lastSeenAt: null })
    expect(await warnings()).toEqual([])
  })

  it('warns for a tenant that never answered a pull and registered days ago', async () => {
    await tenant('mute', { registeredAt: agoDb(5 * 24 * H), lastSeenAt: null })
    const w = await warnings()
    expect(w).toHaveLength(1)
    expect(w[0].kind).toBe('stats_pull')
  })
})

describe('health: stalled AI analysis', () => {
  it('returns one warning naming both tenants when two report stalled bills older than 24 hours', async () => {
    await tenant('a'); await tenant('b')
    await stats('a', 2 * H, 3, 50)
    await stats('b', 2 * H, 2, 30)
    const w = await warnings()
    expect(w).toHaveLength(1)
    expect(w[0].kind).toBe('ai_stalled')
    expect(w[0].sentence).toContain('Tenant a')
    expect(w[0].sentence).toContain('Tenant b')
    expect(w[0].sentence).toContain('5 bills')
    expect(w[0].link).toBe('/tenants')
  })

  it('links to the tenant when only one reports', async () => {
    await tenant('a'); await tenant('b')
    await stats('a', 2 * H, 1, 50)
    await stats('b', 2 * H, 0, 0)
    const w = await warnings()
    expect(w).toHaveLength(1)
    expect(w[0].link).toBe('/tenants/a')
    expect(w[0].sentence).toContain('1 bill')
    expect(w[0].sentence).not.toContain('Tenant b')
  })

  it('returns no warning for a stalled bill younger than 24 hours', async () => {
    await tenant('a')
    await stats('a', 2 * H, 40, 23)
    expect(await warnings()).toEqual([])
  })

  it('returns no warning for a tenant whose latest pull reports none, though an older one did', async () => {
    await tenant('a')
    await stats('a', 50 * H - 1000, 3, 60, '2026-11-25')
    await stats('a', 2 * H, 0, 0)
    expect(await warnings()).toEqual([])
  })

  it('leaves a tenant out of the stalled warning when its latest pull is past the stats threshold', async () => {
    await tenant('a'); await tenant('b')
    await stats('a', 60 * H, 3, 50)
    await stats('b', 2 * H, 2, 30)
    const w = await warnings()
    expect(w.map(x => x.kind)).toEqual(['ai_stalled', 'stats_pull'])
    expect(w[0].sentence).toContain('Tenant b')
    expect(w[0].sentence).not.toContain('Tenant a')
    expect(w[0].link).toBe('/tenants/b')
  })

  it('raises only the stats warning for a lone tenant whose stalled row is past the stats threshold', async () => {
    await tenant('a')
    await stats('a', 60 * H, 3, 50)
    expect((await warnings()).map(x => x.kind)).toEqual(['stats_pull'])
  })

  it('ignores an inactive tenant\'s stalled bills', async () => {
    await tenant('off', { active: false })
    await stats('off', 2 * H, 9, 200)
    expect(await warnings()).toEqual([])
  })

  it('puts the stalled-analysis warning ahead of the sync and stats warnings', async () => {
    await tenant('a'); await stats('a', 2 * H, 1, 50)
    await tenant('b'); await stats('b', 60 * H)
    const s = await session('AA'); await pass(s, 'AA', 90 * H)
    expect((await warnings()).map(w => w.kind)).toEqual(['ai_stalled', 'state_sync', 'stats_pull'])
  })
})

describe('GET /admin/dash/states: stale is the health rule, in one place', () => {
  const stateRows = async (): Promise<any[]> => {
    const res = await app.fetch(new Request('http://central/admin/dash/states', { headers: AUTH }), TEST_ENV)
    expect(res.status).toBe(200)
    return ((await res.json()) as any).data.states
  }
  const staleOf = async (state: string) => (await stateRows()).find(r => r.state === state).schedule.stale
  const warnedStates = async () => (await warnings()).filter(w => w.kind === 'state_sync').map(w => decodeURIComponent(w.link.split('state=')[1]))

  it('is not stale for a state with no live session, however old its last pass', async () => {
    await tenant('cov')
    const s = await session('AA', { sineDie: 1 })
    await pass(s, 'AA', 400 * H)
    expect(await staleOf('AA')).toBe(false)
  })

  it('is not stale for a state whose live session no active tenant covers, however old its last pass', async () => {
    await tenant('cov', { stateCoverage: '["BB"]' })
    const s = await session('AA')
    await pass(s, 'AA', 400 * H)
    await pass(await session('BB'), 'BB', H)
    expect(await staleOf('AA')).toBe(false)
    expect(await warnedStates()).toEqual([])
  })

  it('is not stale for a state only an inactive tenant covers', async () => {
    await tenant('off', { active: false })
    const s = await session('AA')
    await pass(s, 'AA', 400 * H)
    expect(await staleOf('AA')).toBe(false)
  })

  it('is stale for a live covered state with no successful pass in 48 hours, as the health warning says', async () => {
    await tenant('cov')
    const s = await session('AA')
    await pass(s, 'AA', 100 * H)
    expect(await staleOf('AA')).toBe(true)
    expect(await warnedStates()).toEqual(['AA'])
  })

  it('is stale when the last three passes failed, though a pass finished a day ago', async () => {
    await tenant('cov')
    const s = await session('AA')
    await pass(s, 'AA', 30 * H)
    await pass(s, 'AA', 3 * H, 'failed'); await pass(s, 'AA', 2 * H, 'failed'); await pass(s, 'AA', H, 'failed')
    expect(await staleOf('AA')).toBe(true)
    expect(await warnedStates()).toEqual(['AA'])
  })

  it('is not stale after one failed pass that followed a good one', async () => {
    await tenant('cov')
    const s = await session('AA')
    await pass(s, 'AA', 3 * H)
    await pass(s, 'AA', H, 'failed')
    expect(await staleOf('AA')).toBe(false)
    expect(await warnedStates()).toEqual([])
  })

  it('is stale for a live covered state that never synced, as the health warning says', async () => {
    await tenant('cov')
    await session('AA')
    expect(await staleOf('AA')).toBe(true)
    expect(await warnedStates()).toEqual(['AA'])
  })

  it('is not stale for a live session of a provider that does not own the state', async () => {
    await tenant('cov')
    await db().insert(schema.stateProviders).values({ state: 'AA', provider: 'lims', claimedAt: ago(30 * H * 24) } as any)
    const s = await session('AA', { provider: 'legiscan' })
    await pass(s, 'AA', 400 * H)
    expect(await staleOf('AA')).toBe(false)
    expect(await warnedStates()).toEqual([])
  })

  it('agrees with /health on every state of a mixed set', async () => {
    await tenant('cov', { stateCoverage: '["AA","BB","CC","EE"]' })
    const fresh = await session('AA'); await pass(fresh, 'AA', H)
    const old = await session('BB'); await pass(old, 'BB', 100 * H)
    const uncovered = await session('DD'); await pass(uncovered, 'DD', 300 * H)
    const concluded = await session('CC', { sineDie: 1 }); await pass(concluded, 'CC', 300 * H)
    const failing = await session('EE')
    await pass(failing, 'EE', 30 * H)
    await pass(failing, 'EE', 3 * H, 'failed'); await pass(failing, 'EE', 2 * H, 'failed'); await pass(failing, 'EE', H, 'failed')
    const stale = (await stateRows()).filter(r => r.schedule.stale).map(r => r.state).sort()
    expect(stale).toEqual(['BB', 'EE'])
    expect((await warnedStates()).sort()).toEqual(stale)
  })
})

describe('the Sync page\'s own states endpoint is gone', () => {
  it('GET /admin/dash/sync/states is not routed', async () => {
    const res = await app.fetch(new Request('http://central/admin/dash/sync/states', { headers: AUTH }), TEST_ENV)
    expect(res.status).toBe(404)
  })
})

describe('health: which tenant a warning belongs to', () => {
  it('names the tenant on a stats_pull warning', async () => {
    await tenant('a', { lastSeenAt: ago(200 * H) })
    await stats('a', 40 * H)
    const w = await warnings() as any[]
    expect(w[0].tenantId).toBe('a')
  })

  it('keeps the one combined ai_stalled sentence and gives each tenant only its own', async () => {
    await tenant('a'); await tenant('b'); await tenant('c')
    await stats('a', 2 * H, 3, 50)
    await stats('b', 2 * H, 2, 100)
    await stats('c', 2 * H, 0, 0)
    const w = await warnings() as any[]
    expect(w).toHaveLength(1)
    expect(w[0].sentence).toBe('AI analysis gave up on 5 bills, oldest 4 days: Tenant a (3), Tenant b (2)')
    const byId = Object.fromEntries(w[0].tenants.map((t: any) => [t.tenantId, t.sentence]))
    expect(Object.keys(byId).sort()).toEqual(['a', 'b'])
    expect(byId.a).toBe('AI analysis gave up on 3 bills, oldest 2 days')
    expect(byId.b).toBe('AI analysis gave up on 2 bills, oldest 4 days')
  })

  it('says bill and day in the singular for a tenant with one of each', async () => {
    await tenant('a')
    await stats('a', 2 * H, 1, 30)
    const w = await warnings() as any[]
    expect(w[0].tenants).toEqual([{ tenantId: 'a', sentence: 'AI analysis gave up on 1 bill, oldest 1 day' }])
  })

  it('leaves tenant ids off a state_sync warning', async () => {
    await tenant('a'); await stats('a', 2 * H)
    const s = await session('AA')
    await pass(s, 'AA', 1 * H, 'failed'); await pass(s, 'AA', 2 * H, 'failed'); await pass(s, 'AA', 3 * H, 'failed')
    const w = await warnings() as any[]
    expect(w).toHaveLength(1)
    expect(w[0].kind).toBe('state_sync')
    expect(w[0].tenantId).toBeUndefined()
    expect(w[0].tenants).toBeUndefined()
  })
})
