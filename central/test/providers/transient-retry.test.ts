import { describe, it, expect, vi, beforeEach } from 'vitest'

// The snapshot reads of the providers whose hourly sync alerts on a failed
// pass ask rateLimitedFetch to retry a transient failure once
// (RateLimitedFetchOptions.retryTransient), so one dropped connection or 5xx
// doesn't fail the hour. rateLimitedFetch's own tests cover the retry.
const seen: { url: string; retryTransient?: boolean }[] = []
vi.mock('../../src/lib/rateLimitedFetch', () => ({
  rateLimitedFetch: async (url: string, _init: RequestInit | undefined, opts: { retryTransient?: boolean }) => {
    seen.push({ url, retryTransient: opts.retryTransient })
    return new Response('[]', { status: 200, headers: { 'Content-Length': '3' } })
  },
}))

import { getMgaSession } from '../../src/providers/mga/client'
import { getBulkData } from '../../src/providers/lims/client'
import { getPaSession } from '../../src/providers/palegis/client'
import { newestDaily } from '../../src/providers/leginfo/client'
import { getAlSessions } from '../../src/providers/alison/client'
import { getMtSessions } from '../../src/providers/mtleg/client'
import { listMiStatusFiles } from '../../src/providers/mileg/client'
import { listMnSessions } from '../../src/providers/mnleg/client'
import { getWaPrefiled } from '../../src/providers/waleg/client'
import { getCtFile } from '../../src/providers/cga/client'
import { getNdAssemblies } from '../../src/providers/ndleg/client'
import { getLisFile } from '../../src/providers/lis/client'

beforeEach(() => { seen.length = 0 })

describe('a provider snapshot read', () => {
  it.each([
    ['MGA', () => getMgaSession('2026RS')],
    ['LIMS', () => getBulkData(1, 26, 'key')],
    ['LIS', () => getLisFile('20261', 'bills').catch(() => null)],
    ['Pennsylvania', () => getPaSession('2025_0').catch(() => null)],
    ['California', () => newestDaily().catch(() => null)],
    ['Alabama', () => getAlSessions().catch(() => null)],
    ['Montana', () => getMtSessions().catch(() => null)],
    ['Michigan', () => listMiStatusFiles('2025-2026', 'House').catch(() => null)],
    ['Minnesota', () => listMnSessions().catch(() => null)],
    ['Washington', () => getWaPrefiled(n => n).catch(() => null)],
    ['Connecticut', () => getCtFile('bill_info').catch(() => null)],
    ['North Dakota', () => getNdAssemblies().catch(() => null)],
  ])('%s retries a transient failure once', async (_name, read) => {
    await read()
    expect(seen.length).toBeGreaterThan(0)
    for (const call of seen) expect(call.retryTransient, call.url).toBe(true)
  })
})
