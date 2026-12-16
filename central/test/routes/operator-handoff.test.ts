import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'
import { createAdminSession, hashToken } from '../../src/lib/adminAuth'
import { saveSuperadminProfile } from '../../src/lib/superadminProfile'
import { signSuperadminJwt, verifySuperadminJwt } from '../../src/lib/superadminJwt'

// Operator sign-in: the dashboard's own session is the only proof central accepts
// from a browser, and central hands an instance a one-minute token bound to that
// instance's origin and the browser's handoff nonce.

async function genKeys(): Promise<{ priv: string; pub: string }> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  return {
    priv: JSON.stringify(await crypto.subtle.exportKey('jwk', (kp as CryptoKeyPair).privateKey)),
    pub: JSON.stringify(await crypto.subtle.exportKey('jwk', (kp as CryptoKeyPair).publicKey)),
  }
}

const keys = await genKeys()

const TEST_ENV: any = {
  ...env,
  SUPERADMIN_JWT_PRIVATE_KEY: keys.priv,
  SUPERADMIN_JWT_PUBLIC_KEY: keys.pub,
  SUPERADMIN_EMAILS: 'admin@example.com,other@example.com',
  ADMIN_APP_URL: 'https://admin.example.com',
  ADMIN_SECRET: 'admin-secret',
}

const db = () => drizzle(env.DB, { schema })

const INSTANCE = 'https://ri.example.org'
const STATE = 'abcdefghijklmnopqrstuvwxyz012345' // 32 base64url characters

beforeEach(async () => {
  await clearDb()
  await db().insert(schema.tenants).values([
    { tenantId: 'ri', name: 'RI', apiUrl: `${INSTANCE}/`, stateCoverage: '["RI"]', active: true } as any,
    { tenantId: 'old', name: 'Old', apiUrl: 'https://old.example.org', stateCoverage: '["NJ"]', active: false } as any,
  ])
})

async function sessionCookie(email: string): Promise<string> {
  const { rawToken } = await createAdminSession(db(), email)
  return `admin_session=${rawToken}`
}

function get(path: string, cookie?: string, e = TEST_ENV) {
  return app.fetch(new Request(`http://central${path}`, { headers: cookie ? { Cookie: cookie } : {} }), e)
}

// Sign in by emailed link the way the dashboard does, and return the response.
async function signInByLink(email: string, e = TEST_ENV): Promise<Response> {
  const raw = 'k'.repeat(60) + Math.random().toString(16).slice(2, 6)
  await db().insert(schema.magicLinks).values({
    id: crypto.randomUUID(), email, tokenHash: await hashToken(raw), expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })
  return app.fetch(
    new Request('http://central/admin/dash/auth/callback', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: raw }),
    }),
    e,
  )
}

function handoffPath(instance: string, state: string): string {
  return `/admin/dash/handoff?instance=${encodeURIComponent(instance)}&state=${encodeURIComponent(state)}`
}

describe('a superadmin_jwt cookie is not a sign-in on central', () => {
  it('gets 401 on /admin/dash/auth/me with only that cookie', async () => {
    const jwt = await signSuperadminJwt('admin@example.com', 'Ada', keys.priv, { aud: 'https://admin.example.com', state: STATE })
    const res = await get('/admin/dash/auth/me', `superadmin_jwt=${jwt}`)
    expect(res.status).toBe(401)
    expect(res.headers.get('Set-Cookie') ?? '').not.toMatch(/admin_session=[^;]/)
  })

  it('gets 401 on a requireAdmin route with only that cookie', async () => {
    const jwt = await signSuperadminJwt('admin@example.com', 'Ada', keys.priv, { aud: 'https://admin.example.com', state: STATE })
    const res = await get('/admin/dash/overview', `superadmin_jwt=${jwt}`)
    expect(res.status).toBe(401)
  })
})

describe('emailed-link sign-in', () => {
  it('sets only admin_session, and expires any leftover superadmin_jwt on the parent domain', async () => {
    const res = await signInByLink('admin@example.com')
    expect(res.status).toBe(200)
    const setCookie = res.headers.get('Set-Cookie') ?? ''
    expect(setCookie).toMatch(/admin_session=[^;]+;/)
    // The only superadmin_jwt cookie in the response is an expiry with an empty value.
    expect(setCookie).not.toMatch(/superadmin_jwt=[^;]/)
    expect(setCookie).toMatch(/superadmin_jwt=;[^,]*Domain=\.example\.com/i)
    expect(setCookie).toMatch(/superadmin_jwt=;[^,]*(Max-Age=0|Expires=Thu, 01 Jan 1970)/i)
  })
})

