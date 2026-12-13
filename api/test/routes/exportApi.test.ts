import { describe, it, expect, vi, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { clearDb, seedUser, seedSession, seedBill, seedBillText } from '../helpers'
import { EXPORT_TABLES } from '../../../shared/exportTables'
import { SUPPRESSED_SUBJECT_STATES_KEY } from '../../src/lib/billSubjects'

vi.mock('../../src/lib/email', async (importOriginal) =>
  (await import('../mail')).withFakeSender(await importOriginal<typeof import('../../src/lib/email')>()))

vi.mock('../../src/cron/sync', () => ({
  registerWithCentral: vi.fn().mockResolvedValue(undefined),
}))

// The /rich export path calls central's bulk /bills/rich-batch endpoint. Mock
// centralFetch so the test exercises the flattening logic without a real central
// worker. centralRichByBill is keyed by external id ('legiscan:<n>').
const centralRichByBill: Record<string, any> = {}
vi.mock('../../src/lib/centralFetch', () => ({
  centralFetch: vi.fn(async (_env: unknown, path: string, init?: RequestInit) => {
    if (path === '/bills/rich-batch') {
      const ids: unknown[] = JSON.parse((init?.body as string) ?? '{}').ids ?? []
      const byId: Record<string, unknown> = {}
      for (const id of ids) {
        const numeric = String(id).replace(/^(legiscan|bill):/, '')
        const entry = centralRichByBill[`legiscan:${numeric}`]
        byId[numeric] = entry
          ? { amendments: entry.amendments ?? [], supplements: entry.supplements ?? [], votes: entry.votes ?? [] }
          : { amendments: [], supplements: [], votes: [] }
      }
      return new Response(JSON.stringify({ byId }), { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }),
}))

describe('Export API', () => {
  let adminId: string
  let adminCookie: string
  let memberId: string
  let memberCookie: string

  beforeEach(async () => {
    await clearDb()
    adminId = await seedUser({ role: 'admin', email: 'admin@example.com', name: 'Admin User' })
    const adminToken = await seedSession(adminId)
    adminCookie = `session=${adminToken}`
    memberId = await seedUser({ role: 'member', email: 'member@example.com', name: 'Member User' })
    const memberToken = await seedSession(memberId)
    memberCookie = `session=${memberToken}`
  })

  it('returns 400 for unknown table name', async () => {
    const res = await app.request(
      '/api/admin/export/nonexistent',
      { headers: { Cookie: adminCookie } },
      env,
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/unknown table/i)
  })

  it('returns 401 without session', async () => {
    const res = await app.request('/api/admin/export/bills', {}, env)
    expect(res.status).toBe(401)
  })

  it('returns 403 for non-admin', async () => {
    const res = await app.request(
      '/api/admin/export/bills',
      { headers: { Cookie: memberCookie } },
      env,
    )
    expect(res.status).toBe(403)
  })

  it('returns rows for bills table', async () => {
    const billId = await seedBill({ billNumber: 'HB 100', title: 'Test Export Bill', state: 'RI', matchType: 'keyword' })
    const res = await app.request(
      '/api/admin/export/bills',
      { headers: { Cookie: adminCookie } },
      env,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.table).toBe('bills')
    expect(body.rows.length).toBe(1)
    expect(body.rows[0].id).toBe(billId)
    expect(body.rows[0].billNumber).toBe('HB 100')
  })

  it('filters sensitive columns from users table', async () => {
    const res = await app.request(
      '/api/admin/export/users',
      { headers: { Cookie: adminCookie } },
      env,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.table).toBe('users')
    expect(body.rows.length).toBeGreaterThan(0)
    // Should have safe columns
    expect(body.rows[0]).toHaveProperty('id')
    expect(body.rows[0]).toHaveProperty('email')
    expect(body.rows[0]).toHaveProperty('name')
    expect(body.rows[0]).toHaveProperty('role')
    // Should NOT have sensitive columns (users table has no tokenHash, but
    // we verify the whitelist is applied by checking only expected keys exist)
    const keys = Object.keys(body.rows[0])
    expect(keys).toEqual(expect.arrayContaining(['id', 'email', 'name', 'role', 'createdAt']))
    // Should not have any unexpected columns beyond the safe set
    const safeKeys = ['id', 'email', 'name', 'role', 'title', 'invitedBy', 'createdAt', 'lastActive', 'deactivatedAt', 'canVote']
    for (const key of keys) {
      expect(safeKeys).toContain(key)
    }
  })

  // The users column is `title`, with no `subtitle` alias (release note in #547).
  it('exports a member\'s title as `title`, with no `subtitle` column', async () => {
    await seedUser({ email: 'titled@example.com', title: 'Registrar' })
    const res = await app.request('/api/admin/export/users', { headers: { Cookie: adminCookie } }, env)
    const rows = ((await res.json()) as any).rows as Array<Record<string, unknown>>
    const row = rows.find(r => r.email === 'titled@example.com')!
    expect(row.title).toBe('Registrar')
    for (const r of rows) expect(r).not.toHaveProperty('subtitle')
  })

  it('exports a null title for a member who has none', async () => {
    await seedUser({ email: 'untitled@example.com' })
    const res = await app.request('/api/admin/export/users', { headers: { Cookie: adminCookie } }, env)
    const row = (((await res.json()) as any).rows as Array<Record<string, unknown>>).find(r => r.email === 'untitled@example.com')!
    expect(row.title).toBeNull()
    expect(row).not.toHaveProperty('subtitle')
  })

  it('paginates with cursor and limit', async () => {
    // Seed 3 bills
    const id1 = await seedBill({ billNumber: 'HB 1', title: 'Bill 1', state: 'RI', matchType: 'keyword' })
    const id2 = await seedBill({ billNumber: 'HB 2', title: 'Bill 2', state: 'RI', matchType: 'keyword' })
    const id3 = await seedBill({ billNumber: 'HB 3', title: 'Bill 3', state: 'RI', matchType: 'keyword' })

    // Fetch with limit=2
    const res1 = await app.request(
      '/api/admin/export/bills?limit=2',
      { headers: { Cookie: adminCookie } },
      env,
    )
    expect(res1.status).toBe(200)
    const body1 = await res1.json() as any
    expect(body1.rows.length).toBe(2)
    expect(body1.nextCursor).toBeTruthy()

    // Fetch next page
    const res2 = await app.request(
      `/api/admin/export/bills?limit=2&cursor=${body1.nextCursor}`,
      { headers: { Cookie: adminCookie } },
      env,
    )
    expect(res2.status).toBe(200)
    const body2 = await res2.json() as any
    expect(body2.rows.length).toBe(1)
    expect(body2.nextCursor).toBeNull()

    // All IDs should be unique across pages
    const allIds = [...body1.rows.map((r: any) => r.id), ...body2.rows.map((r: any) => r.id)]
    expect(new Set(allIds).size).toBe(3)
  })

  it('returns empty rows for table with no data', async () => {
    const res = await app.request(
      '/api/admin/export/feedEvents',
      { headers: { Cookie: adminCookie } },
      env,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.table).toBe('feedEvents')
    expect(body.rows).toEqual([])
    expect(body.nextCursor).toBeNull()
  })

  // Regression guard for the "Unknown table name" export bug: every table the
  // frontend asks for (the shared EXPORT_TABLES list) must be accepted by the
  // backend. A phantom table name here (e.g. the old billCalendar) would 400.
  it('accepts every table in the shared EXPORT_TABLES list', async () => {
    for (const table of EXPORT_TABLES) {
      const res = await app.request(
        `/api/admin/export/${table}`,
        { headers: { Cookie: adminCookie } },
        env,
      )
      expect(res.status, `table "${table}" should be exportable`).toBe(200)
      const body = await res.json() as any
      expect(body.table).toBe(table)
    }
  })

  it('exports comment attachments', async () => {
    expect(EXPORT_TABLES).toContain('commentAttachments')
    await env.DB.prepare(
      "INSERT INTO comment_attachments (id, uploader_id, r2_key, name, content_type, size) VALUES ('att-1', ?, 'bpc-test/k', 'Testimony.pdf', 'application/pdf', 42)",
    ).bind(memberId).run()
    const res = await app.request('/api/admin/export/commentAttachments', { headers: { Cookie: adminCookie } }, env)
    expect(res.status).toBe(200)
    const body = await res.json() as { rows: { name: string; size: number }[] }
    expect(body.rows).toMatchObject([{ name: 'Testimony.pdf', size: 42 }])
  })

  it('exports calendar_event_bills rows (composite-key table)', async () => {
    const billId = await seedBill({ billNumber: 'HB 50', title: 'Calendar Bill', state: 'RI' })
    const db = env.DB
    await db.prepare(
      `INSERT INTO calendar_events (id, uid, bill_id, source, status) VALUES (?, ?, ?, 'hearing', 'confirmed')`,
    ).bind('evt-1', 'uid-1', billId).run()
    await db.prepare(
      `INSERT INTO calendar_event_bills (event_id, bill_id) VALUES (?, ?)`,
    ).bind('evt-1', billId).run()

    const res = await app.request(
      '/api/admin/export/calendarEventBills',
      { headers: { Cookie: adminCookie } },
      env,
    )
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.rows.length).toBe(1)
    expect(body.rows[0].eventId).toBe('evt-1')
    expect(body.rows[0].billId).toBe(billId)
    expect(body.nextCursor).toBeNull()
  })

  describe('associationConfig export is whitelisted', () => {
    it('includes user-facing keys and excludes secret/internal/dead keys', async () => {
      const db = env.DB
      const rows: [string, string][] = [
        // user-facing — should be exported
        ['association_name', '"Lakeshore Clerks"'],
        ['keywords', '["election"]'],
        ['tag_taxonomy', '[]'],
        // secret / internal / dead — should NOT be exported
        ['calendar_feed_slug', 'abc123secret'],
        ['sessions', '{"data":[]}'],
        ['resend_daily_used', '11'],
        ['last_digest_at', '2026-06-09 11:00:15'],
        ['allowed_domains', '[]'],
        ['reaction_emojis', '["👍"]'],
      ]
      for (const [key, value] of rows) {
        await db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES (?, ?)`).bind(key, value).run()
      }

      const res = await app.request('/api/admin/export/associationConfig', { headers: { Cookie: adminCookie } }, env)
      expect(res.status).toBe(200)
      const body = await res.json() as any
      const keys: string[] = body.rows.map((r: any) => r.key)
      // user-facing keys present
      expect(keys).toEqual(expect.arrayContaining(['association_name', 'keywords', 'tag_taxonomy']))
      // secret / internal / dead keys excluded
      for (const banned of ['calendar_feed_slug', 'sessions', 'resend_daily_used', 'last_digest_at', 'allowed_domains', 'reaction_emojis']) {
        expect(keys).not.toContain(banned)
      }
    })
  })

  describe('bills export is scoped to meaningful bills', () => {
    it('excludes untracked stubs but includes tracked/analyzed/prioritized/engaged bills', async () => {
      const tracked = await seedBill({ billNumber: 'HB 1', title: 'Tracked', state: 'RI', matchType: 'keyword' })
      const analyzed = await seedBill({ billNumber: 'HB 2', title: 'Analyzed', state: 'RI', matchType: null, aiProcessedAt: '2026-01-01 00:00:00' })
      const prioritized = await seedBill({ billNumber: 'HB 3', title: 'Prioritized', state: 'RI', matchType: null, priority: 'high' })
      const engaged = await seedBill({ billNumber: 'HB 4', title: 'Engaged', state: 'RI', matchType: null })
      await seedBill({ billNumber: 'HB 5', title: 'Stub', state: 'RI', matchType: null })
      // Give the "engaged" bill a comment so it qualifies via engagement only.
      await env.DB.prepare(
        `INSERT INTO comments (id, bill_id, user_id, content) VALUES ('c1', ?, ?, 'hi')`,
      ).bind(engaged, adminId).run()

      const res = await app.request('/api/admin/export/bills', { headers: { Cookie: adminCookie } }, env)
      expect(res.status).toBe(200)
      const body = await res.json() as any
      const ids = body.rows.map((r: any) => r.id).sort()
      expect(ids).toEqual([tracked, analyzed, prioritized, engaged].sort())
    })
  })

  describe('billTexts export follows the same bill scope', () => {
    it('excludes texts belonging to untracked stub bills', async () => {
      const tracked = await seedBill({ billNumber: 'HB 1', title: 'Tracked', state: 'RI', matchType: 'keyword' })
      const stub = await seedBill({ billNumber: 'HB 2', title: 'Stub', state: 'RI', matchType: null })
      await seedBillText(tracked, { docId: 'doc-tracked' })
      await seedBillText(stub, { docId: 'doc-stub' })

      const res = await app.request('/api/admin/export/billTexts', { headers: { Cookie: adminCookie } }, env)
      expect(res.status).toBe(200)
      const body = await res.json() as any
      expect(body.rows.length).toBe(1)
      expect(body.rows[0].billId).toBe(tracked)
    })
  })

  describe('billTexts pages by meaningful bill', () => {
    async function pageAll(limit: number): Promise<{ pages: any[][]; cursors: (string | null)[] }> {
      const pages: any[][] = []
      const cursors: (string | null)[] = []
      let cursor: string | null = null
      for (let guard = 0; guard < 50; guard++) {
        const qs: string = `limit=${limit}` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')
        const res = await app.request(`/api/admin/export/billTexts?${qs}`, { headers: { Cookie: adminCookie } }, env)
        expect(res.status).toBe(200)
        const body = await res.json() as any
        pages.push(body.rows)
        cursors.push(body.nextCursor)
        cursor = body.nextCursor
        if (!cursor) break
      }
      return { pages, cursors }
    }

    it('returns every meaningful bill\'s texts exactly once across pages, with a many-text bill and a non-meaningful bill excluded', async () => {
      const bills: string[] = []
      for (let i = 0; i < 5; i++) bills.push(await seedBill({ billNumber: `HB ${i}`, title: `T${i}`, state: 'RI', matchType: 'keyword' }))
      const stub = await seedBill({ billNumber: 'HB 99', title: 'Stub', state: 'RI', matchType: null })
      const expected = new Set<string>()
      // Bill 1 has many texts, more than a page's limit, so a page boundary must not split a bill's texts.
      for (let i = 0; i < 7; i++) expected.add(await seedBillText(bills[1], { docId: `many-${i}` }))
      for (const b of [bills[0], bills[2], bills[4]]) expected.add(await seedBillText(b, { docId: `doc-${b}` }))
      // bills[3] is meaningful but has no texts.
      await seedBillText(stub, { docId: 'stub-doc' })
      await seedBillText(stub, { docId: 'stub-doc-2' })

      const { pages } = await pageAll(2)
      const ids = pages.flat().map((r: any) => r.id)
      expect(ids.length).toBe(expected.size)
      expect(new Set(ids)).toEqual(expected)
      expect(pages.flat().some((r: any) => r.billId === stub)).toBe(false)
      // The many-text bill's rows all land on one page.
      const withMany = pages.filter(p => p.some((r: any) => r.billId === bills[1]))
      expect(withMany.length).toBe(1)
      expect(withMany[0].filter((r: any) => r.billId === bills[1]).length).toBe(7)
    })

    it('orders each page by bill id then text id, so output is deterministic', async () => {
      const a = await seedBill({ billNumber: 'HB 1', title: 'A', state: 'RI', matchType: 'keyword' })
      const b = await seedBill({ billNumber: 'HB 2', title: 'B', state: 'RI', matchType: 'keyword' })
      for (const bill of [b, a]) for (let i = 0; i < 3; i++) await seedBillText(bill, { docId: `${bill}-d${i}` })
      const { pages } = await pageAll(10)
      const rows = pages.flat() as any[]
      const keys = rows.map(r => `${r.billId}|${r.id}`)
      expect(keys).toEqual([...keys].sort())
      expect(rows.length).toBe(6)
    })

    it('ends with a null cursor and no empty trailing page when the bills divide evenly', async () => {
      for (let i = 0; i < 4; i++) {
        const b = await seedBill({ billNumber: `HB ${i}`, title: `T${i}`, state: 'RI', matchType: 'keyword' })
        await seedBillText(b, { docId: `d${i}` })
      }
      const { pages, cursors } = await pageAll(2)
      expect(pages.length).toBe(2)
      expect(cursors[cursors.length - 1]).toBeNull()
      expect(pages.flat().length).toBe(4)
    })

    it('returns an empty page and a null cursor past the last bill', async () => {
      const b = await seedBill({ billNumber: 'HB 1', title: 'T', state: 'RI', matchType: 'keyword' })
      await seedBillText(b, { docId: 'd1' })
      const res = await app.request('/api/admin/export/billTexts?limit=5&cursor=zzzzzzzz', { headers: { Cookie: adminCookie } }, env)
      const body = await res.json() as any
      expect(body.rows).toEqual([])
      expect(body.nextCursor).toBeNull()
    })

    it('treats a page of meaningful bills without texts as an empty page that still advances the cursor', async () => {
      const a = await seedBill({ billNumber: 'HB 1', title: 'A', state: 'RI', matchType: 'keyword' })
      const b = await seedBill({ billNumber: 'HB 2', title: 'B', state: 'RI', matchType: 'keyword' })
      const c = await seedBill({ billNumber: 'HB 3', title: 'C', state: 'RI', matchType: 'keyword' })
      const last = [a, b, c].sort()[2]
      await seedBillText(last, { docId: 'd1' })
      const { pages, cursors } = await pageAll(1)
      expect(pages.flat().map((r: any) => r.billId)).toEqual([last])
      expect(cursors[cursors.length - 1]).toBeNull()
    })

    it('includes the texts of a bill that is meaningful only through engagement', async () => {
      const engaged = await seedBill({ billNumber: 'HB 5', title: 'Engaged', state: 'RI', matchType: null })
      await env.DB.prepare("INSERT INTO notes (id, user_id, bill_id, content) VALUES ('n1', ?, ?, 'x')").bind(adminId, engaged).run()
      await seedBillText(engaged, { docId: 'd-engaged' })
      const { pages } = await pageAll(5)
      expect(pages.flat().map((r: any) => r.billId)).toEqual([engaged])
    })
  })

  describe('bills export honors subjects_suppressed_states', () => {
    it('redacts subjects for a suppressed state while leaving other states populated', async () => {
      const njBill = await seedBill({
        billNumber: 'NJ 1', title: 'NJ Bill', state: 'NJ', matchType: 'keyword',
        subjects: JSON.stringify(['Education']),
      })
      const utBill = await seedBill({
        billNumber: 'UT 1', title: 'UT Bill', state: 'UT', matchType: 'keyword',
        subjects: JSON.stringify(['Elections']),
      })
      await env.DB.prepare(
        `INSERT INTO association_config (key, value) VALUES (?, ?)`,
      ).bind(SUPPRESSED_SUBJECT_STATES_KEY, JSON.stringify(['NJ'])).run()

      const res = await app.request('/api/admin/export/bills', { headers: { Cookie: adminCookie } }, env)
      expect(res.status).toBe(200)
      const body = await res.json() as any
      const nj = body.rows.find((r: any) => r.id === njBill)
      const ut = body.rows.find((r: any) => r.id === utBill)
      expect(nj.subjects).toBeFalsy()
      expect(ut.subjects).toBe(JSON.stringify(['Elections']))
    })

    it('is case-insensitive on the configured state code', async () => {
      const njBill = await seedBill({
        billNumber: 'NJ 1', title: 'NJ Bill', state: 'NJ', matchType: 'keyword',
        subjects: JSON.stringify(['Education']),
      })
      await env.DB.prepare(
        `INSERT INTO association_config (key, value) VALUES (?, ?)`,
      ).bind(SUPPRESSED_SUBJECT_STATES_KEY, JSON.stringify(['nj'])).run()

      const res = await app.request('/api/admin/export/bills', { headers: { Cookie: adminCookie } }, env)
      const body = await res.json() as any
      const nj = body.rows.find((r: any) => r.id === njBill)
      expect(nj.subjects).toBeFalsy()
    })

    it('leaves the export shape and subjects unchanged when nothing is suppressed (no config row)', async () => {
      const billId = await seedBill({
        billNumber: 'NJ 1', title: 'NJ Bill', state: 'NJ', matchType: 'keyword',
        subjects: JSON.stringify(['Education']),
      })
      const res = await app.request('/api/admin/export/bills', { headers: { Cookie: adminCookie } }, env)
      const body = await res.json() as any
      const row = body.rows.find((r: any) => r.id === billId)
      expect(row.subjects).toBe(JSON.stringify(['Education']))
      expect(Object.keys(row)).toContain('subjects')
    })

    it('leaves subjects populated when the suppression config is malformed (fail open)', async () => {
      const billId = await seedBill({
        billNumber: 'NJ 1', title: 'NJ Bill', state: 'NJ', matchType: 'keyword',
        subjects: JSON.stringify(['Education']),
      })
      await env.DB.prepare(
        `INSERT INTO association_config (key, value) VALUES (?, ?)`,
      ).bind(SUPPRESSED_SUBJECT_STATES_KEY, '{not json').run()

      const res = await app.request('/api/admin/export/bills', { headers: { Cookie: adminCookie } }, env)
      const body = await res.json() as any
      const row = body.rows.find((r: any) => r.id === billId)
      expect(row.subjects).toBe(JSON.stringify(['Education']))
    })

    it('the "*" wildcard suppresses subjects for every state', async () => {
      const njBill = await seedBill({
        billNumber: 'NJ 1', title: 'NJ Bill', state: 'NJ', matchType: 'keyword',
        subjects: JSON.stringify(['Education']),
      })
      const utBill = await seedBill({
        billNumber: 'UT 1', title: 'UT Bill', state: 'UT', matchType: 'keyword',
        subjects: JSON.stringify(['Elections']),
      })
      await env.DB.prepare(
        `INSERT INTO association_config (key, value) VALUES (?, ?)`,
      ).bind(SUPPRESSED_SUBJECT_STATES_KEY, JSON.stringify(['*'])).run()

      const res = await app.request('/api/admin/export/bills', { headers: { Cookie: adminCookie } }, env)
      const body = await res.json() as any
      const nj = body.rows.find((r: any) => r.id === njBill)
      const ut = body.rows.find((r: any) => r.id === utBill)
      expect(nj.subjects).toBeFalsy()
      expect(ut.subjects).toBeFalsy()
    })
  })

  describe('GET /admin/export/rich', () => {
    beforeEach(() => {
      for (const k of Object.keys(centralRichByBill)) delete centralRichByBill[k]
    })

    it('flattens amendments, supplements, and roll-call votes from central', async () => {
      const billId = await seedBill({
        billNumber: 'HB 200',
        title: 'Rich Bill',
        state: 'RI',
        externalId: 'legiscan:999',
        matchType: 'keyword',
      })
      centralRichByBill['legiscan:999'] = {
        amendments: [
          { amendmentId: 11, adopted: true, chamber: 'H', date: '2026-01-02', title: 'Amd 1', description: 'd', mime: 'application/pdf', url: 'u', stateLink: 's' },
        ],
        supplements: [
          { supplementId: 22, typeId: 1, type: 'Fiscal Note', date: '2026-01-03', title: 'Sup 1', description: 'd', mime: 'application/pdf', url: 'u', stateLink: 's' },
        ],
        votes: [
          { id: 'rc-1', motionText: 'Third Reading', date: '2026-01-04', result: 'pass', chamber: 'H', counts: [
            { option: 'yes', value: 40 }, { option: 'no', value: 10 }, { option: 'not voting', value: 2 }, { option: 'absent', value: 1 },
          ] },
        ],
      }

      const res = await app.request(
        '/api/admin/export/rich',
        { headers: { Cookie: adminCookie } },
        env,
      )
      expect(res.status).toBe(200)
      const body = await res.json() as any

      expect(body.amendments.length).toBe(1)
      expect(body.amendments[0]).toMatchObject({ billId, billNumber: 'HB 200', amendmentId: 11, adopted: true })
      expect(body.supplements.length).toBe(1)
      expect(body.supplements[0]).toMatchObject({ billId, billNumber: 'HB 200', supplementId: 22, type: 'Fiscal Note' })
      expect(body.votes.length).toBe(1)
      expect(body.votes[0]).toMatchObject({ billId, billNumber: 'HB 200', voteId: 'rc-1', result: 'pass', yes: 40, no: 10, notVoting: 2, absent: 1 })
      expect(body.nextCursor).toBeNull()
    })

    it('includes a bill held under a neutral handle (#305)', async () => {
      const billId = await seedBill({ billNumber: 'HB 201', title: 'Neutral Bill', state: 'RI', externalId: 'bill:998', matchType: 'keyword' })
      centralRichByBill['legiscan:998'] = {
        amendments: [{ amendmentId: 12, adopted: true, chamber: 'H', date: '2026-01-02', title: 'Amd 1', description: 'd', mime: 'application/pdf', url: 'u', stateLink: 's' }],
        supplements: [],
        votes: [],
      }
      const res = await app.request('/api/admin/export/rich', { headers: { Cookie: adminCookie } }, env)
      expect(res.status).toBe(200)
      const body = await res.json() as any
      expect(body.amendments).toHaveLength(1)
      expect(body.amendments[0]).toMatchObject({ billId, billNumber: 'HB 201', amendmentId: 12 })
    })

    it('skips non-LegiScan bills', async () => {
      await seedBill({ billNumber: 'HB 1', title: 'OS Bill', state: 'RI', externalId: 'ocd-bill/abc' })
      const res = await app.request(
        '/api/admin/export/rich',
        { headers: { Cookie: adminCookie } },
        env,
      )
      expect(res.status).toBe(200)
      const body = await res.json() as any
      expect(body.amendments).toEqual([])
      expect(body.supplements).toEqual([])
      expect(body.votes).toEqual([])
    })

    it('skips untracked stub bills (match_type null)', async () => {
      // Lightweight stubs outside the keyword set would balloon the central
      // fan-out (one read per bill) for no useful rich data — exclude them.
      await seedBill({
        billNumber: 'HB 300',
        title: 'Stub Bill',
        state: 'RI',
        externalId: 'legiscan:1001',
        matchType: null,
      })
      centralRichByBill['legiscan:1001'] = {
        amendments: [{ amendmentId: 1, adopted: false, chamber: 'H', date: null, title: 't', description: null, mime: null, url: null, stateLink: null }],
        supplements: [],
        votes: [],
      }

      const res = await app.request(
        '/api/admin/export/rich',
        { headers: { Cookie: adminCookie } },
        env,
      )
      expect(res.status).toBe(200)
      const body = await res.json() as any
      expect(body.amendments).toEqual([])
    })
  })
})
