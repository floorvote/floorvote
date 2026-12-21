import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { app } from '../../src/index'
import { appFetch, clearDb, seedUser, seedSession, seedMagicLink, seedBill, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { magicLinks, users } from '../../src/db/schema'
import { isBillMuted, muteLinkTokens } from '../../src/discussion/billMutes'
import { _resetSuperadminAllowlistCache } from '../../src/lib/superadminCentral'
import { signSuperadminJwt } from '../../../shared/superadminJwt'
import { TEST_SUPERADMIN_PRIV, instanceOrigin, seedDashboardUrl, cookieFrom, startHandoff } from '../operatorSignIn'

// An instance refuses a write a browser sent from another site: a
// state-changing /api request whose Sec-Fetch-Site is cross-site, or whose
// Origin is neither the instance's own nor one its CORS config allows. A
// request with neither header (mail providers, scripts, central) is let through.

const INSTANCE = 'https://tenant.example.org'
const EVIL = 'https://attacker.example.net'
const REFUSED = { error: 'Cross-site requests are not allowed' }

const sessionFrom = (res: Response) => /session=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1]

async function verifyPost(token: string, headers: Record<string, string>, url = `${INSTANCE}/api/auth/verify`) {
  return appFetch(url, { method: 'POST', body: JSON.stringify({ token }), headers })
}

async function linkUsed(rawTokenUserId: string): Promise<boolean> {
  const row = await getDb(env.DB).select({ usedAt: magicLinks.usedAt }).from(magicLinks).where(eq(magicLinks.userId, rawTokenUserId)).get()
  return !!row?.usedAt
}

beforeEach(async () => {
  stubFetch()
  await clearDb()
  _resetSuperadminAllowlistCache()
})

describe('sign-in token (POST /api/auth/verify)', () => {
  it('refuses a cross-site text/plain form post: the token is not spent and no session is set', async () => {
    const userId = await seedUser({ email: 'mallory@example.com' })
    const token = await seedMagicLink(userId)
    const res = await verifyPost(token, {
      'Content-Type': 'text/plain',
      Origin: EVIL,
      'Sec-Fetch-Site': 'cross-site',
    })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual(REFUSED)
    expect(sessionFrom(res)).toBeUndefined()
    expect(await linkUsed(userId)).toBe(false)
  })

  it('refuses a foreign Origin even without fetch metadata (older browsers)', async () => {
    const userId = await seedUser()
    const token = await seedMagicLink(userId)
    const res = await verifyPost(token, { 'Content-Type': 'text/plain', Origin: EVIL })
    expect(res.status).toBe(403)
    expect(await linkUsed(userId)).toBe(false)
  })

  it('refuses an opaque Origin (a sandboxed document or a privacy redirect)', async () => {
    const userId = await seedUser()
    const token = await seedMagicLink(userId)
    const res = await verifyPost(token, { 'Content-Type': 'text/plain', Origin: 'null' })
    expect(res.status).toBe(403)
    expect(await linkUsed(userId)).toBe(false)
  })

  it('refuses cross-site fetch metadata even when the Origin is one CORS allows', async () => {
    const userId = await seedUser()
    const token = await seedMagicLink(userId)
    const res = await verifyPost(token, { 'Content-Type': 'application/json', Origin: env.APP_URL, 'Sec-Fetch-Site': 'cross-site' })
    expect(res.status).toBe(403)
    expect(await linkUsed(userId)).toBe(false)
  })

  it('signs in from the email link: the GET from the mail client redirects to the page, whose own POST signs in', async () => {
    const userId = await seedUser()
    const token = await seedMagicLink(userId)
    // The link in the email is a top-level navigation from another site.
    const nav = await appFetch(`${INSTANCE}/api/auth/verify?token=${encodeURIComponent(token)}`, {
      headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' },
    })
    expect(nav.status).toBe(302)
    expect(nav.headers.get('location')).toBe(`${env.APP_URL}/auth/verify?token=${encodeURIComponent(token)}`)
    // The page (web/src/pages/AuthVerify.tsx) then posts from the instance's own origin.
    const res = await verifyPost(token, { 'Content-Type': 'application/json', Origin: env.APP_URL, 'Sec-Fetch-Site': 'same-origin' })
    expect(res.status).toBe(200)
    expect(sessionFrom(res)).toBeTruthy()
  })

  it("accepts a post from the request's own origin when it is not APP_URL", async () => {
    const userId = await seedUser()
    const token = await seedMagicLink(userId)
    const res = await verifyPost(token, { 'Content-Type': 'application/json', Origin: INSTANCE, 'Sec-Fetch-Site': 'same-origin' })
    expect(res.status).toBe(200)
  })

  it('accepts npm run dev:local: Vite on 5173 proxies to the Worker on 8787 and keeps the browser Origin', async () => {
    const userId = await seedUser()
    const token = await seedMagicLink(userId)
    const res = await verifyPost(
      token,
      { 'Content-Type': 'application/json', Origin: 'http://localhost:5173', 'Sec-Fetch-Site': 'same-origin' },
      'http://localhost:8787/api/auth/verify',
    )
    expect(res.status).toBe(200)
  })

  it('accepts a same-site sibling host that APP_DOMAINS allows', async () => {
    const userId = await seedUser()
    const token = await seedMagicLink(userId)
    const res = await app.request(`${INSTANCE}/api/auth/verify`, {
      method: 'POST',
      body: JSON.stringify({ token }),
      headers: { 'Content-Type': 'application/json', Origin: 'https://other.example.org', 'Sec-Fetch-Site': 'same-site' },
    }, { ...env, APP_DOMAINS: 'example.org' })
    expect(res.status).toBe(200)
  })

  it('accepts a request with neither header (a non-browser client)', async () => {
    const userId = await seedUser()
    const token = await seedMagicLink(userId)
    const res = await verifyPost(token, { 'Content-Type': 'application/json' })
    expect(res.status).toBe(200)
  })
})

