import { parseXml, rateLimitedFetch, readZip, XmlError, ZipError, type XmlNode } from '../sdk'

/**
 * Client for the Pennsylvania General Assembly's bill history export: one zip
 * per session, holding one XML file with every bill and resolution, with no
 * key. https://www.palegis.us/data
 *
 * The file is rebuilt hourly. At the end of the 2025-2026 session it was 1.7 MB
 * zipped and 20 MB of XML, with 5,290 measures. It carries sponsors, every
 * printed version with its PDF, every action with its vote tally, amendments
 * and fiscal notes. It has no member votes and no hearings. The server sends
 * no ETag, so every pass reads the file in full.
 */
export const PALEGIS_BASE = 'https://www.palegis.us'

/** A handful of requests a pass; pacing is a courtesy, not a limit. */
const PALEGIS_RATE_PER_SEC = 1

/** The most the XML may inflate to: half as much again as a whole session's file, so a damaged zip can't fill the Worker. */
const MAX_XML_BYTES = 32 * 1024 * 1024
/** How much of the XML is decoded at a time. */
const SLICE_BYTES = 256 * 1024

export interface PaSponsor { name: string; party: string; body: string; district: string }
export interface PaText { number: string; url: string }
export interface PaAction {
  /** "H", "S", or "E" (the executive). */
  chamber: string
  /** The action's name, "Referred to" or "Third consideration and final passage,". */
  verb: string
  committee: string
  /** MM/DD/YY. For some actions it is the day the line was entered, so map.ts prefers the date in `text`. */
  date: string
  /** The printed version the action was on. */
  printersNumber: string
  /** "(182-18)" or "". */
  vote: string
  /** The whole action as the General Assembly shows it, date and vote included. */
  text: string
}
export interface PaAmendment { chamber: string; date: string; number: string; amendsPN: string; url: string }
export interface PaDocument { printersNumber: string; name: string; url: string }

/** One measure of the export, reduced to what the mapping reads (inventory.ts says what is left out). Lists are in the file's order. */
export interface PaRecord {
  /** "H" or "S". */
  body: string
  /** "B" or "R". */
  type: string
  /** "B" bill, "A" appropriation bill, "J" joint resolution, "R" simple resolution, "C" concurrent resolution. */
  subType: string
  /** "0017". */
  number: string
  shortTitle: string
  memo: { title: string; url: string } | null
  sponsors: PaSponsor[]
  /** Newest first. */
  texts: PaText[]
  /** Oldest first. */
  actions: PaAction[]
  amendments: PaAmendment[]
  documents: PaDocument[]
}

/** The export's address for a session: "2025_0" is the 2025-2026 regular session, "2023_1" the first special session of 2023-2024. */
function sessionUrl(tag: string): string {
  return `${PALEGIS_BASE}/data/file?documentType=BillHistoryData&session=${tag}`
}

/** Whether the General Assembly publishes a file for the session. One it hasn't answers 404. */
export async function paSessionExists(tag: string): Promise<boolean> {
  const res = await rateLimitedFetch(sessionUrl(tag), { method: 'HEAD' },
    { ratePerSec: PALEGIS_RATE_PER_SEC, bucketKey: 'palegis', retryTransient: true })
  if (res.status === 404) return false
  if (!res.ok) throw new Error(`PA HTTP ${res.status} for session ${tag}`)
  return true
}

/**
 * Every measure of one session, or null when the session has no file.
 *
 * The zip is streamed, and the XML is decoded a slice at a time and parsed one
 * bill at a time, so the whole file is never held as text or as a tree.
 *
 * Fails closed: an HTTP error, a body that isn't a complete zip, a file for
 * another session, a bill without a field the mapping reads, or a count of
 * bills other than the one the file announces throws, so the sync stops for
 * the hour without writing anything from that answer.
 */
export async function getPaSession(tag: string): Promise<PaRecord[] | null> {
  const res = await rateLimitedFetch(sessionUrl(tag), { headers: { Accept: 'application/zip, application/xml' } },
    { ratePerSec: PALEGIS_RATE_PER_SEC, bucketKey: 'palegis', retryTransient: true })
  if (res.status === 404) {
    await res.body?.cancel()
    return null
  }
  let records: PaRecord[] | null = null
  try {
    await readZip(res, (name, data) => {
      if (!name.toLowerCase().endsWith('.xml')) return
      if (records) throw unexpected(tag, 'more than one XML file in the zip')
      records = parsePaExport(tag, data)
    }, { maxEntryBytes: MAX_XML_BYTES })
  } catch (err) {
    if (err instanceof ZipError) throw new Error(`PA session ${tag}: ${err.message}`)
    throw err
  }
  if (!records) throw unexpected(tag, 'no XML file in the zip')
  return records
}

/** A printed version's word processor file, or null when the General Assembly has only the PDF, which it says with a web page. */
export async function getPaDocument(url: string): Promise<ArrayBuffer | null> {
  if (!url.startsWith(`${PALEGIS_BASE}/`)) throw new Error(`${url} is not a Pennsylvania document`)
  const res = await rateLimitedFetch(url, {}, { ratePerSec: PALEGIS_RATE_PER_SEC, bucketKey: 'palegis', retryTransient: true })
  if (res.status === 404 || /text\/html/i.test(res.headers.get('content-type') ?? '')) {
    await res.body?.cancel()
    return null
  }
  if (!res.ok) throw new Error(`PA HTTP ${res.status} for ${url}`)
  return res.arrayBuffer()
}

function unexpected(tag: string, what: string): Error {
  return new Error(`PA session ${tag}: unexpected export (${what})`)
}

const BILL_OPEN = '<bill '
const BILL_CLOSE = '</bill>'

