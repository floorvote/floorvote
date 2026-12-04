import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'
import { govinfoNativeKey, parseBillFile, toGovInfoEntry, type CongressBillType } from '../../src/providers/govinfo/map'
import { fixtureFiles } from '../helpers/govinfoZip'

beforeEach(async () => {
  await clearDb()
})

const post = (body: unknown) =>
  app.request('/api/bills/status-as-of', { method: 'POST', headers: { 'x-admin-secret': 'test-secret', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env)

// A federal bill no instance tracks is a stub: no history and no dated progress, only the compact record the full read
// stores. Its answer comes from that record (#1150), and only for a provider that reads one.
describe('POST /bills/status-as-of for a stub with a stored record', () => {
  const stored = async (billId: number, name: string, type: CongressBillType, opts: { history?: boolean; provider?: string; record?: boolean } = {}) => {
    const db = drizzle(env.DB, { schema })
    const xml = fixtureFiles.get(`BILLSTATUS-119${name}.xml`)!
    const { record, hash } = await parseBillFile(`BILLSTATUS-119${name}.xml`, xml, { congress: 119, type }, null, { dated: true })
    const e = toGovInfoEntry(record, billId, hash)
    await db.insert(schema.bills).values({
      billId, changeHash: hash, sessionId: 3000000001, state: 'US', stateId: 0, provider: opts.provider ?? 'govinfo',
      billNumber: e.number, title: e.title!, status: e.status!, statusDate: e.status_date, lastAction: e.last_action, lastActionDate: e.last_action_date,
    })
    if (opts.record !== false) {
      await db.insert(schema.providerRecords).values({
        billId, provider: 'govinfo', nativeKey: govinfoNativeKey(119, record.type, record.number), sessionId: 3000000001, rawJson: JSON.stringify(record), rawHash: hash,
      })
    }
    if (opts.history) await db.insert(schema.billHistory).values({ id: `h${billId}`, billId, date: record.introducedDate, action: 'Introduced', seq: 1 })
  }
  const ask = async (ids: number[], date: string) => {
    const res = await post({ ids, date })
    const text = await res.text()
    return { text, byId: (JSON.parse(text) as any).byId as Record<string, any> }
  }

  it('says a stub introduced after the date was, and sends nothing of what came after', async () => {
    await stored(301, 'hr7895', 'HR') // introduced 2026-03-12
    const { text, byId } = await ask([301], '2026-03-06')
    expect(byId['301'].introducedAfter).toBe(true)
    expect(byId['301'].status).toBeNull()
    expect(text).not.toContain('2026-03-12')
  })

  it('gives a stub the status it held on the date, and the last action it had then', async () => {
    await stored(302, 'hr837', 'HR') // passed the House in 2025, the Senate on 2026-09-30
    const { text, byId } = await ask([302], '2026-03-06')
    expect(byId['302'].introducedAfter).toBe(false)
    expect(byId['302'].status).toEqual({ status: 'Passed House', statusStage: 'passed_one_chamber', statusRank: 301, statusDate: '2025-02-05' })
    expect(byId['302'].lastAction).toEqual({ date: '2026-02-04', text: expect.stringMatching(/^Committee on Energy and Natural Resources\. Ordered to be rep/) })
    expect(text).not.toContain('2026-09-30')
  })

  it('gives a stub that has not moved since the date the status it holds', async () => {
    await stored(302, 'hr837', 'HR')
    const { byId } = await ask([302], '2026-12-01')
    expect(byId['302'].status).toEqual({ status: 'Presented to the President', statusStage: 'passed', statusRank: 402, statusDate: '2026-10-15' })
    // The bill's latest action as its file names it, which is what its stub shows today, so a freeze leaves it be.
    expect(byId['302'].lastAction).toEqual({ date: '2026-10-14', text: expect.stringMatching(/^Message on Senate action/) })
  })

  // Twins: nothing else's answer changes.
  it('says nothing more than before for a stub with no stored record', async () => {
    await stored(303, 'hr837', 'HR', { record: false })
    const { byId } = await ask([303], '2026-03-06')
    expect(byId['303']).toEqual({ introducedAfter: null, status: null })
  })

  // A stub whose detail was fetched has history, and its status moved after the date: central keeps no dated
  // progress for it, so the record's is the only reading. The last action is the instance's to read from the history it holds.
  it('gives a bill that has history the status its record held on the date, when nothing else says', async () => {
    await stored(304, 'hr837', 'HR', { history: true })
    const { text, byId } = await ask([304], '2026-03-06')
    expect(byId['304']).toEqual({ introducedAfter: false, status: { status: 'Passed House', statusStage: 'passed_one_chamber', statusRank: 301, statusDate: '2025-02-05' } })
    expect(text).not.toContain('2026-09-30')
  })

  it('says nothing of the status of a bill whose history starts after the date, whatever its record holds', async () => {
    await stored(306, 'hr837', 'HR')
    await drizzle(env.DB, { schema }).insert(schema.billHistory).values({ id: 'h306', billId: 306, date: '2026-04-01', action: 'Introduced', seq: 1 })
    const { byId } = await ask([306], '2026-03-06')
    expect(byId['306']).toEqual({ introducedAfter: true, status: null })
  })

  it('ignores a stored record for a bill another provider wrote', async () => {
    await stored(305, 'hr837', 'HR', { provider: 'legiscan' })
    const { byId } = await ask([305], '2026-03-06')
    expect(byId['305']).toEqual({ introducedAfter: null, status: null })
  })

  it('writes nothing', async () => {
    await stored(302, 'hr837', 'HR')
    await stored(301, 'hr7895', 'HR')
    const before = await env.DB.prepare('SELECT * FROM provider_records ORDER BY bill_id').all()
    await ask([301, 302], '2026-03-06')
    expect((await env.DB.prepare('SELECT * FROM provider_records ORDER BY bill_id').all()).results).toEqual(before.results)
  })
})
