import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { loadPdfText, resetPdfTextCache } from './pdfText'
import { pdfResponse } from '../test/pdfFixture'

// pdf.js itself failing to load (its chunk didn't arrive, a worker couldn't start) is
// a plain paste, not a crash, and is not retried in a loop (#1348).
const attempts = vi.hoisted(() => ({ n: 0 }))
vi.mock('pdfjs-dist', () => {
  attempts.n++
  throw new Error('Failed to fetch dynamically imported module')
})

let fetches: number
beforeEach(() => {
  resetPdfTextCache()
  attempts.n = 0
  fetches = 0
  vi.stubGlobal('fetch', vi.fn(async () => { fetches++; return pdfResponse([['Each county shall have a drop box for ballots.']]) }))
})
afterEach(() => { vi.unstubAllGlobals() })

describe('loadPdfText when pdf.js does not load', () => {
  it('is null, and asking again at once neither fetches nor loads pdf.js again', async () => {
    expect(await loadPdfText('/api/bills/b1/text/9002')).toBeNull()
    expect(await loadPdfText('/api/bills/b1/text/9002')).toBeNull()
    expect(await Promise.all([loadPdfText('/api/bills/b1/text/9002'), loadPdfText('/api/bills/b1/text/9002')])).toEqual([null, null])
    expect(fetches).toBe(1)
    expect(attempts.n).toBe(1)
  })
})
