import { centralFetch } from './centralFetch'
import type { Env } from '../types'

// Whether an email is on central's superadmin list, and, for an address that
// is, fetching that one person's profile at emailed-link sign-in
// (superadminProfile.ts). The check recognizes a superadmin's account: to
// auto-provision it as a local admin at magic-link request, to exempt operator
// staff from the Terms gate (requireAuth, /auth/me, accept-terms), and to keep
// its centrally managed profile read-only. It also gates an operator handoff and
// re-checks every operator session on each request. Recognition alone grants no
// authority, which comes only with an operator session (superadminRequest.ts).
//
// Finding D3: that check previously hit central once PER request. A flood of
// random unknown emails (each missing the local-user check) amplified into one
// central RPC each. We instead cache the allowlist (as SHA-256 hashes) in-isolate
// on a short TTL and test membership LOCALLY — one central call per TTL window,
// not per email. Hashes (not plaintext) keep central's posture: a compromised
// tenant gains no more than the pre-existing per-email `check` oracle.

const ALLOWLIST_TTL_MS = 5 * 60 * 1000

// The oldest list a check answers from. Refreshes are tried every TTL window, so
// a list this old means central has failed every one for hours. Past this the
// answer is `unknown`: an address taken off the list must not stay recognized,
// and an operator session stay open, for as long as central is unreachable.
const ALLOWLIST_MAX_AGE_MS = 6 * 60 * 60 * 1000

// How long after another request starts a fetch that checks keep waiting on it.
// Bounds what a slow or hung central costs: past this, the answer is what it was
// before checks waited at all. Counted from the fetch's start, not each check's,
// so a fetch that never settles delays later checks only within this window and
// not on every check until the TTL runs out.
const IN_FLIGHT_WAIT_MS = 2000

let cachedHashes: Set<string> | null = null
let lastAttemptAt = 0
let lastSuccessAt = 0
let inFlight: Promise<void> | null = null

/** Test-only: clear the in-isolate allowlist cache. */
export function _resetSuperadminAllowlistCache(): void {
  cachedHashes = null
  lastAttemptAt = 0
  lastSuccessAt = 0
  inFlight = null
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Whether `email` is a central superadmin. Uses an in-isolate, TTL-cached set of
 * allowlist hashes (refreshed from central at most once per TTL window) so a
 * flood of unknown emails can't amplify into one central RPC each. Fails closed
 * (returns false) if the allowlist can't be fetched and nothing is cached.
 */
export async function isSuperadminEmailViaCentral(env: Env, email: string): Promise<boolean> {
  return (await superadminEmailStatus(env, email)) === 'yes'
}

/**
 * The same check, saying `unknown` when the allowlist can't be fetched and
 * nothing is cached. For callers that use the answer to refuse something, where
 * "not a superadmin" by default would let it through.
 */
export async function superadminEmailStatus(env: Env, email: string): Promise<'yes' | 'no' | 'unknown'> {
  const now = Date.now()
  // Throttle refresh ATTEMPTS to once per TTL window — on success AND failure —
  // so a central outage with a stale/empty cache can't cause a per-request
  // refetch storm (the very amplification this cache exists to prevent).
  if (now - lastAttemptAt > ALLOWLIST_TTL_MS) {
    lastAttemptAt = now
    const attempt: Promise<void> = refreshAllowlist(env).finally(() => {
      if (inFlight === attempt) inFlight = null
    })
    inFlight = attempt
    await attempt
  } else if (!cachedHashes && inFlight && now - lastAttemptAt < IN_FLIGHT_WAIT_MS) {
    // A cold isolate takes a page load's requests concurrently, and only the
    // first fetches. Answering the rest from the still-empty cache said
    // `unknown` to a superadmin, which put the Terms gate in front of them and
    // then recorded nothing when they accepted it as an exempt user. So wait for
    // that fetch — but only so long. A stale cache is answered from at once.
    await waitAtMost(inFlight, IN_FLIGHT_WAIT_MS - (now - lastAttemptAt))
  }
  if (!cachedHashes || Date.now() - lastSuccessAt > ALLOWLIST_MAX_AGE_MS) return 'unknown'
  return cachedHashes.has(await sha256Hex(email.toLowerCase().trim())) ? 'yes' : 'no'
}

async function refreshAllowlist(env: Env): Promise<void> {
  try {
    const res = await centralFetch(env, '/admin/superadmin/emails')
    if (res.ok) {
      const data = await res.json<{ hashes: string[] }>()
      cachedHashes = new Set(data.hashes ?? [])
      lastSuccessAt = Date.now()
    }
  } catch {
    // Keep any stale cache; if none, the answer is unknown.
  }
}

async function waitAtMost(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms) })
  try {
    await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}
