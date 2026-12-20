import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { appFetch, clearDb, seedUser, seedSession } from '../helpers'
import { getDb } from '../../src/db/client'
import { users } from '../../src/db/schema'
import { _resetSuperadminAllowlistCache } from '../../src/lib/superadminCentral'
import { MEMBER_TITLE_MAX } from '../../src/lib/memberProfile'

// An admin edits a member's name and title (#1271), with the trimming and caps of
// the member's own PATCH /users/me. A superadmin's and a superadmin-provisioned
// account's come from central, so the endpoint refuses them and stores nothing.

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const bindings = {
  ...env,
  CENTRAL: {
    fetch: async (req: Request) => {
      if (new URL(req.url).pathname === '/api/admin/superadmin/emails') {
        return new Response(JSON.stringify({ hashes: [await sha256Hex('root@operator.example')] }))
      }
      return new Response('not found', { status: 404 })
    },
  },
} as unknown as typeof env

let adminCookie: string
let memberCookie: string
let jane: string

const patch = (cookie: string, id: string, body: unknown) =>
  appFetch(`/api/admin/members/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  }, bindings)
const stored = async (id: string) => (await getDb(env.DB).select().from(users).where(eq(users.id, id)).get())!

beforeEach(async () => {
  await clearDb()
  _resetSuperadminAllowlistCache()
  adminCookie = `session=${await seedSession(await seedUser({ role: 'admin', email: 'ada@org.org' }))}`
  memberCookie = `session=${await seedSession(await seedUser({ email: 'mo@org.org' }))}`
  jane = await seedUser({ email: 'jane@org.org', name: 'Jane Doe', title: 'Analyst' })
})

describe('PATCH /admin/members/:id with a name and title', () => {
  it('stores both, trimmed', async () => {
    const res = await patch(adminCookie, jane, { name: '  Jane Q. Doe ', title: '  Policy director  ' })
    expect(res.status).toBe(200)
    expect(await stored(jane)).toMatchObject({ name: 'Jane Q. Doe', title: 'Policy director' })
  })

  it('answers with the stored name and title', async () => {
    const res = await patch(adminCookie, jane, { name: ' Jane Q. Doe ', title: '' })
    expect(await res.json()).toMatchObject({ ok: true, name: 'Jane Q. Doe', title: null })
  })

  it('clears a blank title to null and a blank name to an empty string', async () => {
    await patch(adminCookie, jane, { name: '   ', title: '   ' })
    expect(await stored(jane)).toMatchObject({ name: '', title: null })
  })

  it('leaves the other field alone when only one is sent', async () => {
    await patch(adminCookie, jane, { title: 'Chair' })
    expect(await stored(jane)).toMatchObject({ name: 'Jane Doe', title: 'Chair' })
  })

  it('refuses a name over 100 characters and a title over the cap, storing nothing', async () => {
    const long = await patch(adminCookie, jane, { name: 'x'.repeat(101), title: 'Chair' })
    expect(long.status).toBe(400)
    const longTitle = await patch(adminCookie, jane, { title: 'y'.repeat(MEMBER_TITLE_MAX + 1) })
    expect(longTitle.status).toBe(400)
    expect(await stored(jane)).toMatchObject({ name: 'Jane Doe', title: 'Analyst' })
  })

  it('refuses a name that is not a string', async () => {
    const res = await patch(adminCookie, jane, { name: 5 })
    expect(res.status).toBe(400)
    expect((await stored(jane)).name).toBe('Jane Doe')
  })

  it('refuses a superadmin-provisioned account and stores nothing, other fields included', async () => {
    await getDb(env.DB).update(users).set({ superadminProvisioned: 1 }).where(eq(users.id, jane))
    const res = await patch(adminCookie, jane, { name: 'New Name', title: 'New Title', canVote: false })
    expect(res.status).toBe(403)
    expect(await stored(jane)).toMatchObject({ name: 'Jane Doe', title: 'Analyst', canVote: 1 })
  })

  it('refuses a superadmin and stores nothing', async () => {
    const root = await seedUser({ email: 'root@operator.example', name: 'Root', title: 'Operator' })
    const res = await patch(adminCookie, root, { name: 'New Name', title: 'New Title', canVote: false })
    expect(res.status).toBe(403)
    expect(await stored(root)).toMatchObject({ name: 'Root', title: 'Operator', canVote: 1 })
  })

  it('still lets an admin change canVote on a provisioned account without a name or title', async () => {
    await getDb(env.DB).update(users).set({ superadminProvisioned: 1 }).where(eq(users.id, jane))
    const res = await patch(adminCookie, jane, { canVote: false })
    expect(res.status).toBe(200)
    expect((await stored(jane)).canVote).toBe(0)
  })

  it('refuses a non-admin, as the other admin updates do', async () => {
    const res = await patch(memberCookie, jane, { name: 'Hacked' })
    expect(res.status).toBe(403)
    expect((await stored(jane)).name).toBe('Jane Doe')
  })

  it('refuses with 503 and stores nothing when central cannot say whether the member is a superadmin', async () => {
    const down = { ...bindings, CENTRAL: { fetch: async () => new Response('down', { status: 500 }) } } as unknown as typeof env
    const res = await appFetch(`/api/admin/members/${jane}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'New Name', title: 'New Title', canVote: false }),
    }, down)
    expect(res.status).toBe(503)
    expect(await stored(jane)).toMatchObject({ name: 'Jane Doe', title: 'Analyst', canVote: 1 })
  })

  it('still changes canVote when central is down and no name or title is sent', async () => {
    const down = { ...bindings, CENTRAL: { fetch: async () => new Response('down', { status: 500 }) } } as unknown as typeof env
    const res = await appFetch(`/api/admin/members/${jane}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ canVote: false }),
    }, down)
    expect(res.status).toBe(200)
    expect((await stored(jane)).canVote).toBe(0)
  })

  it.each([['a string', '"hello"'], ['null', 'null'], ['an array', '[1]']])('answers 400, not 500, to %s as the body', async (_l, raw) => {
    const res = await appFetch(`/api/admin/members/${jane}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: adminCookie }, body: raw,
    }, bindings)
    expect(res.status).toBe(400)
  })
})

