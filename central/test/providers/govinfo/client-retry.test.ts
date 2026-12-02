import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// A transient failure from a GovInfo source (a 502, 503, 504, or 429, or a
// dropped connection) is retried, so one blip doesn't abort a cutover that
// reads some 850 files in one request (client.ts, retry.ts). Anything else
// still fails closed on its first answer.
vi.mock('../../../src/lib/rateLimitedFetch', () => import('../../helpers/unpacedFetch'))
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { clearRollCallCaches, fetchBillStatusFile, fetchRollCall, readBillStatusListing } from '../../../src/providers/govinfo/client'
import type { RecordedVote } from '../../../src/providers/govinfo/rollcalls'
import { houseUrl, rollCallFiles } from '../../helpers/govinfoRollCalls'

const vote: RecordedVote = { chamber: 'H', congress: 119, session: 1, roll: 28, url: houseUrl(2025, 28) }
const xml = () => rollCallFiles.get('house-2025-roll028.xml')!
const ok = () => new Response(xml(), { status: 200 })
const status = (code: number, headers?: Record<string, string>) => new Response('', { status: code, headers })

/** Runs a read to its end, advancing the fake clock through every wait. */
async function settle<T>(p: Promise<T>): Promise<{ value?: T; error?: Error }> {
  const out = p.then(value => ({ value }), (error: Error) => ({ error }))
  await vi.advanceTimersByTimeAsync(60_000)
  return out
}

beforeEach(() => {
  vi.useFakeTimers()
  fetchMock.mockReset()
  clearRollCallCaches()
})
afterEach(() => { vi.useRealTimers() })

describe('a roll call or member file', () => {
  it.each([502, 503, 504])('is read again after a %i, and the second answer is used', async code => {
    fetchMock.mockResolvedValueOnce(status(code)).mockResolvedValueOnce(ok())
    const r = await settle(fetchRollCall(vote))
    expect(r.error).toBeUndefined()
    expect(r.value).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('is read again after a dropped connection', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(ok())
    const r = await settle(fetchRollCall(vote))
    expect(r.error).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('succeeds on the third attempt after two 503s', async () => {
    fetchMock.mockResolvedValueOnce(status(503)).mockResolvedValueOnce(status(503)).mockResolvedValueOnce(ok())
    const r = await settle(fetchRollCall(vote))
    expect(r.error).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('fails closed after three 503s, naming the final status', async () => {
    fetchMock.mockImplementation(async () => status(503))
    const r = await settle(fetchRollCall(vote))
    expect(r.error?.message).toBe(`GovInfo House roll call ${vote.url}: HTTP 503`)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('names the final status when it differs from the first', async () => {
    fetchMock.mockResolvedValueOnce(status(503)).mockResolvedValueOnce(status(502)).mockResolvedValueOnce(status(504))
    const r = await settle(fetchRollCall(vote))
    expect(r.error?.message).toBe(`GovInfo House roll call ${vote.url}: HTTP 504`)
  })

  it('fails closed after three dropped connections, with the last error', async () => {
    fetchMock.mockImplementation(async () => { throw new TypeError('fetch failed') })
    const r = await settle(fetchRollCall(vote))
    expect(r.error?.message).toBe(`GovInfo House roll call ${vote.url}: fetch failed`)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it.each([400, 403, 404, 410, 500, 501])('is not read again after a %i', async code => {
    fetchMock.mockImplementation(async () => status(code))
    const r = await settle(fetchRollCall(vote))
    expect(r.error?.message).toBe(`GovInfo House roll call ${vote.url}: HTTP ${code}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([301, 302, 307])('does not follow or retry a %i, which still fails closed', async code => {
    fetchMock.mockImplementation(async () => status(code, { Location: 'https://example.com/elsewhere.xml' }))
    const r = await settle(fetchRollCall(vote))
    expect(r.error?.message).toBe(`GovInfo House roll call ${vote.url}: HTTP ${code}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' })
  })

  it('waits out a 429 for as long as its Retry-After says, then reads again', async () => {
    fetchMock.mockResolvedValueOnce(status(429, { 'Retry-After': '3' })).mockResolvedValueOnce(ok())
    const p = fetchRollCall(vote).then(v => v)
    await vi.advanceTimersByTimeAsync(2_900)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    await p
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('caps a long Retry-After at a few seconds, so a dry run stays quick', async () => {
    fetchMock.mockResolvedValueOnce(status(429, { 'Retry-After': '3600' })).mockResolvedValueOnce(ok())
    const p = fetchRollCall(vote).then(v => v)
    await vi.advanceTimersByTimeAsync(5_100)
    await p
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('backs off a moment even when a 503 names no Retry-After', async () => {
    fetchMock.mockResolvedValueOnce(status(503)).mockResolvedValueOnce(ok())
    const p = fetchRollCall(vote).then(v => v)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    await p
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('treats an unreadable Retry-After as none', async () => {
    fetchMock.mockResolvedValueOnce(status(429, { 'Retry-After': 'soon' })).mockResolvedValueOnce(ok())
    const r = await settle(fetchRollCall(vote))
    expect(r.error).toBeUndefined()
  })

  it('fails closed after three 429s', async () => {
    fetchMock.mockImplementation(async () => status(429, { 'Retry-After': '1' }))
    const r = await settle(fetchRollCall(vote))
    expect(r.error?.message).toBe(`GovInfo House roll call ${vote.url}: HTTP 429`)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('logs every attempt, as the request log counts them', async () => {
    fetchMock.mockResolvedValueOnce(status(503)).mockResolvedValueOnce(ok())
    const onRequest = vi.fn()
    await settle(fetchRollCall(vote, onRequest))
    expect(onRequest).toHaveBeenCalledTimes(2)
  })

  it('keeps nothing from a failed answer, so the next ask reads the file', async () => {
    fetchMock.mockImplementation(async () => status(503))
    await settle(fetchRollCall(vote))
    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce(ok())
    const r = await settle(fetchRollCall(vote))
    expect(r.error).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('a bill\'s own Bill Status file', () => {
  const read = () => fetchBillStatusFile(119, 'hr', '3132')

  it('is read again after a 503', async () => {
    fetchMock.mockResolvedValueOnce(status(503)).mockResolvedValueOnce(new Response('<billStatus/>', { status: 200 }))
    const r = await settle(read())
    expect(r.value).toBe('<billStatus/>')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('fails closed after three 503s, naming the file', async () => {
    fetchMock.mockImplementation(async () => status(503))
    const r = await settle(read())
    expect(r.error?.message).toBe('GovInfo 119/hr/3132: HTTP 503')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('is not read again after a 404', async () => {
    fetchMock.mockImplementation(async () => status(404))
    const r = await settle(read())
    expect(r.error?.message).toBe('GovInfo 119/hr/3132: HTTP 404')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('a type\'s bulk listing', () => {
  it('is read again after a 502', async () => {
    fetchMock.mockResolvedValueOnce(status(502)).mockResolvedValueOnce(new Response('{"files":[]}', { status: 200 }))
    const r = await settle(readBillStatusListing(119, 'hr'))
    expect(r.value).toEqual({ files: [], zipModified: null })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('is not read again after a 404', async () => {
    fetchMock.mockImplementation(async () => status(404))
    const r = await settle(readBillStatusListing(119, 'hr'))
    expect(r.error?.message).toBe('GovInfo 119/hr listing: HTTP 404')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
