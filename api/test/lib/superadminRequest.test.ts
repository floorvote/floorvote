import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { Hono } from 'hono'
import { isSuperadminRequest } from '../../src/lib/superadminRequest'
import { _resetSuperadminAllowlistCache } from '../../src/lib/superadminCentral'
import { clearDb, seedUser, seedSession, stubFetch } from '../helpers'
import { operatorSignIn, TEST_SUPERADMIN_PRIV } from '../operatorSignIn'
import { signSuperadminJwt } from '../../../shared/superadminJwt'
import type { Env } from '../../src/types'

const SUPER = 'super@example.com'

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
const asEnv = (list: string[]) => ({
  ...env,
  CENTRAL: {
    fetch: async (req: Request) => new URL(req.url).pathname === '/api/admin/superadmin/emails'
      ? new Response(JSON.stringify({ hashes: await Promise.all(list.map(sha256Hex)) }), { status: 200 })
      : new Response('not found', { status: 404 }),
  },
}) as unknown as Env

// Drive isSuperadminRequest through a one-route Hono app so it gets a real Context.
const probe = new Hono<{ Bindings: Env }>()
probe.get('/probe', async (c) => c.json({ ok: await isSuperadminRequest(c) }))
const ask = async (cookie: string | undefined, bindings: Env) =>
  (await (await probe.request('/probe', { headers: cookie ? { cookie } : {} }, bindings)).json() as { ok: boolean }).ok

beforeEach(async () => {
  stubFetch()
  await clearDb()
  _resetSuperadminAllowlistCache()
})

describe('isSuperadminRequest', () => {
  it('is false with no session', async () => {
    expect(await ask(undefined, asEnv([SUPER]))).toBe(false)
  })

  it('is true for an operator session whose address is listed', async () => {
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    expect(await ask(`session=${session}`, asEnv([SUPER]))).toBe(true)
  })

  it('is false for an operator session once the address is not listed', async () => {
    const { session } = await operatorSignIn(SUPER, { bindings: asEnv([SUPER]) })
    _resetSuperadminAllowlistCache()
    expect(await ask(`session=${session}`, asEnv([]))).toBe(false)
  })

  it('is false for a listed superadmin\'s emailed-link session', async () => {
    const id = await seedUser({ email: SUPER, role: 'admin' })
    expect(await ask(`session=${await seedSession(id)}`, asEnv([SUPER]))).toBe(false)
  })

  it('is false for a handoff token presented as the old cookie', async () => {
    const token = await signSuperadminJwt(SUPER, 'Super', TEST_SUPERADMIN_PRIV, { aud: new URL(env.APP_URL).origin, state: 'state-nonce-0123456789' })
    expect(await ask(`superadmin_jwt=${token}`, asEnv([SUPER]))).toBe(false)
  })
})
