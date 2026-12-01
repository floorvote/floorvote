import { rateLimitedFetch } from '../sdk'

/**
 * A GovInfo-side read that survives one blip. A cutover's dry run reads some
 * 850 bill files and their roll calls in one request, about eleven minutes, so
 * a single 503 from the House Clerk must not abort all of it.
 *
 * Retried: a 502, 503, 504, or 429 (a gateway or a host that is busy for a
 * moment), and a request that throws (a dropped connection). Never retried:
 * any other answer, a 404 and the other 4xx included, and a 30x, which the
 * caller doesn't follow (`redirect: 'manual'`) and fails closed on. After the
 * last attempt the last answer is returned, or the last error thrown, so the
 * caller fails closed exactly as it would have without a retry.
 *
 * Each attempt goes through `rateLimitedFetch` on its own, so the host's pacing
 * and the request log (`onRequest`) count every attempt. The wait before the
 * next is the answer's `Retry-After` when it gives one in seconds or as a date,
 * and a second, then two, when it doesn't, never more than `MAX_WAIT_MS`: a
 * run that waited as long as a host asked could take an hour.
 */
export const RETRY_ATTEMPTS = 3
const BACKOFF_MS = [1000, 2000]
const MAX_WAIT_MS = 5000
export const RETRIED = new Set([502, 503, 504, 429])
/** The Congress.gov meetings reads: its 429 may carry a Retry-After of an hour, so it fails the pass instead. */
export const RETRIED_NOT_429 = new Set([502, 503, 504])

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** How long a `Retry-After` asks to wait, in milliseconds, or null when it is absent or isn't one. */
function retryAfterMs(value: string | null): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  const at = Date.parse(trimmed)
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now())
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit | undefined,
  opts: { ratePerSec: number; bucketKey: string; onRequest?: () => void },
  retried: ReadonlySet<number> = RETRIED,
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    let res: Response
    try {
      res = await rateLimitedFetch(url, init, { ...opts, return429: true })
    } catch (err) {
      if (attempt >= RETRY_ATTEMPTS) throw err
      console.warn(`[govinfo] ${url} failed (${err instanceof Error ? err.message : String(err)}); attempt ${attempt} of ${RETRY_ATTEMPTS}`)
      await sleep(BACKOFF_MS[attempt - 1])
      continue
    }
    if (!retried.has(res.status) || attempt >= RETRY_ATTEMPTS) return res
    await res.body?.cancel().catch(() => {})
    const wait = Math.min(retryAfterMs(res.headers.get('Retry-After')) ?? BACKOFF_MS[attempt - 1], MAX_WAIT_MS)
    console.warn(`[govinfo] ${url} answered ${res.status}; attempt ${attempt} of ${RETRY_ATTEMPTS}, waiting ${wait}ms`)
    await sleep(wait)
  }
}
