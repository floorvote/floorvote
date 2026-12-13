// The admin export's attached files (#1205): fetched in the browser through the
// per-file download route into `attachments/<comment id>/<file name>`, behind a
// 500 MB gate on the instance's attachment usage total.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import JSZip from 'jszip'
import { exportAllData } from './exportData'
import { ATTACHMENTS_UNCHECKED_MESSAGE } from './exportAttachments'

const MB = 1024 * 1024
const LIMIT = 500 * MB
const ON = { attachmentsEnabled: true }

type Row = Record<string, unknown>
type Att = { id: string; commentId: string | null; name: string; confirmedAt?: string | null; deletedAt?: string | null }

const att = (id: string, commentId: string | null, name: string, over: Partial<Att> = {}): Att => ({
  id, commentId, name, confirmedAt: '2026-01-01 00:00:00', deletedAt: null, ...over,
})

let attachmentRows: Row[]
let usage: unknown
let files: Record<string, string | 'FAIL' | 'NOT_OK'>
let requested: string[]
let zipBlob: Blob | null

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    requested.push(url)
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (url.startsWith('/api/admin/export/rich')) return json({ amendments: [], supplements: [], votes: [], nextCursor: null })
    const table = url.match(/^\/api\/admin\/export\/(\w+)/)
    if (table) return json({ rows: table[1] === 'commentAttachments' ? attachmentRows : [], nextCursor: null })
    if (url === '/api/attachments/usage') {
      if (usage instanceof Error) throw usage
      return json(usage)
    }
    const file = url.match(/^\/api\/attachments\/([^/?]+)$/)
    if (file) {
      const id = decodeURIComponent(file[1])
      const body = files[id]
      if (body === 'FAIL') throw new TypeError('network down')
      if (body === 'NOT_OK' || body === undefined) return new Response('{"error":"Not found"}', { status: 404 })
      return new Response(body, { status: 200 })
    }
    throw new Error('unexpected url ' + url)
  }))
}

beforeEach(() => {
  attachmentRows = []
  usage = { enabled: true, usedBytes: 1 * MB, quotaBytes: 5 * 1024 * MB }
  files = {}
  requested = []
  zipBlob = null
  stubFetch()
  URL.createObjectURL = vi.fn((b: Blob) => { zipBlob = b; return 'blob:test' })
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const fileRequests = () => requested.filter(u => /^\/api\/attachments\/[^/]+$/.test(u) && u !== '/api/attachments/usage')

async function readReadme(): Promise<string> {
  return (await readZip()).text('attachments/README.txt')
}

async function readZip(): Promise<{ names: string[]; text: (p: string) => Promise<string> }> {
  const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as ArrayBuffer)
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(zipBlob!)
  })
  const zip = await JSZip.loadAsync(buf)
  const names = Object.keys(zip.files).filter(n => !zip.files[n].dir)
  // Everything sits in one export-<date>/ folder.
  const prefix = names[0].split('/')[0] + '/'
  return {
    names: names.map(n => n.slice(prefix.length)),
    text: async (p: string) => zip.file(prefix + p)!.async('string'),
  }
}

