import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'
import { isTenantSurfaceAllowed } from '../../src/lib/tenantSurface'

const TEST_ENV: any = { ...env, ADMIN_SECRET: 'admin-secret', SUPERADMIN_EMAILS: 'a@x.com, B@x.com' }

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

describe('GET /api/admin/superadmin/emails (D3)', () => {
  it('returns SHA-256 hashes of the normalized allowlist', async () => {
    const res = await app.fetch(
      new Request('http://central/api/admin/superadmin/emails', { headers: { 'x-admin-secret': 'admin-secret' } }),
      TEST_ENV,
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { hashes: string[] }
    const expected = [await sha256Hex('a@x.com'), await sha256Hex('b@x.com')].sort()
    expect([...body.hashes].sort()).toEqual(expected)
  })

  it('does not leak plaintext emails', async () => {
    const res = await app.fetch(
      new Request('http://central/api/admin/superadmin/emails', { headers: { 'x-admin-secret': 'admin-secret' } }),
      TEST_ENV,
    )
    const text = await res.text()
    expect(text).not.toContain('a@x.com')
    expect(text).not.toContain('b@x.com')
  })

  it('requires the admin secret', async () => {
    const res = await app.fetch(new Request('http://central/api/admin/superadmin/emails'), TEST_ENV)
    expect(res.status).toBe(401)
  })

  it('is on the tenant-reachable surface allowlist', () => {
    expect(isTenantSurfaceAllowed('GET', '/api/admin/superadmin/emails')).toBe(true)
  })
})

// Sign-out everywhere: revoking an address by email records a cutoff, and the
// list instances fetch carries it, so each instance ends that person's operator
// sessions started before it at its next refresh.
describe('GET /api/admin/superadmin/emails: sign-out cutoffs', () => {
  beforeEach(async () => { await clearDb() })
  afterEach(() => { vi.useRealTimers() })

  function emails(e = TEST_ENV) {
    return app.fetch(new Request('http://central/api/admin/superadmin/emails', { headers: { 'x-admin-secret': 'admin-secret' } }), e)
  }
  function revoke(email: string) {
    return app.fetch(
      new Request('http://central/api/admin/superadmin/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-secret': 'admin-secret' },
        body: JSON.stringify({ email }),
      }),
      TEST_ENV,
    )
  }
  type Body = { hashes: string[]; notBefore: Record<string, number> }

  it('carries an empty notBefore when nobody was revoked', async () => {
    const body = (await (await emails()).json()) as Body
    expect(body.notBefore).toEqual({})
  })

  it("carries a revoked address's cutoff under its hash, and none for an address never revoked", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
    const res = await revoke(' A@x.com ')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ notBefore: Date.parse('2026-12-15T12:00:00Z') / 1000 })
    const body = (await (await emails()).json()) as Body
    expect(body.notBefore).toEqual({ [await sha256Hex('a@x.com')]: Date.parse('2026-12-15T12:00:00Z') / 1000 })
    expect(body.notBefore[await sha256Hex('b@x.com')]).toBeUndefined()
  })

  it('moves the cutoff forward on a second revoke', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
    await revoke('a@x.com')
    vi.setSystemTime(new Date('2026-12-15T13:00:00Z'))
    await revoke('a@x.com')
    const body = (await (await emails()).json()) as Body
    expect(body.notBefore[await sha256Hex('a@x.com')]).toBe(Date.parse('2026-12-15T13:00:00Z') / 1000)
  })

  it('leaves out the cutoff of an address no longer on the list', async () => {
    await revoke('a@x.com')
    const body = (await (await emails({ ...TEST_ENV, SUPERADMIN_EMAILS: 'b@x.com' })).json()) as Body
    expect(body.notBefore).toEqual({})
    expect(body.hashes).toEqual([await sha256Hex('b@x.com')])
  })
})
