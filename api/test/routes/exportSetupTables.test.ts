import { describe, it, expect, vi, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { clearDb, seedUser, seedSession, seedBill } from '../helpers'
import { EXPORT_TABLES } from '../../../shared/exportTables'
import { ALLOWED_CONFIG_KEYS } from '../../src/routes/adminApi'
import { EXPORT_CONFIG_KEYS } from '../../src/routes/exportApi'

vi.mock('../../src/lib/email', async (importOriginal) =>
  (await import('../mail')).withFakeSender(await importOriginal<typeof import('../../src/lib/email')>()))

vi.mock('../../src/cron/sync', () => ({
  registerWithCentral: vi.fn().mockResolvedValue(undefined),
}))

// The setup tables an admin export carries: team setup that is the team's own,
// not a member's personal choice (#1204).
const NEW_TABLES = [
  'roles',
  'userRoles',
  'savedViews',
  'billGroupOverrides',
  'companionSuggestionDismissals',
  'teamEvents',
] as const

describe('Admin export: team setup tables and settings', () => {
  let adminId: string
  let memberId: string
  let adminCookie: string
  let memberCookie: string
  let billA: string
  let billB: string
  let billC: string
  let billD: string

  const get = (path: string, cookie = adminCookie) =>
    app.request(`/api/admin/export/${path}`, { headers: { Cookie: cookie } }, env)

  const run = (sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds).run()

  const seedConfig = async (rows: [string, string][]) => {
    for (const [key, value] of rows) {
      await run('INSERT OR REPLACE INTO association_config (key, value) VALUES (?, ?)', key, value)
    }
  }

  beforeEach(async () => {
    await clearDb()
    adminId = await seedUser({ role: 'admin', email: 'admin@example.com', name: 'Admin User' })
    adminCookie = `session=${await seedSession(adminId)}`
    memberId = await seedUser({ role: 'member', email: 'member@example.com', name: 'Member User' })
    memberCookie = `session=${await seedSession(memberId)}`
    billA = await seedBill({ billNumber: 'HB 1', title: 'A', state: 'XX', matchType: 'keyword' })
    billB = await seedBill({ billNumber: 'HB 2', title: 'B', state: 'XX', matchType: 'keyword' })
    billC = await seedBill({ billNumber: 'HB 3', title: 'C', state: 'XX', matchType: 'keyword' })
    billD = await seedBill({ billNumber: 'HB 4', title: 'D', state: 'XX', matchType: 'keyword' })
    // Pair tables keep the smaller bill id first, so the seeds need ids in order.
    ;[billA, billB, billC, billD] = [billA, billB, billC, billD].sort()
  })

  it('puts the six setup tables on the shared export list and keeps personal tables off it', () => {
    for (const t of NEW_TABLES) expect(EXPORT_TABLES).toContain(t)
    expect(EXPORT_TABLES).not.toContain('billMutes')
    expect(EXPORT_TABLES).not.toContain('savedViewSubscriptions')
  })

  describe('rows', () => {
    it('returns roles', async () => {
      await run(`INSERT INTO roles (id, name) VALUES ('r1', 'Clerk')`)
      const body = await (await get('roles')).json() as any
      expect(body.table).toBe('roles')
      expect(body.rows.map((r: any) => r.name)).toEqual(['Clerk'])
    })

    it('returns role assignments (composite key)', async () => {
      await run(`INSERT INTO roles (id, name) VALUES ('r1', 'Clerk')`)
      await run(`INSERT INTO user_roles (user_id, role_id) VALUES (?, 'r1')`, memberId)
      const body = await (await get('userRoles')).json() as any
      expect(body.rows).toHaveLength(1)
      expect(body.rows[0].userId).toBe(memberId)
      expect(body.rows[0].roleId).toBe('r1')
    })

    it('returns saved views', async () => {
      await run(`INSERT INTO saved_views (id, name, query) VALUES ('v1', 'Clerk bills', 'q=clerk')`)
      const body = await (await get('savedViews')).json() as any
      expect(body.rows[0]).toMatchObject({ id: 'v1', name: 'Clerk bills', query: 'q=clerk' })
    })

    it('returns companion group overrides', async () => {
      await run(`INSERT INTO bill_group_overrides (bill_id, other_bill_id, kind) VALUES (?, ?, 'split')`, billA, billB)
      const body = await (await get('billGroupOverrides')).json() as any
      expect(body.rows[0]).toMatchObject({ billId: billA, otherBillId: billB, kind: 'split' })
    })

    it('returns dismissed companion suggestions', async () => {
      await run(`INSERT INTO companion_suggestion_dismissals (bill_id, other_bill_id) VALUES (?, ?)`, billA, billB)
      const body = await (await get('companionSuggestionDismissals')).json() as any
      expect(body.rows[0]).toMatchObject({ billId: billA, otherBillId: billB })
    })

    it('returns the team-field change history', async () => {
      await run(`INSERT INTO team_events (id, bill_id, type, metadata) VALUES ('t1', ?, 'group_formed', '{"a":1}')`, billA)
      const body = await (await get('teamEvents')).json() as any
      expect(body.rows[0]).toMatchObject({ id: 't1', billId: billA, type: 'group_formed', metadata: '{"a":1}' })
    })

    it.each(NEW_TABLES)('returns empty rows and no cursor for an empty %s table', async (table) => {
      const body = await (await get(table)).json() as any
      expect(body.table).toBe(table)
      expect(body.rows).toEqual([])
      expect(body.nextCursor).toBeNull()
    })
  })

  describe('pagination', () => {
    const seeders: Record<(typeof NEW_TABLES)[number], () => Promise<void>> = {
      roles: async () => {
        for (const id of ['r1', 'r2', 'r3']) await run(`INSERT INTO roles (id, name) VALUES (?, ?)`, id, `Role ${id}`)
      },
      userRoles: async () => {
        for (const id of ['r1', 'r2']) await run(`INSERT INTO roles (id, name) VALUES (?, ?)`, id, `Role ${id}`)
        await run(`INSERT INTO user_roles (user_id, role_id) VALUES (?, 'r1'), (?, 'r2'), (?, 'r1')`, memberId, memberId, adminId)
      },
      savedViews: async () => {
        for (const id of ['v1', 'v2', 'v3']) await run(`INSERT INTO saved_views (id, name, query) VALUES (?, ?, '')`, id, `View ${id}`)
      },
      billGroupOverrides: async () => {
        await run(`INSERT INTO bill_group_overrides (bill_id, other_bill_id, kind) VALUES (?, ?, 'link'), (?, ?, 'split'), (?, ?, 'link')`,
          billA, billB, billA, billC, billB, billD)
      },
      companionSuggestionDismissals: async () => {
        await run(`INSERT INTO companion_suggestion_dismissals (bill_id, other_bill_id) VALUES (?, ?), (?, ?), (?, ?)`,
          billA, billB, billA, billC, billB, billD)
      },
      teamEvents: async () => {
        for (const id of ['t1', 't2', 't3']) await run(`INSERT INTO team_events (id, bill_id, type) VALUES (?, ?, 'x')`, id, billA)
      },
    }

    it.each(NEW_TABLES)('pages %s with a cursor across more than one page, with no row repeated or lost', async (table) => {
      await seeders[table]()
      const res1 = await get(`${table}?limit=2`)
      expect(res1.status).toBe(200)
      const page1 = await res1.json() as any
      expect(page1.rows).toHaveLength(2)
      expect(page1.nextCursor).toBeTruthy()

      const res2 = await get(`${table}?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`)
      expect(res2.status).toBe(200)
      const page2 = await res2.json() as any
      expect(page2.rows).toHaveLength(1)
      expect(page2.nextCursor).toBeNull()

      const keys = [...page1.rows, ...page2.rows].map((r: any) => JSON.stringify(r))
      expect(new Set(keys).size).toBe(3)
    })
  })

  describe('composite-key paging edge cases', () => {
    it('pages user_roles correctly when one user id is a prefix of another', async () => {
      for (const id of ['u1', 'u10', 'u2']) {
        await run(`INSERT INTO users (id, email, name, role) VALUES (?, ?, ?, 'member')`, id, `${id}@example.com`, id)
      }
      for (const id of ['r1', 'r10']) await run(`INSERT INTO roles (id, name) VALUES (?, ?)`, id, id)
      await run(`INSERT INTO user_roles (user_id, role_id) VALUES ('u1','r1'),('u1','r10'),('u10','r1'),('u2','r1')`)
      const seen: string[] = []
      let cursor: string | null = null
      do {
        const q: string = `userRoles?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
        const body = await (await get(q)).json() as any
        seen.push(...body.rows.map((r: any) => `${r.userId}/${r.roleId}`))
        cursor = body.nextCursor
      } while (cursor)
      expect(seen).toHaveLength(4)
      expect(new Set(seen)).toEqual(new Set(['u1/r1', 'u1/r10', 'u10/r1', 'u2/r1']))
    })

    it('returns a null cursor when the page limit ends exactly on the last row', async () => {
      await run(`INSERT INTO bill_group_overrides (bill_id, other_bill_id, kind) VALUES (?, ?, 'link'), (?, ?, 'split')`,
        billA, billB, billA, billC)
      const body = await (await get('billGroupOverrides?limit=2')).json() as any
      expect(body.rows).toHaveLength(2)
      expect(body.nextCursor).toBeNull()
    })
  })

  describe('personal preferences and auth tables stay out', () => {
    it.each(['billMutes', 'savedViewSubscriptions', 'userSessions', 'magicLinks', 'authEvents', 'notifications'])(
      '%s returns 400 Unknown table name',
      async (table) => {
        const res = await get(table)
        expect(res.status).toBe(400)
        expect((await res.json() as any).error).toBe('Unknown table name')
      },
    )
  })

  describe('permissions', () => {
    it.each(NEW_TABLES)('returns 403 for a non-admin on %s', async (table) => {
      expect((await get(table, memberCookie)).status).toBe(403)
    })

    it.each(NEW_TABLES)('returns 401 without a session on %s', async (table) => {
      const res = await app.request(`/api/admin/export/${table}`, {}, env)
      expect(res.status).toBe(401)
    })
  })

  describe('associationConfig whitelist', () => {
    const exportedKeys = async () => {
      const body = await (await get('associationConfig')).json() as any
      return body.rows.map((r: any) => r.key) as string[]
    }

    it('includes event rules, council calendar rules, position vocabulary and label, and the relevance label', async () => {
      await seedConfig([
        ['event_rules', '{"mode":"include"}'],
        ['council_calendar_rules', '{"committees":[]}'],
        ['position_vocabulary', '["Support","Oppose"]'],
        ['position_label', '"Stance"'],
        ['relevance_question', '"How relevant?"'],
      ])
      expect(await exportedKeys()).toEqual(expect.arrayContaining([
        'event_rules', 'council_calendar_rules', 'position_vocabulary', 'position_label', 'relevance_question',
      ]))
    })

    it('includes the other admin-switchable settings', async () => {
      await seedConfig([
        ['account_deletion_enabled', 'true'],
        ['claim_links_enabled', 'true'],
        ['new_match_min_relevance', '5'],
      ])
      expect(await exportedKeys()).toEqual(expect.arrayContaining([
        'account_deletion_enabled', 'claim_links_enabled', 'new_match_min_relevance',
      ]))
    })

    it('excludes a secret, an email-link key, a digest timestamp, a resend counter, and every *_changed flag', async () => {
      await seedConfig([
        ['association_name', '"Team"'],
        ['calendar_feed_slug', 'abc123secret'],
        ['email_link_key', 'secretkey'],
        ['last_digest_at', '2026-06-09 11:00:15'],
        ['resend_daily_used', '11'],
        ['claim_links_changed', '{"by":"u","at":"2026-01-01 00:00:00"}'],
        ['ai_context_changed', '{"by":"u","at":"2026-01-01 00:00:00"}'],
        ['relevance_question_changed', '{"by":"u","at":"2026-01-01 00:00:00"}'],
        ['tag_taxonomy_changed', '{"by":"u","at":"2026-01-01 00:00:00"}'],
      ])
      const keys = await exportedKeys()
      expect(keys).toContain('association_name')
      for (const banned of [
        'calendar_feed_slug', 'email_link_key', 'last_digest_at', 'resend_daily_used',
        'claim_links_changed', 'ai_context_changed', 'relevance_question_changed', 'tag_taxonomy_changed',
      ]) expect(keys).not.toContain(banned)
    })

    it('excludes caches, counters, and central-supplied keys', async () => {
      await seedConfig([
        ['sessions', '{"data":[]}'],
        ['claim_source_counts_cache', '{}'],
        ['claim_sources_cutoff_retries', '1'],
        ['state_capabilities', '{}'],
        ['data_attribution', '"x"'],
        ['central_dashboard_url', '"https://example.com"'],
        ['last_week_ahead_at', '2026-06-09 11:00:15'],
        ['last_hearing_alert_at', '2026-06-09 11:00:15'],
        ['hearing_alert_pending', '[]'],
        ['demo_bills_frozen', '{}'],
        ['demo_freeze_progress', '{}'],
        ['demo_banner', '"Demo"'],
        ['demo_reset_at', '"2026-06-09 11:00:15"'],
        ['subjects_suppressed_states', '["*"]'],
      ])
      const keys = await exportedKeys()
      for (const banned of [
        'sessions', 'claim_source_counts_cache', 'claim_sources_cutoff_retries', 'state_capabilities',
        'data_attribution', 'central_dashboard_url', 'last_week_ahead_at', 'last_hearing_alert_at',
        'hearing_alert_pending', 'demo_bills_frozen', 'demo_freeze_progress', 'demo_banner', 'demo_reset_at',
        'subjects_suppressed_states',
      ]) expect(keys).not.toContain(banned)
    })

    it('paginates the settings dump with a cursor, whatever rows the schema already holds', async () => {
      await seedConfig([['association_name', '"T"'], ['keywords', '[]'], ['modules', '{}']])
      const seen: string[] = []
      let cursor: string | null = null
      let pages = 0
      do {
        const q: string = `associationConfig?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
        const body = await (await get(q)).json() as any
        expect(body.rows.length).toBeLessThanOrEqual(1)
        seen.push(...body.rows.map((r: any) => r.key))
        cursor = body.nextCursor
        pages++
      } while (cursor && pages < 50)
      expect(pages).toBeGreaterThan(1)
      expect(new Set(seen).size).toBe(seen.length)
      expect(seen).toEqual(expect.arrayContaining(['association_name', 'keywords', 'modules']))
    })

    it('guard: every key the admin config route accepts is in the export whitelist', () => {
      expect(ALLOWED_CONFIG_KEYS.length).toBeGreaterThan(0)
      const missing = ALLOWED_CONFIG_KEYS.filter(k => !(EXPORT_CONFIG_KEYS as readonly string[]).includes(k))
      expect(missing).toEqual([])
    })

    it('guard: no whitelisted key is a secret, cache, counter, or *_changed flag by name', () => {
      for (const k of EXPORT_CONFIG_KEYS) {
        expect(k).not.toMatch(/_changed$/)
        expect(k).not.toMatch(/slug|secret|cache|^resend_|^last_|_key$/)
      }
    })
  })
})
