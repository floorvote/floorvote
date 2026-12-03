import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { clearDb, seedBill, seedSession } from '../helpers'
import { runDemoReset } from '../../src/lib/demoReset'
import { DEMO_SEEDS, type DemoSeed } from '../../src/lib/demoSeeds'
import { LM_BILLS } from '../../src/lib/demoSeeds/lakeMichigan/bills'
import { LAKE_MICHIGAN_2026_03_SEED } from '../../src/lib/demoSeeds/lakeMichigan2026'
import { LM26_BILLS } from '../../src/lib/demoSeeds/lakeMichigan2026/bills'
import { BILL_FILTER_DEFS } from '../../../shared/billFilter'

/**
 * The view switcher renders nothing for an instance with no saved views, so a
 * demo without them hides the feature. These tests run a real reset and then ask
 * the API the question a visitor's browser asks: which views exist, and what does
 * each one return?
 *
 * The fixtures stand in for what ingest gives the demo's real bills: the state and
 * the AI-assigned tags. Everything else a view filters on (priority, position,
 * custom fields) is written by the reset itself, so those halves are exercised on
 * the seed's own data. No view uses a subject: an operator can hide subjects
 * for a whole demo tenant, and the seed writes none of its own.
 */
type BillFixture = { externalId: string; state: string; tags: string[] }

// Each Lake Michigan bill carries the one taxonomy theme the seed assigns it.
const LM_FIXTURES: BillFixture[] = LM_BILLS.map(b => ({
  externalId: b.externalId, state: b.jurisdiction, tags: [b.theme],
}))

// The committee view reads referral rows central writes at sync, and the test tenant has none, so each case supplies
// the ones its view needs: bills in WI Assembly Environment (one with it as the current committee, one referred on, one
// of low priority the view's priority filter drops), a Michigan and an
// Illinois bill in other environment committees,
// and a bill in a committee the view skips.
type Referral = { externalId: string; committeeId: string; state: string; name: string; isCurrent: boolean }
const LM_REFERRALS: Referral[] = [
  { externalId: 'legiscan:2006944', committeeId: '4122', state: 'WI', name: 'Assembly Environment', isCurrent: true },
  { externalId: 'legiscan:2006749', committeeId: '4122', state: 'WI', name: 'Assembly Environment', isCurrent: false },
  { externalId: 'legiscan:2029026', committeeId: '5004', state: 'MI', name: 'House Natural Resources And Tourism', isCurrent: true },
  { externalId: 'legiscan:1906052', committeeId: '3958', state: 'IL', name: 'House Energy & Environment', isCurrent: true },
  { externalId: 'legiscan:2052600', committeeId: '4122', state: 'WI', name: 'Assembly Environment', isCurrent: true },
  { externalId: 'legiscan:2041788', committeeId: '9999', state: 'MI', name: 'House Appropriations', isCurrent: true },
]

const LM26_FIXTURES: BillFixture[] = LM26_BILLS.map(b => ({
  externalId: b.externalId, state: b.jurisdiction, tags: [b.theme],
}))

// Where these bills sat on 2026-03-06: two referred on from an environment committee, one of low priority the view
// drops, and the day-old MI HB5674 in a committee the view skips.
const LM26_REFERRALS: Referral[] = [
  { externalId: 'legiscan:2006749', committeeId: '4122', state: 'WI', name: 'Assembly Environment', isCurrent: false },
  { externalId: 'legiscan:2055958', committeeId: '5004', state: 'MI', name: 'House Natural Resources And Tourism', isCurrent: true },
  { externalId: 'legiscan:2041788', committeeId: '5004', state: 'MI', name: 'House Natural Resources And Tourism', isCurrent: true },
  { externalId: 'legiscan:2109237', committeeId: '3958', state: 'IL', name: 'House Energy & Environment', isCurrent: true },
  { externalId: 'legiscan:1906052', committeeId: '3958', state: 'IL', name: 'House Energy & Environment', isCurrent: false },
  { externalId: 'legiscan:2129983', committeeId: '9999', state: 'MI', name: 'House Government Operations', isCurrent: true },
]

