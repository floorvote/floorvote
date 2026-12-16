import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { app } from '../../src/index'
import { appFetch, clearDb, seedUser, seedSession, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { users, userSessions, magicLinks } from '../../src/db/schema'
import { _resetSuperadminAllowlistCache, superadminEmailStatus } from '../../src/lib/superadminCentral'
import { signSuperadminJwt } from '../../../shared/superadminJwt'
import {
  TEST_SUPERADMIN_PRIV, TEST_DASHBOARD_URL, instanceOrigin, seedDashboardUrl, cookieFrom,
  startHandoff, callback, operatorSignIn,
} from '../operatorSignIn'

const SUPER = 'super@example.com'

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Central's superadmin list, served as hashes, with optional per-address
// sign-out cutoffs in epoch seconds keyed by the same hash.
function centralWith(list: string[], notBefore?: Record<string, number>) {
  return {
    fetch: async (req: Request) => {
      if (new URL(req.url).pathname !== '/api/admin/superadmin/emails') return new Response('not found', { status: 404 })
      const body: { hashes: string[]; notBefore?: Record<string, number> } = { hashes: await Promise.all(list.map(sha256Hex)) }
      if (notBefore) {
        body.notBefore = Object.fromEntries(await Promise.all(Object.entries(notBefore).map(async ([e, t]) => [await sha256Hex(e), t] as const)))
      }
      return new Response(JSON.stringify(body), { status: 200 })
    },
  }
}
const asEnv = (list: string[], notBefore?: Record<string, number>) =>
  ({ ...env, CENTRAL: centralWith(list, notBefore) }) as unknown as typeof env

const delist = () => _resetSuperadminAllowlistCache()
const userRow = (email: string) => getDb(env.DB).select().from(users).where(eq(users.email, email)).get()
const sessionCount = async () => (await getDb(env.DB).select().from(userSessions).all()).length
const flag = async (id: string) => getDb(env.DB).update(users).set({ superadminProvisioned: 1 }).where(eq(users.id, id))
const get = (path: string, cookie: string, e: object) => app.request(path, { headers: { Cookie: cookie } }, e)
const nowSec = () => Math.floor(Date.now() / 1000)

beforeEach(async () => {
  stubFetch()
  await clearDb()
  _resetSuperadminAllowlistCache()
})

describe('a superadmin-provisioned account signed in by emailed link', () => {
  it('is re-checked on every request: once delisted, /auth/me and a signed-in route answer 401 and the session ends', async () => {
    const id = await seedUser({ email: SUPER, role: 'admin' })
    await flag(id)
    const cookie = `session=${await seedSession(id)}`
    expect((await get('/api/bills', cookie, asEnv([SUPER]))).status).toBe(200)
    delist()
    expect((await get('/api/auth/me', cookie, asEnv([]))).status).toBe(401)
    expect(await sessionCount()).toBe(0)
  })

  it('answers 401 on a signed-in route once delisted', async () => {
    const id = await seedUser({ email: SUPER, role: 'admin' })
    await flag(id)
    const cookie = `session=${await seedSession(id)}`
    expect((await get('/api/bills', cookie, asEnv([])) ).status).toBe(401)
  })

  it('holds no operator authority: a deactivated account stays locked out', async () => {
    const id = await seedUser({ email: SUPER, role: 'admin', deactivatedAt: '2026-01-01 00:00:00' })
    await flag(id)
    const cookie = `session=${await seedSession(id)}`
    expect((await get('/api/bills', cookie, asEnv([SUPER]))).status).toBe(403)
  })
})

describe('the one-time backfill of accounts the earlier operator sign-in created', () => {
  it('flags a listed admin nobody invited on the first good fetch of the list', async () => {
    const id = await seedUser({ email: SUPER, role: 'admin', invitedBy: null })
    await superadminEmailStatus(asEnv([SUPER]), 'anyone@example.com')
    expect((await userRow(SUPER))!.superadminProvisioned).toBe(1)
    // Once delisted: no emailed link, and an existing session ends.
    const cookie = `session=${await seedSession(id)}`
    delist()
    await appFetch('/api/auth/magic-link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: SUPER }),
    }, asEnv([]))
    expect(await getDb(env.DB).select().from(magicLinks).all()).toHaveLength(0)
    expect((await get('/api/bills', cookie, asEnv([]))).status).toBe(401)
  })

  it('never flags an unlisted admin, an invited admin, an owner, a member, or the demo account', async () => {
    const owner = await seedUser({ email: 'owner@example.com', role: 'owner' })
    await seedUser({ email: 'unlisted@example.com', role: 'admin' })
    await seedUser({ email: 'invited@example.com', role: 'admin', invitedBy: owner })
    await seedUser({ email: 'member@example.com', role: 'member' })
    await env.DB.prepare("INSERT INTO users (id, email, name, role) VALUES ('demo-user', 'demo@example.com', 'Demo', 'admin')").run()
    await superadminEmailStatus(asEnv(['owner@example.com', 'invited@example.com', 'member@example.com', 'demo@example.com']), 'x@example.com')
    const flagged = (await getDb(env.DB).select().from(users).all()).filter((u) => u.superadminProvisioned === 1)
    expect(flagged).toEqual([])
  })

  it('runs once: an admin added later is not flagged by a later fetch', async () => {
    await superadminEmailStatus(asEnv([SUPER]), 'x@example.com')
    await seedUser({ email: SUPER, role: 'admin' })
    _resetSuperadminAllowlistCache() // a later refresh, in this or another isolate
    await superadminEmailStatus(asEnv([SUPER]), 'x@example.com')
    expect((await userRow(SUPER))!.superadminProvisioned).toBe(0)
  })

  it('does not run on a failed fetch', async () => {
    await seedUser({ email: SUPER, role: 'admin' })
    await superadminEmailStatus({ ...env, CENTRAL: { fetch: async () => new Response('boom', { status: 500 }) } } as unknown as typeof env, 'x@example.com')
    _resetSuperadminAllowlistCache()
    await superadminEmailStatus(asEnv([SUPER]), 'x@example.com')
    expect((await userRow(SUPER))!.superadminProvisioned).toBe(1)
  })
})

