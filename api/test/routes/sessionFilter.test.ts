import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { app } from '../../src/index'
import { legislativeSessions } from '../../src/db/schema'

// One Session dimension (#1330): `sessionStatus` (current or past), `year` (a year sessions met in), and `sessionName` (a named
// session, `XX:<name>`). Their values OR together, and the dimension as a whole always narrows (#1221). Every value resolves to
// a list of (state, session name) pairs from the instance's session copy and the bills' own sessions.

type Body = { bills: Array<{ billNumber: string }>; pagination: { total: number } }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Facets = any

let token: string
const get = async (path: string, query: Array<[string, string]>) => {
  const res = await app.request(`/api/bills${path}?${new URLSearchParams(query)}`, { headers: { Cookie: `session=${token}` } }, env)
  expect(res.status, `${path}?${new URLSearchParams(query)}`).toBe(200)
  return res.json() as Promise<Body & Facets>
}
const list = async (query: Array<[string, string]>) => ((await get('', [...query, ['pageSize', '200']])).bills).map(b => b.billNumber).sort()
const total = async (query: Array<[string, string]>) => (await get('', query)).pagination.total
const facets = (query: Array<[string, string]>) => get('/facets', query)

const OLD = '2023-2024 Regular Session'
const BIENNIUM = '2025-2026 Regular Session'
const SPECIAL = '2026 First Special Session'
const ANNUAL = '2026 Regular Session'

async function copy(rows: Array<{ state: string; name: string; yearStart: number; yearEnd: number; current: boolean }>) {
  const values = rows.map((r, i) => ({ ...r, sessionId: `${r.state}-${i}`, position: i }))
  // Ten values a row, and D1 binds 100 in a statement.
  for (let i = 0; i < values.length; i += 9) await getDb(env.DB).insert(legislativeSessions).values(values.slice(i, i + 9))
}

// Two jurisdictions. XX meets in two-year sessions and had a special session this cycle; YY meets yearly and has a session of
// the same name as XX's current one, which is past in YY. Two drafts, which belong to no session.
async function seedTwoJurisdictions() {
  await copy([
    { state: 'XX', name: SPECIAL, yearStart: 2026, yearEnd: 2026, current: true },
    { state: 'XX', name: BIENNIUM, yearStart: 2025, yearEnd: 2026, current: true },
    { state: 'XX', name: OLD, yearStart: 2023, yearEnd: 2024, current: false },
    { state: 'YY', name: ANNUAL, yearStart: 2026, yearEnd: 2026, current: true },
    { state: 'YY', name: BIENNIUM, yearStart: 2025, yearEnd: 2026, current: false },
  ])
  await seedBill({ billNumber: 'X1', state: 'XX', session: OLD, yearStart: 2023, yearEnd: 2024, status: 'Passed' })
  await seedBill({ billNumber: 'X2', state: 'XX', session: BIENNIUM, yearStart: 2025, yearEnd: 2026, status: 'Passed' })
  await seedBill({ billNumber: 'X3', state: 'XX', session: SPECIAL, yearStart: 2026, yearEnd: 2026, priority: 'high' })
  await seedBill({ billNumber: 'Y1', state: 'YY', session: ANNUAL, yearStart: 2026, yearEnd: 2026, status: 'Passed' })
  await seedBill({ billNumber: 'Y2', state: 'YY', session: BIENNIUM, yearStart: 2025, yearEnd: 2026 })
  await seedBill({ billNumber: 'D1', state: 'XX', session: '', yearStart: 2026, yearEnd: 2026, isDraft: true })
  await seedBill({ billNumber: 'D2', state: 'YY', session: '', yearStart: 2024, yearEnd: 2024, isDraft: true })
}
const ALL = ['D1', 'D2', 'X1', 'X2', 'X3', 'Y1', 'Y2']

