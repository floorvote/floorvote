import { rateLimitedFetch } from '../sdk'

/**
 * Client for the Connecticut General Assembly's data files, which need no
 * key: https://www.cga.ct.gov/asp/menu/legdownload.asp
 *
 * Each is a CSV file of the current session in full, rebuilt every hour. The
 * six about bills are 2.2 MB together at the end of the 2026 session.
 */
export const CGA_SITE = 'https://www.cga.ct.gov'

/** Requests a second. The General Assembly names no limit, so this is a gentle one. */
const RATE = 1

/** The columns read from each file. One that is missing fails the read. inventory.ts lists every column. */
const COLUMNS = {
  bill_info: ['bill_num', 'lco_num', 'sess_year', 'bill_title', 'stmt_purp', 'pasa_num', 'pasa_type', 'filed_date'],
  bill_history: ['sess_year', 'bill_num', 'act_desc', 'act_date', 'qual1', 'qual2', 'sort_order'],
  bill_description: ['bill_num', 'revision', 'description'],
  comm_ref: ['bill_num', 'sess_year', 'comm_code', 'comm_ref_dt'],
  introducer: ['bill_num', 'sess_year', 'intro_code', 'intro_type', 'sort_order'],
  subject: ['sess_year', 'bill_num', 'subj_desc'],
  committee: ['comm_code', 'comm_name'],
  LegislatorDatabase: ['dist', 'office code', 'first name', 'middle initial', 'last name', 'suffix', 'party', 'URL'],
} as const
export type CtFile = keyof typeof COLUMNS

/** A file's row, by column name. */
export type CtRow = Readonly<Record<string, string>>

/**
 * Every row of one of the files.
 *
 * Fails closed: an HTTP error, a web page in place of the file, a missing
 * column, a row with another number of values than the header, or a file cut
 * off before its last line ends throws.
 */
export async function getCtFile(file: CtFile): Promise<CtRow[]> {
  const url = `${CGA_SITE}/ftp/pub/data/${file}.csv`
  const res = await rateLimitedFetch(url, {}, { ratePerSec: RATE, bucketKey: 'cga', retryTransient: true })
  if (!res.ok) throw new Error(`Connecticut HTTP ${res.status} for ${url}`)
  const [header, ...rows] = parseCsv(await res.text(), file)
  const missing = COLUMNS[file].filter(c => !header?.includes(c))
  if (missing.length > 0) throw new Error(`Connecticut's ${file} has no ${missing.join(', ')}`)
  return rows.map(values => {
    if (values.length !== header.length) throw new Error(`Connecticut's ${file} has a row of ${values.length} values, not ${header.length}: ${values.slice(0, 2).join(', ')}`)
    return Object.fromEntries(header.map((name, i) => [name, values[i]]))
  })
}

/** The rows of a CSV file. A quoted value can hold commas, line breaks, and doubled quotes. */
export function parseCsv(csv: string, file: string): string[][] {
  // The files start with a byte order mark, which text() drops, and a test's string may not.
  const s = csv.replace(/^\uFEFF/, '')
  if (!s.endsWith('\n')) throw new Error(`Connecticut's ${file} is cut off`)
  const rows: string[][] = []
  let row: string[] = []
  // One value, then what ends it. Quoted: anything but a quote, or two quotes.
  const value = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n)/y
  while (value.lastIndex < s.length) {
    const at = value.lastIndex
    const m = value.exec(s)
    if (!m) throw new Error(`Connecticut's ${file} can't be read at "${s.slice(at, at + 40)}"`)
    row.push(m[1] === undefined ? m[2] : m[1].replaceAll('""', '"'))
    if (m[3] !== ',') { rows.push(row); row = [] }
  }
  return rows
}