describe('logout', () => {
  it('ends the session, so replaying the pre-logout cookies gets 401, and expires superadmin_jwt', async () => {
    const signIn = await signInByLink('admin@example.com')
    const session = (signIn.headers.get('Set-Cookie') ?? '').match(/admin_session=([^;,]+)/)![1]
    const oldJwt = await signSuperadminJwt('admin@example.com', 'Ada', keys.priv, { aud: 'https://admin.example.com', state: STATE })
    const replay = `admin_session=${session}; superadmin_jwt=${oldJwt}`
    expect((await get('/admin/dash/auth/me', replay)).status).toBe(200)

    const out = await app.fetch(
      new Request('http://central/admin/dash/auth/logout', { method: 'POST', headers: { Cookie: replay } }),
      TEST_ENV,
    )
    expect(out.status).toBe(200)
    const sc = out.headers.get('Set-Cookie') ?? ''
    expect(sc).toMatch(/superadmin_jwt=;[^,]*Domain=\.example\.com/i)

    expect((await get('/admin/dash/auth/me', replay)).status).toBe(401)
    expect((await get('/admin/dash/overview', replay)).status).toBe(401)
  })
})

describe('a session whose address leaves SUPERADMIN_EMAILS', () => {
  const paths = [
    '/admin/dash/auth/me',
    '/admin/dash/overview',
    '/admin/dash/engagement/overview',
    '/admin/dash/unknown-logins',
    '/admin/dash/profile',
  ]
  for (const path of paths) {
    it(`is rejected on ${path}`, async () => {
      const cookie = await sessionCookie('other@example.com')
      const delisted = { ...TEST_ENV, SUPERADMIN_EMAILS: 'admin@example.com' }
      expect((await get(path, cookie, delisted)).status).toBe(401)
    })
  }

  it('cannot start a handoff', async () => {
    const cookie = await sessionCookie('other@example.com')
    const delisted = { ...TEST_ENV, SUPERADMIN_EMAILS: 'admin@example.com' }
    const res = await get(handoffPath(INSTANCE, STATE), cookie, delisted)
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('https://admin.example.com/')
  })
})

describe('session renewal', () => {
  it('moves an expiry less than 29 days away to 30 days from now and re-sets the cookie', async () => {
    const { rawToken } = await createAdminSession(db(), 'admin@example.com', { ttlMs: 20 * 24 * 3600 * 1000 })
    const res = await get('/admin/dash/auth/me', `admin_session=${rawToken}`)
    expect(res.status).toBe(200)
    const sc = res.headers.get('Set-Cookie') ?? ''
    expect(sc).toMatch(new RegExp(`admin_session=${rawToken};`))
    const row = await db().select().from(schema.adminSessions).where(eq(schema.adminSessions.tokenHash, await hashToken(rawToken))).get()
    const daysLeft = (new Date(row!.expiresAt).getTime() - Date.now()) / (24 * 3600 * 1000)
    expect(daysLeft).toBeGreaterThan(29.9)
    expect(daysLeft).toBeLessThanOrEqual(30)
  })

  it('renews on a requireAdmin route too', async () => {
    const { rawToken } = await createAdminSession(db(), 'admin@example.com', { ttlMs: 20 * 24 * 3600 * 1000 })
    const res = await get('/admin/dash/overview', `admin_session=${rawToken}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('Set-Cookie') ?? '').toMatch(new RegExp(`admin_session=${rawToken};`))
  })

  it('writes nothing and sets no cookie for a session renewed within the last day', async () => {
    const { rawToken, expiresAt } = await createAdminSession(db(), 'admin@example.com')
    const res = await get('/admin/dash/auth/me', `admin_session=${rawToken}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('Set-Cookie') ?? '').not.toMatch(/admin_session=/)
    const row = await db().select().from(schema.adminSessions).where(eq(schema.adminSessions.tokenHash, await hashToken(rawToken))).get()
    expect(row!.expiresAt).toBe(expiresAt)
  })
})

describe('POST /api/admin/superadmin/revoke with { email }', () => {
  function revoke(body: unknown) {
    return app.fetch(
      new Request('http://central/api/admin/superadmin/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-secret': 'admin-secret' },
        body: JSON.stringify(body),
      }),
      TEST_ENV,
    )
  }

  it("ends every dashboard session for that address and leaves others' alone", async () => {
    const a1 = await sessionCookie('admin@example.com')
    const a2 = await sessionCookie('admin@example.com')
    const b = await sessionCookie('other@example.com')
    const res = await revoke({ email: ' Admin@Example.com ' })
    expect(res.status).toBe(200)
    expect((await get('/admin/dash/auth/me', a1)).status).toBe(401)
    expect((await get('/admin/dash/auth/me', a2)).status).toBe(401)
    expect((await get('/admin/dash/auth/me', b)).status).toBe(200)
  })

  it('still accepts { jti } and { token } without error', async () => {
    expect((await revoke({ jti: 'jti-123' })).status).toBe(200)
    expect((await revoke({ token: 'aaa.bbb.ccc' })).status).toBe(200)
  })
})