describe('an instance takes a flagged account back as its own member', () => {
  const patchRole = (cookie: string, id: string, e: object) => app.request(`/api/admin/members/${id}`, {
    method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'member' }),
  }, e)

  it('clears the flag and records the actor as inviter when an owner changes the role', async () => {
    const owner = await seedUser({ role: 'owner' })
    const target = await seedUser({ email: SUPER, role: 'admin' })
    await flag(target)
    const res = await patchRole(`session=${await seedSession(owner)}`, target, asEnv([SUPER]))
    expect(res.status).toBe(200)
    const row = (await userRow(SUPER))!
    expect(row.superadminProvisioned).toBe(0)
    expect(row.invitedBy).toBe(owner)
  })

  it('leaves the flag when the change comes through an operator session', async () => {
    const target = await seedUser({ email: 'target@example.com', role: 'admin' })
    await flag(target)
    const e = asEnv([SUPER, 'target@example.com'])
    const { session } = await operatorSignIn(SUPER, { bindings: e })
    expect((await patchRole(`session=${session}`, target, e)).status).toBe(200)
    expect((await userRow('target@example.com'))!.superadminProvisioned).toBe(1)
    expect((await userRow('target@example.com'))!.invitedBy).toBeNull()
  })

  it('leaves the flag when a flagged admin changes their own row', async () => {
    const self = await seedUser({ email: SUPER, role: 'admin' })
    await flag(self)
    await patchRole(`session=${await seedSession(self)}`, self, asEnv([SUPER]))
    expect((await userRow(SUPER))!.superadminProvisioned).toBe(1)
  })
})

