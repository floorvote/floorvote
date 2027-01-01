import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { loadPdfText, resetPdfTextCache } from './pdfText'
import { pdfResponse } from '../test/pdfFixture'

// A pdf.js chunk that never arrives must not leave a document waiting forever
// (#1348): the timeout settles the read as failed, so pastes are plain.
vi.mock('pdfjs-dist', () => new Promise(() => {}))

let fetches: number
beforeEach(() => {
  vi.useFakeTimers()
  resetPdfTextCache()
  fetches = 0
  vi.stubGlobal('fetch', vi.fn(async () => { fetches++; return pdfResponse([['Each county shall have a drop box for ballots.']]) }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('loadPdfText when pdf.js never finishes loading', () => {
  it('is null after the timeout, with no timer left, and a later paste gets the same answer without reading again', async () => {
    const pending = loadPdfText('/api/bills/b1/text/9002')
    let settled = false
    void pending.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(29_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(settled).toBe(true)
    expect(await pending).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(await loadPdfText('/api/bills/b1/text/9002')).toBeNull()
    expect(fetches).toBe(1)
  })
})
