import { parseXml, rateLimitedFetch, type XmlNode } from '../sdk'

/**
 * Client for the Washington State Legislature's web services, which it offers
 * the public with no key: https://wslwebservices.leg.wa.gov
 *
 * Requests stay slow, and each pass makes few.
 *
 * Every operation answers a GET with an XML list of one kind of row. The
 * legislature works in two-year bienniums, named "2025-26", and special
 * sessions are part of theirs.
 */
export const WA_SERVICES = 'https://wslwebservices.leg.wa.gov'
/** Where the documents the services name are kept. */
export const WA_FILES = 'https://lawfilesext.leg.wa.gov'

/** Requests a second. The Legislature names no limit, so this is a gentle one. */
const RATE = 1

async function request(url: string): Promise<Response> {
  const res = await rateLimitedFetch(url, {}, { ratePerSec: RATE, bucketKey: 'waleg', retryTransient: true })
  if (!res.ok) throw new Error(`Washington HTTP ${res.status} for ${url}`)
  return res
}

/**
 * The rows of an operation's answer, mapped one at a time: a biennium's bills
 * are 9 MB of XML, too much to hold as a tree. Throws on an answer that is cut
 * short or is something else.
 */
async function rows<T>(operation: string, params: Record<string, string>, row: string, map: (n: XmlNode) => T): Promise<T[]> {
  const url = `${WA_SERVICES}/${operation}?${new URLSearchParams(params)}`
  const xml = (await (await request(url)).text()).trim()
  const [open] = new RegExp(`<ArrayOf${row}\\b[^>]*>`).exec(xml) ?? []
  if (!open || !(open.endsWith('/>') || xml.endsWith(`</ArrayOf${row}>`))) throw new Error(`Washington's ${operation} gave something other than a list of ${row}: ${xml.slice(0, 120)}`)
  const out: T[] = []
  const [start, end] = [`<${row}>`, `</${row}>`]
  for (let at = xml.indexOf(start); at >= 0;) {
    const stop = xml.indexOf(end, at)
    if (stop < 0) throw new Error(`Washington's ${operation} gave a ${row} with no end`)
    out.push(map(parseXml(xml.slice(at, stop + end.length)).root))
    at = xml.indexOf(start, stop)
  }
  return out
}

export type RowMap<T> = (n: XmlNode) => T
const BILLS = 'LegislationService.asmx'
const DOCUMENTS = 'LegislativeDocumentService.asmx'

/** Every version of every measure introduced in a biennium since a day. About a minute's wait for a whole one. */
export const getWaIntroduced = <T>(biennium: string, since: string, map: RowMap<T>) =>
  rows(`${BILLS}/GetLegislationIntroducedSince`, { biennium, sinceDate: since }, 'Legislation', map)
/** Every bill filed for a coming session and not introduced yet, of whichever biennium. */
export const getWaPrefiled = <T>(map: RowMap<T>) => rows(`${BILLS}/GetPrefiledLegislation`, {}, 'Legislation', map)
/** Every version of the measures with one number: a bill, or an initiative each chamber has. */
export const getWaLegislation = <T>(biennium: string, number: string, map: RowMap<T>) =>
  rows(`${BILLS}/GetLegislation`, { biennium, billNumber: number }, 'Legislation', map)
/** The history lines dated from one day to another (YYYY-MM-DD). */
export const getWaStatusChanges = <T>(biennium: string, from: string, to: string, map: RowMap<T>) =>
  rows(`${BILLS}/GetLegislativeStatusChangesByDateRange`, { biennium, beginDate: from, endDate: to }, 'LegislativeStatus', map)
/** One number's whole history, each version's lines in turn. */
export const getWaHistory = <T>(biennium: string, number: string, from: string, to: string, map: RowMap<T>) =>
  rows(`${BILLS}/GetLegislativeStatusChangesByBillNumber`, { biennium, billNumber: number, beginDate: from, endDate: to }, 'LegislativeStatus', map)
export const getWaSponsors = <T>(biennium: string, billId: string, map: RowMap<T>) => rows(`${BILLS}/GetSponsors`, { biennium, billId }, 'Sponsor', map)
export const getWaRollCalls = <T>(biennium: string, number: string, map: RowMap<T>) => rows(`${BILLS}/GetRollCalls`, { biennium, billNumber: number }, 'RollCall', map)
export const getWaHearings = <T>(biennium: string, number: string, map: RowMap<T>) => rows(`${BILLS}/GetHearings`, { biennium, billNumber: number }, 'Hearing', map)

/** Every version's text in a biennium. */
export const getWaBillDocuments = <T>(biennium: string, map: RowMap<T>) =>
  rows(`${DOCUMENTS}/GetAllDocumentsByClass`, { biennium, documentClass: 'Bills' }, 'LegislativeDocument', map)
/** Documents of every kind whose names start this way, as a bill's do with its number. */
export const getWaDocuments = <T>(biennium: string, namedLike: string, map: RowMap<T>) =>
  rows(`${DOCUMENTS}/GetDocuments`, { biennium, namedLike }, 'LegislativeDocument', map)

/** Every member of either chamber in a biennium, with a row for each chamber one has served in. */
export const getWaMembers = <T>(biennium: string, map: RowMap<T>) => rows('SponsorService.asmx/GetSponsors', { biennium }, 'Member', map)

export const getWaMeetings = <T>(from: string, to: string, map: RowMap<T>) =>
  rows('CommitteeMeetingService.asmx/GetCommitteeMeetings', { beginDate: from, endDate: to }, 'CommitteeMeeting', map)
export const getWaAgenda = <T>(agendaId: string, map: RowMap<T>) =>
  rows('CommitteeMeetingService.asmx/GetCommitteeMeetingItems', { agendaId }, 'CommitteeMeetingItem', map)

/** One document as a web page. */
export async function getWaDocumentPage(url: string): Promise<string> {
  if (!url.startsWith(`${WA_FILES}/`)) throw new Error(`${url} is not a Washington document`)
  return (await request(url)).text()
}
