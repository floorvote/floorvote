import { describe, it, expect, beforeEach } from 'vitest'
import { env, createExecutionContext } from 'cloudflare:test'
import { CentralApi } from '../src/centralApi'
import { clearDb, stubFetch, seedBill } from './helpers'
import { getDb } from '../src/db/client'
import { bills } from '../src/db/schema'

beforeEach(async () => {
  await clearDb()
})

describe('CentralApi RPC entrypoint', () => {
  // Release 2 of the neutral handle rename (#305): central sends `bill:<n>` only
  // to an instance that says it reads it, here, and `legiscan:<n>` otherwise.
  it('capabilities() reports that the instance reads neutral bill handles', async () => {
    const entry = new CentralApi(createExecutionContext(), env)
    expect(await entry.capabilities()).toEqual({ neutralHandles: true })
  })

  it('engagementStats() returns a snapshot with metrics', async () => {
    const entry = new CentralApi(createExecutionContext(), env)
    const snap = await entry.engagementStats()
    expect(snap.metrics).toHaveProperty('total_members')
    expect(typeof snap.computedAt).toBe('string')
  })

  it('claimSourceCounts() reads the stored claim sources by status, for operators only (#573)', async () => {
    const id = await seedBill({ aiProcessedAt: '2026-02-01T00:00:00.000Z' })
    const items = [
      { claim: 'a', quote: 'x', status: 'exact', claimAt: { start: 0, end: 1 } },
      { claim: 'b', quote: 'y', status: 'unverified', page: 2, claimAt: { start: 0, end: 1 } },
    ]
    await env.DB.prepare('UPDATE bills SET claim_sources = ?, claim_sources_doc_id = ? WHERE id = ?').bind(JSON.stringify(items), '5001', id).run()
    const entry = new CentralApi(createExecutionContext(), env)
    const counts = await entry.claimSourceCounts()
    expect(typeof counts.computedAt).toBe('string')
    expect(counts.items).toEqual({ exact: 1, normalized: 0, fuzzy: 0, anchored: 0, ungrounded: 0, unverified: 1, total: 2 })
    expect(counts.analyses).toEqual({ withClaimSources: 1, emptyList: 0, noList: 0 })
    expect(counts.cutOffRetries).toBe(0)
  })

  it('claimSourceCounts() carries no claim text, quotes, or bill ids', async () => {
    const id = await seedBill({ aiProcessedAt: '2026-02-01T00:00:00.000Z' })
    const items = [{ claim: 'Secret claim text.', quote: 'Secret quote text', status: 'exact', claimAt: { start: 0, end: 1 } }]
    await env.DB.prepare('UPDATE bills SET claim_sources = ? WHERE id = ?').bind(JSON.stringify(items), id).run()
    const entry = new CentralApi(createExecutionContext(), env)
    const counts = await entry.claimSourceCounts()
    expect(counts.items.exact).toBe(1)
    const json = JSON.stringify(counts)
    expect(json).not.toContain('Secret')
    expect(json).not.toContain(id)
  })

  it('forceRegister() resolves to a boolean', async () => {
    const central = stubFetch()
    const entry = new CentralApi(createExecutionContext(), env)
    const ok = await entry.forceRegister()
    expect(ok).toBe(true)
    expect(central.mock.calls.map(c => c[0])).toEqual(['https://central.test/api/tenants/register'])
  })

  it('sendSampleEmail() rejects an invalid type without sending', async () => {
    const entry = new CentralApi(createExecutionContext(), env)
    const r = await entry.sendSampleEmail('a@b.com', 'not-a-real-type')
    expect(r.ok).toBe(false)
    expect(r.error).toBe('invalid type')
  })
})

// The bill freeze of a dated demo (#1136, lib/demoFreeze.ts), reached over the binding so the instance needs no shared secret.
describe('CentralApi.demoFreeze()', () => {
  const central = { TENANT_ID: 'test-org', CENTRAL_API_URL: 'https://central.test', CENTRAL_ADMIN_SECRET: 'test-secret-word' }
  /** A bill central says was introduced after the date. */
  const seedLaterBill = async () => {
    await seedBill({ id: 'bill-later', externalId: 'bill:2', state: 'MI', billNumber: 'HB 2', lastActionDate: '2026-03-10' })
    return stubFetch(async (url) => url.endsWith('/api/bills/status-as-of')
      ? new Response(JSON.stringify({ date: '2026-03-06', byId: { '2': { introducedAfter: true, status: null } } }), { status: 200 })
      : new Response('{}', { status: 200 }))
  }
  const stored = () => getDb(env.DB).select({ id: bills.id }).from(bills).all()

  it('freezes the bills of a dated demo', async () => {
    await seedLaterBill()
    const entry = new CentralApi(createExecutionContext(), { ...env, ...central, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' } as any)
    expect(await entry.demoFreeze()).toMatchObject({ cutoff: '2026-03-06', bills: 1, deleted: 1 })
    expect(await stored()).toEqual([])
  })

  it('takes the number of rounds a slice is, and says it is not done while bills are left', async () => {
    for (let i = 0; i < 100; i++) await seedBill({ id: `bill-${String(i).padStart(3, '0')}`, externalId: `bill:${i + 1}`, state: 'MI', billNumber: `HB ${i + 1}`, lastActionDate: '2026-03-10' })
    stubFetch(async (url) => url.endsWith('/api/bills/status-as-of')
      ? new Response(JSON.stringify({ date: '2026-03-06', byId: {} }), { status: 200 })
      : new Response('{}', { status: 200 }))
    const entry = new CentralApi(createExecutionContext(), { ...env, ...central, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' } as any)
    expect(await entry.demoFreeze({ rounds: 1 })).toMatchObject({ done: false, bills: 90 })
    expect(await entry.demoFreeze({ rounds: 1 })).toMatchObject({ done: false, bills: 100 })
    expect(await entry.demoFreeze({ rounds: 1 })).toMatchObject({ done: true, bills: 100 })
  })

  it.each([
    ['a normal instance', {}],
    ['a demo whose seed has no date', { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' }],
  ])('refuses on %s, asks central nothing, and deletes nothing', async (_name, vars) => {
    const fetchSpy = await seedLaterBill()
    const entry = new CentralApi(createExecutionContext(), { ...env, ...central, ...vars } as any)
    await expect(entry.demoFreeze()).rejects.toThrow(/not a dated demo/)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await stored()).toEqual([{ id: 'bill-later' }])
  })
})