describe('exportAllData: attached files', () => {
  it('puts each live attachment at attachments/<comment id>/<file name> for two comments', async () => {
    attachmentRows = [att('a1', 'c1', 'Testimony.pdf'), att('a2', 'c2', 'Letter.docx')]
    files = { a1: 'bytes-one', a2: 'bytes-two' }
    const outcome = await exportAllData('csv', undefined, ON)
    const zip = await readZip()
    expect(zip.names).toContain('attachments/c1/Testimony.pdf')
    expect(zip.names).toContain('attachments/c2/Letter.docx')
    expect(await zip.text('attachments/c1/Testimony.pdf')).toBe('bytes-one')
    expect(await zip.text('attachments/c2/Letter.docx')).toBe('bytes-two')
    expect(zip.names).not.toContain('attachments/README.txt')
    expect(outcome).toEqual({ attachments: 'included', missing: [] })
  })

  it('writes the same files for the JSON format', async () => {
    attachmentRows = [att('a1', 'c1', 'x.pdf')]
    files = { a1: 'b' }
    await exportAllData('json', undefined, ON)
    expect((await readZip()).names).toContain('attachments/c1/x.pdf')
  })

  it('keeps the commentAttachments table beside the files', async () => {
    attachmentRows = [att('a1', 'c1', 'x.pdf')]
    files = { a1: 'b' }
    await exportAllData('csv', undefined, ON)
    expect((await readZip()).names).toContain('commentAttachments.csv')
  })

  it('does not fetch or include deleted, unconfirmed, or comment-less attachments', async () => {
    attachmentRows = [
      att('live', 'c1', 'live.pdf'),
      att('del', 'c1', 'deleted.pdf', { deletedAt: '2026-02-01 00:00:00' }),
      att('unc', 'c1', 'unconfirmed.pdf', { confirmedAt: null }),
      att('orph', null, 'orphan.pdf'),
    ]
    files = { live: 'ok', del: 'x', unc: 'x', orph: 'x' }
    await exportAllData('csv', undefined, ON)
    const zip = await readZip()
    expect(fileRequests()).toEqual(['/api/attachments/live'])
    expect(zip.names.filter(n => n.startsWith('attachments/'))).toEqual(['attachments/c1/live.pdf'])
  })

  it('a comment whose attachments are all deleted gets no folder and no request', async () => {
    attachmentRows = [att('d1', 'c9', 'a.pdf', { deletedAt: '2026-02-01' }), att('d2', 'c9', 'b.pdf', { deletedAt: '2026-02-01' })]
    const outcome = await exportAllData('csv', undefined, ON)
    const zip = await readZip()
    expect(fileRequests()).toEqual([])
    expect(zip.names.some(n => n.startsWith('attachments/'))).toBe(false)
    expect(outcome.attachments).toBe('included')
  })

  describe('clashing names on one comment', () => {
    it('keeps three files with the same name under distinct names, each with its own bytes', async () => {
      attachmentRows = [att('a1', 'c1', 'scan.pdf'), att('a2', 'c1', 'scan.pdf'), att('a3', 'c1', 'scan.pdf')]
      files = { a1: 'one', a2: 'two', a3: 'three' }
      await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      const inC1 = zip.names.filter(n => n.startsWith('attachments/c1/'))
      expect(new Set(inC1).size).toBe(3)
      expect(inC1).toContain('attachments/c1/scan.pdf')
      const contents = await Promise.all(inC1.map(n => zip.text(n)))
      expect(contents.sort()).toEqual(['one', 'three', 'two'])
      // The extension survives, so each still opens.
      expect(inC1.every(n => n.endsWith('.pdf'))).toBe(true)
    })

    it('treats names that differ only in case as clashing, so a case-insensitive disk keeps both', async () => {
      attachmentRows = [att('a1', 'c1', 'Report.PDF'), att('a2', 'c1', 'report.pdf')]
      files = { a1: 'upper', a2: 'lower' }
      await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      const inC1 = zip.names.filter(n => n.startsWith('attachments/c1/'))
      expect(inC1).toHaveLength(2)
      expect(new Set(inC1.map(n => n.toLowerCase())).size).toBe(2)
    })

    it('does not let a generated name collide with a real file of that name', async () => {
      attachmentRows = [att('a1', 'c1', 'a.pdf'), att('a2', 'c1', 'a.pdf'), att('a3', 'c1', 'a (2).pdf')]
      files = { a1: '1', a2: '2', a3: '3' }
      await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      const inC1 = zip.names.filter(n => n.startsWith('attachments/c1/'))
      expect(new Set(inC1.map(n => n.toLowerCase())).size).toBe(3)
      expect((await Promise.all(inC1.map(n => zip.text(n)))).sort()).toEqual(['1', '2', '3'])
    })

    it('does not clash the same name across different comments', async () => {
      attachmentRows = [att('a1', 'c1', 'scan.pdf'), att('a2', 'c2', 'scan.pdf')]
      files = { a1: '1', a2: '2' }
      await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      expect(zip.names).toContain('attachments/c1/scan.pdf')
      expect(zip.names).toContain('attachments/c2/scan.pdf')
    })

    it('handles a name with no extension and a dotfile', async () => {
      attachmentRows = [att('a1', 'c1', 'README'), att('a2', 'c1', 'README'), att('a3', 'c1', '.env'), att('a4', 'c1', '.env')]
      files = { a1: '1', a2: '2', a3: '3', a4: '4' }
      await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      const inC1 = zip.names.filter(n => n.startsWith('attachments/c1/'))
      expect(new Set(inC1.map(n => n.toLowerCase())).size).toBe(4)
    })
  })

  describe('hostile file names stay inside attachments/<comment id>/', () => {
    const cases: [string, string][] = [
      ['../../evil.txt', 'parent traversal'],
      ['..', 'a bare double dot'],
      ['.', 'a bare dot'],
      ['a/b/c.pdf', 'forward slashes'],
      ['..\\..\\win.txt', 'backslashes'],
      ['/etc/passwd', 'an absolute path'],
      ['', 'an empty name'],
      ['   ', 'a blank name'],
      ['nul\u0000byte.pdf', 'a NUL byte'],
    ]
    for (const [name, label] of cases) {
      it(`contains ${label}`, async () => {
        attachmentRows = [att('a1', 'c1', name)]
        files = { a1: 'payload' }
        await exportAllData('csv', undefined, ON)
        const zip = await readZip()
        const attNames = zip.names.filter(n => n.startsWith('attachments/'))
        expect(attNames).toHaveLength(1)
        const parts = attNames[0].split('/')
        expect(parts).toHaveLength(3)
        expect(parts[1]).toBe('c1')
        expect(parts[2]).not.toBe('')
        expect(parts[2]).not.toBe('.')
        expect(parts[2]).not.toBe('..')
        expect(parts[2]).not.toMatch(/[\\\u0000]/)
        expect(await zip.text(attNames[0])).toBe('payload')
      })
    }

    it('contains a comment id with path separators or dots', async () => {
      attachmentRows = [att('a1', '../x', 'f.pdf'), att('a2', 'a/b', 'g.pdf')]
      files = { a1: '1', a2: '2' }
      await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      const attNames = zip.names.filter(n => n.startsWith('attachments/'))
      expect(attNames).toHaveLength(2)
      for (const n of attNames) {
        expect(n.split('/')).toHaveLength(3)
        expect(n.split('/')).not.toContain('..')
      }
    })

    it('keeps the original name readable in the README entry for a failed hostile name', async () => {
      attachmentRows = [att('a1', 'c1', '../../evil.txt')]
      files = { a1: 'NOT_OK' }
      await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      expect(zip.names.filter(n => n.startsWith('attachments/') && n !== 'attachments/README.txt')).toEqual([])
      expect(await zip.text('attachments/README.txt')).toContain('evil.txt')
    })
  })

  describe('the 500 MB limit', () => {
    it('fetches nothing and writes the README when usage is one byte over 500 MB, with every table still exported', async () => {
      usage = { enabled: true, usedBytes: LIMIT + 1, quotaBytes: 5 * 1024 * MB }
      attachmentRows = [att('a1', 'c1', 'x.pdf')]
      files = { a1: 'b' }
      const outcome = await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      expect(fileRequests()).toEqual([])
      expect(zip.names).toContain('attachments/README.txt')
      expect(zip.names.filter(n => n.startsWith('attachments/') && n !== 'attachments/README.txt')).toEqual([])
      const readme = await zip.text('attachments/README.txt')
      expect(readme).toMatch(/size/i)
      expect(readme).toMatch(/operator/i)
      expect(zip.names).toContain('commentAttachments.csv')
      expect(zip.names).toContain('users.csv')
      expect(zip.names).toContain('billRollCalls.csv')
      expect(outcome).toEqual({ attachments: 'too-large', missing: [] })
    })

    it('fetches the files at exactly 500 MB', async () => {
      usage = { enabled: true, usedBytes: LIMIT, quotaBytes: 5 * 1024 * MB }
      attachmentRows = [att('a1', 'c1', 'x.pdf')]
      files = { a1: 'b' }
      const outcome = await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      expect(fileRequests()).toEqual(['/api/attachments/a1'])
      expect(zip.names).toContain('attachments/c1/x.pdf')
      expect(zip.names).not.toContain('attachments/README.txt')
      expect(outcome.attachments).toBe('included')
    })

    it('uses the same message in the README as the settings page', async () => {
      usage = { enabled: true, usedBytes: LIMIT + 1, quotaBytes: 5 * 1024 * MB }
      await exportAllData('json', undefined, ON)
      const { ATTACHMENTS_TOO_LARGE_MESSAGE } = await import('./exportAttachments')
      expect(await (await readZip()).text('attachments/README.txt')).toContain(ATTACHMENTS_TOO_LARGE_MESSAGE)
    })
  })

  describe('a failed download', () => {
    it('completes the zip with the other files, and lists the missing file by name and comment', async () => {
      attachmentRows = [att('a1', 'c1', 'good.pdf'), att('a2', 'c2', 'broken.pdf'), att('a3', 'c2', 'fine.pdf')]
      files = { a1: 'one', a2: 'NOT_OK', a3: 'three' }
      const outcome = await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      expect(zip.names).toContain('attachments/c1/good.pdf')
      expect(zip.names).toContain('attachments/c2/fine.pdf')
      expect(zip.names).not.toContain('attachments/c2/broken.pdf')
      const readme = await zip.text('attachments/README.txt')
      expect(readme).toContain('broken.pdf')
      expect(readme).toContain('c2')
      expect(readme).not.toContain('good.pdf')
      expect(readme).not.toContain('fine.pdf')
      expect(outcome).toEqual({ attachments: 'included', missing: [{ commentId: 'c2', name: 'broken.pdf' }] })
    })

    it('treats a network error the same as an error status', async () => {
      attachmentRows = [att('a1', 'c1', 'net.pdf'), att('a2', 'c1', 'ok.pdf')]
      files = { a1: 'FAIL', a2: 'fine' }
      const outcome = await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      expect(zip.names).toContain('attachments/c1/ok.pdf')
      expect(await zip.text('attachments/README.txt')).toContain('net.pdf')
      expect(outcome.missing).toEqual([{ commentId: 'c1', name: 'net.pdf' }])
    })

    it('lists every missing file when all of them fail', async () => {
      attachmentRows = [att('a1', 'c1', 'x.pdf'), att('a2', 'c2', 'y.pdf')]
      files = { a1: 'NOT_OK', a2: 'FAIL' }
      const outcome = await exportAllData('csv', undefined, ON)
      const readme = await (await readZip()).text('attachments/README.txt')
      expect(readme).toContain('x.pdf')
      expect(readme).toContain('y.pdf')
      expect(outcome.missing).toHaveLength(2)
    })
  })

  describe('with attachments off', () => {
    it('makes no file request and the zip has no attachments folder, when usage says disabled', async () => {
      usage = { enabled: false, usedBytes: 0, quotaBytes: 5 * 1024 * MB }
      attachmentRows = [att('a1', 'c1', 'x.pdf')]
      files = { a1: 'b' }
      const outcome = await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      expect(fileRequests()).toEqual([])
      expect(zip.names.some(n => n.startsWith('attachments/'))).toBe(false)
      expect(zip.names).toContain('commentAttachments.csv')
      expect(outcome).toEqual({ attachments: 'off', missing: [] })
    })

    it('makes zero requests to /api/attachments* when the instance flag is off', async () => {
      attachmentRows = [att('a1', 'c1', 'x.pdf')]
      files = { a1: 'b' }
      const outcome = await exportAllData('csv', undefined, { attachmentsEnabled: false })
      expect(requested.filter(u => u.startsWith('/api/attachments'))).toEqual([])
      expect((await readZip()).names.some(n => n.startsWith('attachments/'))).toBe(false)
      expect(outcome).toEqual({ attachments: 'off', missing: [] })
    })

    it('reads the usage total when the flag is unknown (config not loaded), then includes files', async () => {
      attachmentRows = [att('a1', 'c1', 'x.pdf')]
      files = { a1: 'b' }
      const outcome = await exportAllData('csv', undefined, { attachmentsEnabled: 'unknown' })
      expect(requested).toContain('/api/attachments/usage')
      expect(outcome.attachments).toBe('included')
      expect((await readZip()).names).toContain('attachments/c1/x.pdf')
    })

    it('treats an unknown flag with attachments off on the server as off', async () => {
      usage = { enabled: false, usedBytes: 0, quotaBytes: 1 }
      const outcome = await exportAllData('csv', undefined, { attachmentsEnabled: 'unknown' })
      expect(outcome.attachments).toBe('off')
    })

    it('makes zero attachment requests when no option is given', async () => {
      await exportAllData('csv')
      expect(requested.filter(u => u.startsWith('/api/attachments'))).toEqual([])
    })
  })

  describe('an unreadable usage total while attachments are on', () => {
    it('is reported as unchecked, fetches no files, and says so in the README (network error)', async () => {
      usage = new TypeError('boom')
      attachmentRows = [att('a1', 'c1', 'x.pdf')]
      const outcome = await exportAllData('csv', undefined, ON)
      const zip = await readZip()
      expect(fileRequests()).toEqual([])
      expect(outcome).toEqual({ attachments: 'unchecked', missing: [] })
      expect(await zip.text('attachments/README.txt')).toContain(ATTACHMENTS_UNCHECKED_MESSAGE)
      expect(zip.names).toContain('users.csv')
    })

    it('is reported as unchecked on a 5xx', async () => {
      attachmentRows = [att('a1', 'c1', 'x.pdf')]
      const orig = globalThis.fetch
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === '/api/attachments/usage' ? new Response('{"error":"x"}', { status: 503 }) : (orig as typeof fetch)(input, init)))
      const outcome = await exportAllData('csv', undefined, ON)
      expect(outcome.attachments).toBe('unchecked')
      expect(await (await readZip()).text('attachments/README.txt')).toContain(ATTACHMENTS_UNCHECKED_MESSAGE)
    })
  })

  describe('README text', () => {
    it('collapses control characters and newlines in names and comment ids so they cannot forge lines', async () => {
      attachmentRows = [att('a1', 'c1\n- fake (comment z)', 'x.pdf\n- forged.pdf (comment q)\r\u0007')]
      files = { a1: 'NOT_OK' }
      await exportAllData('csv', undefined, ON)
      const readme = await (await readReadme())
      const lines = readme.split(/\r?\n/)
      expect(lines.filter(l => l.startsWith('- '))).toHaveLength(1)
      expect(readme).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/)
    })

    it('words a failed download as possibly on a hidden comment', async () => {
      attachmentRows = [att('a1', 'c1', 'x.pdf')]
      files = { a1: 'NOT_OK' }
      await exportAllData('csv', undefined, ON)
      expect(await readReadme()).toMatch(/may be on a hidden comment/)
    })
  })

  describe('names safe on Windows and macOS', () => {
    const only = async (name: string) => {
      attachmentRows = [att('a1', 'c1', name)]
      files = { a1: 'p' }
      await exportAllData('csv', undefined, ON)
      const n = (await readZip()).names.filter(x => x.startsWith('attachments/'))
      expect(n).toHaveLength(1)
      return n[0].split('/')[2]
    }
    it('strips trailing dots and spaces', async () => {
      expect(await only('report.pdf. . ')).toBe('report.pdf')
    })
    it('prefixes Windows reserved names, with or without an extension', async () => {
      expect(await only('CON')).toBe('_CON')
      expect(await only('NUL.pdf')).toBe('_NUL.pdf')
      expect(await only('com1.txt')).toBe('_com1.txt')
      expect(await only('console.txt')).toBe('console.txt')
    })
    it('normalizes to NFC and dedupes names that differ only in normalization', async () => {
      attachmentRows = [att('a1', 'c1', 'caf\u00e9.pdf'), att('a2', 'c1', 'cafe\u0301.pdf')]
      files = { a1: '1', a2: '2' }
      await exportAllData('csv', undefined, ON)
      const n = (await readZip()).names.filter(x => x.startsWith('attachments/c1/'))
      expect(n).toHaveLength(2)
      expect(new Set(n.map(x => x.normalize('NFC').toLowerCase())).size).toBe(2)
      expect(n.every(x => x === x.normalize('NFC'))).toBe(true)
    })
    it('caps very long names at 200 bytes and keeps the extension', async () => {
      const name = await only('a'.repeat(400) + '.pdf')
      expect(name.length).toBeLessThanOrEqual(200)
      expect(name.endsWith('.pdf')).toBe(true)
    })
    const bytes = (x: string) => new TextEncoder().encode(x).length
    const wellFormed = (x: string) => { try { encodeURIComponent(x); return true } catch { return false } }
    it('caps a CJK name on UTF-8 bytes, keeping the extension', async () => {
      const name = await only('\u6587'.repeat(100) + '.pdf')
      expect(bytes(name)).toBeLessThanOrEqual(200)
      expect(name.endsWith('.pdf')).toBe(true)
      expect(wellFormed(name)).toBe(true)
    })
    it('caps an emoji-heavy name on bytes without splitting a surrogate pair', async () => {
      for (const n of [1, 2]) {
        const name = await only((n === 1 ? '\u{1F600}' : 'a\u{1F600}').repeat(100) + '.pdf')
        expect(bytes(name)).toBeLessThanOrEqual(200)
        expect(name.endsWith('.pdf')).toBe(true)
        expect(wellFormed(name)).toBe(true)
        expect(name).toContain('\u{1F600}')
      }
    })
    it('keeps 1,000 files sharing one 200-char name unique and within the cap', async () => {
      const long = 'n'.repeat(196) + '.pdf'
      attachmentRows = Array.from({ length: 1000 }, (_, i) => att('a' + i, 'c1', long))
      files = Object.fromEntries(attachmentRows.map(r => [r.id as string, 'x']))
      await exportAllData('csv', undefined, ON)
      const n = (await readZip()).names.filter(x => x.startsWith('attachments/c1/'))
      expect(n).toHaveLength(1000)
      expect(new Set(n.map(x => x.toLowerCase())).size).toBe(1000)
      expect(n.every(x => bytes(x.split('/')[2]) <= 200 && x.endsWith('.pdf'))).toBe(true)
    })
    it('keeps capped names distinct', async () => {
      attachmentRows = [att('a1', 'c1', 'a'.repeat(400) + '.pdf'), att('a2', 'c1', 'a'.repeat(400) + '.pdf')]
      files = { a1: '1', a2: '2' }
      await exportAllData('csv', undefined, ON)
      const n = (await readZip()).names.filter(x => x.startsWith('attachments/c1/'))
      expect(new Set(n).size).toBe(2)
      expect(n.every(x => bytes(x.split('/')[2]) <= 200)).toBe(true)
    })
  })

  it('reports a count while fetching files', async () => {
    attachmentRows = [att('a1', 'c1', 'a.pdf'), att('a2', 'c1', 'b.pdf'), att('a3', 'c2', 'c.pdf')]
    files = { a1: '1', a2: '2', a3: '3' }
    const details: (string | undefined)[] = []
    await exportAllData('csv', (t, _i, _n, _w, d) => { if (t === 'attachments') details.push(d) }, ON)
    expect(details).toContain('Attached files 1 of 3')
    expect(details).toContain('Attached files 3 of 3')
  })

  it('reports an attachments step to the progress callback', async () => {
    const steps: string[] = []
    await exportAllData('csv', (t) => steps.push(t), ON)
    expect(steps).toContain('attachments')
    expect(steps[steps.length - 1]).toBe('done')
  })
})
