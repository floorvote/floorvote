import { describe, it, expect, beforeEach, beforeAll, afterAll } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { app } from '../../src/index'
import { billSubjects } from '../../src/db/schema'
import { countStrategy, freshForm } from '../../src/routes/billsApi/facetCounts'

// D1 allows 100 bound values in a statement. Under match=any the cube's `hit` column tests the OR of the joined facts in the
// statement beside the fresh test, so a long subject pick must not push a cube statement over it (#1221).
describe('the facets cube under match=any stays within the bound-value limit', () => {
  const saved = { ...countStrategy, perBill: freshForm.perBillMax }
  let token: string
  const SUBJECTS = Array.from({ length: 30 }, (_, i) => `Subject ${i}`)

  const get = async (path: string, params: Array<[string, string]>) => {
    const res = await app.request(`/api/bills${path}?${new URLSearchParams(params)}`, { headers: { Cookie: `session=${token}` } }, env)
    return { status: res.status, body: await res.json() as any } // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  const pick = (n: number): Array<[string, string]> => [...SUBJECTS.slice(0, n).map(s => ['subject', `UT:${s}`] as [string, string]), ['status', 'Passed'], ['match', 'any']]

  beforeEach(async () => {
    await clearDb()
    token = await seedSession(await seedUser())
    const db = getDb(env.DB)
    for (const [i, year] of [2024, 2025, 2025, 2026, 2026, 2026].entries()) {
      const id = await seedBill({ billNumber: `HB ${i}`, session: String(year), yearStart: year, status: i % 2 ? 'Passed' : 'Introduced' })
      if (i % 3 === 0) await db.insert(billSubjects).values({ billId: id, subjectName: SUBJECTS[i], state: 'UT' })
    }
  })
  afterAll(() => { Object.assign(countStrategy, saved); freshForm.perBillMax = saved.perBill })

  for (const [name, subjects, setup] of [
    ['the list form of the fresh test (CTE), with a long subject pick', 30, () => { freshForm.perBillMax = 25; countStrategy.keysMax = 0 }],
    ['the list form with every pick sent to it', 30, () => { freshForm.perBillMax = 0; countStrategy.keysMax = 0 }],
    ['the per-bill form at the most values it is used for', 11, () => { freshForm.perBillMax = 25; countStrategy.keysMax = 0 }],
    ['the per-bill form with the current keys read', 11, () => { freshForm.perBillMax = 25; countStrategy.keysMax = 5000 }],
  ] as const) {
    const base = pick(subjects)
    describe(name, () => {
      beforeAll(() => setup())
      beforeEach(() => setup())

      it('answers 200, and each year\'s count is the list total for picking it', async () => {
        const params: Array<[string, string]> = [...base, ['year', '2026']]
        expect(params.length).toBeGreaterThan(subjects)
        const facets = await get('/facets', params)
        expect(facets.status).toBe(200)
        for (const year of ['2024', '2025', '2026']) {
          const total = (await get('', [...base, ['year', year]])).body.pagination.total
          expect(facets.body.year[year], `year ${year}`).toBe(total)
        }
      })

      it('answers 200 with a session picked too', async () => {
        const facets = await get('/facets', [...base, ['sessionName', '2025']])
        expect(facets.status).toBe(200)
        const total = (await get('', [...base, ['sessionName', '2026']])).body.pagination.total
        expect(facets.body.sessionName['2026']).toBe(total)
      })
    })
  }

  // The CTE form holds the whole filter twice (and the cube's rows test the narrowing values again), so a filter that is long
  // through its narrowing values (many years picked) with a short joined pick is over the limit when the `hit` column rides
  // along: the gate is on the whole filter's values, not the joined facts'.
  describe('many years picked with a short pick, in the list form', () => {
    beforeEach(() => { freshForm.perBillMax = 25; countStrategy.keysMax = 0 })
    const years = Array.from({ length: 30 }, (_, i) => String(2000 + i))
    const query: Array<[string, string]> = [...pick(11), ...years.map(y => ['year', y] as [string, string])]

    it('answers 200, and each unpicked year\'s count is the list total for picking it', async () => {
      const facets = await get('/facets', query)
      expect(facets.status).toBe(200)
      for (const year of ['2024', '2025', '2026']) {
        const total = (await get('', [...query.filter(([k]) => k !== 'year'), ['year', year]])).body.pagination.total
        expect(facets.body.year[year] ?? 0, `year ${year}`).toBe(total)
      }
    })
  })

  // One companion group split across two years, so the fallback's per-group counting is exercised.
  describe('a companion group split across two years', () => {
    beforeEach(async () => {
      freshForm.perBillMax = 0; countStrategy.keysMax = 0
      await clearDb()
      token = await seedSession(await seedUser())
      const db = getDb(env.DB)
      const a = await seedBill({ id: 'g-a', billNumber: 'GA 1', session: '2025', yearStart: 2025, status: 'Passed' })
      const b = await seedBill({ id: 'g-b', billNumber: 'GB 1', session: '2026', yearStart: 2026, status: 'Introduced' })
      await seedBill({ id: 'solo', billNumber: 'SO 1', session: '2026', yearStart: 2026, status: 'Passed' })
      await db.insert(billSubjects).values({ billId: b, subjectName: SUBJECTS[1], state: 'UT' })
      const { bills } = await import('../../src/db/schema')
      const { inArray } = await import('drizzle-orm')
      await db.update(bills).set({ groupKey: 'grp-1' }).where(inArray(bills.id, [a, b])).run()
    })

    it('counts the group once under each year it has a bill meeting the joined facts, as the list totals', async () => {
      const q = pick(30)
      const facets = await get('/facets', [...q, ['year', '2026']])
      expect(facets.status).toBe(200)
      for (const year of ['2025', '2026']) {
        const total = (await get('', [...q, ['year', year]])).body.pagination.total
        expect(facets.body.year[year], `year ${year}`).toBe(total)
      }
      // 2025: the group (its Passed bill). 2026: the group (its subject bill) and the solo Passed bill.
      expect(facets.body.year['2025']).toBe(1)
      expect(facets.body.year['2026']).toBe(2)
    })
  })
})
