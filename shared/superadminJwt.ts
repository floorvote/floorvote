// ES256 (ECDSA P-256) operator handoff token. Central signs with the private JWK and an
// instance verifies with the public JWK. Header alg is pinned to ES256.
//
// A token signs one superadmin in to ONE instance, in ONE browser:
//   - `aud` is that instance's origin, so no other instance and not central accepts it.
//   - `state` is a nonce the instance put in a cookie when it started the handoff, so the
//     token is useless in any browser that did not start it.
//   - it lives for a minute, long enough for a redirect.
// It is never stored in a cookie. Central imports this file directly, so the sign and
// verify rules cannot drift between the issuer and the verifiers.

export const SUPERADMIN_TOKEN_TTL_SEC = 60

export const SUPERADMIN_JWT_ISS = 'floorvote-central'

function b64uStr(s: string): string {
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function b64uBytes(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function unb64uBytes(s: string): Uint8Array {
  const p = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(p + '==='.slice((p.length + 3) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
function unb64uStr(s: string): string {
  const p = s.replace(/-/g, '+').replace(/_/g, '/')
  return atob(p + '==='.slice((p.length + 3) % 4))
}

export interface SignSuperadminOpts {
  /** The origin of the one instance the token is for, as `https://host`. */
  aud: string
  /** The nonce the instance issued when it started the handoff. */
  state: string
  /**
   * The superadmin's profile title. Pass it (even blank) when the token carries
   * the central profile, so the instance overwrites its copy of name and title.
   * Leave it out and the claim is absent, which the instance reads as "no profile
   * to apply" and leaves its existing values alone.
   */
  title?: string
  /** Current time in epoch seconds (defaults to now). */
  nowSec?: number
}

export async function signSuperadminJwt(
  email: string,
  name: string,
  privateJwk: string,
  opts: SignSuperadminOpts,
): Promise<string> {
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000)
  const header = b64uStr(JSON.stringify({ alg: 'ES256', typ: 'JWT' }))
  const payload = b64uStr(JSON.stringify({
    email,
    name,
    ...(opts.title === undefined ? {} : { title: opts.title }),
    iss: SUPERADMIN_JWT_ISS,
    aud: opts.aud,
    state: opts.state,
    jti: crypto.randomUUID(),
    iat: nowSec,
    exp: nowSec + SUPERADMIN_TOKEN_TTL_SEC,
  }))
  const sigInput = `${header}.${payload}`
  const key = await crypto.subtle.importKey(
    'jwk', JSON.parse(privateJwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'],
  )
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(sigInput)),
  )
  return `${sigInput}.${b64uBytes(sig)}`
}

export interface VerifySuperadminOpts {
  /** The verifying instance's own origin. A token for any other audience is rejected. */
  aud: string
  /** The nonce from this browser's handoff cookie. A token carrying any other is rejected. */
  state: string
  /** Current time in epoch seconds (defaults to now). */
  nowSec?: number
}

/** Compare without leaking where two strings first differ. */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function verifySuperadminJwt(
  token: string,
  publicJwk: string,
  opts: VerifySuperadminOpts,
): Promise<{ email: string; name: string; title: string | null; jti: string } | null> {
  // An empty expected audience or state must never match a token.
  if (!opts.aud || !opts.state) return null
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000)
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [header, body, sig] = parts
  // alg-confusion guard
  let hdr: { alg?: string }
  try { hdr = JSON.parse(unb64uStr(header)) } catch { return null }
  if (hdr.alg !== 'ES256') return null

  let key: CryptoKey
  try {
    key = await crypto.subtle.importKey('jwk', JSON.parse(publicJwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  } catch { return null }

  let ok: boolean
  try {
    ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key, unb64uBytes(sig), new TextEncoder().encode(`${header}.${body}`),
    )
  } catch { return null }
  if (!ok) return null

  let payload: { email?: unknown; name?: unknown; title?: unknown; exp?: unknown; iat?: unknown; iss?: unknown; aud?: unknown; state?: unknown; jti?: unknown }
  try { payload = JSON.parse(unb64uStr(body)) } catch { return null }
  if (typeof payload.exp !== 'number' || payload.exp < nowSec) return null
  // A token whose lifetime is longer than a handoff's was not minted for one (this
  // rejects the 8-hour cookie tokens from before handoffs).
  if (typeof payload.iat !== 'number' || payload.exp - payload.iat > SUPERADMIN_TOKEN_TTL_SEC) return null
  if (payload.iss !== SUPERADMIN_JWT_ISS) return null
  if (typeof payload.aud !== 'string' || !sameString(payload.aud, opts.aud)) return null
  if (typeof payload.state !== 'string' || !sameString(payload.state, opts.state)) return null
  if (typeof payload.jti !== 'string' || payload.jti.length === 0) return null
  if (typeof payload.email !== 'string') return null
  // `title` is null when the claim is absent. Present, even blank, it means the
  // token carries the central profile.
  return {
    email: payload.email,
    name: typeof payload.name === 'string' ? payload.name : '',
    title: typeof payload.title === 'string' ? payload.title : null,
    jti: payload.jti,
  }
}