describe('the Session filter', () => {
  beforeAll(async () => {
    await clearDb()
    token = await seedSession(await seedUser())
    await seedTwoJurisdictions()
  })

  describe('current and past', () => {
    it('lists the bills of current sessions and the drafts for sessionStatus=current', async () => {
      expect(await list([['sessionStatus', 'current']])).toEqual(['D1', 'D2', 'X2', 'X3', 'Y1'])
    })
    it('lists the rest for sessionStatus=past', async () => {
      expect(await list([['sessionStatus', 'past']])).toEqual(['X1', 'Y2'])
    })
    it('lists everything with both picked', async () => {
      expect(await list([['sessionStatus', 'current'], ['sessionStatus', 'past']])).toEqual(ALL)
    })
    it('ignores a value that is neither', async () => {
      expect(await list([['sessionStatus', 'active']])).toEqual(ALL)
    })
  })

  describe('a year sessions met in', () => {
    it('lists a two-year session that met that year and a one-year session of it, not a session of other years', async () => {
      expect(await list([['year', '2026']])).toEqual(['D1', 'X2', 'X3', 'Y1', 'Y2'])
    })
    it('matches the first year of a two-year session too', async () => {
      expect(await list([['year', '2025']])).toEqual(['X2', 'Y2'])
    })
    it('matches a draft by its own year', async () => {
      expect(await list([['year', '2024']])).toEqual(['D2', 'X1'])
    })
    it('ORs two years together', async () => {
      expect(await list([['year', '2024'], ['year', '2025']])).toEqual(['D2', 'X1', 'X2', 'Y2'])
    })
  })

  describe('a named session', () => {
    it('lists that session\'s bills only in the jurisdiction it names', async () => {
      expect(await list([['sessionName', `XX:${BIENNIUM}`]])).toEqual(['X2'])
      expect(await list([['sessionName', `YY:${BIENNIUM}`]])).toEqual(['Y2'])
    })
    it('matches an unqualified name in every jurisdiction', async () => {
      expect(await list([['sessionName', BIENNIUM]])).toEqual(['X2', 'Y2'])
    })
  })

  describe('one dimension', () => {
    it('ORs values across the three keys: Current plus one past named session lists both', async () => {
      expect(await list([['sessionStatus', 'current'], ['sessionName', `YY:${BIENNIUM}`]])).toEqual(['D1', 'D2', 'X2', 'X3', 'Y1', 'Y2'])
      expect(await list([['sessionStatus', 'past'], ['year', '2024']])).toEqual(['D2', 'X1', 'Y2'])
    })
    for (const match of ['all', 'any'] as const) {
      it(`ANDs with every other filter under match=${match}`, async () => {
        const m: Array<[string, string]> = match === 'any' ? [['match', 'any']] : []
        expect(await list([['sessionStatus', 'current'], ['status', 'Passed'], ...m])).toEqual(['X2', 'Y1'])
        expect(await list([['sessionStatus', 'past'], ['status', 'Passed'], ...m])).toEqual(['X1'])
        expect(await list([['year', '2026'], ['sessionName', `XX:${OLD}`], ['status', 'Passed'], ...m])).toEqual(['X1', 'X2', 'Y1'])
      })
    }
    it('ANDs with the other facts the operator ORs, under match=any', async () => {
      expect(await list([['sessionStatus', 'current'], ['status', 'Passed'], ['priority', 'high'], ['match', 'any']])).toEqual(['X2', 'X3', 'Y1'])
    })
  })

  describe('facet counts', () => {
    // Each value of the dimension promises the list's total with that value picked and the rest of the dimension dropped.
    const VALUES = (f: Facets): Array<[string, string, number]> => [
      ...Object.entries(f.sessionStatus as Record<string, number>).map(([v, n]): [string, string, number] => ['sessionStatus', v, n]),
      ...Object.entries(f.year as Record<string, number>).map(([v, n]): [string, string, number] => ['year', v, n]),
      ...Object.entries(f.sessionName as Record<string, number>).map(([v, n]): [string, string, number] => ['sessionName', v, n]),
    ]
    const SESSION_KEYS = new Set(['sessionStatus', 'year', 'sessionName'])
    for (const query of [
      [] as Array<[string, string]>,
      [['status', 'Passed']],
      [['sessionStatus', 'current']],
      [['sessionStatus', 'current'], ['status', 'Passed']],
      [['year', '2026'], ['status', 'Passed'], ['priority', 'high'], ['match', 'any']],
      [['sessionName', `XX:${OLD}`], ['sessionStatus', 'current'], ['status', 'Passed'], ['match', 'any']],
    ] as Array<Array<[string, string]>>) {
      it(`counts each value as the list totals it, leaving out the Session dimension's own picks: ${new URLSearchParams(query)}`, async () => {
        const f = await facets(query)
        const rest = query.filter(([k]) => !SESSION_KEYS.has(k))
        const values = VALUES(f)
        expect(values.length).toBeGreaterThan(5)
        for (const [key, value, n] of values) expect(n, `${key}=${value}`).toBe(await total([...rest, [key, value]]))
      })
    }
    it('gives counts for Current, Past, each year met in, and each named session, with its state and whether it is current', async () => {
      const f = await facets([])
      expect(f.sessionStatus).toEqual({ current: 5, past: 2 })
      expect(f.year).toEqual({ 2023: 1, 2024: 2, 2025: 2, 2026: 5 })
      expect(f.sessionName).toEqual({ [`XX:${OLD}`]: 1, [`XX:${BIENNIUM}`]: 1, [`XX:${SPECIAL}`]: 1, [`YY:${ANNUAL}`]: 1, [`YY:${BIENNIUM}`]: 1 })
      // The years come from the instance's session copy (#1332).
      expect(f.sessionInfo[`XX:${BIENNIUM}`]).toEqual({ state: 'XX', name: BIENNIUM, current: true, yearStart: 2025, yearEnd: 2026 })
      expect(f.sessionInfo[`YY:${BIENNIUM}`]).toEqual({ state: 'YY', name: BIENNIUM, current: false, yearStart: 2025, yearEnd: 2026 })
      expect(f.sessionInfo[`XX:${OLD}`]).toEqual({ state: 'XX', name: OLD, current: false, yearStart: 2023, yearEnd: 2024 })
      expect(f.sessionInfo[`XX:${SPECIAL}`]).toMatchObject({ yearStart: 2026, yearEnd: 2026 })
    })
    it('lets a facets request name the new filter in only', async () => {
      const f = await facets([['only', 'sessionStatus']])
      expect(f.sessionStatus).toEqual({ current: 5, past: 2 })
    })
  })
})

