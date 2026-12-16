import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { app } from '../../src/index'
import { appFetch, clearDb, seedUser, seedSession, seedMagicLink, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { users, userSessions, magicLinks, authEvents } from '../../src/db/schema'
import { _resetSuperadminAllowlistCache } from '../../src/lib/superadminCentral'
import { dbTsToEpoch } from '../../../shared/time'
import { signSuperadminJwt } from '../../../shared/superadminJwt'
import {
  TEST_SUPERADMIN_PRIV, TEST_DASHBOARD_URL, instanceOrigin, seedDashboardUrl, cookieFrom,
  startHandoff, callback, operatorSignIn,
} from '../operatorSignIn'

const SUPER = 'super@example.com'
const DAY_MS = 24 * 60 * 60 * 1000

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Central's superadmin list, served as hashes. Any other call answers 404.
function centralWith(list: string[]) {
  return {
    fetch: async (req: Request) => {
      if (new URL(req.url).pathname === '/api/admin/superadmin/emails') {
        return new Response(JSON.stringify({ hashes: await Promise.all(list.map(sha256Hex)) }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    },
  }
}
const asEnv = (list: string[]) => ({ ...env, CENTRAL: centralWith(list) }) as unknown as typeof env
const centralDown = { ...env, CENTRAL: { fetch: async () => new Response('boom', { status: 500 }) } } as unknown as typeof env

// The allowlist cache answers for 5 minutes. Tests that change the list reset
// it, standing in for the refresh.
function delist() { _resetSuperadminAllowlistCache() }

const b64u = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
function b64uBytes(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
// A validly signed token with any claims, to build tokens the signer no longer makes.
async function mintRaw(payload: Record<string, unknown>): Promise<string> {
  const header = b64u(JSON.stringify({ alg: 'ES256', typ: 'JWT' }))
  const body = b64u(JSON.stringify(payload))
  const key = await crypto.subtle.importKey('jwk', JSON.parse(TEST_SUPERADMIN_PRIV), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${header}.${body}`)))
  return `${header}.${body}.${b64uBytes(sig)}`
}

const sessionRows = () => getDb(env.DB).select().from(userSessions).all()
const userRow = (email: string) => getDb(env.DB).select().from(users).where(eq(users.email, email)).get()
const location = (res: Response) => res.headers.get('location') ?? ''
const refusedToLogin = (res: Response) => {
  expect(res.status).toBe(302)
  expect(location(res)).toMatch(/\/login$/)
  expect(cookieFrom(res, 'session')).toBeFalsy()
}

beforeEach(async () => {
  stubFetch()
  await clearDb()
  _resetSuperadminAllowlistCache()
})

describe('GET /auth/operator/start', () => {
  it('sets a short-lived handoff cookie and sends the browser to the dashboard with this instance and the state', async () => {
    await seedDashboardUrl()
    const { res, state } = await startHandoff()
    expect(res.status).toBe(302)
    expect(state).toMatch(/^[A-Za-z0-9_-]{20,128}$/)
    const to = new URL(location(res))
    expect(`${to.origin}${to.pathname}`).toBe(`${TEST_DASHBOARD_URL}/admin/dash/handoff`)
    expect(to.searchParams.get('instance')).toBe(instanceOrigin())
    expect(to.searchParams.get('state')).toBe(state)
    // __Host-: Secure, Path=/, no Domain, so a sibling host under the parent domain can't plant it.
    const set = res.headers.getSetCookie().find((l) => l.startsWith('__Host-operator_state='))!
    expect(set).toMatch(/HttpOnly/i)
    expect(set).toMatch(/Secure/i)
    expect(set).toMatch(/SameSite=Lax/i)
    expect(set).toMatch(/Path=\/(;|$)/)
    expect(set).not.toMatch(/Domain=/i)
    expect(set).toMatch(/Max-Age=300/)
  })

  it('keeps the browser\'s secret out of the URL: the dashboard gets only its SHA-256', async () => {
    await seedDashboardUrl()
    const { state, cookie } = await startHandoff()
    expect(cookie).toMatch(/^[0-9a-f]{64}$/)
    expect(state).not.toBe(cookie)
    expect(state).toBe(await sha256Hex(cookie!))
  })

  it('makes a new state each time', async () => {
    await seedDashboardUrl()
    expect((await startHandoff()).state).not.toBe((await startHandoff()).state)
  })

  it('goes to the sign-in page when the dashboard address is unknown', async () => {
    const { res, state } = await startHandoff()
    refusedToLogin(res)
    expect(state).toBeNull()
  })

  it('goes to the sign-in page when no public key is configured', async () => {
    await seedDashboardUrl()
    const { res, state } = await startHandoff({ ...env, SUPERADMIN_JWT_PUBLIC_KEY: '' })
    refusedToLogin(res)
    expect(state).toBeNull()
  })
})

describe('GET /auth/operator/callback', () => {
  it('signs a listed superadmin in with an operator session and sends them home', async () => {
    const { res, session } = await operatorSignIn(SUPER, { name: 'Ada', title: 'Support', bindings: asEnv([SUPER]) })
    expect(res.status).toBe(302)
    expect(location(res)).toMatch(/\/$/)
    expect(session).toBeTruthy()
    // The handoff cookie is spent.
    const cleared = res.headers.getSetCookie().find((l) => l.startsWith('__Host-operator_state='))
    expect(cleared).toMatch(/^__Host-operator_state=;/)
    const user = await userRow(SUPER)
    expect(user).toMatchObject({ role: 'admin', name: 'Ada', title: 'Support', superadminProvisioned: 1 })
    const rows = await sessionRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].superadmin).toBe(1)
    const events = await getDb(env.DB).select().from(authEvents).where(eq(authEvents.event, 'verify_success')).all()
    expect(events.map((e) => e.userId)).toEqual([user!.id])
  })

  it('creates a 30-day session that slides like a member\'s', async () => {
    const e = asEnv([SUPER])
    const { session } = await operatorSignIn(SUPER, { bindings: e })
    const [row] = await sessionRows()
    expect(Math.abs(dbTsToEpoch(row.expiresAt) - (Date.now() + 30 * DAY_MS))).toBeLessThan(60_000)
    // Pull the expiry in, then use the session: it moves back out to 30 days.
    await getDb(env.DB).update(userSessions).set({ expiresAt: new Date(Date.now() + 2 * DAY_MS).toISOString().slice(0, 19).replace('T', ' ') }).where(eq(userSessions.id, row.id)) // ts-write-ok: test fixture in the stored SQLite shape
    const me = await app.request('/api/auth/me', { headers: { Cookie: `session=${session}` } }, e)
    expect(me.status).toBe(200)
    const [after] = await sessionRows()
    expect(Math.abs(dbTsToEpoch(after.expiresAt) - (Date.now() + 30 * DAY_MS))).toBeLessThan(60_000)
  })

  it('rejects a token minted for another instance', async () => {
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const { state, cookie } = await startHandoff(e)
    const token = await signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, { aud: 'https://other-instance.example.org', state: state! })
    refusedToLogin(await callback(token, cookie, e))
    expect(await sessionRows()).toHaveLength(0)
  })

  it('rejects a token when this instance\'s APP_URL is another origin', async () => {
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const { state, cookie } = await startHandoff(e)
    const token = await signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, { aud: instanceOrigin(), state: state! })
    refusedToLogin(await callback(token, cookie, { ...e, APP_URL: 'https://instance-b.example.org' }))
    expect(await sessionRows()).toHaveLength(0)
  })

  it('rejects a token whose state is not this browser\'s', async () => {
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const { cookie } = await startHandoff(e)
    const { state: other } = await startHandoff(e)
    const token = await signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, { aud: instanceOrigin(), state: other! })
    refusedToLogin(await callback(token, cookie, e))
    expect(await sessionRows()).toHaveLength(0)
  })

  it('rejects a cookie rebuilt from the token\'s state', async () => {
    // Someone who saw the callback URL can read the state out of the token.
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const { state } = await startHandoff(e)
    const token = await signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, { aud: instanceOrigin(), state: state! })
    refusedToLogin(await callback(token, state, e))
    expect(await sessionRows()).toHaveLength(0)
  })

  it('accepts a token once: a second presentation with the same cookie starts no session', async () => {
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const { state, cookie } = await startHandoff(e)
    const token = await signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, { aud: instanceOrigin(), state: state! })
    const first = await callback(token, cookie, e)
    expect(cookieFrom(first, 'session')).toBeTruthy()
    refusedToLogin(await callback(token, cookie, e))
    expect(await sessionRows()).toHaveLength(1)
  })

  it('rejects a token when the browser has no handoff cookie', async () => {
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const { state, cookie } = await startHandoff(e)
    const token = await signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, { aud: instanceOrigin(), state: state! })
    refusedToLogin(await callback(token, null, e))
    expect(await sessionRows()).toHaveLength(0)
  })

  it('rejects an expired token', async () => {
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const { state, cookie } = await startHandoff(e)
    const token = await signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, {
      aud: instanceOrigin(), state: state!, nowSec: Math.floor(Date.now() / 1000) - 120,
    })
    refusedToLogin(await callback(token, cookie, e))
    expect(await sessionRows()).toHaveLength(0)
  })

  it('rejects an old-style token: an 8-hour lifetime and the fixed audience', async () => {
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const { state, cookie } = await startHandoff(e)
    const now = Math.floor(Date.now() / 1000)
    const old = await mintRaw({ email: SUPER, name: 'Super', iss: 'floorvote-central', aud: 'floorvote-superadmin', jti: 'j1', iat: now, exp: now + 8 * 3600 })
    refusedToLogin(await callback(old, cookie, e))
    // Even with this instance's audience and the right state, an 8-hour lifetime is refused.
    const long = await mintRaw({ email: SUPER, name: 'Super', iss: 'floorvote-central', aud: instanceOrigin(), state, jti: 'j2', iat: now, exp: now + 8 * 3600 })
    refusedToLogin(await callback(long, cookie, e))
    expect(await sessionRows()).toHaveLength(0)
  })

  it('refuses an address that is not on the superadmin list', async () => {
    const { res } = await operatorSignIn(SUPER, { bindings: asEnv([]) })
    refusedToLogin(res)
    expect(await userRow(SUPER)).toBeUndefined()
  })

  it('refuses when the superadmin list cannot be read', async () => {
    const { res } = await operatorSignIn(SUPER, { bindings: centralDown })
    refusedToLogin(res)
    expect(await userRow(SUPER)).toBeUndefined()
  })

  it('goes to the sign-in page when no public key is configured', async () => {
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const { state, cookie } = await startHandoff(e)
    const token = await signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, { aud: instanceOrigin(), state: state! })
    refusedToLogin(await callback(token, cookie, { ...e, SUPERADMIN_JWT_PUBLIC_KEY: '' }))
  })

  it('marks an account the old flow created as provisioned', async () => {
    await seedUser({ email: SUPER, role: 'admin', invitedBy: null })
    await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    expect((await userRow(SUPER))!.superadminProvisioned).toBe(1)
  })

  it('leaves an invited member\'s account unmarked', async () => {
    const inviter = await seedUser({ role: 'owner' })
    await seedUser({ email: SUPER, role: 'admin', invitedBy: inviter })
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    expect(session).toBeTruthy()
    expect((await userRow(SUPER))!.superadminProvisioned).toBe(0)
  })
})

describe('the old superadmin_jwt cookie', () => {
  it('no longer creates a session on GET /auth/me', async () => {
    const now = Math.floor(Date.now() / 1000)
    const old = await mintRaw({ email: SUPER, name: 'Super', iss: 'floorvote-central', aud: 'floorvote-superadmin', jti: 'j1', iat: now, exp: now + 8 * 3600 })
    const res = await app.request('/api/auth/me', { headers: { Cookie: `superadmin_jwt=${old}` } }, asEnv([SUPER]))
    expect(res.status).toBe(401)
    expect(cookieFrom(res, 'session')).toBeFalsy()
    expect(await userRow(SUPER)).toBeUndefined()
  })
})

describe('an operator session after the list stops naming the address', () => {
  it('answers 401 on /auth/me and on a signed-in route, and ends the session', async () => {
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    expect((await app.request('/api/bills', { headers: { Cookie: `session=${session}` } }, asEnv([SUPER]))).status).toBe(200)
    delist()
    expect((await app.request('/api/auth/me', { headers: { Cookie: `session=${session}` } }, asEnv([]))).status).toBe(401)
    expect(await sessionRows()).toHaveLength(0)
  })

  it('answers 401 on a signed-in route', async () => {
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    delist()
    expect((await app.request('/api/bills', { headers: { Cookie: `session=${session}` } }, asEnv([]))).status).toBe(401)
    expect(await sessionRows()).toHaveLength(0)
  })

  it('answers 401 without ending the session while the list cannot be read', async () => {
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    delist()
    expect((await app.request('/api/bills', { headers: { Cookie: `session=${session}` } }, centralDown)).status).toBe(401)
    expect((await app.request('/api/auth/me', { headers: { Cookie: `session=${session}` } }, centralDown)).status).toBe(401)
    expect(await sessionRows()).toHaveLength(1)
  })

  it('sends no sign-in link to the provisioned account, answering as for an unknown address', async () => {
    await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    delist()
    const unknown = await appFetch('/api/auth/magic-link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'nobody@example.com' }),
    }, asEnv([]))
    const res = await appFetch('/api/auth/magic-link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: SUPER }),
    }, asEnv([]))
    expect(res.status).toBe(unknown.status)
    expect(await res.json()).toEqual(await unknown.json())
    expect(await getDb(env.DB).select().from(magicLinks).all()).toHaveLength(0)
    const kinds = (await getDb(env.DB).select().from(authEvents).where(eq(authEvents.email, SUPER)).all()).map((e) => e.event)
    expect(kinds).toContain('link_requested_unknown')
    expect(kinds).not.toContain('link_requested')
  })

  it('still sends a provisioned account a link while the address is listed', async () => {
    await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    await appFetch('/api/auth/magic-link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: SUPER }),
    }, asEnv([SUPER]))
    expect(await getDb(env.DB).select().from(magicLinks).all()).toHaveLength(1)
  })

  it('refuses a sign-in link the provisioned account already holds', async () => {
    await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    const id = (await userRow(SUPER))!.id
    const link = await seedMagicLink(id)
    await getDb(env.DB).delete(userSessions)
    delist()
    const res = await appFetch('/api/auth/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: link }),
    }, asEnv([]))
    expect(res.status).toBe(400)
    expect(cookieFrom(res, 'session')).toBeFalsy()
    expect(await sessionRows()).toHaveLength(0)
  })
})

describe('an invited member who is also listed, signed in by emailed link', () => {
  // An admin nobody invited is taken for an account the earlier operator
  // sign-in created and flagged by the backfill, so it is not this case.
  it('keeps working after the list stops naming them', async () => {
    const owner = await seedUser({ role: 'owner' })
    const id = await seedUser({ email: SUPER, role: 'admin', invitedBy: owner })
    const cookie = `session=${await seedSession(id)}`
    expect((await app.request('/api/bills', { headers: { Cookie: cookie } }, asEnv([SUPER]))).status).toBe(200)
    delist()
    expect((await app.request('/api/bills', { headers: { Cookie: cookie } }, asEnv([]))).status).toBe(200)
    expect((await app.request('/api/auth/me', { headers: { Cookie: cookie } }, asEnv([]))).status).toBe(200)
    expect(await sessionRows()).toHaveLength(1)
  })

  it('holds no operator authority: a deactivated account stays locked out', async () => {
    const id = await seedUser({ email: SUPER, role: 'admin', deactivatedAt: '2026-01-01 00:00:00' })
    const cookie = `session=${await seedSession(id)}`
    expect((await app.request('/api/bills', { headers: { Cookie: cookie } }, asEnv([SUPER]))).status).toBe(403)
  })
})

describe('operator authority', () => {
  it('comes with an operator session: a deactivated account still gets in', async () => {
    await seedUser({ email: SUPER, role: 'admin', deactivatedAt: '2026-01-01 00:00:00' })
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    expect((await app.request('/api/bills', { headers: { Cookie: `session=${session}` } }, asEnv([SUPER]))).status).toBe(200)
  })

  it('is reported as isSuperadmin on /auth/me', async () => {
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    const me = await app.request('/api/auth/me', { headers: { Cookie: `session=${session}` } }, asEnv([SUPER]))
    expect((await me.json() as { isSuperadmin?: boolean }).isSuperadmin).toBe(true)
  })

  it('refuses an operator session an email change', async () => {
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    const res = await app.request('/api/users/me/email-change', {
      method: 'POST', headers: { Cookie: `session=${session}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'new@example.com' }),
    }, asEnv([SUPER]))
    expect(res.status).toBe(403)
  })
})

describe('GET /auth/demo-mode', () => {
  it('does not tell visitors whether operator sign-in is set up', async () => {
    await seedDashboardUrl()
    const body = await (await app.request('/api/auth/demo-mode', {}, env)).json() as Record<string, unknown>
    expect(body).not.toHaveProperty('operatorSignIn')
  })
})
