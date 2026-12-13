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
})
