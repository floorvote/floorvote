import Papa from 'papaparse'
import JSZip from 'jszip'
import { apiFetch } from './api'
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

async function fetchAllRows(table: ExportTable): Promise<Record<string, unknown>[]> {
  const allRows: Record<string, unknown>[] = []
  let cursor: string | null = null

  do {
    const params = new URLSearchParams({ limit: '500' })
    if (cursor) params.set('cursor', cursor)

    const data = await apiFetch<PaginatedResponse>(`/admin/export/${table}?${params}`)
    allRows.push(...data.rows)
    cursor = data.nextCursor
  } while (cursor)

  return allRows
}

async function fetchAllRich(): Promise<{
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

    const data = await apiFetch<RichResponse>(`/admin/export/rich?${params}`)
    amendments.push(...data.amendments)
    supplements.push(...data.supplements)
    votes.push(...data.votes)
    cursor = data.nextCursor
  } while (cursor)

  return { amendments, supplements, votes }
}

/** The instance's attachment usage, 'off' when the server says attachments are off, or 'unreadable' when the read fails. */
async function readAttachmentUsage(): Promise<{ usedBytes: number } | 'off' | 'unreadable'> {
  try {
    const usage = await apiFetch<{ enabled: boolean; usedBytes: number }>('/attachments/usage')
    return usage?.enabled ? { usedBytes: usage.usedBytes } : 'off'
  } catch {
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

async function downloadAttachment(id: string): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(attachmentUrl(id), { credentials: 'include' })
    if (!res.ok) return null
    return await res.arrayBuffer()
  } catch {
    return null
  }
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
  onProgress?: (tableName: string, tableIndex: number, totalTables: number, detail?: string) => void,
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

  for (let i = 0; i < EXPORT_TABLES.length; i++) {
    const table = EXPORT_TABLES[i]
    onProgress?.(table, i, totalSteps)
    const rows = await fetchAllRows(table)
    if (table === 'commentAttachments') attachmentRows = rows
    writeFile(table, rows)
  }

  // Amendments, supplements, and roll-call votes — fetched from central.
  onProgress?.('billAmendments', EXPORT_TABLES.length, totalSteps)
  const rich = await fetchAllRich()
  writeFile('billAmendments', rich.amendments)
  writeFile('billSupplements', rich.supplements)
  writeFile('billRollCalls', rich.votes)

  // Attached files, filed under the comment they belong to. Above the size limit, or with attachments off, none are fetched.
  onProgress?.('attachments', EXPORT_TABLES.length + 1, totalSteps)
  const outcome: AttachmentExportOutcome = { attachments: 'off', missing: [] }
  const usage = options.attachmentsEnabled === true || options.attachmentsEnabled === 'unknown' ? await readAttachmentUsage() : 'off'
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
    if (total > 0) onProgress?.('attachments', EXPORT_TABLES.length + 1, totalSteps, `Attached files 0 of ${total}`)
    for (const [commentId, list] of byComment) {
      // Two ids that differ only in unsafe characters or case must not share a folder.
      let dir = safeSegment(commentId, 'comment')
      while (usedFolders.has(dir.toLowerCase()) && usedFolders.get(dir.toLowerCase()) !== commentId) dir += '_'
      usedFolders.set(dir.toLowerCase(), commentId)
      const names = uniqueFileNames(list.map(a => a.name))
      for (let i = 0; i < list.length; i++) {
        const bytes = await downloadAttachment(list[i].id)
        onProgress?.('attachments', EXPORT_TABLES.length + 1, totalSteps, `Attached files ${++done} of ${total}`)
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
