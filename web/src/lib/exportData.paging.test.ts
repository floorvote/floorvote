import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const apiFetch = vi.fn()
vi.mock('./api', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }))

import { exportAllData } from './exportData'

// The admin export asks for its pages one after another. On a large instance each page costs the database a third of
// a second, and asking back to back tripped D1's overload guard (error 7429), which fails every query for a few
// seconds. The loop therefore waits about as long as a page took before asking for the next, and, when the server
// says the database is overloaded (503 database_overloaded), asks for the same page again after a growing wait.

// The shape apiFetch throws for a non-2xx answer (web/src/lib/api.ts): status, then the body's `error` as the message.
function apiError(status: number, error: string) {
  return Object.assign(new Error(error), { name: 'ApiError', status, body: { error } })
}

const PAGE_MS = 300
let calls: { path: string; at: number }[] = []

// Every table is one page, except `bills`, which is `billPages` pages.
function installServer(opts: { billPages?: number; failures?: Record<string, Error[]> } = {}) {
  const billPages = opts.billPages ?? 1
  const failures = opts.failures ?? {}
  apiFetch.mockImplementation(async (path: string) => {
    calls.push({ path, at: Date.now() })
    await new Promise(r => setTimeout(r, PAGE_MS))
    const queued = failures[path]
    if (queued && queued.length > 0) throw queued.shift()
    const url = new URL(path, 'https://x.test')
    if (url.pathname === '/admin/export/rich') return { amendments: [], supplements: [], votes: [], nextCursor: null }
    const table = url.pathname.replace('/admin/export/', '')
    if (table === 'bills') {
      const page = Number(url.searchParams.get('cursor') ?? '0')
      return { rows: [{ id: `b${page}` }], nextCursor: page + 1 < billPages ? String(page + 1) : null }
    }
    return { rows: [], nextCursor: null }
  })
}

// Runs an export to its end under fake timers, resolving whatever it waits on.
async function runExport(onProgress?: Parameters<typeof exportAllData>[1]) {
  const done = exportAllData('json', onProgress).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }))
  await vi.runAllTimersAsync()
  return done
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  apiFetch.mockReset()
  calls = []
  URL.createObjectURL = vi.fn(() => 'blob:x')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('exportAllData: pacing', () => {
  it('waits about as long as a page took before asking for the next', async () => {
    installServer({ billPages: 3 })
    const result = await runExport()
    expect(result.ok).toBe(true)
    const bills = calls.filter(c => c.path.startsWith('/admin/export/bills'))
    expect(bills.length).toBe(3)
    // Each request takes PAGE_MS; the next starts at least PAGE_MS after the previous one finished.
    expect(bills[1].at - bills[0].at).toBeGreaterThanOrEqual(2 * PAGE_MS)
    expect(bills[2].at - bills[1].at).toBeGreaterThanOrEqual(2 * PAGE_MS)
  })

  it('also waits between one table\'s last page and the next table\'s first', async () => {
    installServer()
    await runExport()
    for (let i = 1; i < calls.length; i++) {
      expect(calls[i].at - calls[i - 1].at, `${calls[i - 1].path} → ${calls[i].path}`).toBeGreaterThanOrEqual(2 * PAGE_MS)
    }
  })

  it('does not wait before the very first request', async () => {
    installServer()
    const done = exportAllData('json')
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.length).toBe(1)
    await vi.runAllTimersAsync()
    await done
  })

  it('caps the wait so one slow page does not stall the export for long', async () => {
    installServer({ billPages: 2 })
    apiFetch.mockImplementationOnce(async (path: string) => {
      calls.push({ path, at: Date.now() })
      await new Promise(r => setTimeout(r, 60_000))
      return { rows: [], nextCursor: null }
    })
    await runExport()
    expect(calls[1].at - calls[0].at).toBeLessThanOrEqual(60_000 + 5_000)
  })
})

