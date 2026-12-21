import { describe, it, expect, vi, beforeEach } from 'vitest'
import { SELF } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { clearDb, seedUser, seedSession, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { env } from 'cloudflare:test'
import { associationConfig, customFieldDefinitions } from '../../src/db/schema'
import { computeMultiState } from '../../src/routes/configApi'
import { app } from '../../src/index'
import { DEMO_SEEDS } from '../../src/lib/demoSeeds'
import { operatorSignIn } from '../operatorSignIn'
import { _resetSuperadminAllowlistCache } from '../../src/lib/superadminCentral'

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// A demo instance whose central lists one superadmin, and that superadmin's
// operator session on it.
const demoWithSuper = {
  ...env,
  DEMO_MODE: 'true',
  CENTRAL: {
    fetch: async (req: Request) => new URL(req.url).pathname === '/api/admin/superadmin/emails'
      ? new Response(JSON.stringify({ hashes: [await sha256Hex('super@example.com')] }), { status: 200 })
      : new Response('not found', { status: 404 }),
  },
} as unknown as typeof env
async function operatorCookie(): Promise<string> {
  _resetSuperadminAllowlistCache()
  const { session } = await operatorSignIn('super@example.com', { bindings: demoWithSuper })
  if (!session) throw new Error('operator sign-in failed')
  return `session=${session}`
}

describe('computeMultiState', () => {
  it('STATE-scoped instance is single-state', () => {
    expect(computeMultiState('RI', JSON.stringify(['RI', 'NJ']))).toBe(false)
  })
  it('no coverage row ⇒ wildcard', () => {
    expect(computeMultiState('', undefined)).toBe(true)
  })
  it('unparseable coverage ⇒ wildcard', () => {
    expect(computeMultiState('', 'not-json')).toBe(true)
  })
  it('wildcard list ⇒ multi', () => {
    expect(computeMultiState('', JSON.stringify(['*']))).toBe(true)
  })
  it('bounded multi list ⇒ multi', () => {
    expect(computeMultiState('', JSON.stringify(['WA', 'US']))).toBe(true)
  })
  it('single-state list ⇒ single', () => {
    expect(computeMultiState('', JSON.stringify(['RI']))).toBe(false)
  })
})

describe('GET /config', () => {
  let cookie: string

  beforeEach(async () => {
    await clearDb()
    const userId = await seedUser({ role: 'member' })
    const token = await seedSession(userId)
    cookie = `session=${token}`
  })

  it('tells every member the notification emails switch and the week ahead day, on and Friday by default', async () => {
    const res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    const body = await res.json() as Record<string, unknown>
    expect(body.notificationEmailsEnabled).toBe(true)
    expect(body.weekAheadDay).toBe(5)
    expect(body).not.toHaveProperty('mentionEmailsEnabled')
  })

  it('tells a member the saved switch and week ahead day', async () => {
    await getDb(env.DB).insert(associationConfig).values([
      { key: 'notification_emails_enabled', value: 'false' },
      { key: 'week_ahead_day', value: '0' },
    ])
    const res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    const body = await res.json() as { notificationEmailsEnabled: boolean; weekAheadDay: number }
    expect(body.notificationEmailsEnabled).toBe(false)
    expect(body.weekAheadDay).toBe(0)
  })

  it('returns sidebarLinks: [] when none were saved or the saved value is unparseable', async () => {
    let res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    expect((await res.json() as { sidebarLinks: unknown }).sidebarLinks).toEqual([])
    await getDb(env.DB).insert(associationConfig).values({ key: 'sidebar_links', value: 'not-json' })
    res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    expect((await res.json() as { sidebarLinks: unknown }).sidebarLinks).toEqual([])
  })

  it('serves only well-formed stored sidebar links, dropping anything else', async () => {
    const good = { label: 'Guide', url: 'https://example.org/guide' }
    await getDb(env.DB).insert(associationConfig).values({
      key: 'sidebar_links',
      value: JSON.stringify([null, { label: 'Bad', url: 'javascript:alert(1)' }, { label: 5, url: 'https://example.org' }, good]),
    })
    const res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    expect((await res.json() as { sidebarLinks: unknown }).sidebarLinks).toEqual([good])
  })

  it('returns states: [] when no STATE env and no state_coverage row', async () => {
    const res = await SELF.fetch('http://localhost/api/config', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { states: string[] }
    expect(body.states).toEqual([])
  })

  it('returns states from state_coverage DB row', async () => {
    const db = getDb(env.DB)
    await db.insert(associationConfig).values({
      key: 'state_coverage',
      value: JSON.stringify(['NJ', 'RI', 'WY', 'WI']),
    })
    const res = await SELF.fetch('http://localhost/api/config', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { states: string[] }
    expect(body.states).toEqual(['NJ', 'RI', 'WY', 'WI'])
  })

  it('multiState is true when no STATE env and no state_coverage row (wildcard default)', async () => {
    const res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    const body = await res.json() as { multiState: boolean }
    expect(body.multiState).toBe(true)
  })

  it('multiState is true for wildcard ["*"] coverage', async () => {
    const db = getDb(env.DB)
    await db.insert(associationConfig).values({ key: 'state_coverage', value: JSON.stringify(['*']) })
    const res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    const body = await res.json() as { multiState: boolean }
    expect(body.multiState).toBe(true)
  })

  it('multiState is true for a bounded multi-state list', async () => {
    const db = getDb(env.DB)
    await db.insert(associationConfig).values({ key: 'state_coverage', value: JSON.stringify(['WA', 'US']) })
    const res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    const body = await res.json() as { multiState: boolean }
    expect(body.multiState).toBe(true)
  })

  it('multiState is false for a single-state coverage list', async () => {
    const db = getDb(env.DB)
    await db.insert(associationConfig).values({ key: 'state_coverage', value: JSON.stringify(['RI']) })
    const res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    const body = await res.json() as { multiState: boolean }
    expect(body.multiState).toBe(false)
  })

  it('returns modules as an empty object when no modules row exists', async () => {
    const res = await SELF.fetch('http://localhost/api/config', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { modules: Record<string, boolean> }
    expect(body.modules).toEqual({})
  })

  it('returns modules from the modules row when present', async () => {
    const db = getDb(env.DB)
    await db.insert(associationConfig).values({
      key: 'modules',
      value: JSON.stringify({ 'waiting-for-vote': true }),
    })
    const res = await SELF.fetch('http://localhost/api/config', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { modules: Record<string, boolean> }
    expect(body.modules).toEqual({ 'waiting-for-vote': true })
  })

  it('returns modules as {} when the stored value is malformed JSON', async () => {
    const db = getDb(env.DB)
    await db.insert(associationConfig).values({
      key: 'modules',
      value: 'not-json',
    })
    const res = await SELF.fetch('http://localhost/api/config', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { modules: Record<string, boolean> }
    expect(body.modules).toEqual({})
  })

  it('resolves the operator object from the OPERATOR_* env vars', async () => {
    // Test env (vitest.config.mts) sets OPERATOR_NAME / OPERATOR_URL / OPERATOR_CONTACT_EMAILS.
    const res = await SELF.fetch('http://localhost/api/config', { headers: { Cookie: cookie } })
    expect(res.status).toBe(200)
    const body = await res.json() as { operator: { name: string; url: string; contactEmails: string[] } }
    expect(body.operator).toEqual({
      name: 'Test Operator',
      url: 'https://operator.test',
      contactEmails: ['ops@example.test'],
    })
  })

  it('leaves attribution out until central has said which providers the states come from', async () => {
    // The footer credits LegiScan on its own then; a LegiScan credit here would read as "LegiScan only" and hide Stage.
    const res = await app.request('/api/config', { headers: { Cookie: cookie } }, env)
    const body = await res.json() as { attribution?: unknown; dataSources?: unknown }
    expect(body.attribution).toBeUndefined()
    expect(body.dataSources).toBeUndefined()
  })

  it('reports demoLocked even for a superadmin request', async () => {
    // The behavior under change: the superadmin exemption is removed, so a
    // superadmin no longer bypasses demo locks. This is the red case.
    const res = await app.request('/api/config',
      { headers: { Cookie: await operatorCookie() } },
      demoWithSuper)
    expect(res.status).toBe(200)
    const body = await res.json() as { demoLocked: boolean }
    expect(body.demoLocked).toBe(true)
  })

  it('reports demoLocked for an ordinary request in demo mode', async () => {
    const res = await app.request('/api/config', { headers: { Cookie: cookie } },
      { ...env, DEMO_MODE: 'true' })
    const body = await res.json() as { demoMode: boolean; demoLocked: boolean }
    expect(body.demoMode).toBe(true)
    expect(body.demoLocked).toBe(true)
  })

  it('reports demoLocked false when DEMO_MODE is unset', async () => {
    const res = await app.request('/api/config', { headers: { Cookie: cookie } }, env)
    const body = await res.json() as { demoLocked: boolean }
    expect(body.demoLocked).toBe(false)
  })

  it('returns demoBanner from config', async () => {
    const db = getDb(env.DB)
    await db.insert(associationConfig).values({ key: 'demo_banner', value: JSON.stringify('Test banner') })
    const res = await app.request('/api/config', { headers: { Cookie: cookie } }, { ...env, DEMO_MODE: 'true' })
    const body = await res.json() as { demoBanner?: string }
    expect(body.demoBanner).toBe('Test banner')
  })

  // The Demo date (#1132): a seed that declares one makes the demo read as that day.
  describe('the demo date', () => {
    const configOf = async (bindings: object) => {
      const res = await app.request('/api/config', { headers: { Cookie: cookie } }, bindings)
      return await res.json() as { demoDate?: string; demoOffsetDays?: number }
    }

    it('is reported on a demo running a seed that declares one, with the offset from the real day', async () => {
      const body = await configOf({ ...env, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' })
      const expected = Math.round((Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date())) - Date.parse('2026-03-06')) / 86400_000)
      expect(body.demoDate).toBe('2026-03-06')
      expect(body.demoOffsetDays).toBe(expected)
    })

    it('carries the seed\'s welcome line and tour stops on a dated demo, and neither anywhere else (#1284)', async () => {
      const dated = await configOf({ ...env, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' }) as Record<string, any>
      const seed = DEMO_SEEDS['lake-michigan-2026-03']
      expect(dated.demoWelcome).toEqual(seed.welcome)
      expect(dated.demoTour).toEqual(seed.tour)
      expect(dated.demoTour).toHaveLength(5)
      expect(dated.demoTourClosing).toEqual(seed.tourClosing)
      expect(dated.demoTourClosing.button).toBe('Explore the Feed')
      for (const bindings of [{ ...env, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' }, { ...env, DEMO_MODE: 'true' }, { ...env, DEMO_SEED: 'lake-michigan-2026-03' }]) {
        const body = await configOf(bindings)
        expect(body).not.toHaveProperty('demoWelcome')
        expect(body).not.toHaveProperty('demoTour')
        expect(body).not.toHaveProperty('demoTourClosing')
      }
    })

    it('is left out on a demo whose seed declares none', async () => {
      const body = await configOf({ ...env, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' })
      expect(body).not.toHaveProperty('demoDate')
      expect(body).not.toHaveProperty('demoOffsetDays')
    })

    it('is left out on a demo that names no seed', async () => {
      const body = await configOf({ ...env, DEMO_MODE: 'true' })
      expect(body).not.toHaveProperty('demoDate')
      expect(body).not.toHaveProperty('demoOffsetDays')
    })

    it('is left out on an instance that is not a demo, even one that names the dated seed', async () => {
      const body = await configOf({ ...env, DEMO_SEED: 'lake-michigan-2026-03' })
      expect(body).not.toHaveProperty('demoDate')
      expect(body).not.toHaveProperty('demoOffsetDays')
    })
  })

  // ── GET /config must never rewrite the four AI-config keys ─────────────────
  //
  // A demo tenant's ai_context / relevance_question / tag_taxonomy / keywords come
  // from its seed (api/src/lib/demoSeeds/); a self-hosted tenant's come from the
  // admin UI. GET /config runs a bootstrap hook on every request, and the retired
  // preset version of that hook clobbered all four on a tenant's very first request
  // — silently, and on a demo only until the next reset. Nothing on this path may
  // write those keys again.

  /** Write the four keys a seed owns, as runDemoReset would. */
  async function seedWrittenAiConfig(db: ReturnType<typeof getDb>) {
    for (const [key, value] of [
      ['ai_context', JSON.stringify('Seed AI context for county clerks.')],
      ['relevance_question', JSON.stringify('Seed relevance question?')],
      ['tag_taxonomy', JSON.stringify([{ name: 'Seed Tag', description: 'From the demo seed' }])],
      ['keywords', JSON.stringify(['seed-keyword'])],
    ] as const) {
      await db.insert(associationConfig).values({ key, value })
        .onConflictDoUpdate({ target: associationConfig.key, set: { value } })
    }
  }

  async function configRow(db: ReturnType<typeof getDb>, key: string): Promise<string | undefined> {
    const row = await db.select().from(associationConfig).where(eq(associationConfig.key, key)).get()
    return row?.value
  }

  async function expectSeedConfigIntact(db: ReturnType<typeof getDb>) {
    expect(await configRow(db, 'ai_context')).toBe(JSON.stringify('Seed AI context for county clerks.'))
    expect(await configRow(db, 'relevance_question')).toBe(JSON.stringify('Seed relevance question?'))
    expect(await configRow(db, 'tag_taxonomy')).toBe(JSON.stringify([{ name: 'Seed Tag', description: 'From the demo seed' }]))
    expect(await configRow(db, 'keywords')).toBe(JSON.stringify(['seed-keyword']))
  }

  it('leaves a demo tenant\'s seed-written config alone', async () => {
    const db = getDb(env.DB)
    await seedWrittenAiConfig(db)

    const res = await app.request('/api/config', { headers: { Cookie: cookie } },
      { ...env, DEMO_MODE: 'true' })
    expect(res.status).toBe(200)

    await expectSeedConfigIntact(db)
  })

  it('leaves a non-demo tenant\'s stored config alone', async () => {
    const db = getDb(env.DB)
    await seedWrittenAiConfig(db)

    const res = await app.request('/api/config', { headers: { Cookie: cookie } },
      { ...env, DEMO_MODE: undefined })
    expect(res.status).toBe(200)

    await expectSeedConfigIntact(db)
  })
})

describe('PUT /admin/config', () => {
  let cookie: string

  beforeEach(async () => {
    await clearDb()
    // requireAdmin gates the whole /admin/* router, so this needs an
    // admin-or-owner session — unlike the plain-member cookie GET /config uses.
    const userId = await seedUser({ role: 'owner' })
    const token = await seedSession(userId)
    cookie = `session=${token}`
  })

  it('rejects a non-modules key for a superadmin request, same as any other request', async () => {
    // Mirrors "reports demoLocked even for a superadmin request" above, but for
    // the second exemption-removal site: PUT /admin/config self-limits to
    // modules-only in demo mode, and an operator session must not bypass that
    // either. association_name is a real ALLOWED_CONFIG_KEYS entry (a key not
    // on that list would 400 on the unknown-key check before ever reaching the
    // demo lock, which would pass this test for the wrong reason).
    const res = await app.request('/api/admin/config', {
      method: 'PUT',
      headers: { Cookie: await operatorCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ association_name: 'Hacked' }),
    }, demoWithSuper)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Configuration is locked in demo mode' })
  })
})

describe('GET /config orgNoun', () => {
  let cookie: string

  beforeEach(async () => {
    await clearDb()
    const userId = await seedUser({ role: 'member' })
    const token = await seedSession(userId)
    cookie = `session=${token}`
  })

  it('GET /config resolves orgNoun from org_noun key', async () => {
    const db = getDb(env.DB)
    await db.insert(associationConfig).values({
      key: 'org_noun',
      value: JSON.stringify('coalition'),
    })
    const res = await SELF.fetch('http://localhost/api/config', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { orgNoun: string }
    expect(body.orgNoun).toBe('coalition')
  })

  it('GET /config falls back to position_label first word', async () => {
    const db = getDb(env.DB)
    await db.insert(associationConfig).values({
      key: 'position_label',
      value: JSON.stringify('Association position'),
    })
    const res = await SELF.fetch('http://localhost/api/config', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { orgNoun: string }
    expect(body.orgNoun).toBe('association')
  })

  it('GET /config defaults orgNoun to team', async () => {
    const res = await SELF.fetch('http://localhost/api/config', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { orgNoun: string }
    expect(body.orgNoun).toBe('team')
  })
})

describe('GET /config/sessions', () => {
  let cookie: string

  beforeEach(async () => {
    await clearDb()
    const userId = await seedUser({ role: 'member' })
    const token = await seedSession(userId)
    cookie = `session=${token}`
  })

  it('returns 400 when state param is missing', async () => {
    const res = await SELF.fetch('http://localhost/api/config/sessions', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(400)
  })

  it('proxies to central and returns sessions', async () => {
    const mockSessions = [
      { session_id: 1, session_name: '2025-2026 Regular Session', year_start: 2025, year_end: 2026 },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ sessions: mockSessions }),
    }))

    const res = await SELF.fetch('http://localhost/api/config/sessions?state=NJ', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { sessions: typeof mockSessions }
    expect(body.sessions).toEqual(mockSessions)
  })

  it('returns sessions: [] when central returns an error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => 'error' }))
    const res = await SELF.fetch('http://localhost/api/config/sessions?state=NJ', {
      headers: { Cookie: cookie },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { sessions: unknown[] }
    expect(body.sessions).toEqual([])
  })
})

describe('GET /config/sessions: the state goes into central\'s query as one value', () => {
  let cookie: string

  beforeEach(async () => {
    await clearDb()
    cookie = `session=${await seedSession(await seedUser({ role: 'member' }))}`
  })

  it('encodes a state that carries query syntax, so central sees no extra parameter', async () => {
    const urls: string[] = []
    stubFetch((url) => { urls.push(url); return new Response(JSON.stringify({ sessions: [] }), { status: 200 }) })
    const state = 'NJ&view=1#frag ../x'
    const res = await SELF.fetch(`http://localhost/api/config/sessions?state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie } })
    expect(res.status).toBe(200)
    const central = urls.map(u => new URL(u)).filter(u => u.pathname === '/api/bills/sessions')
    expect(central).toHaveLength(1)
    expect([...central[0].searchParams.keys()]).toEqual(['state'])
    expect(central[0].searchParams.get('state')).toBe(state)
    expect(central[0].hash).toBe('')
  })
})

describe('GET /config/custom-fields', () => {
  beforeEach(async () => {
    await clearDb()
  })

  it('returns pinned: false by default for a newly created field', async () => {
    const db = getDb(env.DB)
    await db.insert(customFieldDefinitions).values({
      id: 'field-1',
      name: 'Fiscal Note',
      slug: 'fiscal_note',
      type: 'text',
      options: null,
      displayOrder: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })

    const userId = await seedUser({ role: 'member' })
    const memberToken = await seedSession(userId)
    const res = await SELF.fetch('http://localhost/api/config/custom-fields', {
      headers: { Cookie: `session=${memberToken}` },
    })
    expect(res.status).toBe(200)
    const fields = await res.json() as { id: string; pinned: boolean }[]
    expect(fields).toHaveLength(1)
    expect(fields[0].pinned).toBe(false)
  })
})
