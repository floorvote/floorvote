import { Inflate } from 'fflate'
import { ZipError } from './zip'

/**
 * Reads chosen entries out of a zip on a server that answers range requests,
 * without downloading the rest: the end record, then the central directory,
 * then only the entries asked for. For a zip that is mostly things central
 * doesn't need (California's daily file reaches over a gigabyte by the end of a
 * session, and its tables are about 11 MB of it).
 *
 * Fails closed. Every response must be a 206 with the ETag the first one had,
 * so a file replaced halfway through a read throws rather than mixing two
 * versions. A directory that isn't where the end record says, or doesn't hold
 * the entries it announces, throws, and so does an entry that inflates to
 * another size than the directory says.
 */

/** One request for bytes `from` to `to` (both inclusive) of the zip. */
export type RangeFetch = (from: number, to: number) => Promise<Response>

export interface RemoteZipEntry {
  /** Where the entry's local header starts. */
  offset: number
  compressedSize: number
  size: number
  /** The CRC-32 of the entry's contents, as 8 hex digits. It changes when the contents do. */
  crc: string
}

export interface RemoteZip {
  etag: string
  /** The entries `keep` chose, by name. */
  entries: Map<string, RemoteZipEntry>
}

const EOCD_SIZE = 22
const TAIL_BYTES = EOCD_SIZE + 0xFFFF
const LOCAL_HEADER_SIZE = 30
/** A directory larger than this isn't read. California's was 19.6 MB for 205,289 entries, with its law code tables. */
const MAX_DIRECTORY_BYTES = 24 * 1024 * 1024
/** Room for a local header's name and extra field, which the directory doesn't give the length of. */
const LOCAL_SLACK = 512

const u16 = (v: DataView, at: number) => v.getUint16(at, true)
const u32 = (v: DataView, at: number) => v.getUint32(at, true)
const u64 = (v: DataView, at: number) => Number(v.getBigUint64(at, true))
const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

/** The body of a range response, checked to be the range asked for, of the version of the zip expected. */
async function rangeBody(res: Response, etag: string): Promise<Response> {
  const got = res.headers.get('etag')
  if (res.status !== 206 || got !== etag) {
    await res.body?.cancel().catch(() => {})
    if (res.status !== 206) throw new ZipError(`ZIP range answered HTTP ${res.status}`)
    throw new ZipError(`ZIP changed while it was being read (ETag ${got ?? 'missing'}, not ${etag})`)
  }
  return res
}

async function bytes(res: Response, etag: string, length: number): Promise<Uint8Array> {
  const body = new Uint8Array(await (await rangeBody(res, etag)).arrayBuffer())
  if (body.length !== length) throw new ZipError(`ZIP range is ${body.length} bytes, not ${length}`)
  return body
}

/** Open a zip of `length` bytes, whose current version has `etag` (both from a HEAD request), and list the entries `keep` chooses. */
export async function openRemoteZip(
  fetchRange: RangeFetch, length: number, etag: string, keep: (name: string) => boolean,
): Promise<RemoteZip> {
  const tailStart = Math.max(0, length - TAIL_BYTES)
  const tail = await bytes(await fetchRange(tailStart, length - 1), etag, length - tailStart)
  const { count, size, offset } = endRecord(tail, tailStart)
  if (size > MAX_DIRECTORY_BYTES) throw new ZipError(`ZIP directory is ${size} bytes, over the ${MAX_DIRECTORY_BYTES} read`)
  if (size === 0) throw new ZipError('ZIP holds no entries')

  const directory = offset >= tailStart
    ? tail.subarray(offset - tailStart, offset - tailStart + size)
    : await bytes(await fetchRange(offset, offset + size - 1), etag, size)
  const view = viewOf(directory)
  const names = new TextDecoder()
  const entries = new Map<string, RemoteZipEntry>()
  let at = 0
  let seen = 0
  while (at < directory.length) {
    if (at + 46 > directory.length || u32(view, at) !== 0x02014B50) throw new ZipError('ZIP directory is damaged')
    const nameLength = u16(view, at + 28)
    const extraLength = u16(view, at + 30)
    const next = at + 46 + nameLength + extraLength + u16(view, at + 32)
    if (next > directory.length) throw new ZipError('ZIP directory is cut off')
    seen++
    const name = names.decode(directory.subarray(at + 46, at + 46 + nameLength))
    if (keep(name)) {
      const flags = u16(view, at + 8)
      const method = u16(view, at + 10)
      if (method !== 8 || (flags & 1) !== 0) throw new ZipError(`ZIP entry ${name} isn't plain deflated data`)
      const sizes = {
        size: u32(view, at + 24),
        compressedSize: u32(view, at + 20),
        offset: u32(view, at + 42),
      }
      zip64Sizes(view, at + 46 + nameLength, extraLength, sizes)
      entries.set(name, { ...sizes, crc: u32(view, at + 16).toString(16).padStart(8, '0') })
    }
    at = next
  }
  if (seen !== count) throw new ZipError(`ZIP directory lists ${seen} entries, not the ${count} it announced`)
  return { etag, entries }
}