describe('the Session filter with no session copy', () => {
  const thisYear = new Date().getUTCFullYear()
  beforeEach(async () => {
    await clearDb()
    token = await seedSession(await seedUser())
    await seedBill({ billNumber: 'N1', state: 'XX', session: 'Ended', yearStart: thisYear - 2, yearEnd: thisYear - 1 })
    await seedBill({ billNumber: 'N2', state: 'XX', session: 'Running', yearStart: thisYear - 1, yearEnd: thisYear })
    await seedBill({ billNumber: 'N3', state: 'YY', session: 'Next', yearStart: thisYear + 1, yearEnd: thisYear + 2 })
    await seedBill({ billNumber: 'N4', state: 'YY', session: '', yearStart: thisYear - 3, yearEnd: thisYear - 3, isDraft: true })
  })
  it('counts a session current when it ends this year or later, and drafts as current', async () => {
    expect(await list([['sessionStatus', 'current']])).toEqual(['N2', 'N3', 'N4'])
    expect(await list([['sessionStatus', 'past']])).toEqual(['N1'])
  })
  it('matches a year by the bills\' own session years', async () => {
    expect(await list([['year', String(thisYear - 1)]])).toEqual(['N1', 'N2'])
  })
  it('falls back the same way for a jurisdiction the copy does not list', async () => {
    await copy([{ state: 'XX', name: 'Ended', yearStart: thisYear - 2, yearEnd: thisYear - 1, current: false }, { state: 'XX', name: 'Running', yearStart: thisYear - 1, yearEnd: thisYear, current: true }])
    expect(await list([['sessionStatus', 'current']])).toEqual(['N2', 'N3', 'N4'])
    expect((await facets([])).sessionStatus).toEqual({ current: 3, past: 1 })
  })
  it('counts as the list does', async () => {
    const f = await facets([])
    expect(f.sessionStatus).toEqual({ current: 3, past: 1 })
    expect(f.year[String(thisYear - 1)]).toBe(2)
  })
})

