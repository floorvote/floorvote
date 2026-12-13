// The admin export's attached-file downloads (#1205) go through the same pacing and overload retry as its table
// pages (#1204): they hit the same database (the download route reads the attachment row first), so a run of them
// back to back can trip D1's overload guard just as a run of pages does. An overloaded answer must be retried,
// and, when it persists, must fail the export; it must never be recorded as a file that is missing.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import JSZip from 'jszip'
import { EXPORT_TABLES } from '../../../shared/exportTables'

const apiFetch = vi.fn()
vi.mock('./api', async importOriginal => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

import { ApiError } from './api'
import { exportAllData } from './exportData'

const ON = { attachmentsEnabled: true }
const PAGE_MS = 300
const ATTACHMENTS_STEP = EXPORT_TABLES.length + 1

type Call = { kind: 'page' | 'usage' | 'file'; id: string; at: number }
let calls: Call[]
// Per file id: the answers to give in order before the file itself (an overload, or a 404 as the last word).
let queued: Record<string, Response[]>
let attachmentIds: string[]
let usageFailures: ApiError[]
let zipBlob: Blob | null

const overloaded = (retryAfterSeconds?: number) => new Response(JSON.stringify({ error: 'database_overloaded' }), {
  status: 503,
  headers: { 'Content-Type': 'application/json', ...(retryAfterSeconds === undefined ? {} : { 'Retry-After': String(retryAfterSeconds) }) },
})
const notFound = () => new Response('{"error":"Not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } })

function install() {
  apiFetch.mockImplementation(async (path: string) => {
    const url = new URL(path, 'https://x.test')
    const kind = url.pathname === '/attachments/usage' ? 'usage' : 'page'
    calls.push({ kind, id: path, at: Date.now() })
    await new Promise(r => setTimeout(r, PAGE_MS))
    if (kind === 'usage') {
      const failure = usageFailures.shift()
      if (failure) throw failure
      return { enabled: true, usedBytes: 1, quotaBytes: 1 << 30 }
    }
    if (url.pathname === '/admin/export/rich') return { amendments: [], supplements: [], votes: [], nextCursor: null }
    const table = url.pathname.replace('/admin/export/', '')
    if (table === 'commentAttachments') {
      return {
        rows: attachmentIds.map((id, i) => ({ id, commentId: `c${i}`, name: `${id}.txt`, confirmedAt: '2026-01-01 00:00:00', deletedAt: null })),
        nextCursor: null,
      }
    }
    return { rows: [], nextCursor: null }
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const id = decodeURIComponent(String(input).replace('/api/attachments/', ''))
    calls.push({ kind: 'file', id, at: Date.now() })
    await new Promise(r => setTimeout(r, PAGE_MS))
    const next = queued[id]?.shift()
    return next ?? new Response(`bytes-${id}`, { status: 200 })
  }))
}

type Outcome = { ok: true; value: Awaited<ReturnType<typeof exportAllData>> } | { ok: false; error: unknown }
async function runExport(onProgress?: Parameters<typeof exportAllData>[1]): Promise<Outcome> {
  const done = exportAllData('json', onProgress, ON).then(
    (value): Outcome => ({ ok: true, value }),
    (error: unknown): Outcome => ({ ok: false, error }),
  )
  await vi.runAllTimersAsync()
  return done
}

async function zipNames(): Promise<string[]> {
  // FileReader does not run under fake timers.
  vi.useRealTimers()
  const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as ArrayBuffer)
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(zipBlob!)
  })
  const zip = await JSZip.loadAsync(buf)
  return Object.keys(zip.files).filter(n => !zip.files[n].dir).map(n => n.split('/').slice(1).join('/'))
}

const files = (id?: string) => calls.filter(c => c.kind === 'file' && (id === undefined || c.id === id))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  apiFetch.mockReset()
  calls = []
  queued = {}
  attachmentIds = ['a1', 'a2', 'a3']
  usageFailures = []
  zipBlob = null
  URL.createObjectURL = vi.fn((b: Blob) => { zipBlob = b; return 'blob:x' })
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  install()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('exportAllData: attached-file downloads are paced', () => {
  it('waits about as long as a download took before the next one', async () => {
    const result = await runExport()
    expect(result.ok).toBe(true)
    const downloads = files()
    expect(downloads.map(c => c.id)).toEqual(['a1', 'a2', 'a3'])
    for (let i = 1; i < downloads.length; i++) {
      expect(downloads[i].at - downloads[i - 1].at, `download ${i}`).toBeGreaterThanOrEqual(2 * PAGE_MS)
    }
  })

  it('waits before the first download, after the last table page', async () => {
    await runExport()
    const lastCall = calls.filter(c => c.kind !== 'file').slice(-1)[0]
    expect(files()[0].at - lastCall.at).toBeGreaterThanOrEqual(2 * PAGE_MS)
  })

  it('paces the usage read too', async () => {
    await runExport()
    const usage = calls.find(c => c.kind === 'usage')!
    const before = calls[calls.indexOf(usage) - 1]
    expect(usage.at - before.at).toBeGreaterThanOrEqual(2 * PAGE_MS)
  })
})

