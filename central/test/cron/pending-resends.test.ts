import { describe, it, expect, beforeEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'
import { clearDb } from '../helpers/migrations'
import { runPendingResends, PENDING_RESENDS_PER_RUN, PENDING_RESEND_MAX_ATTEMPTS } from '../../src/cron/pending-resends'

// Migration 0053 (and the repair script's --apply) record the bills they repaired
// in pending_bill_resends. The hourly job sends each one to every tenant linked to
// it, as POST /admin/resend-bills does, and deletes what it sent.

const db = () => drizzle(env.DB, { schema })
const pending = async () => (await db().select().from(schema.pendingBillResends).all()).map(r => r.billId).sort((a, b) => a - b)
const sent = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.flatMap(c => c[0]).map((m: any) => m.body)

async function seed(billIds: number[], links: [number, string, string | null][]) {
  await db().insert(schema.tenants).values([
    { tenantId: 'pr-a', name: 'A', active: true, stateCoverage: '["RI"]' },
    { tenantId: 'pr-b', name: 'B', active: true, stateCoverage: '["RI"]' },
  ])
  await db().insert(schema.sessions).values({
    sessionId: 1, state: 'RI', stateId: 0, yearStart: 2026, yearEnd: 2026,
    sessionName: '2026', sessionTitle: '2026', sessionTag: '', prefile: 0, sineDie: 0, prior: 0, special: 0,
  })
  for (let i = 0; i < billIds.length; i += 5) {
    await db().insert(schema.bills).values(billIds.slice(i, i + 5).map(id => (
      { billId: id, sessionId: 1, state: 'RI', stateId: 0, billNumber: `H${id}`, title: `Bill ${id}`, changeHash: 'h', status: 1 })))
    await db().insert(schema.pendingBillResends).values(billIds.slice(i, i + 5).map(billId => ({ billId })))
  }
  for (let i = 0; i < links.length; i += 20) {
    await db().insert(schema.billTenants).values(links.slice(i, i + 20).map(([billId, tenantId, matchType]) => ({ billId, tenantId, matchType: matchType as 'keyword' | null })))
  }
}
const bindings = () => {
  const a = vi.fn().mockResolvedValue(undefined), b = vi.fn().mockResolvedValue(undefined)
  return { a, b, e: { ...(env as any), TENANT_QUEUE_PR_A: { sendBatch: a, send: vi.fn() }, TENANT_QUEUE_PR_B: { sendBatch: b, send: vi.fn() } } }
}

beforeEach(async () => { await clearDb() })

describe('the pending resend job', () => {
  it('sends nothing when no bill is pending', async () => {
    const { a, b, e } = bindings()
    await runPendingResends(e, db())
    expect(a).not.toHaveBeenCalled()
    expect(b).not.toHaveBeenCalled()
  })

  it('sends each pending bill to every linked tenant, whatever the match type, and clears it', async () => {
    const { a, b, e } = bindings()
    await seed([10, 11], [[10, 'pr-a', null], [10, 'pr-b', 'keyword'], [11, 'pr-a', 'manual']])
    await runPendingResends(e, db())
    expect(sent(a).map(m => m.billId).sort()).toEqual(['legiscan:10', 'legiscan:11'])
    expect(sent(b).map(m => m.billId)).toEqual(['legiscan:10'])
    for (const m of [...sent(a), ...sent(b)]) { expect(m.metadataOnly).toBe(true); expect(m.matchType).toBeUndefined() }
    expect(await pending()).toEqual([])
  })

  it('removes a bill no tenant links, sending nothing for it', async () => {
    const { a, e } = bindings()
    await seed([10, 11], [[11, 'pr-a', null]])
    await runPendingResends(e, db())
    expect(sent(a).map(m => m.billId)).toEqual(['legiscan:11'])
    expect(await pending()).toEqual([])
  })

  it('sends a bill that is not pending nothing', async () => {
    const { a, e } = bindings()
    await seed([10], [[10, 'pr-a', null], [12, 'pr-a', null]])
    await runPendingResends(e, db())
    expect(sent(a).map(m => m.billId)).toEqual(['legiscan:10'])
  })

  it('takes at most the cap in one run and the rest in the next', async () => {
    const { a, e } = bindings()
    const ids = Array.from({ length: PENDING_RESENDS_PER_RUN + 5 }, (_, i) => 1000 + i)
    await seed(ids, ids.map(id => [id, 'pr-a', null] as [number, string, null]))
    await runPendingResends(e, db())
    expect(sent(a)).toHaveLength(PENDING_RESENDS_PER_RUN)
    expect(await pending()).toHaveLength(5)
    await runPendingResends(e, db())
    expect(sent(a)).toHaveLength(PENDING_RESENDS_PER_RUN + 5)
    expect(await pending()).toEqual([])
  })

  it('keeps the rows of bills whose send failed, and clears the rest', async () => {
    const { a, b, e } = bindings()
    a.mockRejectedValue(new Error('queue down'))
    await seed([10, 11, 12], [[10, 'pr-a', null], [11, 'pr-b', null], [12, 'pr-a', null], [12, 'pr-b', null]])
    await runPendingResends(e, db())
    expect(sent(b).map(m => m.billId).sort()).toEqual(['legiscan:11', 'legiscan:12'])
    // 10 and 12 each have a tenant that failed, so they wait for the next tick.
    expect(await pending()).toEqual([10, 12])
  })

  it('keeps the row and counts the attempt for a bill linked to an active tenant with no delivery path', async () => {
    const { a, e } = bindings()
    const { TENANT_QUEUE_PR_B: _drop, ...noB } = e
    await seed([10, 11], [[10, 'pr-a', null], [11, 'pr-b', null]])
    await runPendingResends(noB, db())
    expect(sent(a).map(m => m.billId)).toEqual(['legiscan:10'])
    expect(await db().select().from(schema.pendingBillResends).all()).toMatchObject([{ billId: 11, attempts: 1 }])
  })

  it('sends it once the delivery path exists', async () => {
    const { b, e } = bindings()
    const { TENANT_QUEUE_PR_B: _drop, ...noB } = e
    await seed([11], [[11, 'pr-b', null]])
    await runPendingResends(noB, db())
    await runPendingResends(e, db())
    expect(sent(b).map(m => m.billId)).toEqual(['legiscan:11'])
    expect(await pending()).toEqual([])
  })

  it('neither sends to an inactive tenant nor keeps a row for it', async () => {
    const { a, b, e } = bindings()
    await seed([10, 11], [[10, 'pr-a', null], [10, 'pr-b', null], [11, 'pr-b', null]])
    await db().update(schema.tenants).set({ active: false }).where(eq(schema.tenants.tenantId, 'pr-b'))
    await runPendingResends(e, db())
    expect(sent(a).map(m => m.billId)).toEqual(['legiscan:10'])
    expect(b).not.toHaveBeenCalled()
    expect(await pending()).toEqual([])
  })

  it('counts a failed send and keeps the row below the cap', async () => {
    const { a, e } = bindings()
    a.mockRejectedValue(new Error('queue down'))
    await seed([10], [[10, 'pr-a', null]])
    await db().update(schema.pendingBillResends).set({ attempts: PENDING_RESEND_MAX_ATTEMPTS - 2 })
    await runPendingResends(e, db())
    expect(await db().select().from(schema.pendingBillResends).all()).toMatchObject([{ billId: 10, attempts: PENDING_RESEND_MAX_ATTEMPTS - 1 }])
  })

  it('clears a bill that keeps failing once it reaches the cap, and says which', async () => {
    const { a, e } = bindings()
    a.mockRejectedValue(new Error('queue down'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await seed([10, 11], [[10, 'pr-a', null], [11, 'pr-a', null]])
    await db().update(schema.pendingBillResends).set({ attempts: PENDING_RESEND_MAX_ATTEMPTS - 1 }).where(eq(schema.pendingBillResends.billId, 10))
    await runPendingResends(e, db())
    expect(await pending()).toEqual([11])
    expect(warn.mock.calls.flat().join(' ')).toContain('10')
    warn.mockRestore()
  })

  it('sends a kept bill on a later run once the send works', async () => {
    const { a, e } = bindings()
    a.mockRejectedValueOnce(new Error('queue down'))
    await seed([10], [[10, 'pr-a', null]])
    await runPendingResends(e, db())
    expect(await pending()).toEqual([10])
    await runPendingResends(e, db())
    expect(await pending()).toEqual([])
    expect(a).toHaveBeenCalledTimes(2) // the failed send, then the one that worked
  })

  it('does not let a bill that keeps failing starve the ones behind it', async () => {
    const { a, b, e } = bindings()
    b.mockRejectedValue(new Error('queue down'))
    const stuck = Array.from({ length: PENDING_RESENDS_PER_RUN }, (_, i) => 2000 + i)
    await seed([...stuck, 9000], [...stuck.map(id => [id, 'pr-b', null] as [number, string, null]), [9000, 'pr-a', null]])
    // The stuck bills fill the first run, and a failure sends them behind the bills not yet tried.
    await runPendingResends(e, db())
    await runPendingResends(e, db())
    expect(sent(a).map(m => m.billId)).toEqual(['legiscan:9000'])
  })
})
