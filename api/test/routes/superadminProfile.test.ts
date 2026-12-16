import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { app } from '../../src/index'
import { clearDb, seedUser, seedSession } from '../helpers'
import { getDb } from '../../src/db/client'
import { users } from '../../src/db/schema'
import { _resetSuperadminAllowlistCache } from '../../src/lib/superadminCentral'
import { operatorSignIn, TEST_SUPERADMIN_PRIV, instanceOrigin } from '../operatorSignIn'
import { signSuperadminJwt } from '../../../shared/superadminJwt'

const SUPER = 'super@example.com'

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Central's superadmin list, served as hashes.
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

// A handoff token carries the saved profile the way central issues it now.
// Without `title` it carries no profile, which leaves the instance's copy alone.
const tokenWith = (name: string, title: string) => ({ name, title })
const older = (name: string) => ({ name })

type Me = { id: string; name: string; title: string | null; role: string; isSuperadmin: boolean }

// An operator handoff, then the page load that follows it.
async function dashboardSignIn(profile: { name: string; title?: string }, e = asEnv([SUPER])) {
  const { session } = await operatorSignIn(SUPER, { ...profile, bindings: e })
  const res = await app.request('/api/auth/me', { headers: { Cookie: `session=${session}` } }, e)
  return { res, body: (await res.json()) as Me }
}

const userRow = async (email: string) =>
  getDb(env.DB).select().from(users).where(eq(users.email, email)).get()

// The title as stored. The raw query bypasses the schema.
const storedTitle = async (email: string) =>
  (await env.DB.prepare('SELECT title FROM users WHERE email = ?').bind(email).first<{ title: string | null }>())?.title