describe('GET /admin/members marks the accounts whose name and title are managed centrally', () => {
  const list = async () => {
    const res = await appFetch('/api/admin/members', { headers: { Cookie: adminCookie } }, bindings)
    expect(res.status).toBe(200)
    const rows = await res.json() as { email: string; profileManaged: boolean }[]
    return Object.fromEntries(rows.map(r => [r.email, r.profileManaged]))
  }

  it('marks a superadmin and a superadmin-provisioned account, and no one else', async () => {
    await seedUser({ email: 'root@operator.example' })
    const provisioned = await seedUser({ email: 'prov@org.org' })
    await getDb(env.DB).update(users).set({ superadminProvisioned: 1 }).where(eq(users.id, provisioned))
    expect(await list()).toMatchObject({
      'root@operator.example': true,
      'prov@org.org': true,
      'jane@org.org': false,
      'ada@org.org': false,
    })
  })

  it('marks only a superadmin as one, since a provisioned account can still change its address', async () => {
    await seedUser({ email: 'root@operator.example' })
    const provisioned = await seedUser({ email: 'prov@org.org' })
    await getDb(env.DB).update(users).set({ superadminProvisioned: 1 }).where(eq(users.id, provisioned))
    const res = await appFetch('/api/admin/members', { headers: { Cookie: adminCookie } }, bindings)
    const rows = await res.json() as { email: string; superadmin: boolean }[]
    expect(Object.fromEntries(rows.map(r => [r.email, r.superadmin]))).toMatchObject({
      'root@operator.example': true,
      'prov@org.org': false,
      'jane@org.org': false,
    })
  })
})
