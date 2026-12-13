import Papa from 'papaparse'
import JSZip from 'jszip'
import { apiFetch } from './api'
import { epochToLocalDay } from '../../../shared/time'
import { EXPORT_TABLES, type ExportTable } from '../../../shared/exportTables'

// Rich data (amendments, supplements, roll-call votes) lives on central, not in
// the tenant DB, so it's pulled separately from the per-table dump and written
// to its own files (billAmendments / billSupplements / billRollCalls) in the zip.

type PaginatedResponse = {
  rows: Record<string, unknown>[]
  nextCursor: string | null
}

type RichResponse = {
  amendments: Record<string, unknown>[]
  supplements: Record<string, unknown>[]
  votes: Record<string, unknown>[]
  nextCursor: string | null
}

/** Called as the export moves through its tables; `waitingSeconds` is set while it waits to retry an overloaded database. */
export type ExportProgress = (tableName: string, tableIndex: number, totalTables: number, waitingSeconds?: number) => void

// Each page costs D1 real work, and D1 refuses every query on a database for a few seconds once it has spent about
// 3.5 seconds in a ten-second window (error 7429). Asking back to back kept a large instance's export near a full
// duty cycle, so the loop waits about as long as a page took before the next, and, when the server answers that
// the database is overloaded, asks for the same page again after a growing wait. The pause alone would not keep a
// table whose pages are expensive under the budget: the margin comes from each page being cheap (see billTextsPage
// in api/src/routes/exportApi.ts); the pause and the retry cover the rest.
const MAX_PACE_MS = 3_000
const OVERLOAD_BACKOFF_MS = [2_000, 5_000, 10_000, 20_000]

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** The API's 503 for a database D1 has reported overloaded (`database_overloaded`); other errors are not retried. */
function isOverloaded(err: unknown): boolean {
  const e = err as { status?: unknown; message?: unknown } | null
  return !!e && e.status === 503 && e.message === 'database_overloaded'
}

/** Requests the export's pages one at a time, with the pacing and retry above. One per export. */
function makePager(report: (waitingSeconds?: number) => void) {
  let lastPageMs = 0
  let first = true
  return async function page<T>(path: string): Promise<T> {
    if (!first) await sleep(Math.min(lastPageMs, MAX_PACE_MS))
    first = false
    for (let attempt = 0; ; attempt++) {
      const startedAt = Date.now()
      try {
        const data = await apiFetch<T>(path)
        lastPageMs = Date.now() - startedAt
        return data
      } catch (err) {
        if (!isOverloaded(err) || attempt >= OVERLOAD_BACKOFF_MS.length) throw err
        // The server's Retry-After (ApiError.retryAfterMs) is a floor: the overload clears within its ten-second window.
        const hinted = (err as { retryAfterMs?: unknown }).retryAfterMs
        const wait = Math.max(OVERLOAD_BACKOFF_MS[attempt], typeof hinted === 'number' ? hinted : 0)
        report(wait / 1000)
        await sleep(wait)
        report()
        // The wait was the pause; the retry is not also paced by the failed attempt's time.
        lastPageMs = 0
      }
    }
  }
}

type Pager = ReturnType<typeof makePager>

async function fetchAllRows(table: ExportTable, page: Pager): Promise<Record<string, unknown>[]> {
  const allRows: Record<string, unknown>[] = []
  let cursor: string | null = null

  do {
    const params = new URLSearchParams({ limit: '500' })
    if (cursor) params.set('cursor', cursor)

    const data = await page<PaginatedResponse>(`/admin/export/${table}?${params}`)
    allRows.push(...data.rows)
    cursor = data.nextCursor
  } while (cursor)

  return allRows
}

