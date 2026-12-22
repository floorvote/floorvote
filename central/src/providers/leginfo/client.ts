import {
  openRemoteZip, rateLimitedFetch, readRemoteEntry, ZipError, type RangeFetch, type RemoteZip, type RemoteZipEntry,
} from '../sdk'

/**
 * Client for the California Legislature's bulk data, which the Legislative
 * Counsel publishes under Government Code section 10248 with no key:
 * https://downloads.leginfo.legislature.ca.gov
 *
 * `pubinfo_daily_<day>.zip` is the current two-year session in full. Each
 * night's is written under that day's name, so the newest of the seven is the
 * one to read, and a file stays up for about a week. The zip holds one table
 * per kind of record (`BILL_TBL.dat`), and one `.lob` file per bill version and
 * analysis. It reaches over a gigabyte by the end of a session, nearly all of
 * it `.lob` files and analyses, so only the tables are read (about 11 MB), with
 * range requests (lib/remoteZip.ts).
 *
 * The public website (leginfo.legislature.ca.gov) turns automated readers
 * away, so nothing is ever fetched from it. Bills only link to it.
 */
export const DOWNLOADS_BASE = 'https://downloads.leginfo.legislature.ca.gov'
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const RATE = { ratePerSec: 4, bucketKey: 'leginfo', retryTransient: true }

/** Every session has rows in these, so a file without one is broken. The others are left out of the zip until they have rows. */
const ALWAYS = ['BILL_TBL', 'BILL_HISTORY_TBL', 'BILL_VERSION_TBL', 'BILL_VERSION_AUTHORS_TBL', 'LEGISLATOR_TBL', 'LOCATION_CODE_TBL'] as const
const LATER = [
  'BILL_SUMMARY_VOTE_TBL', 'BILL_DETAIL_VOTE_TBL', 'BILL_MOTION_TBL', 'COMMITTEE_HEARING_TBL', 'COMMITTEE_AGENDA_TBL', 'BILL_ANALYSIS_TBL',
] as const
export type CaTable = typeof ALWAYS[number] | typeof LATER[number]
const TABLES: readonly string[] = [...ALWAYS, ...LATER]

/** How many columns each table has. A row with another number fails the read, since a column may have moved. */
export const COLUMNS: Readonly<Record<CaTable, number>> = {
  BILL_TBL: 19,
  BILL_HISTORY_TBL: 13,
  BILL_VERSION_TBL: 18,
  BILL_VERSION_AUTHORS_TBL: 10,
  LEGISLATOR_TBL: 16,
  LOCATION_CODE_TBL: 10,
  BILL_SUMMARY_VOTE_TBL: 15,
  BILL_DETAIL_VOTE_TBL: 12,
  BILL_MOTION_TBL: 4,
  COMMITTEE_HEARING_TBL: 7,
  COMMITTEE_AGENDA_TBL: 9,
  BILL_ANALYSIS_TBL: 15,
}

export interface CaFile { name: string; etag: string; length: number }

export interface CaExport {
  file: CaFile
  zip: RemoteZip
}

const rangeFetch = (name: string): RangeFetch => (from, to) =>
  rateLimitedFetch(`${DOWNLOADS_BASE}/${name}`, { headers: { Range: `bytes=${from}-${to}` } }, RATE)

/** The most recently written of the week's files. */
export async function newestDaily(): Promise<CaFile> {
  let newest: (CaFile & { at: number }) | null = null
  for (const day of DAYS) {
    const name = `pubinfo_daily_${day}.zip`
    const res = await rateLimitedFetch(`${DOWNLOADS_BASE}/${name}`, { method: 'HEAD' }, RATE)
    if (res.status === 404) continue
    if (!res.ok) throw new Error(`California HTTP ${res.status} for ${name}`)
    const at = Date.parse(res.headers.get('last-modified') ?? '')
    const etag = res.headers.get('etag')
    const length = Number(res.headers.get('content-length'))
    if (!Number.isFinite(at) || !etag || !(length > 0)) throw new Error(`California's ${name} came without a date, an ETag, or a length`)
    if (!newest || at > newest.at) newest = { name, etag, length, at }
  }
  if (!newest) throw new Error('California publishes no daily file')
  return { name: newest.name, etag: newest.etag, length: newest.length }
}

/** Read a file's directory: its tables, and where each bill version's text is. */
export async function openExport(file: CaFile): Promise<CaExport> {
  const zip = await openRemoteZip(rangeFetch(file.name), file.length, file.etag,
    name => name.startsWith('BILL_VERSION_TBL_') || (name.endsWith('.dat') && TABLES.includes(name.slice(0, -4))))
  const missing = ALWAYS.filter(t => !zip.entries.has(`${t}.dat`))
  if (missing.length > 0) throw new Error(`California's ${file.name} has no ${missing.join(', ')}`)
  return { file, zip }
}

export const tablesIn = (e: CaExport): string[] => TABLES.filter(t => e.zip.entries.has(`${t}.dat`))

/** A row's values, in column order. NULL is null. */
export type CaRow = (string | null)[]

/**
 * Hand over a table's rows one at a time, as it inflates: the member votes are
 * 80 MB of text by the end of a session. A table with no rows yet is absent
 * from the zip, and reads as empty.
 */
export async function readTable(e: CaExport, table: CaTable, onRow: (row: CaRow) => void): Promise<void> {
  const entry = e.zip.entries.get(`${table}.dat`)
  if (!entry) return
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let rest = ''
  const line = (text: string) => {
    if (text === '') return
    const row = parseRow(text)
    if (row.length !== COLUMNS[table]) throw new ZipError(`California's ${table} has a row of ${row.length} columns, not ${COLUMNS[table]}`)
    onRow(row)
  }
  await readRemoteEntry(rangeFetch(e.file.name), e.file.etag, `${table}.dat`, entry, chunk => {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = lines.pop()!
    for (const l of lines) line(l)
  })
  line(rest + decoder.decode())
}

/** Values are separated by tabs. Text is in backticks, and an empty value is NULL. */
export function parseRow(line: string): CaRow {
  return line.replace(/\r$/, '').split('\t').map(v => {
    if (v === 'NULL') return null
    return v.length > 1 && v.startsWith('`') && v.endsWith('`') ? v.slice(1, -1) : v
  })
}

/** One bill version's XML, from a file that may no longer be the newest. Throws once the file has been replaced. */
export async function readVersionXml(
  file: Pick<CaFile, 'name' | 'etag'>, name: string, entry: Pick<RemoteZipEntry, 'offset' | 'compressedSize' | 'size'>,
): Promise<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const parts: string[] = []
  await readRemoteEntry(rangeFetch(file.name), file.etag, name, entry, chunk => { parts.push(decoder.decode(chunk, { stream: true })) })
  parts.push(decoder.decode())
  return parts.join('')
}
