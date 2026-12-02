import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// fetchWithRetry through the real rateLimitedFetch: only global fetch is
// stubbed. This is what proves `return429: true` is doing its job: without
// it the limiter itself waits out a 429's Retry-After, uncapped.
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { fetchWithRetry, RETRIED_NOT_429 } from '../../../src/providers/govinfo/retry'

let n = 0
/** A bucket of its own, fast enough that pacing never stalls a test. */
const opts = () => ({ ratePerSec: 1000, bucketKey: `real-limiter-${n++}` })
const long429 = () => new Response('slow down', { status: 429, headers: { 'Retry-After': '3600' } })

beforeEach(() => { vi.useFakeTimers(); fetchMock.mockReset() })
afterEach(() => { vi.useRealTimers() })

describe('fetchWithRetry over the real rateLimitedFetch', () => {
  it('waits at most about five seconds on a 429 with Retry-After: 3600, then returns the 200', async () => {
    fetchMock.mockResolvedValueOnce(long429()).mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const p = fetchWithRetry('https://example.test/a', undefined, opts())
    await vi.advanceTimersByTimeAsync(5_100)
    const res = await p
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('with the meetings set, makes one request on a 429 and returns it at once', async () => {
    fetchMock.mockResolvedValue(long429())
    const p = fetchWithRetry('https://example.test/b', undefined, opts(), RETRIED_NOT_429)
    await vi.advanceTimersByTimeAsync(0)
    const res = await p
    expect(res.status).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
