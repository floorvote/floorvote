import { parseXml, rateLimitedFetch } from '../sdk'

/**
 * Client for the Bill Status API of Minnesota's Revisor of Statutes, which
 * needs no key and states no limit: https://www.revisor.mn.gov/bills/service
 *
 * It has two parts. The website's bill search answers in XML when asked, with
 * at most 500 bills, and each bill it names has a status record of its own.
 */
export const MN_SITE = 'https://www.revisor.mn.gov'
const MN_API = 'https://api.revisor.mn.gov'

/** Requests a second. The Revisor names no limit, so this is a gentle one. */
const RATE = 1
/** The most bills a search gives. */
export const SEARCH_LIMIT = 500

export type MnChamber = 'House' | 'Senate'
export const MN_CHAMBERS: readonly MnChamber[] = ['House', 'Senate']

/** The kinds of measure a search takes, and the file types each chamber files them as. */
export const MN_KINDS = {
  bill: { House: 'HF', Senate: 'SF' },
  resolution: { House: 'HR', Senate: 'SR' },
  concurrent: { House: 'HC', Senate: 'SC' },
} as const
export type MnKind = keyof typeof MN_KINDS

async function request(url: string): Promise<Response> {
  const res = await rateLimitedFetch(url, {}, { ratePerSec: RATE, bucketKey: 'mnleg', retryTransient: true })
  if (!res.ok) throw new Error(`Minnesota HTTP ${res.status} for ${url}`)
  return res
}

/**
 * A session as the search names it, "0942025": 0 for the regular session or
 * the number of a special one, the legislature (94th), and the year the
 * session began.
 */
export interface MnSession { special: number; legislature: number; year: number }

export function parseMnSession(tag: string): MnSession | null {
  const [, special, legislature, year] = /^(\d)(\d{2})(\d{4})$/.exec(tag) ?? []
  return year ? { special: Number(special), legislature: Number(legislature), year: Number(year) } : null
}

/** The sessions the search form offers, newest first. */
export async function listMnSessions(): Promise<{ tag: string; name: string }[]> {
  const url = `${MN_SITE}/bills/status_search.php?body=House&search=basic`
  const html = await (await request(url)).text()
  const list = /<select\b[^>]*\bname="session"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? ''
  const sessions = [...list.matchAll(/<option\b[^>]*\bvalue="(\d{7})"[^>]*>([^<]*)/g)].map(([, tag, name]) => ({ tag, name: name.replace(/\s+/g, ' ').trim() }))
  if (sessions.length === 0) throw new Error(`Minnesota's bill search at ${url} lists no sessions`)
  return sessions
}

/** A measure a search named: "2026/HF/5162", the year it was introduced, its type, and its number. */
export type MnName = string

async function search(tag: string, query: Record<string, string>): Promise<MnName[]> {
  const session = parseMnSession(tag)
  if (!session) throw new Error(`"${tag}" is not a Minnesota session`)
  const url = `${MN_SITE}/bills/status_result.php?${new URLSearchParams({ ...query, session: tag, format: 'xml' })}`
  const { root } = parseXml(await (await request(url)).text())
  if (root.name !== 'SEARCH_RESULTS') throw new Error(`Minnesota's bill search answered <${root.name}>`)
  const names = new Set<MnName>()
  for (const result of root.children) {
    if (result.name !== 'BILL_RESULT') continue
    const uri = result.children.find(c => c.name === 'STATUS_XML_URI')?.text.trim() ?? ''
    const [, legislature, year, special, type, number] = /^(?:https:\/\/)?api\.revisor\.mn\.gov\/bills\/v1\/(\d+)\/(\d{4})\/(\d+)\/([HS][FRC])\/(\d+)\/$/.exec(uri) ?? []
    if (!number) throw new Error(`Minnesota's bill search named a bill this can't read: "${uri}"`)
    // A search by date can name another session's bills.
    if (Number(legislature) === session.legislature && Number(special) === session.special) names.add(`${year}/${type}/${number}`)
  }
  return [...names]
}

/** One chamber's measures of one kind, numbered `from` to `to`. Of more than SEARCH_LIMIT, the search gives those with the highest numbers. */
export const searchMnNumbers = (tag: string, chamber: MnChamber, kind: MnKind, from: number, to: number): Promise<MnName[]> => search(tag, {
  body: chamber, search: 'basic', location: chamber, bill: `${from}-${to}`, bill_type: kind, rev_number: '',
  submit_bill: 'GO', keyword_type: 'all', keyword: '', keyword_field_text: '1', titleword: '',
})

/**
 * The measures a chamber's journal has an action for on a day (YYYY-MM-DD).
 * It leaves out what the records give no journal date for, which is all the
 * Governor does.
 */
export function searchMnActions(tag: string, chamber: MnChamber, day: string): Promise<MnName[]> {
  const date = `${day.slice(5, 7)}/${day.slice(8)}/${day.slice(0, 4)}`
  return search(tag, {
    body: chamber, search: 'advanced', search_type: 'andor', 'biennium[]': `LS${tag.slice(1, 3)}`, keyword_type: 'all', keyword: '',
    submit_advanced: 'GO', fromDate: date, toDate: date,
  })
}

/** One measure's status record, as XML. */
export async function getMnStatus(tag: string, name: MnName): Promise<string> {
  const session = parseMnSession(tag)
  const [year, type, number] = name.split('/')
  if (!session || !number) throw new Error(`"${name}" of "${tag}" is not a Minnesota bill`)
  return (await request(`${MN_API}/bills/v1/${session.legislature}/${year}/${session.special}/${type}/${number}/`)).text()
}

/** The web page of one version of a bill's text. */
export async function getMnTextPage(url: string): Promise<string> {
  if (!url.startsWith(`${MN_SITE}/bills/`)) throw new Error(`${url} is not a Minnesota bill version`)
  return (await request(url)).text()
}
