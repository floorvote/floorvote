import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import JSZip from 'jszip'
import Papa from 'papaparse'

const apiFetch = vi.fn()
vi.mock('./api', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }))

import { exportAllData } from './exportData'
import { EXPORT_TABLES } from '../../../shared/exportTables'

const NEW_TABLES = [
  'roles',
  'userRoles',
  'savedViews',
  'billGroupOverrides',
  'companionSuggestionDismissals',
  'teamEvents',
] as const

let captured: Blob | null = null

// Reads a Blob in jsdom, which has no Blob.arrayBuffer.
function readBlob(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as ArrayBuffer)
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(blob)
  })
}

async function runExport(format: 'csv' | 'json') {
  captured = null
  await exportAllData(format)
  expect(captured).not.toBeNull()
  return JSZip.loadAsync(await readBlob(captured!))
}

beforeEach(() => {
  apiFetch.mockReset()
  apiFetch.mockImplementation(async (path: string) => {
    const url = new URL(path, 'https://x.test')
    if (url.pathname === '/admin/export/rich') return { amendments: [], supplements: [], votes: [], nextCursor: null }
    const table = url.pathname.replace('/admin/export/', '')
    if (table === 'roles') {
      // Two pages, to prove the zip follows the cursor on a new table.
      if (!url.searchParams.get('cursor')) return { rows: [{ id: 'r1', name: 'Clerk' }], nextCursor: 'r1' }
      return { rows: [{ id: 'r2', name: 'Analyst' }], nextCursor: null }
    }
    if (table === 'savedViews') return { rows: [{ id: 'v1', name: 'Mine', query: '=cmd' }], nextCursor: null }
    return { rows: [], nextCursor: null }
  })
  URL.createObjectURL = vi.fn((b: Blob) => { captured = b; return 'blob:x' })
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

describe('exportAllData: team setup tables', () => {
  it('requests every new table from the export route', async () => {
    await runExport('json')
    const requested = apiFetch.mock.calls.map(c => new URL(c[0] as string, 'https://x.test').pathname)
    for (const t of NEW_TABLES) expect(requested).toContain(`/admin/export/${t}`)
  })

  it('never requests the personal preference tables', async () => {
    await runExport('json')
    const requested = apiFetch.mock.calls.map(c => c[0] as string).join('\n')
    expect(requested).not.toMatch(/billMutes|savedViewSubscriptions/)
  })

  it('writes one JSON file per new table', async () => {
    const zip = await runExport('json')
    const names = Object.keys(zip.files)
    for (const t of NEW_TABLES) expect(names.filter(n => n.endsWith(`/${t}.json`))).toHaveLength(1)
    const roles = JSON.parse(await zip.file(names.find(n => n.endsWith('/roles.json'))!)!.async('string'))
    expect(roles.map((r: any) => r.name)).toEqual(['Clerk', 'Analyst'])
  })

  it('writes one CSV file per new table, with values neutralized like the rest', async () => {
    const zip = await runExport('csv')
    const names = Object.keys(zip.files)
    for (const t of NEW_TABLES) expect(names.filter(n => n.endsWith(`/${t}.csv`))).toHaveLength(1)
    const views = Papa.parse<Record<string, string>>(
      await zip.file(names.find(n => n.endsWith('/savedViews.csv'))!)!.async('string'),
      { header: true },
    ).data
    expect(views[0].query).toBe("'=cmd")
  })

  it('writes an empty file for an empty new table', async () => {
    const zip = await runExport('json')
    const f = Object.keys(zip.files).find(n => n.endsWith('/teamEvents.json'))!
    expect(JSON.parse(await zip.file(f)!.async('string'))).toEqual([])
  })

  it('writes exactly one file per shared-list table, plus the three rich files', async () => {
    const zip = await runExport('json')
    const files = Object.keys(zip.files).filter(n => !n.endsWith('/'))
    expect(files).toHaveLength(EXPORT_TABLES.length + 3)
  })
})