describe('sign-out everywhere (notBefore from central)', () => {
  it('ends a re-checked session created before the cutoff', async () => {
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    await env.DB.prepare("UPDATE user_sessions SET created_at = '2020-01-01 00:00:00'").run()
    delist()
    const e = asEnv([SUPER], { [SUPER]: nowSec() - 60 })
    expect((await get('/api/auth/me', `session=${session}`, e)).status).toBe(401)
    expect(await sessionCount()).toBe(0)
  })

  it('ends a re-checked session with no creation time when its address has a cutoff', async () => {
    const id = await seedUser({ email: SUPER, role: 'admin' })
    await flag(id)
    const cookie = `session=${await seedSession(id)}`
    const e = asEnv([SUPER], { [SUPER]: nowSec() - 60 })
    expect((await get('/api/bills', cookie, e)).status).toBe(401)
    expect(await sessionCount()).toBe(0)
  })

  it('keeps a session created after the cutoff', async () => {
    const e = asEnv([SUPER], { [SUPER]: nowSec() - 3600 })
    const { session } = await operatorSignIn(SUPER, { bindings: e })
    expect((await get('/api/auth/me', `session=${session}`, e)).status).toBe(200)
    expect((await get('/api/bills', `session=${session}`, e)).status).toBe(200)
  })

  it('stamps every new session with its creation time', async () => {
    await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    const row = await env.DB.prepare('SELECT created_at FROM user_sessions').first<{ created_at: string | null }>()
    expect(row?.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })

  it('treats an answer with no notBefore as no cutoffs', async () => {
    const id = await seedUser({ email: SUPER, role: 'admin' })
    await flag(id)
    const cookie = `session=${await seedSession(id)}`
    expect((await get('/api/bills', cookie, asEnv([SUPER]))).status).toBe(200)
  })

  it('leaves an ordinary member session on an unflagged account alone', async () => {
    const owner = await seedUser({ role: 'owner' })
    const id = await seedUser({ email: SUPER, role: 'admin', invitedBy: owner })
    const cookie = `session=${await seedSession(id)}`
    const e = asEnv([SUPER], { [SUPER]: nowSec() + 3600 })
    expect((await get('/api/bills', cookie, e)).status).toBe(200)
    expect((await get('/api/auth/me', cookie, e)).status).toBe(200)
  })
})

describe('GET /auth/operator/start refuses requests driven from another site', () => {
  beforeEach(async () => { await seedDashboardUrl() })
  const started = (res: Response) => {
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toMatch(new RegExp(`^${TEST_DASHBOARD_URL}/admin/dash/handoff`))
    expect(cookieFrom(res, '__Host-operator_state')).toBeTruthy()
  }
  const refused = (res: Response) => {
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toMatch(/\/login$/)
    expect(cookieFrom(res, '__Host-operator_state')).toBeNull()
  }

  it('accepts Sec-Fetch-Site same-origin', async () => started((await startHandoff(env, { 'Sec-Fetch-Site': 'same-origin' })).res))
  it('accepts Sec-Fetch-Site none (typed or bookmarked)', async () => started((await startHandoff(env, { 'Sec-Fetch-Site': 'none' })).res))
  it('accepts a cross-site click whose Referer is the dashboard', async () =>
    started((await startHandoff(env, { 'Sec-Fetch-Site': 'cross-site', Referer: `${TEST_DASHBOARD_URL}/` })).res))
  it('accepts a same-site click whose Referer is this instance', async () =>
    started((await startHandoff(env, { 'Sec-Fetch-Site': 'same-site', Referer: `${instanceOrigin()}/login` })).res))
  it('refuses a cross-site request with no Referer', async () => refused((await startHandoff(env, { 'Sec-Fetch-Site': 'cross-site' })).res))
  it('refuses a same-site request from another subdomain', async () =>
    refused((await startHandoff(env, { 'Sec-Fetch-Site': 'same-site', Referer: 'https://other.example.test/' })).res))
  it('refuses a cross-site request whose Referer is another site', async () =>
    refused((await startHandoff(env, { 'Sec-Fetch-Site': 'cross-site', Referer: 'https://evil.example.org/page' })).res))
  it('without Sec-Fetch-Site, accepts a Referer of this instance', async () =>
    started((await startHandoff(env, { Referer: `${instanceOrigin()}/login` })).res))
  it('without Sec-Fetch-Site, accepts a Referer of the dashboard', async () =>
    started((await startHandoff(env, { Referer: `${TEST_DASHBOARD_URL}/overview` })).res))
  it('without Sec-Fetch-Site, refuses another Referer', async () =>
    refused((await startHandoff(env, { Referer: 'https://evil.example.org/' })).res))
  it('without Sec-Fetch-Site, refuses no Referer', async () => refused((await startHandoff(env, {})).res))

  it('sends a request on another host to the sign-in page on APP_URL, setting nothing', async () => {
    const { res } = await startHandoff(env, { 'Sec-Fetch-Site': 'same-origin' }, 'https://instance.workers.example/api/auth/operator/start')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${env.APP_URL}/login`)
    expect(cookieFrom(res, '__Host-operator_state')).toBeNull()
  })

  it('lands a dashboard click on another host on the sign-in page, and the main address still starts a handoff', async () => {
    const { res } = await startHandoff(env, { 'Sec-Fetch-Site': 'cross-site', Referer: `${TEST_DASHBOARD_URL}/` }, 'https://instance.workers.example/api/auth/operator/start')
    expect(res.headers.get('location')).toBe(`${env.APP_URL}/login`)
    expect(cookieFrom(res, '__Host-operator_state')).toBeNull()
    started((await startHandoff(env, { 'Sec-Fetch-Site': 'same-origin', Referer: `${env.APP_URL}/login` })).res)
  })
})

describe('two first callbacks at once', () => {
  it('both sign in, with one member row and no error', async () => {
    const e = asEnv([SUPER])
    await seedDashboardUrl()
    const one = await startHandoff(e)
    const two = await startHandoff(e)
    const token = (state: string) => signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, { aud: instanceOrigin(), state })
    const [a, b] = await Promise.all([callback(await token(one.state!), one.cookie, e), callback(await token(two.state!), two.cookie, e)])
    expect([a.status, b.status]).toEqual([302, 302])
    expect(a.headers.get('location')).toMatch(/\/$/)
    expect(b.headers.get('location')).toMatch(/\/$/)
    expect((await getDb(env.DB).select().from(users).all()).filter((u) => u.email === SUPER)).toHaveLength(1)
  })
})

describe('re-review: a list-created actor cannot take a list-created account back', () => {
  it('leaves B flagged with its inviter when list-created A, on an emailed-link session, changes B\'s role', async () => {
    const a = await seedUser({ email: 'a-super@example.com', role: 'admin' })
    const b = await seedUser({ email: SUPER, role: 'admin' })
    await flag(a)
    await flag(b)
    const e = asEnv(['a-super@example.com', SUPER])
    const res = await app.request(`/api/admin/members/${b}`, {
      method: 'PATCH', headers: { Cookie: `session=${await seedSession(a)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'member' }),
    }, e)
    expect(res.status).toBe(200)
    const row = (await userRow(SUPER))!
    expect(row.role).toBe('member') // the role change itself still happens
    expect(row.superadminProvisioned).toBe(1)
    expect(row.invitedBy).toBeNull()
    delist()
    await appFetch('/api/auth/magic-link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: SUPER }),
    }, asEnv(['a-super@example.com']))
    expect(await getDb(env.DB).select().from(magicLinks).where(eq(magicLinks.userId, b)).all()).toHaveLength(0)
  })
})

