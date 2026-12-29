import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { TenantApi } from '../../src/index'
import { clearDb } from '../helpers/migrations'

// GET /tenants/:tenantId/sessions, over the TenantApi binding: each state the
// calling tenant covers, with its sessions in order and which are current.

const TEST_ENV: any = { ...env, ADMIN_SECRET: 'test-secret' }
const db = () => drizzle(env.DB, { schema })

function call(props: { tenantId?: string } | undefined, path: string) {
  const ctx: any = { waitUntil: () => {}, passThroughOnException: () => {}, props }
  return new TenantApi(ctx, TEST_ENV).fetch(new Request(`https://central${path}`))
}

beforeEach(async () => {
  await clearDb()
  await db().insert(schema.tenants).values([
    { tenantId: 'team', name: 'Team', stateCoverage: '["AZ","VA"]', active: true },
    { tenantId: 'other', name: 'Other', stateCoverage: '["NM"]', active: true },
  ])
  const s = (sessionId: number, state: string, yearStart: number, special: number, sequence: number, sineDie: number, name: string, yearEnd = yearStart) =>
    ({ sessionId, state, stateId: 1, yearStart, yearEnd, special, sequence, sineDie, sessionTitle: name, sessionName: name })
  await db().insert(schema.sessions).values([
    s(1, 'AZ', 2026, 0, 0, 1, '2026 Regular Session'),
    s(2, 'AZ', 2027, 0, 0, 0, '2027 Regular Session'),
    s(3, 'AZ', 2026, 1, 1, 0, '2026 First Special Session'),
    s(4, 'VA', 2026, 0, 0, 0, '2026 Regular Session'),
    s(5, 'NM', 2026, 0, 0, 0, '2026 Regular Session'),
  ])
})

describe('GET /tenants/:tenantId/sessions', () => {
  it('returns only the calling tenant\'s states, each in order, with every field', async () => {
    const res = await call({ tenantId: 'team' }, '/api/tenants/team/sessions')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      states: {
        AZ: [
          { sessionId: 2, name: '2027 Regular Session', yearStart: 2027, yearEnd: 2027, special: false, sequence: 0, sineDie: false, current: true },
          { sessionId: 3, name: '2026 First Special Session', yearStart: 2026, yearEnd: 2026, special: true, sequence: 1, sineDie: false, current: false },
          { sessionId: 1, name: '2026 Regular Session', yearStart: 2026, yearEnd: 2026, special: false, sequence: 0, sineDie: true, current: false },
        ],
        VA: [
          { sessionId: 4, name: '2026 Regular Session', yearStart: 2026, yearEnd: 2026, special: false, sequence: 0, sineDie: false, current: true },
        ],
      },
    })
  })

  it('refuses another tenant\'s sessions', async () => {
    const res = await call({ tenantId: 'team' }, '/api/tenants/other/sessions')
    expect(res.status).toBe(403)
  })

  it('returns every state\'s sessions to a tenant that covers all states ("*")', async () => {
    await db().insert(schema.tenants).values({ tenantId: 'all', name: 'All', stateCoverage: '["*"]', active: true })
    const res = await call({ tenantId: 'all' }, '/api/tenants/all/sessions')
    expect(res.status).toBe(200)
    const { states } = await res.json() as { states: Record<string, Array<{ sessionId: number; current: boolean }>> }
    expect(Object.keys(states).sort()).toEqual(['AZ', 'NM', 'VA'])
    expect(states.AZ.map(s => [s.sessionId, s.current])).toEqual([[2, true], [3, false], [1, false]])
    expect(states.NM.map(s => s.sessionId)).toEqual([5])
  })

  it('returns no states for an unknown tenant', async () => {
    const res = await call(undefined, '/api/tenants/nobody/sessions')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ states: {} })
  })
})
