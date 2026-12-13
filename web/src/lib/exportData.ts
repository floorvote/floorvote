import Papa from 'papaparse'
import JSZip from 'jszip'
import { ApiError, apiFetch } from './api'
import { epochToLocalDay } from '../../../shared/time'
import { EXPORT_TABLES, type ExportTable } from '../../../shared/exportTables'
import {
  ATTACHMENT_EXPORT_LIMIT_BYTES, missingReadme, safeSegment, tooLargeReadme, uncheckedReadme, uniqueFileNames,
  type AttachmentExportOutcome,
} from './exportAttachments'
import { attachmentUrl } from './attachments'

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

/**
 * Called as the export moves through its steps. `waitingSeconds` is set while it waits to retry an overloaded
 * database; `detail` is a step's own sentence (the attached-files count) shown when it is not waiting.
 */
export type ExportProgress = (
  tableName: string, tableIndex: number, totalTables: number, waitingSeconds?: number, detail?: string,
) => void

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

/**
 * Runs the export's requests one at a time, with the pacing and retry above: table pages, the attachment usage read,
 * and every attached-file download alike, since they all spend the same database's budget. One per export.
 * `fn` makes one request; it must throw an error `isOverloaded` recognizes when the server says the database is overloaded.
 */
function makePacer(report: (waitingSeconds?: number) => void) {
  let lastPageMs = 0
  let first = true
  return async function pace<T>(fn: () => Promise<T>): Promise<T> {
    if (!first) await sleep(Math.min(lastPageMs, MAX_PACE_MS))
    first = false
    for (let attempt = 0; ; attempt++) {
      const startedAt = Date.now()
      try {
        const data = await fn()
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

type Pace = ReturnType<typeof makePacer>

/** A paced request for one of the export's JSON pages. */
const pagerOf = (pace: Pace) => <T>(path: string): Promise<T> => pace(() => apiFetch<T>(path))
type Pager = ReturnType<typeof pagerOf>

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

/** The instance's attachment usage, 'off' when the server says attachments are off, or 'unreadable' when the read fails. */
async function readAttachmentUsage(pace: Pace): Promise<{ usedBytes: number } | 'off' | 'unreadable'> {
  try {
    const usage = await pace(() => apiFetch<{ enabled: boolean; usedBytes: number }>('/attachments/usage'))
    return usage?.enabled ? { usedBytes: usage.usedBytes } : 'off'
  } catch (err) {
    // An overload that outlasted the retries is the database being busy, not attachments being unreadable.
    if (isOverloaded(err)) throw err
    return 'unreadable'
  }
}

type LiveAttachment = { id: string; commentId: string; name: string }

/** Confirmed, undeleted files on a comment: the ones the download route will serve. */
function liveAttachments(rows: Record<string, unknown>[]): LiveAttachment[] {
  return rows.flatMap(r =>
    typeof r.id === 'string' && typeof r.commentId === 'string' && r.commentId !== ''
      && r.confirmedAt && !r.deletedAt
      ? [{ id: r.id, commentId: r.commentId, name: typeof r.name === 'string' ? r.name : '' }]
      : [],
  )
}

/** The file's bytes, or null when it cannot be had (gone, refused, or the network failed). An overloaded database throws instead, for the pacer to retry. */
async function downloadAttachment(id: string, pace: Pace): Promise<ArrayBuffer | null> {
  try {
    return await pace(async () => {
      const res = await fetch(attachmentUrl(id), { credentials: 'include' })
      if (res.status === 503 && await overloadedBody(res)) {
        throw new ApiError(503, 'database_overloaded', undefined, { error: 'database_overloaded' }, retryAfterMsOf(res))
      }
      if (!res.ok) return null
      return await res.arrayBuffer()
    })
  } catch (err) {
    if (isOverloaded(err)) throw err
    return null
  }
}

/** Whether a 503's body is the API's `database_overloaded`. */
async function overloadedBody(res: Response): Promise<boolean> {
  try {
    return ((await res.json()) as { error?: unknown } | null)?.error === 'database_overloaded'
  } catch {
    return false
  }
}

/** The response's Retry-After as milliseconds, when it is a number of seconds (the form the API sends). */
function retryAfterMsOf(res: Response): number | undefined {
  const raw = res.headers?.get('Retry-After')
  return raw != null && /^\d+$/.test(raw.trim()) ? parseInt(raw, 10) * 1000 : undefined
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
  /** `attachmentsEnabled` is the instance's attachments flag (its config's limits): false or absent means no attachment request at all, and 'unknown' (config not loaded) lets the usage read decide. */
  options: { attachmentsEnabled?: boolean | 'unknown' } = {},
): Promise<AttachmentExportOutcome> {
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

  // One progress step per tenant table, plus one for the central rich-data pull and one for attached files.
  const totalSteps = EXPORT_TABLES.length + 2
  let attachmentRows: Record<string, unknown>[] = []

  // What the pager is working on, so its wait notices name the right table.
  let current = { table: 'users', index: 0 }
  const pace = makePacer(waitingSeconds => onProgress?.(current.table, current.index, totalSteps, waitingSeconds))
  const page = pagerOf(pace)

  for (let i = 0; i < EXPORT_TABLES.length; i++) {
    const table = EXPORT_TABLES[i]
    current = { table, index: i }
    onProgress?.(table, i, totalSteps)
    const rows = await fetchAllRows(table, page)
    if (table === 'commentAttachments') attachmentRows = rows
    writeFile(table, rows)
  }

  // Amendments, supplements, and roll-call votes — fetched from central.
  current = { table: 'billAmendments', index: EXPORT_TABLES.length }
  onProgress?.('billAmendments', EXPORT_TABLES.length, totalSteps)
  const rich = await fetchAllRich(page)
  writeFile('billAmendments', rich.amendments)
  writeFile('billSupplements', rich.supplements)
  writeFile('billRollCalls', rich.votes)

  // Attached files, filed under the comment they belong to. Above the size limit, or with attachments off, none are fetched.
  // The usage read and the downloads are paced like the pages, and their wait notices name this step.
  current = { table: 'attachments', index: EXPORT_TABLES.length + 1 }
  onProgress?.('attachments', EXPORT_TABLES.length + 1, totalSteps)
  const outcome: AttachmentExportOutcome = { attachments: 'off', missing: [] }
  const usage = options.attachmentsEnabled === true || options.attachmentsEnabled === 'unknown' ? await readAttachmentUsage(pace) : 'off'
  if (usage === 'unreadable') {
    outcome.attachments = 'unchecked'
    folder.file('attachments/README.txt', uncheckedReadme())
  } else if (usage !== 'off' && usage.usedBytes > ATTACHMENT_EXPORT_LIMIT_BYTES) {
    outcome.attachments = 'too-large'
    folder.file('attachments/README.txt', tooLargeReadme())
  } else if (usage !== 'off') {
    outcome.attachments = 'included'
    const byComment = new Map<string, LiveAttachment[]>()
    for (const a of liveAttachments(attachmentRows)) {
      byComment.set(a.commentId, [...(byComment.get(a.commentId) ?? []), a])
    }
    const usedFolders = new Map<string, string>()
    const total = [...byComment.values()].reduce((n, l) => n + l.length, 0)
    let done = 0
    if (total > 0) onProgress?.('attachments', EXPORT_TABLES.length + 1, totalSteps, undefined, `Attached files 0 of ${total}`)
    for (const [commentId, list] of byComment) {
      // Two ids that differ only in unsafe characters or case must not share a folder.
      let dir = safeSegment(commentId, 'comment')
      while (usedFolders.has(dir.toLowerCase()) && usedFolders.get(dir.toLowerCase()) !== commentId) dir += '_'
      usedFolders.set(dir.toLowerCase(), commentId)
      const names = uniqueFileNames(list.map(a => a.name))
      for (let i = 0; i < list.length; i++) {
        const bytes = await downloadAttachment(list[i].id, pace)
        onProgress?.('attachments', EXPORT_TABLES.length + 1, totalSteps, undefined, `Attached files ${++done} of ${total}`)
        if (bytes === null) outcome.missing.push({ commentId, name: list[i].name })
        else folder.file(`attachments/${dir}/${names[i]}`, bytes)
      }
    }
    if (outcome.missing.length > 0) folder.file('attachments/README.txt', missingReadme(outcome.missing))
  }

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
  return outcome
}
