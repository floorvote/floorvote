import { describe, it, expect, beforeEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'
import { eq } from 'drizzle-orm'

const AUTH = { 'x-admin-secret': 'sek', 'content-type': 'application/json' }
const TEST_ENV: any = { ...env, ADMIN_SECRET: 'sek' }

beforeEach(async () => { await clearDb() })

async function register(body: object, envOverride?: any) {
  return app.fetch(
    new Request('http://central/api/tenants/register', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify(body),
    }),
    envOverride ?? TEST_ENV,
  )
}

async function tenantRow(tenantId: string) {
  const db = drizzle(env.DB, { schema })
  return db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, tenantId)).get()
}

// ── H3: apiUrl validation ──────────────────────────────────────────────────

describe('POST /tenants/register — apiUrl validation (H3)', () => {
  it('accepts a valid https URL and writes the row', async () => {
    const res = await register({ tenantId: 'ri', name: 'RI', apiUrl: 'https://ri.example.com', stateCoverage: ['RI'] })
    expect(res.status).toBe(200)
    const row = await tenantRow('ri')
    expect(row).toBeTruthy()
    expect(row!.apiUrl).toBe('https://ri.example.com')
  })

  it('rejects http:// and writes no row', async () => {
    const res = await register({ tenantId: 'http-test', name: 'X', apiUrl: 'http://ri.example.com', stateCoverage: [] })
    expect(res.status).toBe(400)
    const row = await tenantRow('http-test')
    expect(row).toBeUndefined()
  })

  it('rejects https://localhost and writes no row', async () => {
    const res = await register({ tenantId: 'local-test', name: 'X', apiUrl: 'https://localhost', stateCoverage: [] })
    expect(res.status).toBe(400)
    const row = await tenantRow('local-test')
    expect(row).toBeUndefined()
  })

  it('rejects https://127.0.0.1 and writes no row', async () => {
    const res = await register({ tenantId: 'loop-test', name: 'X', apiUrl: 'https://127.0.0.1', stateCoverage: [] })
    expect(res.status).toBe(400)
    expect(await tenantRow('loop-test')).toBeUndefined()
  })

  it('rejects https://[::1] IPv6 loopback and writes no row', async () => {
    const res = await register({ tenantId: 'ipv6-test', name: 'X', apiUrl: 'https://[::1]', stateCoverage: [] })
    expect(res.status).toBe(400)
    expect(await tenantRow('ipv6-test')).toBeUndefined()
  })

  it('rejects http://169.254.169.254 AWS metadata and writes no row', async () => {
    const res = await register({ tenantId: 'meta-test', name: 'X', apiUrl: 'http://169.254.169.254', stateCoverage: [] })
    expect(res.status).toBe(400)
    expect(await tenantRow('meta-test')).toBeUndefined()
  })

  it('rejects https://10.0.0.1 private IP and writes no row', async () => {
    const res = await register({ tenantId: 'private-test', name: 'X', apiUrl: 'https://10.0.0.1', stateCoverage: [] })
    expect(res.status).toBe(400)
    expect(await tenantRow('private-test')).toBeUndefined()
  })

  it('rejects https://foo.local and writes no row', async () => {
    const res = await register({ tenantId: 'dotlocal-test', name: 'X', apiUrl: 'https://foo.local', stateCoverage: [] })
    expect(res.status).toBe(400)
    expect(await tenantRow('dotlocal-test')).toBeUndefined()
  })

  it('rejects bare hostname (no dot) and writes no row', async () => {
    const res = await register({ tenantId: 'bare-test', name: 'X', apiUrl: 'https://internal', stateCoverage: [] })
    expect(res.status).toBe(400)
    expect(await tenantRow('bare-test')).toBeUndefined()
  })

  it('rejects missing apiUrl and writes no row', async () => {
    const res = await register({ tenantId: 'no-url', name: 'X', stateCoverage: [] })
    expect(res.status).toBe(400)
    expect(await tenantRow('no-url')).toBeUndefined()
  })

  it('rejects malformed string and writes no row', async () => {
    const res = await register({ tenantId: 'bad-url', name: 'X', apiUrl: 'not-a-url', stateCoverage: [] })
    expect(res.status).toBe(400)
    expect(await tenantRow('bad-url')).toBeUndefined()
  })

  it('returns an error message in the response body', async () => {
    const res = await register({ tenantId: 'err-msg', name: 'X', apiUrl: 'http://ri.example.com', stateCoverage: [] })
    expect(res.status).toBe(400)
    const body = await res.json() as any
    expect(body.error).toBeTruthy()
  })
})