function patchMe(cookie: string, body: unknown, e = asEnv([SUPER])) {
  return app.request('/api/users/me', {
    method: 'PATCH',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, e)
}

beforeEach(async () => {
  await clearDb()
  _resetSuperadminAllowlistCache()
})

describe('dashboard sign-in applies the central profile', () => {
  it('creates the instance copy with the token name and title', async () => {
    const { res, body } = await dashboardSignIn(tokenWith('Ada Lovelace', 'Operator support'))
    expect(res.status).toBe(200)
    expect(body.name).toBe('Ada Lovelace')
    expect(body.title).toBe('Operator support')
    const row = await userRow(SUPER)
    expect(row?.name).toBe('Ada Lovelace')
    expect(row?.title).toBe('Operator support')
  })

  // The dashboard sign-in answers in the same shape as /auth/me, which no longer
  // carries the old `subtitle` key (see userTitle.test.ts).
  it('answers with the title and no `subtitle` key', async () => {
    const { res, body } = await dashboardSignIn(tokenWith('Ada Lovelace', 'Operator support'))
    expect(res.status).toBe(200)
    expect(body.title).toBe('Operator support')
    expect(body).not.toHaveProperty('subtitle')
  })

  it('answers with a null title when central has a blank one', async () => {
    const { body } = await dashboardSignIn(tokenWith('Ada Lovelace', ''))
    expect(body.title).toBeNull()
    expect(body).not.toHaveProperty('subtitle')
  })

  it('answers a returning superadmin with the stored title', async () => {
    await seedUser({ email: SUPER, role: 'admin', name: 'Ada', title: 'Existing title' })
    // A token from before profiles carries no title, so the stored one is what shows.
    const { body } = await dashboardSignIn(older('Token Name'))
    expect(body.title).toBe('Existing title')
    expect(body).not.toHaveProperty('subtitle')
  })

  it('writes the title on a new superadmin copy and on each refresh', async () => {
    await dashboardSignIn(tokenWith('Ada Lovelace', 'Operator support'))
    expect(await storedTitle(SUPER)).toBe('Operator support')
    await dashboardSignIn(tokenWith('Ada King', 'Engineer'))
    expect(await storedTitle(SUPER)).toBe('Engineer')
    await dashboardSignIn(tokenWith('Ada King', ''))
    expect(await storedTitle(SUPER)).toBeNull()
  })

  it('overwrites an existing copy on each sign-in', async () => {
    await seedUser({ email: SUPER, role: 'admin', name: 'Old Name', title: 'Old title' })
    await dashboardSignIn(tokenWith('Ada Lovelace', 'Operator support'))
    const first = await userRow(SUPER)
    expect([first?.name, first?.title]).toEqual(['Ada Lovelace', 'Operator support'])

    // A later change in central reaches the instance on the next sign-in.
    const { body } = await dashboardSignIn(tokenWith('Ada King', 'Engineer'))
    expect([body.name, body.title]).toEqual(['Ada King', 'Engineer'])
    const second = await userRow(SUPER)
    expect([second?.name, second?.title]).toEqual(['Ada King', 'Engineer'])
  })

  it('clears the title when central has a profile with a blank title', async () => {
    await seedUser({ email: SUPER, role: 'admin', name: 'Old Name', title: 'Old title' })
    const { body } = await dashboardSignIn(tokenWith('Ada', ''))
    expect(body.name).toBe('Ada')
    expect(body.title).toBeNull()
  })

  it('leaves the existing name and title alone when the token is from before profiles', async () => {
    await seedUser({ email: SUPER, role: 'admin', name: 'Existing Name', title: 'Existing title' })
    // No title claim: the shape central issued before this change.
    const { body } = await dashboardSignIn(older('Token Name'))
    expect([body.name, body.title]).toEqual(['Existing Name', 'Existing title'])
    const row = await userRow(SUPER)
    expect([row?.name, row?.title]).toEqual(['Existing Name', 'Existing title'])
  })

  it('leaves the signed-in member their admin role', async () => {
    const { body } = await dashboardSignIn(tokenWith('Ada', 'Operator support'))
    expect(body.role).toBe('admin')
  })
})

describe('/auth/me with a live instance session', () => {
  async function liveSession() {
    const id = await seedUser({ email: SUPER, role: 'admin', name: 'Old Name', title: 'Old title' })
    return `session=${await seedSession(id)}`
  }
  const meWith = async (cookie: string) => {
    const res = await app.request('/api/auth/me', { headers: { Cookie: cookie } }, asEnv([SUPER]))
    return (await res.json()) as Me
  }

  it('ignores a handoff token sent alongside the session as a cookie', async () => {
    const cookie = await liveSession()
    const token = await signSuperadminJwt(SUPER, 'Ada King', TEST_SUPERADMIN_PRIV, { aud: instanceOrigin(), state: 'state-nonce-0123456789', title: 'Engineer' })
    const body = await meWith(`${cookie}; superadmin_jwt=${token}`)
    expect([body.name, body.title]).toEqual(['Old Name', 'Old title'])
  })

  it('does nothing without a token', async () => {
    const body = await meWith(await liveSession())
    expect([body.name, body.title]).toEqual(['Old Name', 'Old title'])
  })
})

describe('the Profile page data for a superadmin', () => {
  it('reports isSuperadmin on /auth/me after a dashboard sign-in', async () => {
    expect((await dashboardSignIn(tokenWith('Ada', 'Support'))).body.isSuperadmin).toBe(true)
  })

  it('reports isSuperadmin for a superadmin who signed in by emailed link, and not for an ordinary admin', async () => {
    const superId = await seedUser({ email: SUPER, role: 'admin' })
    const adminId = await seedUser({ role: 'admin' })
    const meFor = async (id: string) => {
      const res = await app.request('/api/auth/me', { headers: { Cookie: `session=${await seedSession(id)}` } }, asEnv([SUPER]))
      return (await res.json()) as Me
    }
    expect((await meFor(superId)).isSuperadmin).toBe(true)
    expect((await meFor(adminId)).isSuperadmin).toBe(false)
  })
})

describe('PATCH /users/me for a superadmin', () => {
  // An invited member who is also listed (see termsGate.test.ts for why invited).
  async function superCookie() {
    const id = await seedUser({ email: SUPER, role: 'admin', name: 'Ada', title: 'Operator support', invitedBy: await seedUser({ role: 'owner' }) })
    return `session=${await seedSession(id)}`
  }

  it('rejects a name edit and leaves the name unchanged', async () => {
    const res = await patchMe(await superCookie(), { name: 'Someone Else' })
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toMatch(/admin dashboard/i)
    expect((await userRow(SUPER))?.name).toBe('Ada')
  })

  it('rejects a title edit and leaves the title unchanged', async () => {
    const res = await patchMe(await superCookie(), { title: 'CEO' })
    expect(res.status).toBe(403)
    expect((await userRow(SUPER))?.title).toBe('Operator support')
  })

  // `subtitle` is no longer a key the API reads, so it cannot be used to get
  // around the central-managed profile: it changes nothing.
  it('ignores a `subtitle` edit, so it cannot change the title', async () => {
    const cookie = await superCookie()
    const res = await patchMe(cookie, { subtitle: 'CEO' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({})
    expect(await storedTitle(SUPER)).toBe('Operator support')
  })

  it('ignores a `subtitle` edit of null, which cannot clear the title', async () => {
    const res = await patchMe(await superCookie(), { subtitle: null })
    expect(res.status).toBe(200)
    expect(await storedTitle(SUPER)).toBe('Operator support')
  })

  it('still rejects `title` sent beside `subtitle`, and leaves the title unchanged', async () => {
    const res = await patchMe(await superCookie(), { title: 'Operator support', subtitle: 'CEO' })
    expect(res.status).toBe(403)
    expect(await storedTitle(SUPER)).toBe('Operator support')
  })

  it('rejects the whole request, applying none of it, when name or title is mixed with other settings', async () => {
    const res = await patchMe(await superCookie(), { name: 'X', emailDigestEnabled: false })
    expect(res.status).toBe(403)
    expect((await userRow(SUPER))?.emailDigestEnabled).toBe(1)
  })

  it('still lets them change their email settings', async () => {
    const res = await patchMe(await superCookie(), { emailDigestEnabled: false })
    expect(res.status).toBe(200)
    expect((await userRow(SUPER))?.emailDigestEnabled).toBe(0)
  })

  it('refuses an operator session outright while central cannot be reached', async () => {
    const { session } = await operatorSignIn(SUPER, { name: 'Ada', title: 'Operator support', bindings: asEnv([SUPER]) })
    _resetSuperadminAllowlistCache() // a cold isolate with central down
    const down = { ...env, CENTRAL: { fetch: async () => new Response('boom', { status: 500 }) } } as unknown as typeof env
    const res = await patchMe(`session=${session}`, { name: 'Someone Else' }, down)
    expect(res.status).toBe(401)
    expect((await userRow(SUPER))?.name).toBe('Ada')
  })

  it('lets an ordinary member and an ordinary admin edit their name and title as before', async () => {
    for (const role of ['member', 'admin'] as const) {
      const id = await seedUser({ role })
      const res = await patchMe(`session=${await seedSession(id)}`, { name: 'Pat', title: 'Clerk' })
      expect(res.status).toBe(200)
    }
  })

  it('lets someone edit again once they are removed from the superadmin list', async () => {
    const cookie = await superCookie()
    expect((await patchMe(cookie, { name: 'X' }, asEnv([SUPER]))).status).toBe(403)
    _resetSuperadminAllowlistCache() // the instance refreshes its cached list from central
    expect((await patchMe(cookie, { name: 'X' }, asEnv([]))).status).toBe(200)
  })
})