describe('re-review: the cutoff second', () => {
  it('ends a session that began in the same second as the cutoff', async () => {
    const id = await seedUser({ email: SUPER, role: 'admin' })
    await flag(id)
    const cookie = `session=${await seedSession(id)}`
    const cutoff = nowSec() - 30
    const stamp = new Date(cutoff * 1000).toISOString().slice(0, 19).replace('T', ' ') // ts-write-ok: test fixture in the stored SQLite shape
    await env.DB.prepare('UPDATE user_sessions SET created_at = ?').bind(stamp).run()
    expect((await get('/api/bills', cookie, asEnv([SUPER], { [SUPER]: cutoff }))).status).toBe(401)
    expect(await sessionCount()).toBe(0)
  })
})

describe('re-review: an empty first list does not use up the backfill', () => {
  it('writes no marker for an empty list, and a later non-empty fetch flags', async () => {
    await seedUser({ email: SUPER, role: 'admin' })
    await superadminEmailStatus(asEnv([]), 'x@example.com')
    const marker = await env.DB.prepare("SELECT 1 AS n FROM association_config WHERE key = 'superadmin_provisioned_backfill'").first()
    expect(marker).toBeNull()
    _resetSuperadminAllowlistCache()
    await superadminEmailStatus(asEnv([SUPER]), 'x@example.com')
    expect((await userRow(SUPER))!.superadminProvisioned).toBe(1)
  })
})