async function fetchAllRich(page: Pager): Promise<{
  amendments: Record<string, unknown>[]
  supplements: Record<string, unknown>[]
  votes: Record<string, unknown>[]
}> {
  const amendments: Record<string, unknown>[] = []
  const supplements: Record<string, unknown>[] = []
  const votes: Record<string, unknown>[] = []
  let cursor: string | null = null

  do {
    const params = new URLSearchParams()
    if (cursor) params.set('cursor', cursor)

    const data = await page<RichResponse>(`/admin/export/rich?${params}`)
    amendments.push(...data.amendments)
    supplements.push(...data.supplements)
    votes.push(...data.votes)
    cursor = data.nextCursor
  } while (cursor)

  return { amendments, supplements, votes }
}

/**
 * Neutralizes CSV/spreadsheet formula injection.
 *
 * Excel, Google Sheets, and LibreOffice Calc treat a cell as a formula when
 * its value starts with `=`, `+`, `-`, `@`, tab (`\t`), carriage return (`\r`),
 * or line feed (`\n`). A member-supplied value (comment, note, custom field)
 * beginning with one of those characters can execute arbitrary formulas when an
 * admin opens the exported CSV. Prefixing the cell with a single apostrophe
 * (`'`) is the standard mitigation — spreadsheets interpret it as a text-prefix
 * marker and display the rest of the value literally. (Some apps — Sheets,
 * LibreOffice — show the leading apostrophe; Excel hides it. That cosmetic
 * tradeoff is accepted in exchange for neutralizing formula execution.)
 *
 * Only the leading character is examined; a `=` appearing mid-string is safe
 * and is left untouched.
 */
export function sanitizeCsvCell(value: unknown): unknown {
  if (typeof value !== 'string') return value
  if (value.length === 0) return value
  const first = value[0]
  if (
    first === '=' ||
    first === '+' ||
    first === '-' ||
    first === '@' ||
    first === '\t' ||
    first === '\r' ||
    first === '\n'
  ) {
    return "'" + value
  }
  return value
}

export function rowsToCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return ''

  // Stringify any JSON/object values before CSV conversion, then neutralize
  // formula-triggering leading characters (CSV injection mitigation).
  const prepared = rows.map(row => {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(row)) {
      const stringified =
        typeof value === 'object' && value !== null ? JSON.stringify(value) : value
      out[key] = sanitizeCsvCell(stringified)
    }
    return out
  })

  return Papa.unparse(prepared)
}

export async function exportAllData(
  format: 'json' | 'csv',
  onProgress?: ExportProgress,
): Promise<void> {
  const zip = new JSZip()
  // The real day even on a demo with a Demo date: the file is made now, whatever day the demo shows.
  const dateStr = epochToLocalDay(Date.now())
  const folder = zip.folder(`export-${dateStr}`)!

  const writeFile = (name: string, rows: Record<string, unknown>[]) => {
    if (format === 'csv') {
      folder.file(`${name}.csv`, rowsToCsv(rows))
    } else {
      folder.file(`${name}.json`, JSON.stringify(rows, null, 2))
    }
  }

  // One progress step per tenant table, plus one for the central rich-data pull.
  const totalSteps = EXPORT_TABLES.length + 1

  // What the pager is working on, so its wait notices name the right table.
  let current = { table: 'users', index: 0 }
  const page = makePager(waitingSeconds => onProgress?.(current.table, current.index, totalSteps, waitingSeconds))

  for (let i = 0; i < EXPORT_TABLES.length; i++) {
    const table = EXPORT_TABLES[i]
    current = { table, index: i }
    onProgress?.(table, i, totalSteps)
    writeFile(table, await fetchAllRows(table, page))
  }

  // Amendments, supplements, and roll-call votes — fetched from central.
  current = { table: 'billAmendments', index: EXPORT_TABLES.length }
  onProgress?.('billAmendments', EXPORT_TABLES.length, totalSteps)
  const rich = await fetchAllRich(page)
  writeFile('billAmendments', rich.amendments)
  writeFile('billSupplements', rich.supplements)
  writeFile('billRollCalls', rich.votes)

  onProgress?.('done', totalSteps, totalSteps)

  const blob = await zip.generateAsync({ type: 'blob' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `export-${dateStr}.zip`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