// The environment-committees count is 3, not 4: MI HB4427 sits in an environment committee here but is now low
// priority (#942), so the view's priority filter drops it, and MI HB5674, the bill that took its place as high
// priority, is in a Government Operations committee, not an environment one, so it never enters the view.
const CASES: Array<{
  slug: string; seed: DemoSeed; fixtures: BillFixture[]; referrals: Referral[]; expectedTotals: Record<string, number>
}> = [
  {
    slug: 'lake-michigan', seed: DEMO_SEEDS['lake-michigan'], fixtures: LM_FIXTURES, referrals: LM_REFERRALS,
    expectedTotals: {
      'drinking-water-or-contaminants': 8, 'infrastructure-bills-with-no-position': 2,
      'high-priority-in-michigan-and-wisconsin': 5, 'environment-committees-high-and-medium-priority': 3,
    },
  },
  {
    // The dated seed (#1138) keeps the four views, and its priorities and positions are those of 2026-03-06, so the
    // counts differ. The environment-committees count is 4: WI AB131, MI HB5308, IL HB5268, and IL HB1175.
    slug: 'lake-michigan-2026-03', seed: LAKE_MICHIGAN_2026_03_SEED, fixtures: LM26_FIXTURES, referrals: LM26_REFERRALS,
    expectedTotals: {
      'drinking-water-or-contaminants': 10, 'infrastructure-bills-with-no-position': 3,
      'high-priority-in-michigan-and-wisconsin': 3, 'environment-committees-high-and-medium-priority': 4,
    },
  },
]

type ViewDto = { id: string; name: string; query: string; slug: string }

// A fresh session each call: a reset replaces the demo-user row, which takes the
// sessions this test minted with it.
async function demoUserCookie(): Promise<string> {
  return `session=${await seedSession('demo-user')}`
}

async function listViews(): Promise<ViewDto[]> {
  const res = await app.request('/api/views', { headers: { Cookie: await demoUserCookie() } }, env)
  expect(res.status).toBe(200)
  return ((await res.json()) as { views: ViewDto[] }).views
}

async function totalFor(query: string): Promise<number> {
  const res = await app.request(`/api/bills?${query}`, { headers: { Cookie: await demoUserCookie() } }, env)
  expect(res.status, query).toBe(200)
  return ((await res.json()) as { pagination: { total: number } }).pagination.total
}


/** An OR view, split into one query per filter dimension. Null for any view that is
 *  not `match=any` across at least two dimensions: `match=any` over a single
 *  dimension changes nothing, since a dimension's own values are always OR'd. */
function orDimensions(query: string): Array<{ key: string; query: string }> | null {
  const p = new URLSearchParams(query)
  if (p.get('match') !== 'any') return null
  const byKey = new Map<string, string[]>()
  for (const [k, v] of p) {
    if (k === 'match') continue
    byKey.set(k, [...(byKey.get(k) ?? []), v])
  }
  if (byKey.size < 2) return null
  return [...byKey].map(([key, values]) => ({
    key, query: new URLSearchParams(values.map((v): [string, string] => [key, v])).toString(),
  }))
}

async function seedReferrals(referrals: Referral[]) {
  for (const r of referrals) {
    const bill = await env.DB.prepare('SELECT id FROM bills WHERE external_id = ?').bind(r.externalId).first<{ id: string }>()
    await env.DB.prepare(
      'INSERT INTO bill_committees (bill_id, committee_id, state, name, chamber, is_current) VALUES (?, ?, ?, ?, NULL, ?)',
    ).bind(bill!.id, r.committeeId, r.state, r.name, r.isCurrent ? 1 : 0).run()
  }
}

async function seedFixtures(seed: DemoSeed, fixtures: BillFixture[]) {
  for (const [i, f] of fixtures.entries()) {
    await seedBill({
      externalId: f.externalId, billNumber: `B${1000 + i}`, title: `Bill ${i}`,
      state: f.state, tags: f.tags,
    })
  }
  // Every bill the seed's own rows point at must exist, or the reset's guards
  // would no-op and the priority, position, and custom-field views would have
  // nothing to match.
  expect(new Set(fixtures.map(f => f.externalId))).toEqual(new Set(seed.priorities.map(p => p.externalId)))
}

