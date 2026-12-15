import { describe, it, expect, beforeEach } from 'vitest'
import { env as testEnv } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { clearDb } from '../helpers/migrations'
import { mintHandoffToken, isSuperadminEmail } from '../../src/lib/superadminIssuer'
import { saveSuperadminProfile } from '../../src/lib/superadminProfile'
import { verifySuperadminJwt } from '../../src/lib/superadminJwt'
import type { Env } from '../../src/types'

const AUD = 'https://ri.example.org'
const STATE = 'abcdefghijklmnopqrstuvwxyz012345'

async function envWithKey(emails: string): Promise<{ env: Env; pub: string }> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const priv = JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey))
  const pub = JSON.stringify(await crypto.subtle.exportKey('jwk', kp.publicKey))
  return { env: { ...testEnv, SUPERADMIN_EMAILS: emails, SUPERADMIN_JWT_PRIVATE_KEY: priv } as unknown as Env, pub }
}

beforeEach(async () => { await clearDb() })

describe('superadminIssuer', () => {
  it('mints a token for an allowlisted email, bound to the audience and state, with the saved profile', async () => {
    const { env, pub } = await envWithKey('boss@example.com, other@example.com')
    await saveSuperadminProfile(drizzle(env.DB, { schema }), 'boss@example.com', { name: 'Boss', title: 'Operator support' })
    const token = await mintHandoffToken(env, 'BOSS@example.com', AUD, STATE)
    expect(token).toBeTruthy()
    const verified = await verifySuperadminJwt(token!, pub, { aud: AUD, state: STATE })
    expect(verified).toMatchObject({ email: 'boss@example.com', name: 'Boss', title: 'Operator support' })
    expect(await verifySuperadminJwt(token!, pub, { aud: 'https://nj.example.org', state: STATE })).toBeNull()
  })

  it('mints a token with no profile claims when the superadmin has not set a profile', async () => {
    const { env, pub } = await envWithKey('boss@example.com')
    const verified = await verifySuperadminJwt((await mintHandoffToken(env, 'boss@example.com', AUD, STATE))!, pub, { aud: AUD, state: STATE })
    expect(verified?.title).toBeNull()
  })

  it('returns null for a non-allowlisted email', async () => {
    const { env } = await envWithKey('boss@example.com')
    expect(await mintHandoffToken(env, 'nope@x.org', AUD, STATE)).toBeNull()
  })

  it('returns null when no private key is configured', async () => {
    const env = { ...testEnv, SUPERADMIN_EMAILS: 'boss@example.com' } as unknown as Env
    expect(await mintHandoffToken(env, 'boss@example.com', AUD, STATE)).toBeNull()
  })

  it('isSuperadminEmail trims and lowercases', async () => {
    const { env } = await envWithKey('boss@example.com')
    expect(isSuperadminEmail(env, '  BOSS@example.com ')).toBe(true)
    expect(isSuperadminEmail(env, 'x@y.org')).toBe(false)
  })
})