// ── H3 (regression): valid re-register preserves state_coverage merge ──────

describe('POST /tenants/register — state_coverage merge still works after H3 fix', () => {
  it('valid re-register merges coverage rather than overwriting', async () => {
    await register({ tenantId: 'cov', name: 'Cov', apiUrl: 'https://ri.example.com', stateCoverage: ['NJ', 'RI'] })
    await register({ tenantId: 'cov', name: 'Cov', apiUrl: 'https://ri.example.com', stateCoverage: ['CA'] })
    const row = await tenantRow('cov')
    expect(JSON.parse(row!.stateCoverage)).toEqual(['NJ', 'RI', 'CA'])
  })
})

// ── H4: cross-tenant re-homing mitigation ─────────────────────────────────

describe('POST /tenants/register — apiUrl origin change (H4: auto-heal + warn)', () => {
  it('accepts an origin change and auto-heals the stored apiUrl', async () => {
    // First registration
    await register({ tenantId: 'ri', name: 'RI', apiUrl: 'https://ri.example.com', stateCoverage: ['RI'] })

    // A changed origin (e.g. an operator domain migration) is accepted rather than
    // rejected: register is already ADMIN_SECRET/binding-gated, and a hard 400 here
    // silently froze a tenant's config/keyword sync after a real migration. The handler
    // logs a warning and updates the stored apiUrl.
    const res = await register({ tenantId: 'ri', name: 'RI-migrated', apiUrl: 'https://ri.newdomain.com', stateCoverage: ['RI'] })
    expect(res.status).toBe(200)

    // Stored apiUrl is auto-healed to the new origin
    const row = await tenantRow('ri')
    expect(row!.apiUrl).toBe('https://ri.newdomain.com')
  })

  it('allows re-register with the same origin (update name / add states)', async () => {
    await register({ tenantId: 'ri', name: 'RI', apiUrl: 'https://ri.example.com', stateCoverage: ['RI'] })
    const res = await register({ tenantId: 'ri', name: 'RI Updated', apiUrl: 'https://ri.example.com', stateCoverage: ['PA'] })
    expect(res.status).toBe(200)

    const row = await tenantRow('ri')
    // Name updated
    expect(row!.name).toBe('RI Updated')
    // Coverage merged (RI + PA)
    expect(JSON.parse(row!.stateCoverage)).toEqual(expect.arrayContaining(['RI', 'PA']))
  })

  it('allows re-register with same origin but different path/trailing-slash variants', async () => {
    await register({ tenantId: 'ri', name: 'RI', apiUrl: 'https://ri.example.com', stateCoverage: ['RI'] })
    // Same hostname, different path — same origin, should be allowed
    const res = await register({ tenantId: 'ri', name: 'RI', apiUrl: 'https://ri.example.com/api', stateCoverage: ['RI'] })
    expect(res.status).toBe(200)
  })

  it('first-time registration (no existing row) always succeeds with a valid URL', async () => {
    const res = await register({ tenantId: 'brand-new', name: 'New', apiUrl: 'https://new.example.com', stateCoverage: ['MA'] })
    expect(res.status).toBe(200)
    const row = await tenantRow('brand-new')
    expect(row!.apiUrl).toBe('https://new.example.com')
  })
})

// ── Task 9: operator-side personalization signal ──────────────────────────

