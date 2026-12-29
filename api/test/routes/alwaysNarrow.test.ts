import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { app } from '../../src/index'
import { billSubjects, associationConfig } from '../../src/db/schema'

// Year and session always narrow, like the scope filters: the group operator joins only the other facts.
// Fixtures: A (2026, Elections), B (2025, Elections), C (2026, tag Clerk), D (2025, tag Clerk), E (2024, no subject or tag).
describe('year and session always narrow', () => {
  let token: string

  beforeEach(async () => {
    await clearDb()
    token = await seedSession(await seedUser())
    const a = await seedBill({ billNumber: 'HB0001', title: 'Alpha Act', session: '2026', yearStart: 2026, tags: [] })
    const b = await seedBill({ billNumber: 'HB0002', title: 'Beta Act', session: '2025', yearStart: 2025, tags: [] })
    await seedBill({ billNumber: 'HB0003', title: 'Gamma Act', session: '2026', yearStart: 2026, tags: ['Clerk'] })
    await seedBill({ billNumber: 'HB0004', title: 'Delta Act', session: '2025', yearStart: 2025, tags: ['Clerk'] })
    await seedBill({ billNumber: 'HB0005', title: 'Epsilon Act', session: '2024', yearStart: 2024, tags: [] })
    const db = getDb(env.DB)
    await db.insert(billSubjects).values([
      { billId: a, subjectName: 'Elections', state: 'UT' },
      { billId: b, subjectName: 'Elections', state: 'UT' },
    ])
    await db.insert(associationConfig).values({ key: 'tag_taxonomy', value: JSON.stringify([{ name: 'Clerk' }]) })
  })

  const get = async (path: string, query: Record<string, string | string[]>) => {
    const qs = new URLSearchParams(Object.entries(query).flatMap(([k, v]) => [v].flat().map(x => [k, x] as [string, string])))
    const res = await app.request(`/api/bills${path}?${qs}`, { headers: { Cookie: `session=${token}` } }, env)
    return res.json() as Promise<any>
  }
  const list = async (query: Record<string, string | string[]>) => ((await get('', query)).bills as Array<{ billNumber: string }>).map(b => b.billNumber).sort()
  const facets = (query: Record<string, string | string[]>) => get('/facets', query)

  it('with the operator on OR, a year plus a subject lists only that year\'s bills with the subject', async () => {
    expect(await list({ year: '2026', subject: 'UT:Elections', match: 'any' })).toEqual(['HB0001'])
  })
  it('with the operator on AND, a year plus a subject lists the same', async () => {
    expect(await list({ year: '2026', subject: 'UT:Elections' })).toEqual(['HB0001'])
  })
  it('with the operator on OR, a year still ORs the other facts among themselves', async () => {
    expect(await list({ year: '2026', subject: 'UT:Elections', tag: 'Clerk', match: 'any' })).toEqual(['HB0001', 'HB0003'])
  })
  it('with the operator on AND, a year and two fact groups all narrow', async () => {
    expect(await list({ year: '2026', subject: 'UT:Elections', tag: 'Clerk' })).toEqual([])
  })
  it('a year with no other filter narrows under either operator', async () => {
    expect(await list({ year: '2026' })).toEqual(['HB0001', 'HB0003'])
    expect(await list({ year: '2026', match: 'any' })).toEqual(['HB0001', 'HB0003'])
  })
  it('two years OR with each other under OR with a subject', async () => {
    expect(await list({ year: ['2025', '2026'], subject: 'UT:Elections', match: 'any' })).toEqual(['HB0001', 'HB0002'])
  })
  it('a picked session narrows under OR and AND', async () => {
    expect(await list({ sessionName: '2025', subject: 'UT:Elections', match: 'any' })).toEqual(['HB0002'])
    expect(await list({ sessionName: '2025', subject: 'UT:Elections' })).toEqual(['HB0002'])
    expect(await list({ sessionName: '2025', match: 'any' })).toEqual(['HB0002', 'HB0004'])
  })
  it('a year and a session are one dimension, whose values OR (#1330)', async () => {
    expect(await list({ year: '2026', sessionName: '2025', match: 'any' })).toEqual(['HB0001', 'HB0002', 'HB0003', 'HB0004'])
    expect(await list({ year: '2026', sessionName: '2025' })).toEqual(['HB0001', 'HB0002', 'HB0003', 'HB0004'])
  })
  it('a year narrows with search too', async () => {
    expect(await list({ year: '2026', search: 'Alpha', tag: 'Clerk', match: 'any' })).toEqual([])
  })

  describe('facet counts', () => {
    it('the year facet leaves out its own dimension, so another year is not zeroed (OR)', async () => {
      const f = await facets({ year: '2026', subject: 'UT:Elections', match: 'any' })
      // Picking 2025 instead of 2026 lists HB0002 only; picking 2024 lists nothing in the Elections group.
      expect(f.year['2026']).toBe(1)
      expect(f.year['2025']).toBe(1)
      expect(f.year['2024']).toBe(0)
    })
    it('the year facet leaves out its own dimension under AND', async () => {
      const f = await facets({ year: '2026', tag: 'Clerk' })
      expect(f.year['2026']).toBe(1)
      expect(f.year['2025']).toBe(1)
    })
    it('the session facet leaves out its own dimension, and the others count under the year', async () => {
      const f = await facets({ sessionName: '2026', match: 'any', subject: 'UT:Elections' })
      expect(f.sessionName['RI:2026']).toBe(1)
      expect(f.sessionName['RI:2025']).toBe(1)
    })
    it('another facet counts under the narrowing year (OR)', async () => {
      const f = await facets({ year: '2026', subject: 'UT:Elections', tag: 'Clerk', match: 'any' })
      // The resulting total of picking Clerk when the list is 2026 and (Elections or Clerk)
      expect(f.tag['Clerk']).toBe(2)
      expect(f.subject['UT:Elections']).toBe(2)
    })
    it('a facet reads as the list size when its value is already picked (OR)', async () => {
      const q = { year: '2026', subject: 'UT:Elections', tag: 'Clerk', match: 'any' }
      const f = await facets(q)
      expect(f.tag['Clerk']).toBe((await list(q)).length)
    })
  })
})
