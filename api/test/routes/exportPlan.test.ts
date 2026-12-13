import { describe, it, expect, vi, beforeAll } from 'vitest'
import { env, SELF } from 'cloudflare:test'
import { clearDb, seedUser, seedSession } from '../helpers'

// The admin export reads every table a page at a time. On a large instance a page that
// rescanned its table, or recomputed the set of meaningful bills before it started, kept D1 busy for a third of a
// second a page and, with the client asking back to back, tripped D1's overload guard (error 7429), which fails
// every query on the database for a few seconds. Like billsFacetsPlan.test.ts, this reads the query plans of the
// SQL the route really prepares, on planner statistics like a large instance's: mostly untracked stubs, a few
// percent meaningful, a few texts a bill.

type Stmt = { sql: string; params: unknown[] }

describe('GET /admin/export/:table query plans', () => {
  let cookie: string

  async function statementsFor(path: string): Promise<Stmt[]> {
    const seen: Stmt[] = []
    const realPrepare = env.DB.prepare.bind(env.DB)
    const spy = vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
      const stmt = realPrepare(sql)
      const realBind = stmt.bind.bind(stmt)
      stmt.bind = ((...args: unknown[]) => { seen.push({ sql, params: args }); return realBind(...args) }) as typeof stmt.bind
      return stmt
    })
    const res = await SELF.fetch(`https://x/api/admin/export/${path}`, { headers: { Cookie: cookie } })
    spy.mockRestore()
    expect(res.status).toBe(200)
    return seen
  }
  async function plan(stmt: Stmt): Promise<string> {
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${stmt.sql}`).bind(...stmt.params).all<{ detail: string }>()
    return results.map(r => r.detail).join('\n')
  }
  async function plansFor(path: string, from: RegExp): Promise<{ sql: string; plan: string }[]> {
    const out: { sql: string; plan: string }[] = []
    for (const s of await statementsFor(path)) if (from.test(s.sql)) out.push({ sql: s.sql, plan: await plan(s) })
    return out
  }
  // A full read of a table, not of an index.
  const TABLE_SCAN = /SCAN (bills|bill_texts|user_roles|bill_custom_field_values|calendar_event_bills|bill_group_overrides|companion_suggestion_dismissals)\b(?! USING)/

  beforeAll(async () => {
    await clearDb()
    const userId = await seedUser({ role: 'admin' })
    cookie = `session=${await seedSession(userId)}`
    // 30,000 bills, one in 30 tracked, three texts each.
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30000)
        INSERT INTO bills (id, bill_number, title, state, status, session, year_start, year_end, tags, match_type)
        SELECT 'bill' || printf('%05d', i), 'HB ' || i, 'Title ' || i, 'NJ', 'Introduced', 's1', 2024, 2025, '[]',
          CASE WHEN i % 30 = 0 THEN 'keyword' END FROM n`),
      env.DB.prepare(`WITH RECURSIVE k(j) AS (SELECT 1 UNION ALL SELECT j + 1 FROM k WHERE j < 3)
        INSERT INTO bill_texts (id, bill_id, doc_id, type, date)
        SELECT 't' || b.id || '-' || k.j, b.id, 'doc-' || b.id || '-' || k.j, 'Introduced', '2025-01-01' FROM bills b, k`),
      env.DB.prepare(`INSERT INTO custom_field_definitions (id, name, slug, type, options, multiple) VALUES ('f1', 'Tracking', 'tracking', 'binary', NULL, 0)`),
      env.DB.prepare(`INSERT INTO bill_custom_field_values (bill_id, field_id, value, set_by) SELECT id, 'f1', '1', '${userId}' FROM bills WHERE substr(id, 5) % 30 = 0`),
      env.DB.prepare('ANALYZE'),
    ])
  })

  it('pages billTexts from the bills index and the texts by bill, never scanning bills or texts', async () => {
    for (const qs of ['limit=500', 'limit=500&cursor=bill10000']) {
      const texts = (await plansFor(`billTexts?${qs}`, /bill_texts/i)).filter(p => /^with /i.test(p.sql))
      expect(texts.length, `no billTexts page statement for "${qs}"`).toBeGreaterThan(0)
      for (const p of texts) {
        expect(p.plan, `${p.sql}\n${p.plan}`).not.toMatch(TABLE_SCAN)
        expect(p.plan, `${p.sql}\n${p.plan}`).toMatch(/SEARCH bill_texts USING (COVERING )?INDEX idx_bill_texts_\w+ \(bill_id=\?\)/)
        // The meaningful set is not recomputed over every bill for every text: the planner never starts from a scan of
        // bills with a sort of all the texts after it.
        expect(p.plan, `${p.sql}\n${p.plan}`).not.toMatch(/SCAN bills(?! USING)/)
      }
    }
  })

  it('bounds the sort of a billTexts page to the page, not all the texts', async () => {
    const texts = (await plansFor('billTexts?limit=500&cursor=bill10000', /bill_texts/i)).filter(p => /^with /i.test(p.sql))
    for (const p of texts) {
      // The page's bills come out of a LIMITed read of the bills key, in key order, so the output is ordered by that
      // read and only the texts within one bill are sorted (SQLite's "LAST TERM OF ORDER BY"). A sort of every text
      // on the page, or of the table, would be a plain "TEMP B-TREE FOR ORDER BY".
      expect(p.plan, p.plan).toMatch(/(SEARCH|SCAN) bills USING INDEX/)
      expect(p.plan, p.plan).not.toMatch(/TEMP B-TREE FOR ORDER BY/)
    }
  })

  // Every composite-key table the export pages by its key pair (COMPOSITE_KEYS in exportApi.ts), with its key columns.
  it.each([
    ['calendarEventBills', 'calendar_event_bills'],
    ['billCustomFieldValues', 'bill_custom_field_values'],
    ['userRoles', 'user_roles'],
    ['billGroupOverrides', 'bill_group_overrides'],
    ['companionSuggestionDismissals', 'companion_suggestion_dismissals'],
  ])('pages %s from its key index, with no sort of the table', async (route, sqlTable) => {
    const cursor = encodeURIComponent(`bill00030${String.fromCharCode(0)}f1`)
    for (const qs of ['limit=500', `limit=500&cursor=${cursor}`]) {
      const rows = (await plansFor(`${route}?${qs}`, new RegExp(sqlTable, 'i'))).filter(p => /^select/i.test(p.sql))
      expect(rows.length, `no page statement for "${qs}"`).toBeGreaterThan(0)
      for (const p of rows) {
        expect(p.plan, `${p.sql}\n${p.plan}`).not.toMatch(TABLE_SCAN)
        expect(p.plan, `${p.sql}\n${p.plan}`).not.toMatch(/TEMP B-TREE/)
      }
    }
  })
})
