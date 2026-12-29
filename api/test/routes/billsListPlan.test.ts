import { describe, it, expect, vi, beforeAll } from 'vitest'
import { env, SELF } from 'cloudflare:test'
import { clearDb, seedUser, seedSession } from '../helpers'

// Performance is a requirement of the grouped bill list (#379): it has to stay
// at the level it had before groups, on the largest instance (about 93,000
// bills, of which about 2,900 are tracked). This reads the query plans of the
// SQL the list route really prepares, as a request, on planner statistics like
// that instance's: mostly untracked stubs, a thousand tracked bills, a quarter
// of all bills in companion groups, a handful with a priority or a position.
// The plans must keep using the indexes the old list used, and reach a
// group's other bills only through the group key index.

type Stmt = { sql: string; params: unknown[] }

describe('GET /bills query plans', () => {
  let cookie: string

  // The statements one list request prepares, in order, with their bound values.
  async function statementsFor(qs: string): Promise<Stmt[]> {
    const seen: Stmt[] = []
    const realPrepare = env.DB.prepare.bind(env.DB)
    const spy = vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
      const stmt = realPrepare(sql)
      const realBind = stmt.bind.bind(stmt)
      stmt.bind = ((...args: unknown[]) => { seen.push({ sql, params: args }); return realBind(...args) }) as typeof stmt.bind
      return stmt
    })
    const res = await SELF.fetch(`https://x/api/bills?${qs}`, { headers: { Cookie: cookie } })
    spy.mockRestore()
    expect(res.status).toBe(200)
    return seen
  }
  async function plan(stmt: Stmt): Promise<string> {
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${stmt.sql}`).bind(...stmt.params).all<{ detail: string }>()
    return results.map(r => r.detail).join('\n')
  }
  type Planned = { sql: string; plan: string }
  // The statements that count the list or select its page: the ones that name a bill under an alias, which no other read of bills does.
  async function listPlans(qs: string): Promise<Planned[]> {
    const planned: Planned[] = []
    for (const s of await statementsFor(qs)) {
      if (/ bills (m|c)\b/.test(s.sql)) planned.push({ sql: s.sql, plan: await plan(s) })
    }
    return planned
  }
  function pageOf(plans: Planned[]): Planned {
    const page = plans.find(p => /SELECT gk FROM/.test(p.sql) || (/ORDER BY/.test(p.sql) && /LIMIT/.test(p.sql)))
    expect(page, 'the list prepared no group page statement').toBeDefined()
    return page!
  }
  const countsOf = (plans: Planned[]) => plans.filter(p => /^SELECT COUNT/.test(p.sql.trim()))
  // A full read of a table, not of an index: the plans below may scan an index in order, but never a table.
  const NO_TABLE_SCAN = /SCAN (bills|c|m|k)\b(?! USING)/

  beforeAll(async () => {
    await clearDb()
    const userId = await seedUser({ role: 'admin' })
    cookie = `session=${await seedSession(userId)}`
    // 30,000 bills. i % 30 = 0 are tracked (1,000). Bills 1 to 7,500 are grouped in pairs, so a
    // quarter of all bills are in a group. A few have priorities or positions. Statuses and states vary.
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30000)
        INSERT INTO bills (id, bill_number, title, state, status, status_rank, status_stage, session, year_start, year_end, tags, match_type, priority, priority_set_at, relevance_score, last_action_date, group_key)
        SELECT 'bill' || printf('%05d', i), 'HB ' || i, 'Title ' || i, CASE i % 3 WHEN 0 THEN 'UT' WHEN 1 THEN 'NJ' ELSE 'TX' END,
          CASE i % 5 WHEN 0 THEN 'Passed' ELSE 'Introduced' END, CASE i % 5 WHEN 0 THEN 300 ELSE 100 END, CASE i % 5 WHEN 0 THEN 'passed' ELSE 'introduced' END,
          's' || (i % 4), 2023 + (i % 4), 2024 + (i % 4), '[]', CASE WHEN i % 30 = 0 THEN 'keyword' END,
          CASE WHEN i % 700 = 0 THEN 'high' END, CASE WHEN i % 700 = 0 THEN '2026-10-01 10:00:00' END,
          CASE WHEN i % 30 = 0 THEN i % 10 + 1 END, '2026-0' || (1 + i % 9) || '-15',
          CASE WHEN i <= 7500 THEN 'bill' || printf('%05d', ((i - 1) / 2) * 2 + 1) END FROM n`),
      env.DB.prepare("INSERT INTO official_positions (id, bill_id, position, set_by) SELECT 'p' || id, id, 'Support', 'u' FROM bills WHERE substr(id, 5) % 1500 = 0"),
      // The instance's session copy: each state's four sessions, the newest current.
      env.DB.prepare(`INSERT INTO legislative_sessions (state, session_id, name, year_start, year_end, current, position)
        SELECT st.s, st.s || '-' || k.k, 's' || k.k, 2023 + k.k, 2024 + k.k, k.k = 3, 3 - k.k
        FROM (SELECT 'UT' AS s UNION ALL SELECT 'NJ' UNION ALL SELECT 'TX') st, (SELECT 0 AS k UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3) k`),
      env.DB.prepare('ANALYZE'),
    ])
  })

  it('serves the default list through the tracked index, reaching companions only through the group key', async () => {
    // Pages of 20 stay within the 1,000 tracked bills, so the default sort takes the tracked-first fast path.
    const page = pageOf(await listPlans('pageSize=20'))
    expect(page.plan, page.plan).toContain('SEARCH c USING INDEX idx_bills_match_type')
    expect(page.plan, page.plan).toContain('idx_bills_group_key')
    expect(page.plan, page.plan).not.toMatch(NO_TABLE_SCAN)
  })

  it('counts the groups without reading the table', async () => {
    const counts = countsOf(await listPlans('pageSize=20'))
    expect(counts.length).toBeGreaterThanOrEqual(2)
    for (const count of counts) expect(count.plan, `${count.sql}\n${count.plan}`).not.toMatch(NO_TABLE_SCAN)
    // The grouped bills are counted by group from the group key index alone.
    expect(counts.some(count => /COVERING INDEX idx_bills_group_key/.test(count.plan))).toBe(true)
  })

  it('keeps a filtered tracked-first page on the tracked index, testing a group through its key', async () => {
    const page = pageOf(await listPlans('status=Passed&pageSize=20'))
    expect(page.plan, page.plan).toMatch(/SEARCH c USING INDEX idx_bills_(match_type|tracked_cover)/)
    expect(page.plan, page.plan).toMatch(/SEARCH m USING (COVERING )?INDEX idx_bills_group_key \(group_key=\?/)
    expect(page.plan, page.plan).not.toMatch(NO_TABLE_SCAN)
  })

  it("counts the filter's tracked bills from the tracked index alone, as before groups", async () => {
    const tracked = (await listPlans('status=Passed&pageSize=20')).find(p => /WHERE m\.match_type IS NOT NULL/.test(p.sql))
    expect(tracked, 'the list prepared no count of tracked bills').toBeDefined()
    expect(tracked!.plan, tracked!.plan).toMatch(/SEARCH m USING (COVERING )?INDEX idx_bills_(match_type|tracked_cover)/)
    expect(tracked!.plan, tracked!.plan).not.toMatch(NO_TABLE_SCAN)
  })

  it('starts a filtered full-path page from the filter, as before groups', async () => {
    // Sorted by status, the list can't use the tracked-first path. The bills with no companions that meet the filter
    // come from the filter's own index, and the groups of the grouped ones from the group key index alone.
    const page = pageOf(await listPlans('status=Passed&sort=status&dir=desc&pageSize=20'))
    expect(page.plan, page.plan).toContain('SEARCH c USING INDEX idx_bills_status (status=?)')
    expect(page.plan, page.plan).toContain('COVERING INDEX idx_bills_group_key')
    expect(page.plan, page.plan).not.toMatch(NO_TABLE_SCAN)
  })

  it('keeps the list seeking a Session value of few sessions on the session index, a stage on its own, and its tracked count on the tracked index (#1023, #1330)', async () => {
    // The facets write the Session and stage tests unindexed so they read the facets index whole. The list must not: its
    // page would then skip-scan an 11-column index that nothing pins, and the tracked count would read the table. Current and a
    // named session, picks of few sessions, seek the session index.
    for (const [qs, index] of [
      ['sessionStatus=current', 'idx_bills_session (session=?)'],
      ['sessionName=NJ:s1', 'idx_bills_session (session=?)'], ['sessionName=s1', 'idx_bills_session (session=?)'], ['stage=passed', 'idx_bills_status_stage (status_stage=?)'],
    ]) {
      const page = pageOf(await listPlans(`${qs}&sort=status&dir=desc&pageSize=20`))
      expect(page.plan, `${qs}\n${page.plan}`).toContain(`SEARCH c USING INDEX ${index}`)
      expect(page.plan, `${qs}\n${page.plan}`).not.toContain('idx_bills_facets')
      expect(page.plan, `${qs}\n${page.plan}`).not.toMatch(NO_TABLE_SCAN)
    }
    for (const qs of ['sessionStatus=current', 'sessionStatus=past', 'year=2025', 'sessionName=NJ:s1', 'stage=passed']) {
      const tracked = (await listPlans(`${qs}&pageSize=20`)).find(p => /WHERE m\.match_type IS NOT NULL/.test(p.sql))
      expect(tracked, `${qs}: no count of tracked bills`).toBeDefined()
      expect(tracked!.plan, `${qs}\n${tracked!.plan}`).toMatch(/SEARCH m USING (COVERING )?INDEX idx_bills_(match_type|tracked_cover)/)
      expect(tracked!.plan, `${qs}\n${tracked!.plan}`).not.toContain('idx_bills_facets')
    }
  })

  it('leaves a Session value of many sessions off the session index, which seeks most bills one by one (#1330)', async () => {
    // Past and a year take most bills (a year takes the two-year sessions that met in it): seeking each
    // through the session index and its row cost 120 to 160 ms more on a large instance than the scan, which its plan is (`SCAN c`). This
    // fixture's facets columns are mostly empty, so here the planner skip-scans the facets index instead; with real values in
    // them it can't, and the replay's plans show the scan.
    for (const qs of ['sessionStatus=past', 'year=2025', 'year=2024&year=2025']) {
      const page = pageOf(await listPlans(`${qs}&sort=status&dir=desc&pageSize=20`))
      expect(page.sql, `${qs}\n${page.sql}`).not.toMatch(/unlikely\(/)
      expect(page.plan, `${qs}\n${page.plan}`).not.toContain('idx_bills_session')
    }
    const current = pageOf(await listPlans('sessionStatus=current&sort=status&dir=desc&pageSize=20'))
    expect(current.sql, 'Current keeps the seek').toMatch(/unlikely\(/)
  })

  it("counts the tracked bills of a stage from the tracked index whatever else the filter holds, and still counts them right", async () => {
    // The stage test is written non-indexable in this count, as one value or several, alone or joined with a status
    // (which ORs into the same fact) or a year. The plans may differ between SQLite builds; the count may not.
    for (const qs of ['stage=passed&stage=introduced', 'stage=passed&status=Introduced', 'stage=passed&year=2025']) {
      const tracked = (await listPlans(`${qs}&pageSize=20`)).find(p => /WHERE m\.match_type IS NOT NULL/.test(p.sql))
      expect(tracked, `${qs}: no count of tracked bills`).toBeDefined()
      expect(tracked!.plan, `${qs}\n${tracked!.plan}`).not.toMatch(NO_TABLE_SCAN)
      expect(tracked!.plan, `${qs}\n${tracked!.plan}`).not.toContain('idx_bills_facets')
    }
    // Tracked bills (every 30th of 30,000) in the stage "passed" (every 5th): every 30th is a multiple of 5.
    const passed = await statementsFor('stage=passed&pageSize=20')
    const countStmt = passed.find(s => /WHERE m\.match_type IS NOT NULL/.test(s.sql))!
    const { results } = await env.DB.prepare(countStmt.sql).bind(...countStmt.params).all<{ n: number }>()
    expect(results[0].n).toBe(1000)
  })

  it('counts the groups of each Session value without reading the table, binding the pairs as one value (#1330)', async () => {
    for (const qs of ['sessionStatus=current', 'sessionStatus=past', 'year=2025', 'year=2024&year=2026', 'sessionName=NJ:s1', 'sessionStatus=current&sessionName=UT:s0']) {
      const plans = await listPlans(`${qs}&pageSize=20`)
      const counts = countsOf(plans)
      expect(counts.length, qs).toBeGreaterThanOrEqual(2)
      for (const count of counts) expect(count.plan, `${qs}\n${count.sql}\n${count.plan}`).not.toMatch(NO_TABLE_SCAN)
      const page = pageOf(plans)
      expect(page.plan, `${qs}\n${page.plan}`).not.toMatch(NO_TABLE_SCAN)
      expect(page.sql, qs).toMatch(/json_each\(\?\)/)
    }
  })

  it('starts a rare filter from the rows that hold it, not from the bills', async () => {
    // Twenty bills have a position, fewer than a page of 30, so the full path runs.
    const page = pageOf(await listPlans('position=Support&pageSize=30'))
    expect(page.plan, page.plan).toContain('official_positions')
    expect(page.plan, page.plan).not.toMatch(NO_TABLE_SCAN)
  })

  it('sorts a filtered bill-number page in one pass over the table and a single sorter', async () => {
    // A filtered bill-number sort reads every group the filter keeps once. The natural bill number is computed once per group, then sorted.
    const page = pageOf(await listPlans('status=Passed&sort=bill&dir=asc&pageSize=20'))
    expect((page.plan.match(/SCAN c\b(?! USING)/g) ?? []).length, page.plan).toBeLessThanOrEqual(1)
    expect(page.plan, page.plan).toContain('MATERIALIZE k')
  })

  // The bill-number sort orders by the group's state first, so its page lies in the first states: a bill with no
  // companions is in the first n groups only when its state is no later than the n-th such bill's. The route reads
  // that state from the state index, then only the groups in states up to it (#1021).
  const BILLS_READ_WHOLE = /(SCAN|SEARCH) (bills|c|g|m|b|s)\b(?! USING)/
  for (const [dir, range] of [['asc', 'state<?'], ['desc', 'state>?']] as const) {
    it(`reads a bill-number page (${dir}) from the first states' groups, never the whole table`, async () => {
      const page = pageOf(await listPlans(`sort=bill&dir=${dir}&pageSize=20`))
      expect(page.plan, page.plan).toContain(`SEARCH c USING INDEX idx_bills_state (${range})`)
      expect(page.plan, page.plan).not.toMatch(BILLS_READ_WHOLE)
      // The grouped bills are read from the group key index, the group's state from its covering entries.
      expect(page.plan, page.plan).toContain('COVERING INDEX idx_bills_group_key')
    })

    it(`finds the cut state (${dir}) from the state index in a read of the first bills, with no sort`, async () => {
      const stmts = await statementsFor(`sort=bill&dir=${dir}&pageSize=20`)
      const probe = stmts.find(s => /ORDER BY s\.state/.test(s.sql))
      expect(probe, 'the list prepared no read of the cut state').toBeDefined()
      const probePlan = await plan(probe!)
      expect(probePlan, probePlan).toContain('USING INDEX idx_bills_state')
      expect(probePlan, probePlan).not.toContain('TEMP B-TREE')
      expect(probePlan, probePlan).not.toMatch(BILLS_READ_WHOLE)
    })
  }

  it('reads no cut state for a filtered, a searched, or a deep bill-number page', async () => {
    for (const qs of [
      'status=Passed&sort=bill&dir=asc&pageSize=20',
      'search=Title&sort=bill&dir=asc&pageSize=20',
      'sort=bill&dir=asc&pageSize=20&page=51',
      'sort=bill&dir=desc&pageSize=200&page=6',
    ]) {
      const probes = (await statementsFor(qs)).filter(s => /ORDER BY s\.state/.test(s.sql))
      expect(probes.length, qs).toBe(0)
    }
  })

  it('reads the whole table for a bill-number sort when the page reaches past the bills with no companions', async () => {
    // 22,500 bills have no companions; a page past them can't be cut by state, and reads every group as before.
    const page = pageOf(await listPlans('sort=bill&dir=asc&pageSize=200&page=120'))
    expect(page.plan, page.plan).toContain('MATERIALIZE k')
  })

  it("reads a page's bills and everything on them in two statements, since each costs D1 a round trip", async () => {
    // The bills (wide) and one read of positions, custom fields, votes, comments, and notes: the only statements
    // that name the page's group keys. Before, the second was seven.
    const stmts = await statementsFor('pageSize=20')
    const onPage = stmts.filter(s => /json_each\(\?\)/.test(s.sql))
    expect(onPage.length, onPage.map(s => s.sql.slice(0, 80)).join('\n')).toBe(2)
  })

  it('reads the bills of the groups on a page through the primary key and the group key, never a scan', async () => {
    const stmts = await statementsFor('pageSize=20')
    const members = stmts.find(s => /^select .* from "bills" where/i.test(s.sql) && /json_each/.test(s.sql))!
    const memberPlan = await plan(members)
    expect(memberPlan, memberPlan).toContain('sqlite_autoindex_bills_1')
    expect(memberPlan, memberPlan).toContain('idx_bills_group_key')
    expect(memberPlan, memberPlan).not.toMatch(NO_TABLE_SCAN)
  })
})