/** The export's bills. Exported for the mapping test. */
export function parsePaExport(tag: string, data: Uint8Array): PaRecord[] {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const records: PaRecord[] = []
  const seen = new Set<string>()
  // Everything outside the bills: the root and session elements, which are parsed at the end as one small document.
  let shell = ''
  let text = ''
  for (let at = 0; at < data.length; at += SLICE_BYTES) {
    const last = at + SLICE_BYTES >= data.length
    try {
      text += decoder.decode(data.subarray(at, at + SLICE_BYTES), { stream: !last })
    } catch {
      throw unexpected(tag, 'not UTF-8 text')
    }
    let from = 0
    for (;;) {
      const open = text.indexOf(BILL_OPEN, from)
      const close = open < 0 ? -1 : text.indexOf(BILL_CLOSE, open)
      if (close < 0) break
      shell += text.slice(from, open)
      from = close + BILL_CLOSE.length
      const record = readBill(tag, text.slice(open, from))
      const key = paNumber(record)
      if (seen.has(key)) throw unexpected(tag, `${key} is listed twice`)
      seen.add(key)
      records.push(record)
    }
    text = text.slice(from)
  }
  shell += text

  const root = parse(tag, 'the file', shell)
  const session = root.children.find(c => c.name === 'session')
  if (root.name !== 'historyExport' || !session || root.children.length !== 1) throw unexpected(tag, 'no session in it')
  // A bill left in the shell is one the scan above couldn't find the end of.
  if (session.children.length > 0) throw unexpected(tag, `a <${session.children[0].name}> beside the bills`)
  if (`${session.attrs.year}_${session.attrs.session}` !== tag) throw unexpected(tag, `it is for ${session.attrs.year}_${session.attrs.session}`)
  if (Number(root.attrs.totalDocuments) !== records.length || !root.attrs.totalDocuments) {
    throw unexpected(tag, `it announces ${root.attrs.totalDocuments} bills and holds ${records.length}`)
  }
  return records
}

/** A measure's number as the export pads it, "HB0017". */
export function paNumber(r: Pick<PaRecord, 'body' | 'type' | 'number'>): string {
  return `${r.body}${r.type}${r.number}`
}

function parse(tag: string, what: string, xml: string): XmlNode {
  try {
    return parseXml(xml).root
  } catch (err) {
    if (err instanceof XmlError) throw unexpected(tag, `${what}: ${err.message}`)
    throw err
  }
}

function readBill(tag: string, xml: string): PaRecord {
  const bill = parse(tag, 'a bill', xml)
  const what = bill.attrs.id ?? 'a bill with no id'
  const fail = (problem: string) => unexpected(tag, `${what}: ${problem}`)
  /** An element that must be there, though it may be empty: a renamed one must not read as an empty one. */
  const child = (node: XmlNode, name: string): XmlNode => {
    const found = node.children.find(c => c.name === name)
    if (!found) throw fail(`no <${name}>`)
    return found
  }
  const attr = (node: XmlNode, name: string): string => {
    const value = node.attrs[name]
    if (value === undefined) throw fail(`a <${node.name}> with no ${name}`)
    return value.trim()
  }
  const value = (node: XmlNode, name: string) => child(node, name).text.trim()
  const list = (node: XmlNode, name: string, item: string): XmlNode[] => {
    const items = child(node, name).children
    const other = items.find(c => c.name !== item)
    if (other) throw fail(`a <${other.name}> in <${name}>`)
    return items
  }

  const memo = child(bill, 'cosponsorshipMemo')
  const record: PaRecord = {
    body: value(bill, 'body'),
    type: value(bill, 'type'),
    subType: value(bill, 'subType'),
    number: value(bill, 'number'),
    shortTitle: value(bill, 'shortTitle').replace(/\s+/g, ' '),
    memo: memo.text.trim() ? { title: memo.text.trim(), url: attr(memo, 'memoUrl') } : null,
    sponsors: list(bill, 'sponsors', 'sponsor').map(s => ({
      name: s.text.trim(), party: attr(s, 'party'), body: attr(s, 'body'), district: attr(s, 'districtNumber'),
    })),
    texts: list(bill, 'printersNumberHistory', 'number').map(n => ({ number: n.text.trim(), url: attr(n, 'billTextPdfUrl') })),
    actions: list(bill, 'actionHistory', 'action').map(a => ({
      chamber: attr(a, 'actionChamber'), verb: value(a, 'verb'), committee: value(a, 'committee'), date: value(a, 'date'),
      printersNumber: value(a, 'printersNumber'), vote: value(a, 'rollCallVote'), text: value(a, 'fullAction'),
    })),
    amendments: list(bill, 'amendments', 'amendment').map(a => ({
      chamber: attr(a, 'chamber'), date: attr(a, 'date'), number: a.text.trim(), amendsPN: attr(a, 'amendsPN'), url: attr(a, 'amendmentUrl'),
    })),
    documents: list(bill, 'supportingDocuments', 'pnSupportingDocuments').flatMap(p => p.children.map(d => ({
      printersNumber: attr(p, 'relatedPN'), name: d.text.trim(), url: attr(d, 'documentUrl'),
    }))),
  }
  if (!/^[HS]$/.test(record.body) || !/^[BR]$/.test(record.type) || !/^\d+$/.test(record.number)) {
    throw fail(`its number reads "${paNumber(record)}"`)
  }
  if (!`${what}`.endsWith(paNumber(record))) throw fail(`its number reads "${paNumber(record)}"`)
  if (!record.shortTitle) throw fail('no title')
  // V8 keeps the text a string was cut from alive with it. A round trip through JSON gives the record its own copies.
  return JSON.parse(JSON.stringify(record)) as PaRecord
}
