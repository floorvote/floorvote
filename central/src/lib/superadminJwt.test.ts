import { describe, it, expect } from 'vitest'
import {
  signSuperadminJwt,
  verifySuperadminJwt,
  SUPERADMIN_TOKEN_TTL_SEC,
  SUPERADMIN_JWT_ISS,
} from './superadminJwt' // re-exports ../../../shared/superadminJwt (single source of truth)

async function genKeys(): Promise<{ priv: string; pub: string }> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  return {
    priv: JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey)),
    pub: JSON.stringify(await crypto.subtle.exportKey('jwk', kp.publicKey)),
  }
}

const AUD = 'https://ri.example.org'
const STATE = 'abcdefghijklmnopqrstuvwxyz012345'

function b64u(s: string): string {
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Sign an arbitrary payload with the real key, to build tokens the module itself
// would never mint.
async function signRaw(payload: object, priv: string): Promise<string> {
  const input = `${b64u(JSON.stringify({ alg: 'ES256', typ: 'JWT' }))}.${b64u(JSON.stringify(payload))}`
  const key = await crypto.subtle.importKey('jwk', JSON.parse(priv), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(input)))
  let bin = ''
  for (const b of sig) bin += String.fromCharCode(b)
  return `${input}.${b64u(bin)}`
}

describe('central superadminJwt (ES256, via shared)', () => {
  it('round-trips for the audience and state it was minted for', async () => {
    expect(SUPERADMIN_TOKEN_TTL_SEC).toBe(60)
    const { priv, pub } = await genKeys()
    const token = await signSuperadminJwt('a@b.org', 'Ada', priv, { aud: AUD, state: STATE })
    const result = await verifySuperadminJwt(token, pub, { aud: AUD, state: STATE })
    expect(result?.email).toBe('a@b.org')
    expect(result?.name).toBe('Ada')
    expect(typeof result?.jti).toBe('string')
  })

  it('rejects another audience, another state, or an empty expectation', async () => {
    const { priv, pub } = await genKeys()
    const token = await signSuperadminJwt('a@b.org', 'Ada', priv, { aud: AUD, state: STATE })
    expect(await verifySuperadminJwt(token, pub, { aud: 'https://nj.example.org', state: STATE })).toBeNull()
    expect(await verifySuperadminJwt(token, pub, { aud: AUD, state: `${STATE}x` })).toBeNull()
    expect(await verifySuperadminJwt(token, pub, { aud: AUD, state: '' })).toBeNull()
    expect(await verifySuperadminJwt(token, pub, { aud: '', state: STATE })).toBeNull()
  })

  it('carries the profile title when one is given, and reports null for a token without it', async () => {
    const { priv, pub } = await genKeys()
    const opts = { aud: AUD, state: STATE }
    const v = await verifySuperadminJwt(await signSuperadminJwt('a@b.org', 'Ada', priv, { ...opts, title: 'Operator support' }), pub, opts)
    expect(v?.title).toBe('Operator support')
    // A blank title is still a profile: it tells instances to clear their copy.
    expect((await verifySuperadminJwt(await signSuperadminJwt('a@b.org', '', priv, { ...opts, title: '' }), pub, opts))?.title).toBe('')
    expect((await verifySuperadminJwt(await signSuperadminJwt('a@b.org', 'Ada', priv, opts), pub, opts))?.title).toBeNull()
  })

  it('rejects expiry, a lifetime longer than a handoff, wrong key, and bad tokens', async () => {
    const { priv, pub } = await genKeys()
    const opts = { aud: AUD, state: STATE }
    const token = await signSuperadminJwt('a@b.org', 'Ada', priv, opts)
    const now = Math.floor(Date.now() / 1000)
    expect(await verifySuperadminJwt(token, pub, { ...opts, nowSec: now + SUPERADMIN_TOKEN_TTL_SEC + 1 })).toBeNull()
    const long = await signRaw({
      email: 'a@b.org', iss: SUPERADMIN_JWT_ISS, aud: AUD, state: STATE, jti: 'j', iat: now, exp: now + 8 * 3600,
    }, priv)
    expect(await verifySuperadminJwt(long, pub, opts)).toBeNull()
    const other = await genKeys()
    expect(await verifySuperadminJwt(token, other.pub, opts)).toBeNull()
    expect(await verifySuperadminJwt('x.y.z', pub, opts)).toBeNull()
  })

  it('exposes the issuer constant', () => {
    expect(SUPERADMIN_JWT_ISS).toBe('floorvote-central')
  })
})
