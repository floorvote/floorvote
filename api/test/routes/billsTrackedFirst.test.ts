import { describe, it, expect, beforeEach } from 'vitest'
import { SELF } from 'cloudflare:test'
import { env } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { pageOfGroups } from '../../src/routes/billsApi/groupList'
import { officialPositions } from '../../src/db/schema'

describe('Tracked-first query optimization', () => {
  let token: string

  beforeEach(async () => {
    await clearDb()
    const userId = await seedUser({ role: 'member' })
    token = await seedSession(userId)
  })

  async function fetchBills(qs = ''): Promise<{ bills: Array<{ id: string; billNumber: string }>; pagination: { total: number; page: number; totalPages: number } }> {
    const res = await SELF.fetch(`http://localhost/api/bills?${qs}`, {
      headers: { Cookie: `session=${token}` },
    })
    return res.json() as any
  }

  it('default sort returns tracked bills before untracked (fast path)', async () => {
    const cy = new Date().getUTCFullYear()
    await seedBill({ billNumber: 'TRACKED-1', matchType: 'keyword', priority: 'high', yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'TRACKED-2', matchType: 'manual', priority: 'low', yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'STUB-1', matchType: null, yearStart: cy, yearEnd: cy })

    const data = await fetchBills()
    expect(data.pagination.total).toBe(3)
    const numbers = data.bills.map(b => b.billNumber)
    expect(numbers.indexOf('TRACKED-1')).toBeLessThan(numbers.indexOf('STUB-1'))
    expect(numbers.indexOf('TRACKED-2')).toBeLessThan(numbers.indexOf('STUB-1'))
  })

  it('priority desc uses fast path when page is within tracked territory', async () => {
    const cy = new Date().getUTCFullYear()
    await seedBill({ billNumber: 'HIGH', matchType: 'keyword', priority: 'high', yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'MED', matchType: 'keyword', priority: 'medium', yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'STUB', matchType: null, yearStart: cy, yearEnd: cy })

    const data = await fetchBills('sort=priority&dir=desc&pageSize=2')
    expect(data.pagination.total).toBe(3)
    expect(data.bills).toHaveLength(2)
    expect(data.bills.every(b => b.billNumber !== 'STUB')).toBe(true)
  })

  it('non-optimizable sort returns all bills in correct order', async () => {
    await seedBill({ billNumber: 'A100', matchType: 'keyword', status: 'Passed' })
    await seedBill({ billNumber: 'B200', matchType: null, status: 'Introduced' })

    const data = await fetchBills('sort=bill&dir=asc')
    expect(data.pagination.total).toBe(2)
    expect(data.bills[0].billNumber).toBe('A100')
    expect(data.bills[1].billNumber).toBe('B200')
  })

  it.each(['default', 'priority', 'relevance'])('paginates %s in the same order as a single page', async sort => {
    const cy = new Date().getUTCFullYear()
    await seedBill({ billNumber: 'T1', matchType: 'keyword', priority: 'high', relevanceScore: 9, yearEnd: cy })
    await seedBill({ billNumber: 'T2', matchType: 'manual', yearEnd: cy - 1 })
    await seedBill({ billNumber: 'S1', matchType: null, yearEnd: cy })
    const query = 'sort=' + sort + '&dir=desc'
    const whole = await fetchBills(query + '&pageSize=3')
    const first = await fetchBills(query + '&pageSize=2')
    const second = await fetchBills(query + '&pageSize=2&page=2')
    expect(whole.bills.map(b => b.billNumber)).toEqual(['T1', 'S1', 'T2'])
    expect([...first.bills, ...second.bills].map(b => b.id)).toEqual(whole.bills.map(b => b.id))
  })

  it.each(['default', 'priority', 'relevance'])('respects retained values on an untracked bill for %s', async sort => {
    const yearEnd = new Date().getUTCFullYear()
    await seedBill({ billNumber: 'T', matchType: 'manual', priority: 'low', relevanceScore: 3, yearEnd })
    await seedBill({ billNumber: 'S', matchType: null, priority: 'high', relevanceScore: 8, yearEnd })
    const page = await fetchBills('sort=' + sort + '&dir=desc&pageSize=1')
    expect(page.bills.map(b => b.billNumber)).toEqual(['S'])
  })

  // pageOfGroups with `tracked` is the fast path alone: it returns the page when the shortcut is
  // proven safe and nothing when the route must fall back to the full query.
  const fastPage = (limit: number) => pageOfGroups(getDb(env.DB), {
    filter: undefined, tracked: true, col: 'priority', dir: 'desc', search: undefined, limit, offset: 0,
  })

  it('priority desc takes the fast path when no bill has a priority and the tracked bills outrank the rest by score', async () => {
    const cy = new Date().getUTCFullYear()
    await seedBill({ billNumber: 'T1', matchType: 'keyword', relevanceScore: 9, yearEnd: cy })
    await seedBill({ billNumber: 'T2', matchType: 'keyword', relevanceScore: 7, yearEnd: cy })
    await seedBill({ billNumber: 'S1', matchType: null, yearEnd: cy })
    expect(await fastPage(2)).toHaveLength(2)
    const whole = await fetchBills('sort=priority&dir=desc&pageSize=3')
    const first = await fetchBills('sort=priority&dir=desc&pageSize=2')
    const second = await fetchBills('sort=priority&dir=desc&pageSize=2&page=2')
    expect(whole.bills.map(b => b.billNumber)).toEqual(['T1', 'T2', 'S1'])
    expect([...first.bills, ...second.bills].map(b => b.id)).toEqual(whole.bills.map(b => b.id))
  })

  it('priority desc falls back when an untracked bill keeps a score the unprioritized last row lacks', async () => {
    const cy = new Date().getUTCFullYear()
    await seedBill({ billNumber: 'T1', matchType: 'keyword', relevanceScore: 3, yearEnd: cy })
    await seedBill({ billNumber: 'T2', matchType: 'keyword', relevanceScore: 2, yearEnd: cy })
    await seedBill({ billNumber: 'S', matchType: null, relevanceScore: 8, yearEnd: cy })
    expect(await fastPage(2)).toEqual([])
    const page = await fetchBills('sort=priority&dir=desc&pageSize=2')
    expect(page.bills.map(b => b.billNumber)).toEqual(['S', 'T1'])
  })

  it('priority desc falls back when an untracked bill has an official position', async () => {
    const cy = new Date().getUTCFullYear()
    const adminId = await seedUser({ role: 'admin' })
    await seedBill({ billNumber: 'T1', matchType: 'keyword', relevanceScore: 3, yearEnd: cy })
    await seedBill({ billNumber: 'T2', matchType: 'keyword', relevanceScore: 2, yearEnd: cy })
    const withPos = await seedBill({ billNumber: 'S', matchType: null, yearEnd: cy })
    await getDb(env.DB).insert(officialPositions).values({ id: crypto.randomUUID(), billId: withPos, position: 'Support', setBy: adminId })
    expect(await fastPage(2)).toEqual([])
    const page = await fetchBills('sort=priority&dir=desc&pageSize=2')
    expect(page.bills.map(b => b.billNumber)).toEqual(['S', 'T1'])
  })

  it('boundary page falls back to normal path', async () => {
    const cy = new Date().getUTCFullYear()
    // 3 tracked + 2 stubs, pageSize=2 → page 2 spans the boundary
    await seedBill({ billNumber: 'T1', matchType: 'keyword', priority: 'high', yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'T2', matchType: 'keyword', priority: 'medium', yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'T3', matchType: 'keyword', priority: 'low', yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'S1', matchType: null, yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'S2', matchType: null, yearStart: cy, yearEnd: cy })

    const page2 = await fetchBills('pageSize=2&page=2')
    expect(page2.pagination.total).toBe(5)
    expect(page2.bills).toHaveLength(2)
    // No duplicates with page 1
    const page1 = await fetchBills('pageSize=2&page=1')
    const page1Ids = page1.bills.map(b => b.id)
    const page2Ids = page2.bills.map(b => b.id)
    expect(page1Ids.filter(id => page2Ids.includes(id))).toHaveLength(0)
  })

  it('search with few tracked matches falls back to normal path', async () => {
    await seedBill({ billNumber: 'HB 100', title: 'Election Reform', matchType: 'keyword' })
    await seedBill({ billNumber: 'HB 200', title: 'Election Procedures', matchType: null })

    const data = await fetchBills('search=Election')
    expect(data.pagination.total).toBe(2)
    expect(data.bills).toHaveLength(2)
  })

  it('relevance desc uses fast path', async () => {
    const cy = new Date().getUTCFullYear()
    await seedBill({ billNumber: 'REL-HIGH', matchType: 'keyword', relevanceScore: 9, yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'REL-LOW', matchType: 'keyword', relevanceScore: 3, yearStart: cy, yearEnd: cy })
    await seedBill({ billNumber: 'STUB', matchType: null, yearStart: cy, yearEnd: cy })

    const data = await fetchBills('sort=relevance&dir=desc')
    expect(data.pagination.total).toBe(3)
    expect(data.bills[0].billNumber).toBe('REL-HIGH')
  })
})

describe('Facets always reflect all bills', () => {
  let token: string

  beforeEach(async () => {
    await clearDb()
    const userId = await seedUser({ role: 'member' })
    token = await seedSession(userId)
  })

  it('facet counts include both tracked and untracked bills', async () => {
    await seedBill({ billNumber: 'HB 1', matchType: 'keyword', status: 'Passed', priority: 'high' })
    await seedBill({ billNumber: 'HB 2', matchType: null, status: 'Passed' })
    await seedBill({ billNumber: 'HB 3', matchType: null, status: 'Introduced' })

    const res = await SELF.fetch('http://localhost/api/bills/facets', {
      headers: { Cookie: `session=${token}` },
    })
    const facets = await res.json() as Record<string, Record<string, number>>
    const passedCount = facets.status?.['Passed'] ?? 0
    expect(passedCount).toBe(2)
  })
})
