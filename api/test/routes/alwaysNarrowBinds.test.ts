import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { app } from '../../src/index'
import { billSubjects } from '../../src/db/schema'
import { countStrategy, freshForm, keyedInFlight, keyListBytes } from '../../src/routes/billsApi/facetCounts'
import { searchForm } from '../../src/routes/billsApi/query'

// D1 allows 100 bound values in a statement. Under match=any the cube's `hit` column tests the OR of the joined facts in the
// statement beside the fresh test, so a long subject pick must not push a cube statement over it (#1221).
describe('the facets cube under match=any stays within the bound-value limit', () => {
  const saved = { ...countStrategy, perBill: freshForm.perBillMax, idsMax: searchForm.idsMax }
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
  afterAll(() => { countStrategy.complement = saved.complement; countStrategy.keysMax = saved.keysMax; freshForm.perBillMax = saved.perBill; searchForm.idsMax = saved.idsMax })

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
        expect(facets.body.sessionName['RI:2026']).toBe(total)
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

    it('answers 200, and each year\'s count is the list total for picking that year alone', async () => {
      const facets = await get('/facets', query)
      expect(facets.status).toBe(200)
      for (const year of ['2024', '2025', '2026']) {
        const total = (await get('', [...query.filter(([k]) => k !== 'year'), ['year', year]])).body.pagination.total
        expect(facets.body.year[year] ?? 0, `year ${year}`).toBe(total)
      }
    })
  })

  // The list form's statements bind the whole filter in the `cur` table and the facet's own filter again (the scopes)
  // beside it: V + S + N. A filter past half the limit through a pick bound value by value (states), or through a search that
  // binds its words (past the ids cap), overflows that unless the statement measures itself and reads the current result's
  // keys. Years no longer do: the Session dimension binds its pick as one JSON value (#1330).
  describe('a filter past half the bound-value limit', () => {
    // n state codes, the seeded bills' among them, so the filter matches them.
    const states = (n: number) => ['RI', ...Array.from({ length: n - 1 }, (_, i) => `Q${String.fromCharCode(65 + (i % 26))}${i >= 26 ? 'X' : ''}`)]
      .map(s => ['state', s] as [string, string])
    // One segment that matches every seeded bill, and one of six words that matches none: about 30 bound values in all.
    const search: [string, string] = ['search', 'HB, alpha beta gamma delta epsilon zeta']
    const sqls: string[] = []
    let spy: ReturnType<typeof vi.spyOn> | undefined
    const facetsOf = async (query: Array<[string, string]>) => {
      sqls.length = 0
      const realPrepare = env.DB.prepare.bind(env.DB)
      spy = vi.spyOn(env.DB, 'prepare').mockImplementation((s: string) => { sqls.push(s); return realPrepare(s) })
      try { return await get('/facets', query) } finally { spy.mockRestore() }
    }
    const without = (query: Array<[string, string]>, key: string) => query.filter(([k]) => k !== key)
    const listTotal = async (query: Array<[string, string]>) => (await get('', query)).body.pagination.total as number
    // A statement that tests freshness by the keys of the current result, read once, rather than the `cur` table.
    const keyed = () => sqls.some(s => /group_key" NOT IN \(SELECT value FROM json_each/.test(s))
    const listForm = () => sqls.some(s => s.includes('cur AS MATERIALIZED'))

    beforeEach(() => { freshForm.perBillMax = 25; countStrategy.keysMax = 0; searchForm.idsMax = saved.idsMax })

    for (const [name, query, setup] of [
      ['50 states and a status', [...states(50), ['status', 'Passed']], () => undefined],
      ['20 states, a status, and a search past the ids cap', [...states(20), ['status', 'Passed'], search], () => { searchForm.idsMax = 0 }],
    ] as Array<[string, Array<[string, string]>, () => void]>) {
      describe(name, () => {
        beforeEach(() => setup())

        it('answers 200 under match=any, each year\'s and status\'s count the list total for picking it', async () => {
          const q: Array<[string, string]> = [...query, ['match', 'any']]
          const facets = await facetsOf(q)
          expect(facets.status, JSON.stringify(facets.body).slice(0, 300)).toBe(200)
          expect(keyed(), 'the overflowing statements read the keys of the current result').toBe(true)
          for (const year of ['2024', '2025', '2026']) {
            expect(facets.body.year[year] ?? 0, `year ${year}`).toBe(await listTotal([...without(q, 'year'), ['year', year]]))
          }
          // Under OR a status's count is the total of the list with it added to the picked one.
          for (const status of ['Passed', 'Introduced']) {
            const picked: Array<[string, string]> = [...new Set(['Passed', status])].map(s => ['status', s])
            expect(facets.body.status[status] ?? 0, `status ${status}`).toBe(await listTotal([...without(q, 'status'), ...picked]))
          }
          expect(facets.body.year['2026'] ?? 0).toBeGreaterThan(0)
        })

        it('answers 200 under match=all, each year\'s and status\'s count the list total for picking it alone', async () => {
          const facets = await facetsOf(query)
          expect(facets.status, JSON.stringify(facets.body).slice(0, 300)).toBe(200)
          for (const year of ['2024', '2025', '2026']) {
            expect(facets.body.year[year] ?? 0, `year ${year}`).toBe(await listTotal([...without(query, 'year'), ['year', year]]))
          }
          for (const status of ['Passed', 'Introduced']) {
            expect(facets.body.status[status] ?? 0, `status ${status}`).toBe(await listTotal([...without(query, 'status'), ['status', status]]))
          }
        })
      })
    }

    // Each statement that tests the keys of the whole current result binds them, up to a few MB, and a request ran about 11
    // at once, so a Worker held that many copies. They are let through a few at a time (`keyedInFlight`), costing no
    // database time, since D1 runs one database's statements one after another.
    it('runs at most keyedInFlight.max of the statements that bind every key at a time, with counts unchanged', async () => {
      const q: Array<[string, string]> = [...states(50), ['status', 'Passed'], ['match', 'any']]
      let now = 0
      let most = 0
      let keyedRuns = 0
      const realPrepare = env.DB.prepare.bind(env.DB)
      const spy = vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
        const stmt = realPrepare(sql)
        if (!/group_key" NOT IN \(SELECT value FROM json_each/.test(sql)) return stmt
        const realBind = stmt.bind.bind(stmt)
        stmt.bind = ((...args: unknown[]) => {
          const bound = realBind(...args)
          for (const method of ['all', 'raw', 'first', 'run'] as const) {
            const real = (bound[method] as (...a: unknown[]) => Promise<unknown>).bind(bound)
            ;(bound as unknown as Record<string, unknown>)[method] = async (...a: unknown[]) => {
              keyedRuns++
              most = Math.max(most, ++now)
              try { return await real(...a) } finally { now-- }
            }
          }
          return bound
        }) as typeof stmt.bind
        return stmt
      })
      // One at a time: the filter's two keyed statements then queue behind each other.
      const savedMax = keyedInFlight.max
      keyedInFlight.max = 1
      let facets
      try { facets = await get('/facets', q) } finally { spy.mockRestore(); keyedInFlight.max = savedMax }
      expect(facets.status).toBe(200)
      expect(keyedRuns, 'the keys form was taken').toBeGreaterThan(1)
      expect(most).toBeLessThanOrEqual(1)
      for (const year of ['2024', '2025', '2026']) {
        expect(facets.body.year[year] ?? 0, `year ${year}`).toBe(await listTotal([...without(q, 'year'), ['year', year]]))
      }
      for (const status of ['Passed', 'Introduced']) {
        const picked: Array<[string, string]> = [...new Set(['Passed', status])].map(s => ['status', s])
        expect(facets.body.status[status] ?? 0, `status ${status}`).toBe(await listTotal([...without(q, 'status'), ...picked]))
      }
    })

    it('counts the same with the keys bound as several values', async () => {
      const q: Array<[string, string]> = [...states(50), ['status', 'Passed'], ['match', 'any']]
      const whole = await facetsOf(q)
      const saved = keyListBytes.valueBytes
      keyListBytes.valueBytes = 80 // two keys a value: three values for the six bills, within D1's five terms of a compound SELECT
      try {
        const split = await facetsOf(q)
        expect(split.status).toBe(200)
        expect(sqls.some(s => /json_each\(\?\) UNION ALL SELECT value FROM json_each/.test(s)), 'the keys are bound as several values').toBe(true)
        expect(split.body.year).toEqual(whole.body.year)
        expect(split.body.status).toEqual(whole.body.status)
        expect(split.body.subject).toEqual(whole.body.subject)
      } finally { keyListBytes.valueBytes = saved }
    })

    it('keeps a filter that fits on the list form, with no keys read', async () => {
      const q: Array<[string, string]> = [...states(30), ['status', 'Passed'], ['match', 'any']]
      const facets = await facetsOf(q)
      expect(facets.status).toBe(200)
      expect(listForm(), 'the statements test freshness with the cur table').toBe(true)
      expect(keyed(), 'no statement reads the keys of the current result').toBe(false)
      expect(facets.body.year['2026']).toBe(await listTotal([...without(q, 'year'), ['year', '2026']]))
    })
  })

  // A narrowing dimension's count is the cube's `hit` column when the cube's statements hold it within the limit, whatever the
  // length of the filter: a long subject pick with the keys of the current result read binds the pick once, about 60 values.
  // Counted in statements of its own instead, the year and the session each read the subject pick's rows twice more, about
  // 0.5 s a page load on the largest instance.
  describe('a long subject pick and three years, under match=any', () => {
    const seen: Array<{ sql: string; params: unknown[] }> = []
    const facetsOf = async (query: Array<[string, string]>) => {
      seen.length = 0
      const realPrepare = env.DB.prepare.bind(env.DB)
      const spy = vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
        const stmt = realPrepare(sql)
        const realBind = stmt.bind.bind(stmt)
        stmt.bind = ((...args: unknown[]) => { seen.push({ sql, params: args }); return realBind(...args) }) as typeof stmt.bind
        return stmt
      })
      try { return await get('/facets', query) } finally { spy.mockRestore() }
    }
    const query: Array<[string, string]> = [
      ...SUBJECTS.map(s => ['subject', `UT:${s}`] as [string, string]), ['year', '2024'], ['year', '2025'], ['year', '2026'], ['match', 'any'],
    ]
    // A count of a narrowing dimension in a statement of its own (`narrowCount`): grouped by the session or the year alone.
    const ownCount = /^SELECT "m"\."(session|year_start)" AS v0, COUNT\(\*\)|GROUP BY "m"\."group_key", "m"\."(session|year_start)"\)/

    for (const [name, setup] of [
      ['in the list form', () => { freshForm.perBillMax = 25; countStrategy.keysMax = 0 }],
      ['with the current keys read', () => { freshForm.perBillMax = 25; countStrategy.keysMax = 5000 }],
    ] as const) {
      it(`counts the year and the session from the cube, every statement within the limit, ${name}`, async () => {
        setup()
        const facets = await facetsOf(query)
        expect(facets.status, JSON.stringify(facets.body).slice(0, 300)).toBe(200)
        const flat = seen.map(s => ({ sql: s.sql.replace(/\s+/g, ' ').trim(), n: s.params.length }))
        expect(flat.filter(s => s.n > 100).map(s => `${s.n}: ${s.sql.slice(0, 120)}`)).toEqual([])
        expect(flat.filter(s => ownCount.test(s.sql)).map(s => s.sql.slice(0, 160))).toEqual([])
        for (const year of ['2024', '2025', '2026']) {
          const total = (await get('', [...query.filter(([k]) => k !== 'year'), ['year', year]])).body.pagination.total
          expect(facets.body.year[year] ?? 0, `year ${year}`).toBe(total)
        }
        // The year and the session are one dimension (#1330): a session's count leaves out the picked years.
        for (const session of ['2024', '2025', '2026']) {
          const total = (await get('', [...query.filter(([k]) => k !== 'year'), ['sessionName', `RI:${session}`]])).body.pagination.total
          expect(facets.body.sessionName[`RI:${session}`] ?? 0, `session ${session}`).toBe(total)
        }
      })
    }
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

    // The same group with the long pick in the list form: the cube keeps its `hit` column by reading the keys of the current
    // result, and counts the group once under each year from it, with no statement of the year's own.
    it('counts the group once under each year from the cube on the keys of the current result, as the list totals', async () => {
      freshForm.perBillMax = 25; countStrategy.keysMax = 0
      const q = pick(30)
      const sqls: string[] = []
      const realPrepare = env.DB.prepare.bind(env.DB)
      const spy = vi.spyOn(env.DB, 'prepare').mockImplementation((s: string) => { sqls.push(s.replace(/\s+/g, ' ')); return realPrepare(s) })
      let facets
      try { facets = await get('/facets', [...q, ['year', '2026']]) } finally { spy.mockRestore() }
      expect(facets.status).toBe(200)
      expect(sqls.some(s => /group_key" NOT IN \(SELECT value FROM json_each/.test(s) && / AS h\b/.test(s)), 'the cube counts hit on the keys').toBe(true)
      expect(sqls.filter(s => /^SELECT "m"\."(session|year_start)" AS v0, COUNT\(\*\)/.test(s.trim())), 'no count of the year of its own').toEqual([])
      for (const year of ['2025', '2026']) {
        const total = (await get('', [...q, ['year', year]])).body.pagination.total
        expect(facets.body.year[year], `year ${year}`).toBe(total)
      }
      expect(facets.body.year['2025']).toBe(1)
      expect(facets.body.year['2026']).toBe(2)
    })
  })
})