describe('exportAllData: overloaded database', () => {
  const firstTable = '/admin/export/users?limit=500'

  it('retries the same page after an overloaded 503 and carries on', async () => {
    installServer({ failures: { [firstTable]: [apiError(503, 'database_overloaded')] } })
    const result = await runExport()
    expect(result.ok).toBe(true)
    const attempts = calls.filter(c => c.path === firstTable)
    expect(attempts.length).toBe(2)
    // After the failed attempt (PAGE_MS) it waits 2 seconds before the retry.
    expect(attempts[1].at - attempts[0].at).toBeGreaterThanOrEqual(PAGE_MS + 2_000)
  })

  it('backs off 2, 5, 10, then 20 seconds between attempts', async () => {
    const failures = Array.from({ length: 4 }, () => apiError(503, 'database_overloaded'))
    installServer({ failures: { [firstTable]: failures } })
    const result = await runExport()
    expect(result.ok).toBe(true)
    const attempts = calls.filter(c => c.path === firstTable)
    expect(attempts.length).toBe(5)
    const gaps = attempts.slice(1).map((a, i) => a.at - attempts[i].at - PAGE_MS)
    for (const [i, wait] of [2_000, 5_000, 10_000, 20_000].entries()) {
      expect(gaps[i], `gap before retry ${i + 1}`).toBeGreaterThanOrEqual(wait)
      expect(gaps[i], `gap before retry ${i + 1}`).toBeLessThan(wait + 2 * PAGE_MS + 1)
    }
  })

  it('waits for the server\'s Retry-After when it is longer than the backoff step', async () => {
    const err = Object.assign(apiError(503, 'database_overloaded'), { retryAfterMs: 10_000 })
    installServer({ failures: { [firstTable]: [err] } })
    const result = await runExport()
    expect(result.ok).toBe(true)
    const attempts = calls.filter(c => c.path === firstTable)
    expect(attempts[1].at - attempts[0].at).toBeGreaterThanOrEqual(PAGE_MS + 10_000)
  })

  it('keeps its own backoff when that is longer than the server\'s Retry-After', async () => {
    const failures = Array.from({ length: 4 }, () => Object.assign(apiError(503, 'database_overloaded'), { retryAfterMs: 1_000 }))
    installServer({ failures: { [firstTable]: failures } })
    await runExport()
    const attempts = calls.filter(c => c.path === firstTable)
    // Fourth retry's step is 20 s, not the hinted 1 s.
    expect(attempts[4].at - attempts[3].at).toBeGreaterThanOrEqual(PAGE_MS + 20_000)
  })

  it('tells the progress text the wait it really uses', async () => {
    const err = Object.assign(apiError(503, 'database_overloaded'), { retryAfterMs: 10_000 })
    installServer({ failures: { [firstTable]: [err] } })
    const seen: unknown[][] = []
    await runExport((...args: unknown[]) => { seen.push(args) })
    expect(seen.find(a => a[3] != null)![3]).toBe(10)
  })

  it('gives up with the server\'s error after the last backoff', async () => {
    const failures = Array.from({ length: 10 }, () => apiError(503, 'database_overloaded'))
    installServer({ failures: { [firstTable]: failures } })
    const result = await runExport()
    expect(result.ok).toBe(false)
    expect((result as { error: Error }).error.message).toBe('database_overloaded')
    // The first attempt plus four retries, and no more.
    expect(calls.filter(c => c.path === firstTable).length).toBe(5)
    // It stopped there: nothing was asked for after the failing table.
    expect(calls.every(c => c.path === firstTable)).toBe(true)
  })

  it('retries a page of a later table, resuming from the same cursor', async () => {
    installServer({ billPages: 3, failures: { '/admin/export/bills?limit=500&cursor=1': [apiError(503, 'database_overloaded')] } })
    const result = await runExport()
    expect(result.ok).toBe(true)
    const paths = calls.map(c => c.path).filter(p => p.startsWith('/admin/export/bills'))
    expect(paths).toEqual([
      '/admin/export/bills?limit=500',
      '/admin/export/bills?limit=500&cursor=1',
      '/admin/export/bills?limit=500&cursor=1',
      '/admin/export/bills?limit=500&cursor=2',
    ])
  })

  it('retries the rich-data page too', async () => {
    installServer({ failures: { '/admin/export/rich?': [apiError(503, 'database_overloaded')] } })
    const result = await runExport()
    expect(result.ok).toBe(true)
    expect(calls.filter(c => c.path === '/admin/export/rich?').length).toBe(2)
  })

  it('says it is waiting, with the seconds, and clears it when the page comes back', async () => {
    installServer({ failures: { [firstTable]: [apiError(503, 'database_overloaded')] } })
    const seen: unknown[][] = []
    await runExport((...args: unknown[]) => { seen.push(args) })
    const waiting = seen.filter(a => a[3] !== undefined && a[3] !== null)
    expect(waiting.length).toBe(1)
    expect(waiting[0][0]).toBe('users')
    expect(waiting[0][3]).toBe(2)
    // The next progress call after the wait carries no waiting state.
    const idx = seen.indexOf(waiting[0])
    expect(seen.slice(idx + 1).some(a => a[3] == null)).toBe(true)
  })

  it.each([
    [500, 'internal_error'],
    [403, 'forbidden'],
    [401, 'unauthorized'],
    [503, 'service_unavailable'],
  ])('does not retry a %i (%s)', async (status, error) => {
    installServer({ failures: { [firstTable]: [apiError(status, error)] } })
    const result = await runExport()
    expect(result.ok).toBe(false)
    expect((result as { error: Error }).error.message).toBe(error)
    expect(calls.filter(c => c.path === firstTable).length).toBe(1)
  })

  it('does not retry an error that is not an API error', async () => {
    installServer({ failures: { [firstTable]: [new TypeError('Failed to fetch')] } })
    const result = await runExport()
    expect(result.ok).toBe(false)
    expect(calls.filter(c => c.path === firstTable).length).toBe(1)
  })
})