// A session the copy does not list, in a state the copy covers: a provider cutover, or a session central renamed or dropped while
// the bills keep their old name. Its bills fall back on their own years, as the sort does (`sessionYearTier`), so Current plus
// Past is every bill.
describe('a session the copy does not list, in a state it covers', () => {
  const thisYear = new Date().getUTCFullYear()
  beforeAll(async () => {
    await clearDb()
    token = await seedSession(await seedUser())
    await copy([{ state: 'XX', name: 'Listed', yearStart: thisYear, yearEnd: thisYear, current: true }])
    await seedBill({ billNumber: 'Z1', state: 'XX', session: 'Listed', yearStart: thisYear, yearEnd: thisYear })
    await seedBill({ billNumber: 'Z2', state: 'XX', session: 'Old name', yearStart: thisYear - 3, yearEnd: thisYear - 2, status: 'Passed' })
    await seedBill({ billNumber: 'Z3', state: 'XX', session: 'New name', yearStart: thisYear - 1, yearEnd: thisYear, status: 'Passed' })
    // The copy's name in a state whose copy does not list it.
    await seedBill({ billNumber: 'Z4', state: 'YY', session: 'Listed', yearStart: thisYear - 4, yearEnd: thisYear - 4 })
  })
  it('counts it current when it ends this year or later, and past otherwise', async () => {
    expect(await list([['sessionStatus', 'current']])).toEqual(['Z1', 'Z3'])
    expect(await list([['sessionStatus', 'past']])).toEqual(['Z2', 'Z4'])
  })
  it('matches the years its bills met in', async () => {
    expect(await list([['year', String(thisYear - 3)]])).toEqual(['Z2'])
    expect(await list([['year', String(thisYear - 1)]])).toEqual(['Z3'])
    expect(await list([['year', String(thisYear - 4)]])).toEqual(['Z4'])
  })
  it('counts Current plus Past as every bill, each as the list totals it', async () => {
    const f = await facets([])
    expect(f.sessionStatus).toEqual({ current: 2, past: 2 })
    expect(f.sessionStatus.current + f.sessionStatus.past).toBe(await total([]))
    for (const [key, counts] of [['sessionStatus', f.sessionStatus], ['year', f.year]] as Array<[string, Record<string, number>]>) {
      for (const [value, n] of Object.entries(counts)) expect(n, `${key}=${value}`).toBe(await total([[key, value]]))
    }
    const passed = await facets([['status', 'Passed']])
    expect(passed.sessionStatus).toEqual({ current: 1, past: 1 })
    // A session the copy does not list has no years to give: the bills' own years fill the catalog, not the menu's order (#1332).
    expect(passed.sessionInfo[`XX:Old name`]).toEqual({ state: 'XX', name: 'Old name', current: false, yearStart: null, yearEnd: null })
  })
})

// With no copy, a session is current as the sort's fallback says: its end year at or after this year, a missing end year
// counting as none (`COALESCE(year_end, 0)`). Its years for a year pick still run from its start year.
describe('a session with no end year and no copy', () => {
  const thisYear = new Date().getUTCFullYear()
  beforeAll(async () => {
    await clearDb()
    token = await seedSession(await seedUser())
    await seedBill({ billNumber: 'E1', state: 'XX', session: 'Open-ended', yearStart: thisYear, yearEnd: null })
  })
  it('is past, as the sort counts it', async () => {
    expect(await list([['sessionStatus', 'past']])).toEqual(['E1'])
    expect(await list([['sessionStatus', 'current']])).toEqual([])
    expect((await facets([])).sessionStatus).toEqual({ current: 0, past: 1 })
  })
  it('still matches its start year', async () => {
    expect(await list([['year', String(thisYear)]])).toEqual(['E1'])
  })
})

