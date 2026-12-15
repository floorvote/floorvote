import { describe, it, expect } from 'vitest'
import {
  signSuperadminJwt,
  verifySuperadminJwt,
  SUPERADMIN_TOKEN_TTL_SEC,
  SUPERADMIN_JWT_ISS,
} from '../../../shared/superadminJwt'

// Generate a P-256 keypair as JWK strings for the tests.
async function genKeys(): Promise<{ priv: string; pub: string }> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const priv = JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey))
  const pub = JSON.stringify(await crypto.subtle.exportKey('jwk', kp.publicKey))
  return { priv, pub }
}

function b64u(s: string): string {
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function b64uBytes(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Low-level ES256 signer used to forge validly-signed tokens with ARBITRARY
// claims, so claim enforcement is tested apart from the production signer.
async function mintRaw(payload: Record<string, unknown>, privJwk: string): Promise<string> {
  const header = b64u(JSON.stringify({ alg: 'ES256', typ: 'JWT' }))
  const body = b64u(JSON.stringify(payload))
  const key = await crypto.subtle.importKey('jwk', JSON.parse(privJwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${header}.${body}`)))
  return `${header}.${body}.${b64uBytes(sig)}`
}

function decodePayload(token: string): Record<string, unknown> {
  const body = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
  return JSON.parse(atob(body + '==='.slice((body.length + 3) % 4)))
}

const AUD = 'https://instance-a.example.org'
const STATE = 'state-nonce-0123456789abcdef'
const bound = { aud: AUD, state: STATE }

describe('superadminJwt (ES256 operator handoff token)', () => {
  it('lives for a minute', () => {
    expect(SUPERADMIN_TOKEN_TTL_SEC).toBe(60)
  })

  it('round-trips a valid token and returns email, name, and jti', async () => {
    const { priv, pub } = await genKeys()
    const token = await signSuperadminJwt('a@b.org', 'Ada', priv, bound)
    const result = await verifySuperadminJwt(token, pub, bound)
    expect(result).toMatchObject({ email: 'a@b.org', name: 'Ada', title: null })
    expect(result!.jti.length).toBeGreaterThan(0)
  })

  it('signs with iss, the instance audience, the state, a jti, and a one-minute exp', async () => {
    const { priv } = await genKeys()
    const p = decodePayload(await signSuperadminJwt('a@b.org', 'Ada', priv, { ...bound, nowSec: 1000 }))
    expect(p).toMatchObject({ iss: SUPERADMIN_JWT_ISS, aud: AUD, state: STATE, iat: 1000, exp: 1000 + SUPERADMIN_TOKEN_TTL_SEC })
    expect(typeof p.jti).toBe('string')
  })

  it('carries the title only when given', async () => {
    const { priv, pub } = await genKeys()
    expect(decodePayload(await signSuperadminJwt('a@b.org', 'Ada', priv, bound))).not.toHaveProperty('title')
    const token = await signSuperadminJwt('a@b.org', 'Ada', priv, { ...bound, title: '' })
    expect((await verifySuperadminJwt(token, pub, bound))!.title).toBe('')
  })

  it('rejects a token for another audience', async () => {
    const { priv, pub } = await genKeys()
    const token = await signSuperadminJwt('a@b.org', 'Ada', priv, bound)
    expect(await verifySuperadminJwt(token, pub, { ...bound, aud: 'https://instance-b.example.org' })).toBeNull()
  })

  it('rejects a token for another state', async () => {
    const { priv, pub } = await genKeys()
    const token = await signSuperadminJwt('a@b.org', 'Ada', priv, bound)
    expect(await verifySuperadminJwt(token, pub, { ...bound, state: 'some-other-state-value' })).toBeNull()
  })

  it('never matches an empty expected audience or state', async () => {
    const { priv, pub } = await genKeys()
    const token = await mintRaw({ email: 'a@b.org', name: 'Ada', iss: SUPERADMIN_JWT_ISS, aud: '', state: '', jti: 'j', iat: 1000, exp: 1060 }, priv)
    expect(await verifySuperadminJwt(token, pub, { aud: '', state: '', nowSec: 1000 })).toBeNull()
  })

  it('rejects an expired token', async () => {
    const { priv, pub } = await genKeys()
    const token = await signSuperadminJwt('a@b.org', 'Ada', priv, { ...bound, nowSec: 1000 })
    expect(await verifySuperadminJwt(token, pub, { ...bound, nowSec: 1000 + SUPERADMIN_TOKEN_TTL_SEC + 1 })).toBeNull()
  })

  it('rejects a validly signed token whose lifetime is longer than a handoff\'s', async () => {
    const { priv, pub } = await genKeys()
    const token = await mintRaw({ email: 'a@b.org', name: 'Ada', iss: SUPERADMIN_JWT_ISS, aud: AUD, state: STATE, jti: 'j', iat: 1000, exp: 1000 + 8 * 3600 }, priv)
    expect(await verifySuperadminJwt(token, pub, { ...bound, nowSec: 1000 })).toBeNull()
  })

  it('rejects a tampered payload', async () => {
    const { priv, pub } = await genKeys()
    const token = await signSuperadminJwt('a@b.org', 'Ada', priv, bound)
    const [h, , s] = token.split('.')
    const now = Math.floor(Date.now() / 1000)
    const forged = `${h}.${b64u(JSON.stringify({ email: 'evil@x.org', name: 'X', iat: now, exp: now + 60, iss: SUPERADMIN_JWT_ISS, aud: AUD, state: STATE, jti: 'x' }))}.${s}`
    expect(await verifySuperadminJwt(forged, pub, bound)).toBeNull()
  })

  it('rejects a token signed by a different key', async () => {
    const a = await genKeys()
    const b = await genKeys()
    const token = await signSuperadminJwt('a@b.org', 'Ada', a.priv, bound)
    expect(await verifySuperadminJwt(token, b.pub, bound)).toBeNull()
  })

  it('rejects a non-ES256 alg header (alg confusion)', async () => {
    const { pub } = await genKeys()
    const forged = `${b64u(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64u(JSON.stringify({ email: 'x@y.org', name: 'X', iat: 1, exp: 61, iss: SUPERADMIN_JWT_ISS, aud: AUD, state: STATE, jti: 'x' }))}.`
    expect(await verifySuperadminJwt(forged, pub, { ...bound, nowSec: 1 })).toBeNull()
  })

  it('rejects a validly signed token with the wrong iss', async () => {
    const { priv, pub } = await genKeys()
    const token = await mintRaw({ email: 'a@b.org', name: 'Ada', iat: 1000, exp: 1060, iss: 'evil', aud: AUD, state: STATE, jti: 'j1' }, priv)
    expect(await verifySuperadminJwt(token, pub, { ...bound, nowSec: 1000 })).toBeNull()
  })

  it('rejects a token missing its jti', async () => {
    const { priv, pub } = await genKeys()
    const token = await mintRaw({ email: 'a@b.org', name: 'Ada', iat: 1000, exp: 1060, iss: SUPERADMIN_JWT_ISS, aud: AUD, state: STATE }, priv)
    expect(await verifySuperadminJwt(token, pub, { ...bound, nowSec: 1000 })).toBeNull()
  })
})