describe('GET /admin/dash/handoff', () => {
  it('redirects to the dashboard sign-in page without a session', async () => {
    const res = await get(handoffPath(INSTANCE, STATE))
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('https://admin.example.com/')
  })

  it('does not accept the bearer secret, which names no person', async () => {
    const res = await app.fetch(
      new Request(`http://central${handoffPath(INSTANCE, STATE)}`, { headers: { Authorization: 'Bearer admin-secret' } }),
      TEST_ENV,
    )
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('https://admin.example.com/')
  })

  it('answers 400 for an origin no registered instance has', async () => {
    const cookie = await sessionCookie('admin@example.com')
    for (const instance of [
      'https://evil.example.net',
      'https://old.example.org', // registered but inactive
      `${INSTANCE}/somewhere`, // not an origin
      `${INSTANCE}.evil.example.net`,
      'http://ri.example.org',
      'not a url',
      '',
    ]) {
      const res = await get(handoffPath(instance, STATE), cookie)
      expect(res.status, instance).toBe(400)
      expect(res.headers.get('Location'), instance).toBeNull()
    }
  })

  it('answers 400 for a malformed state', async () => {
    const cookie = await sessionCookie('admin@example.com')
    for (const state of ['short', 'a'.repeat(129), `${'a'.repeat(30)}!`, `${'a'.repeat(30)}=`, '']) {
      const res = await get(handoffPath(INSTANCE, state), cookie)
      expect(res.status, state).toBe(400)
    }
  })

  it('redirects to the registered origin with a token that verifies only with that audience and state', async () => {
    const cookie = await sessionCookie('admin@example.com')
    const res = await get(handoffPath(INSTANCE, STATE), cookie)
    expect(res.status).toBe(302)
    const location = new URL(res.headers.get('Location')!)
    expect(location.origin).toBe(INSTANCE)
    expect(location.pathname).toBe('/api/auth/operator/callback')
    const token = location.searchParams.get('token')!
    expect(res.headers.get('Cache-Control')).toMatch(/no-store/)

    expect(await verifySuperadminJwt(token, keys.pub, { aud: INSTANCE, state: STATE })).toMatchObject({ email: 'admin@example.com' })
    expect(await verifySuperadminJwt(token, keys.pub, { aud: 'https://other.example.org', state: STATE })).toBeNull()
    expect(await verifySuperadminJwt(token, keys.pub, { aud: INSTANCE, state: `${STATE}x` })).toBeNull()
    expect(await verifySuperadminJwt(token, keys.pub, { aud: 'https://admin.example.com', state: STATE })).toBeNull()
  })

  it('carries the saved profile, and no profile for a superadmin who has not set one', async () => {
    const cookie = await sessionCookie('admin@example.com')
    const tokenFrom = async () => {
      const res = await get(handoffPath(INSTANCE, STATE), cookie)
      return new URL(res.headers.get('Location')!).searchParams.get('token')!
    }
    expect((await verifySuperadminJwt(await tokenFrom(), keys.pub, { aud: INSTANCE, state: STATE }))?.title).toBeNull()

    await saveSuperadminProfile(db(), 'admin@example.com', { name: 'Ada', title: 'Operator support' })
    expect(await verifySuperadminJwt(await tokenFrom(), keys.pub, { aud: INSTANCE, state: STATE }))
      .toMatchObject({ name: 'Ada', title: 'Operator support' })
  })

  it('sets no superadmin_jwt cookie', async () => {
    const cookie = await sessionCookie('admin@example.com')
    const res = await get(handoffPath(INSTANCE, STATE), cookie)
    expect(res.headers.get('Set-Cookie') ?? '').not.toMatch(/superadmin_jwt=/)
  })

  it('answers 503 when no signing key is set', async () => {
    const cookie = await sessionCookie('admin@example.com')
    const res = await get(handoffPath(INSTANCE, STATE), cookie, { ...TEST_ENV, SUPERADMIN_JWT_PRIVATE_KEY: undefined })
    expect(res.status).toBe(503)
  })
})
