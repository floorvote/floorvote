import { describe, it, expect } from 'vitest'
import { zipSync } from 'fflate'
import { openRemoteZip, readRemoteEntry, type RangeFetch } from '../../src/lib/remoteZip'
import { buildZip } from '../helpers/govinfoZip'

// The range reader behind California's bulk file: chosen entries out of a zip
// it never downloads whole, and an error for anything that isn't the zip it
// opened.

const ETAG = '"v1"'
const enc = new TextEncoder()
const text = (n: number) => Array.from({ length: n }, (_, i) => `row ${i} ${(i * 2654435761 >>> 0).toString(36)}`).join('\n')
const files = [{ name: 'A.dat', data: text(5000) }, { name: 'B.dat', data: 'b\n' }, { name: 'skip.lob', data: text(20_000) }, { name: 'C.dat', data: '' }]

/** Serves ranges of `zip` in chunks of `chunk` bytes, and counts what it sent. */
function server(zip: Uint8Array, opts: { chunk?: number; etag?: () => string; status?: number } = {}) {
  const sent = { bytes: 0, requests: 0 }
  const fetchRange: RangeFetch = async (from, to) => {
    sent.requests++
    const part = zip.slice(from, to + 1)
    sent.bytes += part.length
    let at = 0
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (at >= part.length) { c.close(); return }
        c.enqueue(part.slice(at, at + (opts.chunk ?? 4096)))
        at += opts.chunk ?? 4096
      },
    })
    return new Response(body, { status: opts.status ?? 206, headers: { etag: opts.etag?.() ?? ETAG } })
  }
  return { fetchRange, sent }
}

async function read(zip: Uint8Array, name: string, fetchRange: RangeFetch) {
  const opened = await openRemoteZip(fetchRange, zip.length, ETAG, n => n.endsWith('.dat'))
  const decoder = new TextDecoder()
  let out = ''
  await readRemoteEntry(fetchRange, ETAG, name, opened.entries.get(name)!, c => { out += decoder.decode(c, { stream: true }) })
  return out
}

describe('reading entries out of a zip by range', () => {
  const zip = buildZip(files)

  it('lists the entries asked for, with their sizes and checksums', async () => {
    const { entries } = await openRemoteZip(server(zip).fetchRange, zip.length, ETAG, n => n.endsWith('.dat'))
    expect([...entries.keys()]).toEqual(['A.dat', 'B.dat', 'C.dat'])
    expect(entries.get('A.dat')).toMatchObject({ offset: 0, size: enc.encode(files[0].data).length, crc: expect.stringMatching(/^[0-9a-f]{8}$/) })
  })

  it.each([1, 29, 31, 4096, 1 << 20])('reads an entry whole from chunks of %i bytes', async chunk => {
    for (const f of [files[0], files[1], files[3]]) expect(await read(zip, f.name, server(zip, { chunk }).fetchRange)).toBe(f.data)
  })

  it('reads a zip written with sizes in its local headers', async () => {
    const plain = zipSync({ 'A.dat': enc.encode(files[0].data), 'B.dat': enc.encode('b\n') })
    expect(await read(plain, 'A.dat', server(plain).fetchRange)).toBe(files[0].data)
  })

  it('leaves the entries it isn\'t asked for on the server', async () => {
    // Padding the directory out of the first request, which reads the zip's last 64 KB.
    const large = buildZip([...files, { name: 'big.lob', data: text(200_000) }])
    const { fetchRange, sent } = server(large)
    expect(await read(large, 'A.dat', fetchRange)).toBe(files[0].data)
    expect(sent.bytes).toBeLessThan(large.length / 5)
  })

  it('reads a directory in ZIP64 form, which a zip of more than 65,535 entries has', async () => {
    const end = zip.length - 22
    const old = new DataView(zip.buffer, zip.byteOffset + end)
    const [count, size, offset] = [old.getUint16(10, true), old.getUint32(12, true), old.getUint32(16, true)]
    const tail = new Uint8Array(56 + 20 + 22)
    const v = new DataView(tail.buffer)
    v.setUint32(0, 0x06064B50, true)
    v.setBigUint64(32, BigInt(count), true); v.setBigUint64(40, BigInt(size), true); v.setBigUint64(48, BigInt(offset), true)
    v.setUint32(56, 0x07064B50, true)
    v.setBigUint64(64, BigInt(end), true)
    v.setUint32(76, 0x06054B50, true)
    v.setUint16(86, 0xFFFF, true); v.setUint32(88, 0xFFFFFFFF, true); v.setUint32(92, 0xFFFFFFFF, true)
    const zip64 = new Uint8Array([...zip.slice(0, end), ...tail])
    expect(await read(zip64, 'A.dat', server(zip64).fetchRange)).toBe(files[0].data)
  })
})

describe('failing closed', () => {
  const zip = buildZip(files)

  it('when the file is replaced between two requests', async () => {
    let n = 0
    await expect(read(zip, 'A.dat', server(zip, { etag: () => n++ === 0 ? ETAG : '"v2"' }).fetchRange)).rejects.toThrow(/ZIP changed/)
  })

  it('when the server sends the whole file, or an error', async () => {
    for (const status of [200, 404, 503]) await expect(read(zip, 'A.dat', server(zip, { status }).fetchRange)).rejects.toThrow(`HTTP ${status}`)
  })

  it('when the zip is cut off', async () => {
    const cut = zip.slice(0, zip.length - 30)
    await expect(read(cut, 'A.dat', server(cut).fetchRange)).rejects.toThrow(/ZIP is incomplete/)
  })

  it('when the directory lists another number of entries than it announces', async () => {
    const lie = zip.slice()
    new DataView(lie.buffer).setUint16(lie.length - 22 + 10, 9, true)
    await expect(read(lie, 'A.dat', server(lie).fetchRange)).rejects.toThrow(/4 entries, not the 9/)
  })

  it('when an entry\'s data is damaged or isn\'t where the directory says', async () => {
    const bad = zip.slice()
    bad.fill(0xFF, 40, 90)
    await expect(read(bad, 'A.dat', server(bad).fetchRange)).rejects.toThrow(/ZIP entry A\.dat/)
    const moved = zip.slice()
    moved[0] = 0
    await expect(read(moved, 'A.dat', server(moved).fetchRange)).rejects.toThrow(/isn't where/)
  })
})