/** A field too large for its 32 bits holds all ones, and its value is in the entry's ZIP64 extra field, in this order. */
function zip64Sizes(view: DataView, start: number, length: number, sizes: { size: number; compressedSize: number; offset: number }): void {
  const large = (['size', 'compressedSize', 'offset'] as const).filter(k => sizes[k] === 0xFFFFFFFF)
  if (large.length === 0) return
  for (let at = start; at + 4 <= start + length;) {
    const id = u16(view, at)
    const fieldLength = u16(view, at + 2)
    if (id === 1 && fieldLength >= large.length * 8) {
      large.forEach((k, i) => { sizes[k] = u64(view, at + 4 + i * 8) })
      return
    }
    at += 4 + fieldLength
  }
  throw new ZipError('ZIP entry is too large and doesn\'t say how large')
}

/** The entry count and the directory's place, from the end record, or the ZIP64 one before it. */
function endRecord(tail: Uint8Array, tailStart: number): { count: number; size: number; offset: number } {
  const view = viewOf(tail)
  for (let at = tail.length - EOCD_SIZE; at >= 0; at--) {
    if (u32(view, at) !== 0x06054B50 || at + EOCD_SIZE + u16(view, at + 20) !== tail.length) continue
    let recordStart = tailStart + at
    let count = u16(view, at + 10)
    let size = u32(view, at + 12)
    let offset = u32(view, at + 16)
    const locator = at - 20
    if (locator >= 0 && u32(view, locator) === 0x07064B50) {
      recordStart = u64(view, locator + 8)
      const z = recordStart - tailStart
      if (z < 0 || z + 56 > tail.length || u32(view, z) !== 0x06064B50) throw new ZipError('ZIP is incomplete: its ZIP64 end record isn\'t where it says')
      count = u64(view, z + 32)
      size = u64(view, z + 40)
      offset = u64(view, z + 48)
    }
    if (offset + size !== recordStart) throw new ZipError('ZIP is incomplete: its directory isn\'t where its end record says')
    return { count, size, offset }
  }
  throw new ZipError('ZIP is incomplete: it has no end record')
}

/** Read one entry, handing each piece to `onChunk` as it inflates, so a large one is never held whole. */
export async function readRemoteEntry(
  fetchRange: RangeFetch, etag: string, name: string, entry: Pick<RemoteZipEntry, 'offset' | 'compressedSize' | 'size'>, onChunk: (chunk: Uint8Array) => void,
): Promise<void> {
  const res = await rangeBody(await fetchRange(entry.offset, entry.offset + LOCAL_HEADER_SIZE + LOCAL_SLACK + entry.compressedSize - 1), etag)
  if (!res.body) throw new ZipError('ZIP range had no body')
  let inflated = 0
  let finished = false
  const inflate = new Inflate((chunk, final) => {
    inflated += chunk.length
    if (inflated > entry.size) throw new ZipError(`ZIP entry ${name} is larger than its directory says`)
    if (chunk.length > 0) onChunk(chunk)
    finished ||= final
  })
  const reader = res.body.getReader()
  let head = new Uint8Array(0)
  let left = -1
  const push = (data: Uint8Array) => {
    const part = data.subarray(0, left)
    left -= part.length
    if (part.length > 0) inflate.push(part, left === 0)
  }
  try {
    while (left !== 0) {
      const { done, value } = await reader.read()
      if (done) break
      if (left > 0) { push(value); continue }
      const joined = new Uint8Array(head.length + value.length)
      joined.set(head)
      joined.set(value, head.length)
      head = joined
      if (head.length < LOCAL_HEADER_SIZE) continue
      const view = viewOf(head)
      if (u32(view, 0) !== 0x04034B50) throw new ZipError(`ZIP entry ${name} isn't where its directory says`)
      const start = LOCAL_HEADER_SIZE + u16(view, 26) + u16(view, 28)
      if (start > LOCAL_HEADER_SIZE + LOCAL_SLACK) throw new ZipError(`ZIP entry ${name} has a header too long to read`)
      if (head.length < start) continue
      left = entry.compressedSize
      push(head.subarray(start))
      if (left === 0) break
    }
  } catch (err) {
    if (err instanceof ZipError) throw err
    throw new ZipError(`ZIP entry ${name} is damaged: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    await reader.cancel().catch(() => {})
  }
  if (left !== 0 || !finished || inflated !== entry.size) throw new ZipError(`ZIP entry ${name} is cut off (${inflated} of ${entry.size} bytes)`)
}
