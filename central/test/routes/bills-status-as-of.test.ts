import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'

beforeEach(async () => {
  await clearDb()
})

const progress = (...events: [string, number][]) => JSON.stringify(events.map(([date, event]) => ({ date, event })))

async function seed() {
  const db = drizzle(env.DB, { schema })
  const base = { sessionId: 1, state: 'MI', stateId: 0, title: 'A bill', changeHash: 'h' }
  // One insert each: D1 takes at most 100 bound values in a statement.
  for (const row of [
    // Engrossed in April: on March 6 it was Introduced, the last status event on or before that day.
    { ...base, billId: 101, billNumber: 'HB1', status: 2, statusDate: '2026-04-29',
      progressJson: progress(['2025-12-02', 1], ['2025-12-02', 9], ['2026-04-15', 10], ['2026-04-29', 2], ['2026-05-07', 9]) },
    // Its status has not changed since before the date.
    { ...base, billId: 102, billNumber: 'HB2', status: 4, statusDate: '2026-03-04',
      progressJson: progress(['2025-12-08', 1], ['2026-01-14', 2], ['2026-02-24', 3], ['2026-03-04', 4], ['2026-03-04', 8], ['2026-03-04', 4]) },
    // Its progress does not end at the status it holds, so the progress can't be trusted for an earlier day.
    { ...base, billId: 103, billNumber: 'HB3', status: 4, statusDate: '2026-05-01',
      progressJson: progress(['2026-01-05', 1], ['2026-04-01', 2]) },
    // Its only status events are after the date.
    { ...base, billId: 104, billNumber: 'HB4', status: 1, statusDate: '2026-03-10', progressJson: progress(['2026-03-10', 1]) },
    // A status that took effect on the date itself, and another after it.
    { ...base, billId: 106, billNumber: 'HB6', status: 3, statusDate: '2026-04-01',
      progressJson: progress(['2026-01-05', 1], ['2026-03-06', 2], ['2026-04-01', 3]) },
    // A status changed after the date, with no progress at all.
    { ...base, billId: 105, billNumber: 'HB5', status: 2, statusDate: '2026-04-01', progressJson: null },
    // A provider with no dated progress: a status in force since before the date is known, a later one isn't.
    { ...base, billId: 201, state: 'US', billNumber: 'HB10', provider: 'govinfo', status: 402, statusDate: '2025-01-09', progressJson: '[]' },
    { ...base, billId: 202, state: 'US', billNumber: 'HB11', provider: 'govinfo', status: 404, statusDate: '2026-06-01', progressJson: '[]' },
  ]) await db.insert(schema.bills).values(row)
  // 101 was introduced before the date and acted on after it. 104 was introduced after it. 105 has no dated action.
  for (const row of [
    { id: 'h1', billId: 101, date: '2025-12-02', action: 'Introduced', seq: 1 },
    { id: 'h2', billId: 101, date: '2026-04-29', action: 'Passed House', seq: 2 },
    { id: 'h3', billId: 102, date: '2026-03-06', action: 'On the date itself', seq: 1 },
    { id: 'h4', billId: 104, date: '2026-03-10', action: 'Introduced', seq: 1 },
  ]) await db.insert(schema.billHistory).values(row)
}

const post = (body: unknown, headers: Record<string, string> = { 'x-admin-secret': 'test-secret' }) =>
  app.request('/api/bills/status-as-of', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env)

describe('POST /bills/status-as-of', () => {
  it('returns 401 without the admin secret', async () => {
    await seed()
    const res = await post({ ids: [101], date: '2026-03-06' }, {})
    expect(res.status).toBe(401)
  })

  it('counts a status that took effect on the date itself', async () => {
    await seed()
    const body = await (await post({ ids: [106], date: '2026-03-06' })).json() as any
    expect(body.byId['106'].status).toEqual({ status: 'Engrossed', statusStage: 'passed_one_chamber', statusRank: 301, statusDate: '2026-03-06' })
  })

  it('gives the status a bill held on the date, from its dated progress', async () => {
    await seed()
    const res = await post({ ids: ['bill:101'], date: '2026-03-06' })
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.byId['101'].status).toEqual({ status: 'Introduced', statusStage: 'introduced', statusRank: 103, statusDate: '2025-12-02' })
  })

  it('gives the current status when it has not changed since the date', async () => {
    await seed()
    const body = await (await post({ ids: ['legiscan:102', 201], date: '2026-03-06' })).json() as any
    expect(body.byId['102'].status).toEqual({ status: 'Passed', statusStage: 'enacted', statusRank: 701, statusDate: '2026-03-04' })
    expect(body.byId['201'].status).toEqual({ status: 'In committee', statusStage: 'in_committee', statusRank: 201, statusDate: '2025-01-09' })
  })

  it('gives null, never a guess, when the status on the date cannot be read', async () => {
    await seed()
    const body = await (await post({ ids: [103, 104, 105, 202], date: '2026-03-06' })).json() as any
    expect(Object.fromEntries(Object.entries(body.byId).map(([id, b]: [string, any]) => [id, b.status]))).toEqual({ '103': null, '104': null, '105': null, '202': null })
  })

  it('says whether a bill was introduced after the date, by its earliest action, and never sends that later date', async () => {
    await seed()
    const res = await post({ ids: [101, 102, 104, 105], date: '2026-03-06' })
    const text = await res.text()
    const body = JSON.parse(text) as any
    expect(Object.fromEntries(Object.entries(body.byId).map(([id, b]: [string, any]) => [id, b.introducedAfter])))
      .toEqual({ '101': false, '102': false, '104': true, '105': null })
    expect(text).not.toContain('2026-03-10')
  })

  it('leaves out a bill central does not hold', async () => {
    await seed()
    const body = await (await post({ ids: [101, 999], date: '2026-03-06' })).json() as any
    expect(Object.keys(body.byId)).toEqual(['101'])
  })

  it('refuses a date that is not a calendar day', async () => {
    const res = await post({ ids: [101], date: 'March 6' })
    expect(res.status).toBe(400)
  })

  it('refuses more than 100 bills in one call', async () => {
    const res = await post({ ids: Array.from({ length: 101 }, (_, i) => i + 1), date: '2026-03-06' })
    expect(res.status).toBe(400)
  })

  it('writes nothing', async () => {
    await seed()
    const before = await env.DB.prepare('SELECT * FROM bills ORDER BY bill_id').all()
    const res = await post({ ids: [101, 102, 103, 104, 105, 201, 202], date: '2026-03-06' })
    expect(res.status).toBe(200)
    expect((await env.DB.prepare('SELECT * FROM bills ORDER BY bill_id').all()).results).toEqual(before.results)
  })
})
