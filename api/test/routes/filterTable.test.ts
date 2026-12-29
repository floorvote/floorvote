import { describe, it, expect, beforeAll } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill } from '../helpers'
import { app } from '../../src/index'
import { BILL_FILTER_DEFS } from '../../../shared/billFilter'
import { eq } from 'drizzle-orm'
import { FILTER_TABLE, checkCubeFact, checkCubeFacts, emptyFacets } from '../../src/routes/billsApi/filterTable'

// The API's table of filters (filterTable.ts): one entry per shared filter name, holding the filter's SQL
// condition and its facet count. The compiler checks that no filter is missing a part (the table is typed against
// the shared names). These tests check what the compiler can't: that the table covers the names the shared module
// really defines at run time, and that the response it builds for an empty list is the one the real route builds.

describe('the table of filters', () => {
  it('has an entry for every filter the shared module names, and no other', () => {
    expect(Object.keys(FILTER_TABLE).sort()).toEqual(BILL_FILTER_DEFS.map(d => d.name).sort())
  })

  it('declares a condition for every filter', () => {
    for (const def of BILL_FILTER_DEFS) {
      expect(typeof (FILTER_TABLE as Record<string, { condition: unknown }>)[def.name]?.condition, `the condition of ${def.name}`).toBe('function')
    }
  })

  it('declares a facet count for every filter, or declares that it has none', () => {
    for (const def of BILL_FILTER_DEFS) {
      const entry = (FILTER_TABLE as Record<string, object>)[def.name]
      expect('facet' in entry, `the facet of ${def.name}`).toBe(true)
    }
  })

  it('joins the stage into the status fact: one fact key for both, so each facet leaves out the whole fact', () => {
    // The stage's own condition is part of the status fact (#677), and says so by naming the filter it joins.
    expect((FILTER_TABLE.stage as { joins?: string }).joins).toBe('status')
    expect((FILTER_TABLE.status as { joins?: string }).joins).toBeUndefined()
  })

  it('joins the year and the named session into the session status: one Session dimension, which every facet of it leaves out whole (#1330)', () => {
    expect((FILTER_TABLE.year as { joins?: string }).joins).toBe('sessionStatus')
    expect((FILTER_TABLE.sessionName as { joins?: string }).joins).toBe('sessionStatus')
    expect((FILTER_TABLE.sessionStatus as { joins?: string; narrows?: boolean }).narrows).toBe(true)
  })

  it('gives the filters with no facet count no place in the response', () => {
    // A minimum relevance, search, the group operator, and the committee scope are filters nobody picks a value of from a count.
    const names = BILL_FILTER_DEFS.filter(d => (FILTER_TABLE as Record<string, { facet: unknown }>)[d.name].facet === null).map(d => d.name).sort()
    expect(names).toEqual(['committeeScope', 'match', 'minRelevance', 'search'])
  })
})

describe('the facets response built for a list with nothing in it', () => {
  let cookie: string

  beforeAll(async () => {
    await clearDb()
    cookie = `session=${await seedSession(await seedUser({ role: 'admin' }))}`
    await seedBill({ billNumber: 'HB 1', priority: 'high', status: 'Passed', statusStage: 'passed', isDraft: true, yearStart: 2026 })
  })

  async function realFacets(qs = '') {
    const res = await app.request(`/api/bills/facets?${qs}`, { headers: { Cookie: cookie } }, env)
    expect(res.status).toBe(200)
    return await res.json() as Record<string, unknown>
  }

  it('has every key the real response has, and no other', async () => {
    const real = await realFacets()
    const tenant = { subjectStates: real.subjectStates as string[], billStates: real.billStates as string[] | undefined, hasDrafts: real.hasDrafts as boolean, hasCommittees: real.hasCommittees as boolean }
    expect(Object.keys(JSON.parse(JSON.stringify(emptyFacets(tenant)))).sort()).toEqual(Object.keys(real).sort())
  })

  it('counts nothing, and keeps the tenant-wide values it is given', () => {
    const empty = JSON.parse(JSON.stringify(emptyFacets({ subjectStates: ['NJ'], billStates: ['NJ', 'TX'], hasDrafts: true, hasCommittees: false })))
    expect(empty).toEqual({
      status: {}, stage: {}, statusGroups: {}, priority: { none: 0, __any__: 0 }, sessionStatus: {}, year: {}, sessionName: {}, sessionInfo: {}, state: {},
      position: { none: 0, __any__: 0 }, tag: { __any__: 0 }, subject: {}, committee: {}, committeeInfo: {}, subjectStates: ['NJ'], billStates: ['NJ', 'TX'],
      field: {}, myBillsCount: 0, newMatchesCount: 0, unvotedCount: 0, draftCount: 0, hasDrafts: true, hasCommittees: false,
    })
  })
})

// A fact marked `cube` is selected as a bare column of the cube's rows, grouped by the five bill columns (#1022), so it
// is right only while its condition reads those columns alone. The module refuses any other when it loads.
describe('the facts the cube applies to its rows', () => {
  it('refuses a cube fact that reads a column the cube does not group by', () => {
    expect(() => checkCubeFact('drafts', t => eq(t.isDraft, true))).toThrow(/drafts.*is_draft/)
  })

  it('accepts a cube fact that reads the five columns and binds its values', () => {
    expect(() => checkCubeFact('status', t => eq(t.status, 'Passed'))).not.toThrow()
  })

  it('checks every filter the table marks as a cube fact, and each passes', () => {
    expect(checkCubeFacts().sort()).toEqual(['sessionName', 'sessionStatus', 'stage', 'state', 'status', 'year'])
  })
})