describe.each(CASES)('saved views in the $slug demo seed', ({ seed, fixtures, referrals, expectedTotals }) => {

  beforeEach(async () => {
    await clearDb()
    await seedFixtures(seed, fixtures)
    await seedReferrals(referrals)
    await runDemoReset(env.DB, seed)
  })

  it('creates exactly four views, each with a name and a filter', async () => {
    const views = await listViews()
    expect(views).toHaveLength(4)
    for (const v of views) {
      expect(v.name.trim().length).toBeGreaterThan(0)
      expect(v.query.trim().length).toBeGreaterThan(0)
    }
  })

  it('has at most one OR view, and combines several filters in the others', async () => {
    const views = await listViews()
    const or = views.filter(v => orDimensions(v.query) !== null)
    expect(or).toHaveLength(1)
    // A view that is one subject or one tag shows nothing of what a view is for.
    for (const v of views.filter(v => orDimensions(v.query) === null)) {
      const dims = new Set([...new URLSearchParams(v.query).keys()])
      expect(dims.size, `${v.name} (${v.query}) filters on one dimension`).toBeGreaterThanOrEqual(2)
    }
  })

  it('has a committee view that names environment committees in several states and reads any referral', async () => {
    const view = (await listViews()).find(v => v.slug === 'environment-committees-high-and-medium-priority')!
    const p = new URLSearchParams(view.query)
    expect(view.name).toBe('Environment committees, high and medium priority')
    expect(p.getAll('committee').sort()).toEqual(['1290', '2325', '2551', '3958', '4122', '4774', '5004', '5058'])
    expect(p.getAll('priority')).toEqual(['high', 'medium'])
    expect(p.has('committeeScope')).toBe(false)
    expect(p.has('match')).toBe(false)
    expect(orDimensions(view.query)).toBeNull()
  })

  // An operator can hide subjects for a whole tenant, and the seed writes none,
  // so a subject filter would match nothing a visitor can see.
  it('uses no subject filter in any view', async () => {
    for (const v of await listViews()) {
      expect([...new URLSearchParams(v.query).keys()], `${v.name} (${v.query})`).not.toContain('subject')
    }
  })

  it('writes no subjects of its own', async () => {
    const stored = await env.DB.prepare('SELECT count(*) AS n FROM bill_subjects').first<{ n: number }>()
    expect(stored!.n).toBe(0)
  })

  // The OR operator hides which half carried a result, so each dimension is asked alone.
  it('returns bills from every dimension of the OR view, each on its own', async () => {
    const orViews = (await listViews()).filter(v => orDimensions(v.query) !== null)
    expect(orViews.length).toBeGreaterThanOrEqual(1)
    for (const v of orViews) {
      for (const { key, query } of orDimensions(v.query)!) {
        expect(await totalFor(query), `${v.name}: ${key} alone (${query})`).toBeGreaterThanOrEqual(1)
      }
    }
  })

  it('returns a non-empty subset of the demo\'s bills from every view', async () => {
    const views = await listViews()
    expect(views.length).toBeGreaterThan(0)
    for (const v of views) {
      const total = await totalFor(v.query)
      expect(total, `${v.name} (${v.query})`).toBeGreaterThanOrEqual(1)
      expect(total, `${v.name} returns every bill`).toBeLessThan(fixtures.length)
    }
  })

  // A filter that every bill already passes is decoration: the view would read as
  // combined but be one filter. Dropping any one dimension must widen the result.
  it('has no decorative filter in a combined view', async () => {
    for (const v of (await listViews()).filter(v => orDimensions(v.query) === null)) {
      const p = new URLSearchParams(v.query)
      const total = await totalFor(v.query)
      for (const key of new Set(p.keys())) {
        const without = new URLSearchParams([...p].filter(([k]) => k !== key)).toString()
        expect(await totalFor(without), `${v.name}: dropping ${key} changes nothing`).toBeGreaterThan(total)
      }
    }
  })

  // The counts the seed's comments promise, so a changed priority, position, or
  // custom-field value that quietly empties or floods a view fails here by name.
  it('returns the number of bills the seed says each view does', async () => {
    const got = Object.fromEntries(await Promise.all(
      (await listViews()).map(async v => [v.slug, await totalFor(v.query)] as const),
    ))
    expect(got).toEqual(expectedTotals)
  })

  // One name per filter (#699): a view stores a serialized bill filter, so its keys are the filter's names, a custom
  // field's being `field.<slug>`. An old key (`cf_<slug>`, `q`, `session`) would be ignored, emptying or flooding the view.
  it('writes every view with the bill filter\'s keys', async () => {
    const names = new Set<string>(BILL_FILTER_DEFS.map(d => d.name).filter(n => n !== 'field'))
    for (const v of await listViews()) {
      for (const key of new URLSearchParams(v.query).keys()) {
        expect(names.has(key) || key.startsWith('field.'), `${v.name}: ${key}`).toBe(true)
      }
    }
  })

  it('restores the views on the next reset, whatever happened to them in between', async () => {
    const before = await listViews()
    expect(before).toHaveLength(4)

    // A view deleted, a view rewritten, and a view added by a visitor with admin rights.
    await env.DB.prepare('DELETE FROM saved_views WHERE id = ?').bind(before[0].id).run()
    await env.DB.prepare(`UPDATE saved_views SET query = 'search=nothing' WHERE id = ?`).bind(before[1].id).run()
    await env.DB.prepare(
      `INSERT INTO saved_views (id, name, query, slug, display_order) VALUES ('stray', 'Stray', 'search=x', 'stray', 99)`,
    ).run()

    await runDemoReset(env.DB, seed)
    expect(await listViews()).toEqual(before)
  })

  it('gives views stable ids and slugs across resets, so a bookmark survives', async () => {
    const first = await listViews()
    expect(first).toHaveLength(4)
    await runDemoReset(env.DB, seed)
    await runDemoReset(env.DB, seed)
    expect(await listViews()).toEqual(first)
  })
})