describe('a Current filter over more than 100 sessions', () => {
  beforeAll(async () => {
    await clearDb()
    token = await seedSession(await seedUser())
    // 120 sessions in 50 jurisdictions, each with a bill: more pairs than D1 binds in one statement.
    const code = (n: number) => String.fromCharCode(65 + Math.floor(n / 26)) + String.fromCharCode(65 + (n % 26))
    const rows = Array.from({ length: 120 }, (_, i) => ({ state: code(i % 50), name: `Session ${i}`, yearStart: 2026, yearEnd: 2026, current: i % 3 !== 0 }))
    await copy(rows)
    for (const r of rows) await seedBill({ billNumber: `B${r.name.slice(8)}`, state: r.state, session: r.name, yearStart: 2026, yearEnd: 2026, status: 'Passed' })
  })

  async function boundValues(path: string, query: Array<[string, string]>): Promise<{ bound: number[]; body: Body & Facets }> {
    const seen: number[] = []
    const realPrepare = env.DB.prepare.bind(env.DB)
    const spy = vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
      const stmt = realPrepare(sql)
      const realBind = stmt.bind.bind(stmt)
      stmt.bind = ((...args: unknown[]) => { seen.push(args.length); return realBind(...args) }) as typeof stmt.bind
      return stmt
    })
    let body: Body & Facets
    try { body = await get(path, query) } finally { spy.mockRestore() }
    return { bound: seen, body: body! }
  }

  for (const [query, listed] of [
    [[['sessionStatus', 'current']], 80],
    [[['sessionStatus', 'current'], ['status', 'Passed'], ['match', 'any']], 80],
    [[['sessionStatus', 'past'], ['sessionName', 'AB:Session 1']], 41],
  ] as Array<[Array<[string, string]>, number]>) {
    it(`runs the list and the facets binding no more than D1's 100 values: ${new URLSearchParams(query)}`, async () => {
      const onList = await boundValues('', query)
      expect(onList.body.pagination.total).toBe(listed)
      const onFacets = await boundValues('/facets', query)
      expect(onFacets.body.sessionStatus).toEqual({ current: 80, past: 40 })
      for (const { bound } of [onList, onFacets]) {
        expect(bound.length).toBeGreaterThan(0)
        expect(Math.max(...bound)).toBeLessThanOrEqual(100)
      }
    })
  }
  // A row value tested where its result may be NULL (inside the COALESCE the cube's and the counts' conditions are written in)
  // makes SQLite scan the whole pair list for each bill, to tell false from NULL: a Past menu read the list once a bill.
  // Each statement of a request must read about its own tables' rows, not bills x pairs.
  describe('reads each pair list once a statement', () => {
    beforeAll(async () => {
      const ids = (await env.DB.prepare('SELECT id, state FROM bills').all<{ id: string; state: string }>()).results
      for (let i = 0; i < ids.length; i += 30) {
        await env.DB.batch(ids.slice(i, i + 30).map(b => env.DB.prepare('INSERT INTO bill_subjects (bill_id, subject_name, state) VALUES (?, ?, ?)').bind(b.id, 'Taxes', b.state)))
      }
    })
    async function rowsRead(path: string, query: Array<[string, string]>): Promise<Array<{ rows: number; sql: string }>> {
      const seen: Array<{ sql: string; params: unknown[] }> = []
      const realPrepare = env.DB.prepare.bind(env.DB)
      const spy = vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
        const stmt = realPrepare(sql)
        const realBind = stmt.bind.bind(stmt)
        stmt.bind = ((...args: unknown[]) => { seen.push({ sql, params: args }); return realBind(...args) }) as typeof stmt.bind
        return stmt
      })
      try { await get(path, query) } finally { spy.mockRestore() }
      const out: Array<{ rows: number; sql: string }> = []
      for (const s of seen.filter(s => /^\s*(SELECT|WITH)\b/i.test(s.sql))) {
        const res = await env.DB.prepare(s.sql).bind(...s.params).all()
        out.push({ rows: Number(res.meta.rows_read), sql: s.sql.replace(/\s+/g, ' ').slice(0, 140) })
      }
      return out
    }
    for (const query of [[['sessionStatus', 'past']], [['sessionStatus', 'current']], [['year', '2026']], [['sessionStatus', 'past'], ['status', 'Passed'], ['match', 'any']]] as Array<Array<[string, string]>>) {
      for (const path of ['', '/facets?omit=subject%2Ccommittee&', '/facets?only=subject%2Ccommittee&']) {
        it(`${path || 'list'} ${new URLSearchParams(query)}`, async () => {
          const [p, extra] = path.split('?')
          const statements = await rowsRead(p, [...query, ...(extra ? [...new URLSearchParams(extra)] as Array<[string, string]> : [])])
          expect(statements.length).toBeGreaterThan(0)
          // 120 bills and 120 subjects: a statement that read the pair list for each bill reads thousands.
          expect(statements.filter(s => s.rows > 1500).map(s => `${s.rows}: ${s.sql}`)).toEqual([])
        })
      }
    }
  })

  it('lists the current sessions\' bills', async () => {
    expect(await total([['sessionStatus', 'current']])).toBe(80)
    expect(await total([['sessionStatus', 'past']])).toBe(40)
  })
})
