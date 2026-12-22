import sampleText from '../fixtures/leginfo/daily-sample.txt?raw'
import { buildZip } from './govinfoZip'

/**
 * Ten real measures from California's bulk file for the 2025-2026 session
 * (https://downloads.leginfo.legislature.ca.gov, pubinfo_2025.zip), with every
 * version and action, a few of their votes, and the text of four versions. The column
 * naming the staff account that wrote each row is replaced.
 */
export const sample: ReadonlyMap<string, string> = new Map(sampleText.split(/^==> /m).slice(1).map(part => {
  const end = part.indexOf('\n')
  return [part.slice(0, end), part.slice(end + 1)] as const
}))

/** The sample's files with some changed, added, or left out (null). A table is named without its `.dat`. */
export function exportOf(edits: Record<string, ((text: string) => string) | null> = {}): Uint8Array {
  const files = new Map(sample)
  for (const [name, edit] of Object.entries(edits)) {
    const file = name.includes('.') ? name : `${name}.dat`
    if (edit === null) files.delete(file)
    else files.set(file, edit(files.get(file) ?? ''))
  }
  return buildZip([...files].map(([name, data]) => ({ name, data })))
}

/** A row as the file writes it: text in backticks, tabs between. */
export const row = (...values: (string | number | null)[]) =>
  `${values.map(v => v === null ? 'NULL' : typeof v === 'number' ? String(v) : `\`${v}\``).join('\t')}\n`

export interface ServedFile { bytes: Uint8Array; etag: string; modified: string }

/** Answer a request for a file the way the Legislature's server does: a HEAD with its size, date, and ETag, and byte ranges. */
export function serveFile(file: ServedFile, init?: RequestInit): Response {
  const headers = { etag: file.etag, 'last-modified': file.modified, 'content-type': 'application/zip' }
  if (init?.method === 'HEAD') return new Response(null, { headers: { ...headers, 'content-length': String(file.bytes.length) } })
  const m = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '')
  if (!m) throw new Error('the whole file was asked for')
  return new Response(file.bytes.slice(Number(m[1]), Number(m[2]) + 1), { status: 206, headers })
}
