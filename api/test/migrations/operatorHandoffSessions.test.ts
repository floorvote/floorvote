import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { resetDb, applyMigrations, stubFetch } from '../helpers'
import { generateToken, hashToken } from '../../src/lib/crypto'
import { app } from '../../src/index'
import { _resetSuperadminAllowlistCache } from '../../src/lib/superadminCentral'

// Migration 0133 marks every existing session of an admin nobody invited as an
// operator session: the earlier operator sign-in created exactly those, and
// they must face the same re-check against central's list as a handoff session.
// A listed superadmin keeps theirs. Anyone else in that group gets one 401 and
// signs in again by emailed link. Invited admins and owners are untouched.
describe('migration 0133_operator_handoff', () => {
  beforeEach(async () => {
    await resetDb()
    stubFetch()
    _resetSuperadminAllowlistCache()
  })

  async function sha256Hex(s: string): Promise<string> {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  const listing = (...emails: string[]) => ({
    ...env,
    CENTRAL: {
      fetch: async (req: Request) => new URL(req.url).pathname === '/api/admin/superadmin/emails'
        ? new Response(JSON.stringify({ hashes: await Promise.all(emails.map(sha256Hex)) }), { status: 200 })
        : new Response('not found', { status: 404 }),
    },
  }) as unknown as typeof env

  // A person and a live session, written at the schema before 0133.
  async function seedOld(id: string, role: string, invitedBy: string | null): Promise<string> {
    await env.DB.prepare('INSERT INTO users (id, email, name, role, invited_by) VALUES (?, ?, ?, ?, ?)')
      .bind(id, `${id}@example.com`, id, role, invitedBy).run()
    const raw = await generateToken()
    await env.DB.prepare('INSERT INTO user_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)')
      .bind(`s-${id}`, id, await hashToken(raw), '2999-01-01 00:00:00').run()
    return raw
  }
  const flags = async () => Object.fromEntries((await env.DB.prepare(
    'SELECT u.id AS id, s.superadmin AS s, u.superadmin_provisioned AS p FROM user_sessions s JOIN users u ON u.id = s.user_id',
  ).all<{ id: string; s: number; p: number }>()).results.map((r) => [r.id, [r.s, r.p]]))

  it('marks only sessions of admins with no inviter, and leaves every account unflagged', async () => {
    await applyMigrations({ before: '0133' })
    await seedOld('owner', 'owner', null)
    await seedOld('legacy', 'admin', null)
    await seedOld('invited', 'admin', 'owner')
    await seedOld('member', 'member', null)
    // The demo's shared visitor is an admin nobody invited, never signed in by an operator.
    await seedOld('demo-user', 'admin', null)
    await applyMigrations()
    expect(await flags()).toEqual({ owner: [0, 0], legacy: [1, 0], invited: [0, 0], member: [0, 0], 'demo-user': [0, 0] })
  })

  it('refuses a marked session once the address is not listed, and leaves invited admins and owners signed in', async () => {
    await applyMigrations({ before: '0133' })
    const owner = await seedOld('owner', 'owner', null)
    const legacy = await seedOld('legacy', 'admin', null)
    const invited = await seedOld('invited', 'admin', 'owner')
    await applyMigrations()

    const e = listing() // nobody is listed
    const status = async (raw: string, path: string) =>
      (await app.request(path, { headers: { Cookie: `session=${raw}` } }, e)).status
    expect(await status(legacy, '/api/bills')).toBe(401)
    expect(await status(owner, '/api/bills')).toBe(200)
    expect(await status(owner, '/api/auth/me')).toBe(200)
    expect(await status(invited, '/api/bills')).toBe(200)
    expect(await status(invited, '/api/auth/me')).toBe(200)
    expect(Object.keys(await flags()).sort()).toEqual(['invited', 'owner'])
  })

  it('keeps a listed superadmin\'s marked session working', async () => {
    await applyMigrations({ before: '0133' })
    const legacy = await seedOld('legacy', 'admin', null)
    await applyMigrations()
    const res = await app.request('/api/auth/me', { headers: { Cookie: `session=${legacy}` } }, listing('legacy@example.com'))
    expect(res.status).toBe(200)
    expect((await res.json() as { isSuperadmin?: boolean }).isSuperadmin).toBe(true)
  })
})