describe('session-authenticated writes', () => {
  it('refuses a cross-site form post that carries the session cookie to an owner route', async () => {
    const owner = await seedUser({ role: 'owner' })
    const cookie = `session=${await seedSession(owner)}`
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await appFetch(`${INSTANCE}/api/admin/clear-interactions`, {
        method,
        body: '{"x":"=y"}',
        headers: { Cookie: cookie, 'Content-Type': 'text/plain', Origin: EVIL, 'Sec-Fetch-Site': 'cross-site' },
      })
      expect(res.status, method).toBe(403)
    }
  })

  it("lets the app's own same-origin write through", async () => {
    const owner = await seedUser({ role: 'owner' })
    const cookie = `session=${await seedSession(owner)}`
    const res = await appFetch(`${INSTANCE}/api/admin/clear-interactions`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: INSTANCE, 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(res.status).toBe(200)
  })

  it('leaves cross-site reads alone', async () => {
    const res = await appFetch(`${INSTANCE}/api/auth/demo-mode`, { headers: { Origin: EVIL, 'Sec-Fetch-Site': 'cross-site' } })
    expect(res.status).toBe(200)
  })
})

describe('mute links from email (POST /api/mute-link)', () => {
  async function muteToken() {
    const userId = await seedUser()
    const billId = await seedBill()
    const sign = await muteLinkTokens(getDb(env.DB))
    return { userId, billId, token: await sign(userId, billId) }
  }

  it("mutes on a mail provider's one-click List-Unsubscribe-Post, which has no Origin", async () => {
    const { userId, billId, token } = await muteToken()
    const res = await appFetch(`${INSTANCE}/api/mute-link?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      body: 'List-Unsubscribe=One-Click',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    expect(res.status).toBe(200)
    expect(await isBillMuted(getDb(env.DB), userId, billId)).toBe(true)
  })

  it('mutes on a one-click post a browser sends cross-site: the route reads only its signed token, never the session', async () => {
    const { userId, billId, token } = await muteToken()
    const res = await appFetch(`${INSTANCE}/api/mute-link?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      body: 'List-Unsubscribe=One-Click',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://webmail.example.net', 'Sec-Fetch-Site': 'cross-site' },
    })
    expect(res.status).toBe(200)
    expect(await isBillMuted(getDb(env.DB), userId, billId)).toBe(true)
  })

  it('exempts only that exact route', async () => {
    const res = await appFetch(`${INSTANCE}/api/mute-link/other`, {
      method: 'POST',
      headers: { Origin: EVIL, 'Sec-Fetch-Site': 'cross-site' },
    })
    expect(res.status).toBe(403)
  })

  it('mutes from the /mute-bill page, which posts from the instance', async () => {
    const { userId, billId, token } = await muteToken()
    const res = await appFetch(`${INSTANCE}/api/mute-link`, {
      method: 'POST',
      body: JSON.stringify({ token }),
      headers: { 'Content-Type': 'application/json', Origin: env.APP_URL, 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(res.status).toBe(200)
    expect(await isBillMuted(getDb(env.DB), userId, billId)).toBe(true)
  })
})

describe('operator sign-in handoff', () => {
  it('signs in when the dashboard on another site sends the browser to the callback', async () => {
    await seedDashboardUrl()
    const { state, cookie } = await startHandoff()
    expect(state).toBeTruthy()
    const token = await signSuperadminJwt('super@example.com', 'Super Admin', TEST_SUPERADMIN_PRIV, { aud: instanceOrigin(), state: state! })
    const central = {
      fetch: async () => {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('super@example.com'))
        const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
        return new Response(JSON.stringify({ hashes: [hex] }), { status: 200 })
      },
    }
    // The dashboard's redirect is a top-level GET navigation from central's site.
    const res = await app.request(`/api/auth/operator/callback?token=${encodeURIComponent(token)}`, {
      headers: { Cookie: `__Host-operator_state=${cookie}`, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' },
    }, { ...env, CENTRAL: central })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${env.APP_URL}/`)
    expect(cookieFrom(res, 'session')).toBeTruthy()
  })
})

describe('demo', () => {
  const demoEnv = { ...env, DEMO_MODE: 'true' }

  beforeEach(async () => {
    await getDb(env.DB).insert(users).values({
      id: 'demo-user', email: 'demo@example.com', name: 'Demo User', role: 'member', canVote: 1, emailDigestEnabled: 1,
    })
  })

  it("signs in with the demo button, the page's own POST", async () => {
    const res = await app.request(`${INSTANCE}/api/auth/demo-login`, {
      method: 'POST',
      headers: { Origin: INSTANCE, 'Sec-Fetch-Site': 'same-origin' },
    }, demoEnv)
    expect(res.status).toBe(200)
  })

  it('refuses a cross-site demo-login', async () => {
    const res = await app.request(`${INSTANCE}/api/auth/demo-login`, {
      method: 'POST',
      headers: { Origin: EVIL, 'Sec-Fetch-Site': 'cross-site' },
    }, demoEnv)
    expect(res.status).toBe(403)
  })
})