describe('exportAllData: an overloaded download', () => {
  it('is retried after the backoff, then succeeds, and the file is in the zip and not listed as missing', async () => {
    queued.a2 = [overloaded()]
    const result = await runExport()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.attachments).toBe('included')
    expect(result.value.missing).toEqual([])
    const attempts = files('a2')
    expect(attempts.length).toBe(2)
    expect(attempts[1].at - attempts[0].at).toBeGreaterThanOrEqual(PAGE_MS + 2_000)
    expect(await zipNames()).toContain('attachments/c1/a2.txt')
  })

  it('waits for the server\'s Retry-After when it is longer than the backoff step', async () => {
    queued.a1 = [overloaded(10)]
    const result = await runExport()
    expect(result.ok).toBe(true)
    const attempts = files('a1')
    expect(attempts.length).toBe(2)
    expect(attempts[1].at - attempts[0].at).toBeGreaterThanOrEqual(PAGE_MS + 10_000)
  })

  it('fails the export with the busy message when it lasts through every retry, and lists nothing as missing', async () => {
    queued.a2 = Array.from({ length: 10 }, () => overloaded())
    const result = await runExport()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toBeInstanceOf(ApiError)
    expect((result.error as Error).message).toBe('database_overloaded')
    // The first attempt plus four retries, no more, and the export stopped there.
    expect(files('a2').length).toBe(5)
    expect(files('a3').length).toBe(0)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('names the attachments step while it waits', async () => {
    queued.a1 = [overloaded()]
    const seen: unknown[][] = []
    await runExport((...args: unknown[]) => { seen.push(args) })
    const waiting = seen.filter(a => a[3] != null)
    expect(waiting.length).toBe(1)
    expect(waiting[0].slice(0, 4)).toEqual(['attachments', ATTACHMENTS_STEP, EXPORT_TABLES.length + 2, 2])
  })

  it('does not treat another 503 as an overload', async () => {
    queued.a1 = [new Response('{"error":"service_unavailable"}', { status: 503, headers: { 'Content-Type': 'application/json' } })]
    const result = await runExport()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(files('a1').length).toBe(1)
    expect(result.value.missing).toEqual([{ commentId: 'c0', name: 'a1.txt' }])
  })
})

describe('exportAllData: a file that is really missing', () => {
  it('is recorded as missing on a 404 without a retry, and the export goes on to the next file', async () => {
    queued.a2 = [notFound()]
    const result = await runExport()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.missing).toEqual([{ commentId: 'c1', name: 'a2.txt' }])
    expect(files('a2').length).toBe(1)
    expect(files('a3').length).toBe(1)
    const names = await zipNames()
    expect(names).toContain('attachments/c0/a1.txt')
    expect(names).toContain('attachments/c2/a3.txt')
    expect(names).not.toContain('attachments/c1/a2.txt')
  })

  it('is recorded as missing when the network fails, without a retry', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const id = decodeURIComponent(String(input).replace('/api/attachments/', ''))
      calls.push({ kind: 'file', id, at: Date.now() })
      if (id === 'a1') throw new TypeError('network down')
      return new Response('x', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await runExport()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.missing).toEqual([{ commentId: 'c0', name: 'a1.txt' }])
    expect(files('a1').length).toBe(1)
  })
})

describe('exportAllData: the attachment usage read', () => {
  const overloadError = () => new ApiError(503, 'database_overloaded', undefined, { error: 'database_overloaded' })

  it('is retried when the database is overloaded', async () => {
    usageFailures = [overloadError()]
    const result = await runExport()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.attachments).toBe('included')
    expect(calls.filter(c => c.kind === 'usage').length).toBe(2)
  })

  it('fails the export, rather than reading as unchecked, when the overload lasts through every retry', async () => {
    usageFailures = Array.from({ length: 10 }, overloadError)
    const result = await runExport()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect((result.error as Error).message).toBe('database_overloaded')
    expect(files().length).toBe(0)
  })

  it('still reads as unchecked on any other failure', async () => {
    usageFailures = [new ApiError(500, 'internal_error')]
    const result = await runExport()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.attachments).toBe('unchecked')
  })

  it('names the attachments step while it waits', async () => {
    usageFailures = [overloadError()]
    const seen: unknown[][] = []
    await runExport((...args: unknown[]) => { seen.push(args) })
    const waiting = seen.filter(a => a[3] != null)
    expect(waiting.length).toBe(1)
    expect(waiting[0][0]).toBe('attachments')
    expect(waiting[0][1]).toBe(ATTACHMENTS_STEP)
  })
})
