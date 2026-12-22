import { rateLimitedFetch } from '../sdk'

/**
 * Client for ALISON's "3rd Party Access" API, the Alabama Legislature's public
 * REST API: JSON, with no key. https://alaleg.gov/api/docs/
 *
 * A list comes in pages of 500 rows, and a session's three (instruments,
 * their histories, and fiscal notes) are 39 pages at the end of the 2026
 * regular session, about 12 MB.
 */
export const ALISON_BASE = 'https://alaleg.gov'

/** The API states no limit; pacing is a courtesy. */
const ALISON_RATE_PER_SEC = 2
const PAGE_ROWS = 500
/** Four times the longest list seen (31 pages of histories), so a server that ignores `page` can't be read forever. */
const MAX_PAGES = 120

/** A list's row, with every field as the API sends it. inventory.ts says what each is. */
export type AlRow = Readonly<Record<string, unknown>>

async function getRows(path: string): Promise<AlRow[]> {
  const res = await rateLimitedFetch(`${ALISON_BASE}/api/${path}`, { headers: { accept: 'application/json' } },
    { ratePerSec: ALISON_RATE_PER_SEC, bucketKey: 'alison', retryTransient: true })
  if (!res.ok) throw new Error(`Alabama HTTP ${res.status} for ${path}`)
  let body: unknown
  try {
    body = JSON.parse(await res.text())
  } catch {
    throw new Error(`Alabama's answer for ${path} is not JSON`)
  }
  if (!Array.isArray(body) || body.some(r => r === null || typeof r !== 'object')) throw new Error(`Alabama's answer for ${path} is not a list of rows`)
  return body as AlRow[]
}

/** Every session the Legislature lists, newest first. */
export async function getAlSessions(): Promise<AlRow[]> {
  const rows = await getRows('sessions')
  if (rows.length === 0) throw new Error('Alabama lists no sessions')
  return rows
}

/**
 * Every row of one of a session's lists.
 *
 * Fails closed: an HTTP error on any page, an answer that isn't a list, a row
 * for another session, or a row on two pages (the list moved while it was
 * read) throws, so the sync stops for the hour without writing anything.
 */
export async function getAlList(list: 'instruments' | 'histories' | 'fiscal-notes', session: string): Promise<AlRow[]> {
  const rows: AlRow[] = []
  const seen = new Set<unknown>()
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) throw new Error(`Alabama's ${list} for ${session} run past ${MAX_PAGES} pages`)
    const got = await getRows(`${list}/${session}?page=${page}`)
    for (const r of got) {
      if (r.sessionAbbreviation !== session) throw new Error(`Alabama's ${list} for ${session} have a row for ${String(r.sessionAbbreviation)}`)
      if (typeof r.id !== 'number' || seen.has(r.id)) throw new Error(`Alabama's ${list} for ${session} changed while they were read, at row ${String(r.id)}`)
      seen.add(r.id)
      rows.push(r)
    }
    if (got.length < PAGE_ROWS) return rows
  }
}