describe('POST /tenants/register — aiContextPersonalized', () => {
  it('stores whether the tenant has personalized its AI context', async () => {
    const res = await register({
      tenantId: 'nj-clerks',
      name: 'NJ Clerks',
      apiUrl: 'https://nj.example.com',
      stateCoverage: ['NJ'],
      keywords: ['election'],
      aiContextPersonalized: true,
    })
    expect(res.status).toBe(200)

    const row = await tenantRow('nj-clerks')
    expect(row?.aiContextPersonalized).toBe(true)
  })

  it('defaults to not-personalized when the field is absent', async () => {
    const res = await register({
      tenantId: 'old-tenant',
      name: 'Old Tenant',
      apiUrl: 'https://old.example.com',
      stateCoverage: ['NJ'],
      keywords: [],
    })
    expect(res.status).toBe(200)

    const row = await tenantRow('old-tenant')
    expect(row?.aiContextPersonalized).toBe(false)
  })

  it('updates the value on re-registration (does not stick at the first value)', async () => {
    await register({
      tenantId: 'flip',
      name: 'Flip',
      apiUrl: 'https://flip.example.com',
      stateCoverage: ['NJ'],
      keywords: [],
      aiContextPersonalized: false,
    })
    let row = await tenantRow('flip')
    expect(row?.aiContextPersonalized).toBe(false)

    await register({
      tenantId: 'flip',
      name: 'Flip',
      apiUrl: 'https://flip.example.com',
      stateCoverage: ['NJ'],
      keywords: [],
      aiContextPersonalized: true,
    })
    row = await tenantRow('flip')
    expect(row?.aiContextPersonalized).toBe(true)
  })
})

// ── Keyword limits ─────────────────────────────────────────────────────────

describe('POST /tenants/register — keyword limits', () => {
  async function registryKeywords(tenantId: string) {
    const db = drizzle(env.DB, { schema })
    const rows = await db.select().from(schema.keywordRegistry).where(eq(schema.keywordRegistry.tenantId, tenantId)).all()
    return rows.map(r => r.keyword).sort()
  }

  it('keeps a keyword over 60 characters or 3 wildcards, drops one over 200 characters, and logs the count', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await register({
      tenantId: 'kw-limits',
      name: 'KW',
      apiUrl: 'https://kw.example.com',
      stateCoverage: ['NJ'],
      keywords: ['election', 'a'.repeat(61), 'a*b*c*d*e', 'ballot*', 42, 'a'.repeat(200), 'b'.repeat(201)],
    })
    expect(res.status).toBe(200)
    expect(await registryKeywords('kw-limits')).toEqual(['a'.repeat(200), 'a'.repeat(61), 'a*b*c*d*e', 'ballot*', 'election'].sort())
    expect(warn.mock.calls.some(call => String(call[0]).includes('ignored 2 keywords'))).toBe(true)
    warn.mockRestore()
  })

  it('keeps the first 500 keywords and logs how many were dropped', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await register({
      tenantId: 'kw-count',
      name: 'KW',
      apiUrl: 'https://kwc.example.com',
      stateCoverage: ['NJ'],
      keywords: Array.from({ length: 503 }, (_, i) => `kw${i}`),
    })
    expect(res.status).toBe(200)
    const kept = await registryKeywords('kw-count')
    expect(kept).toHaveLength(500)
    expect(kept).toContain('kw499')
    expect(kept).not.toContain('kw500')
    expect(warn.mock.calls.some(call => String(call[0]).includes('dropped 3 keywords'))).toBe(true)
    warn.mockRestore()
  })

  it('keeps an all-star match-all keyword, as the instance treats it', async () => {
    const res = await register({ tenantId: 'kw-all', name: 'KW', apiUrl: 'https://kwa.example.com', stateCoverage: ['NJ'], keywords: ['****'] })
    expect(res.status).toBe(200)
    expect(await registryKeywords('kw-all')).toEqual(['****'])
  })

  it('matches a worst-case keyword within the cap promptly through central\'s import', async () => {
    const { matchesKeywords } = await import('../../src/lib/keywords')
    const start = performance.now()
    matchesKeywords('a1 '.repeat(350_000) + 'abc', ['a*a*a*ab'])
    expect(performance.now() - start).toBeLessThan(2000)
  })

  it('matches a keyword well over the cap promptly through central\'s import', async () => {
    const { matchesKeywords } = await import('../../src/lib/keywords')
    // 200 characters, 10 wildcards. Every piece is in the text, but the last never ends at a boundary.
    const kw = Array.from({ length: 10 }, () => 'a'.repeat(17)).join('*') + '*' + 'a'.repeat(20)
    const start = performance.now()
    expect(matchesKeywords(('a'.repeat(40) + '1 ').repeat(24_000) + 'abc', [kw])).toBe(false)
    expect(performance.now() - start).toBeLessThan(2000)
  })
})
