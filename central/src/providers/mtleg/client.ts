import { rateLimitedFetch } from '../sdk'

/**
 * Client for the Montana Legislature's public REST APIs: JSON, with no key.
 * https://www.legmt.gov/reference/api/
 *
 * The bills, legislators, committees, and documents each have an API. A list
 * is either one answer or a `search`, whose answers come in pages; there
 * `offset` is the page's number, not a row's.
 */
export const MTLEG_API = 'https://api-public.legmt.gov'

/** The Legislature asks programs to wait ten seconds between requests. */
const MTLEG_RATE_PER_SEC = 0.1
/** Bills are about 21 KB each in a finished session, statuses included. */
const BILL_PAGE = 250
/** A cosponsor is 350 bytes. */
const COSPONSOR_PAGE = 5000
/** More than twice the longest list seen (8 pages), so a server that ignores `offset` can't be read forever. */
const MAX_PAGES = 20

/** An API object, with every field as it came. inventory.ts says what each is. */
export type MtRow = Readonly<Record<string, unknown>>

async function request(path: string, body?: unknown): Promise<Response> {
  const res = await rateLimitedFetch(`${MTLEG_API}/${path}`, body === undefined
    ? { headers: { accept: '*/*' } }
    : { method: 'POST', headers: { 'accept': 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) },
  { ratePerSec: MTLEG_RATE_PER_SEC, bucketKey: 'mtleg', retryTransient: true })
  if (!res.ok) throw new Error(`Montana HTTP ${res.status} for ${path}`)
  return res
}

async function getJson(path: string, body?: unknown): Promise<unknown> {
  const text = await (await request(path, body)).text()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`Montana's answer for ${path} is not JSON`)
  }
}

const isRows = (v: unknown): v is MtRow[] => Array.isArray(v) && v.every(r => r !== null && typeof r === 'object')

async function getList(path: string): Promise<MtRow[]> {
  const rows = await getJson(path)
  if (!isRows(rows)) throw new Error(`Montana's answer for ${path} is not a list`)
  return rows
}

/**
 * Every row of a search.
 *
 * Fails closed: an answer without rows or a total, a row on two pages, or
 * fewer or more rows than the total (the list moved while it was read) throws.
 */
async function search(path: string, body: unknown, pageRows: number): Promise<MtRow[]> {
  const rows = new Map<number, MtRow>()
  for (let page = 0; page < MAX_PAGES; page++) {
    const got = await getJson(`${path}?limit=${pageRows}&offset=${page}&sort=id`, body) as { content?: unknown; totalElements?: unknown } | null
    if (!isRows(got?.content) || typeof got.totalElements !== 'number') throw new Error(`Montana's answer for ${path} is not a page of rows`)
    for (const r of got.content) {
      if (typeof r.id !== 'number' || rows.has(r.id)) throw new Error(`Montana's ${path} changed while it was read, at row ${String(r.id)}`)
      rows.set(r.id, r)
    }
    if (rows.size === got.totalElements) return [...rows.values()]
    if (got.content.length < pageRows || rows.size > got.totalElements) throw new Error(`Montana's ${path} gave ${rows.size} rows of ${got.totalElements}`)
  }
  throw new Error(`Montana's ${path} runs past ${MAX_PAGES} pages`)
}

/** Every session the API has, which begin with 2025's. */
export async function getMtSessions(): Promise<MtRow[]> {
  const rows = await getList('legislators/v1/sessions')
  if (rows.length === 0) throw new Error('Montana lists no sessions')
  return rows
}

/** A session's numbered bills and resolutions, each with every status it has had. Drafts that have no number are left out. */
export const getMtBills = (session: number): Promise<MtRow[]> =>
  search('bills/v1/bills/search', { sessionIds: [session], billTypeIsNull: false }, BILL_PAGE)

export const getMtCosponsors = (bills: readonly number[]): Promise<MtRow[]> =>
  search('bills/v1/billCosponsors/search', { billIds: bills }, COSPONSOR_PAGE)

export const getMtLegislators = (session: number): Promise<MtRow[]> => getList(`legislators/v1/legislators/findBySessionId?sessionId=${session}`)

export const getMtCommittees = (session: number): Promise<MtRow[]> => getList(`committees/v1/standingCommittees/findBySessionId?sessionId=${session}`)

/** The session's bill hearings from a day on. */
export const getMtHearingsFrom = (session: number, from: string): Promise<MtRow[]> =>
  getList(`committees/v1/standingCommitteeMeetingBillHearings/findBySessionIdAndMeetingTimeGreaterThanEqual?sessionId=${session}&effectiveDateTime=${from}T00:00:00`)

// One bill's.

export const getMtHearings = (bill: number): Promise<MtRow[]> => getList(`committees/v1/standingCommitteeMeetingBillHearings/findByBillId?billId=${bill}`)
/** Its floor votes, with every member's. */
export const getMtVotes = (bill: number): Promise<MtRow[]> => getList(`bills/v1/votes/findByBillId?billId=${bill}`)
/** Its committee votes, with every member's. */
export const getMtCommitteeVotes = (bill: number): Promise<MtRow[]> => getList(`committees/v1/executiveActions/findByBillId?billId=${bill}`)

/** The files of its printed versions. `session` is the session's ordinals, "20251". */
export const getMtVersions = (legislature: string, session: string, type: string, number: number): Promise<MtRow[]> =>
  getList(`docs/v1/documents/getBillVersions?legislatureOrdinal=${legislature}&sessionOrdinal=${session}&billType=${type}&billNumber=${number}`)

/** A file's own address. The links the API gives with each file are tickets, and change on every request. */
export const mtDocumentUrl = (id: number) => `${MTLEG_API}/docs/v1/documents/getContent?documentId=${id}`

/** A file's bytes, at the pace of every other request. */
export async function getMtDocument(url: string): Promise<ArrayBuffer> {
  if (!url.startsWith(`${MTLEG_API}/`)) throw new Error(`${url} is not a Montana document`)
  return (await request(url.slice(MTLEG_API.length + 1))).arrayBuffer()
}
