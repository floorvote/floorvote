import { sha256Hex, type BodyEvent, type CalendarKind, type CentralMeasure, type SyncEntry, type XmlNode } from '../sdk'
import { WA_FILES } from './client'
import { WALEG_STATUS_BASE } from './vocabulary'

/**
 * Pure mapping from the Washington Legislature's web services (client.ts) to
 * the shapes the central pipeline ingests. No I/O: ids come in through
 * `WaIds`, allocated by the caller.
 */

export const WA_STATE = 'WA'
/** The state_id central already uses for Washington, so these rows look like WA rows everywhere. */
export const WA_STATE_ID = 47
export const WA_ZONE = 'America/Los_Angeles'

/** Washington's status codes (vocabulary.ts), named for the step. */
export const WA_STATUS = {
  prefiled: WALEG_STATUS_BASE + 1,
  introduced: WALEG_STATUS_BASE + 2,
  firstCommittee: WALEG_STATUS_BASE + 3,
  firstRules: WALEG_STATUS_BASE + 4,
  firstFloor: WALEG_STATUS_BASE + 5,
  passedFirst: WALEG_STATUS_BASE + 6,
  secondCommittee: WALEG_STATUS_BASE + 7,
  secondRules: WALEG_STATUS_BASE + 8,
  secondFloor: WALEG_STATUS_BASE + 9,
  amended: WALEG_STATUS_BASE + 10,
  conference: WALEG_STATUS_BASE + 11,
  passed: WALEG_STATUS_BASE + 12,
  delivered: WALEG_STATUS_BASE + 13,
  ended: WALEG_STATUS_BASE + 14,
  returnedToGovernor: WALEG_STATUS_BASE + 15,
  defeated: WALEG_STATUS_BASE + 16,
  vetoed: WALEG_STATUS_BASE + 17,
  adopted: WALEG_STATUS_BASE + 18,
  confirmed: WALEG_STATUS_BASE + 19,
  filed: WALEG_STATUS_BASE + 20,
  signed: WALEG_STATUS_BASE + 21,
  law: WALEG_STATUS_BASE + 22,
} as const

export type Chamber = 'H' | 'S'

// Reading rows.

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
const at = (n: XmlNode | undefined, path: string): XmlNode | undefined => path.split('/').reduce<XmlNode | undefined>((m, name) => m?.children.find(c => c.name === name), n)
/** The text at a path. An empty element is ''; one that isn't there is a change to the service, and throws. */
function text(n: XmlNode, path: string): string {
  const found = at(n, path)
  if (!found) throw new Error(`Washington gave a ${n.name} with no ${path}`)
  return clean(found.text)
}
/** The text at a path the services leave out when they have none. */
const optional = (n: XmlNode, path: string) => clean(at(n, path)?.text ?? '')
const flag = (n: XmlNode, path: string) => text(n, path) === 'true'
/** "2025-03-10T19:28:05.337" → "2025-03-10", and .NET's empty date, 0001-01-01, → "". */
function day(raw: string, what: string): string {
  const [, d] = /^(\d{4}-\d{2}-\d{2})T/.exec(raw) ?? []
  if (!d) throw new Error(`Washington gave a ${what} with a date this can't read: "${raw}"`)
  return d === '0001-01-01' ? '' : d
}
const agency = (raw: string): Chamber | '' => (raw === 'House' ? 'H' : raw === 'Senate' ? 'S' : '')

/**
 * The number a measure goes by, whichever version is named: "E2SHB 1217" is
 * "HB1217", and each chamber's copy of initiative "SI IL26-638" is "SI26638".
 * Null for something that isn't a measure's.
 */
export function waNumber(billId: string): string | null {
  const [, type, year, number] = /(HB|HJM|HJR|HCR|HR|HI|SB|SJM|SJR|SCR|SR|SI|SGA) (?:IL(\d\d)-)?(\d+)$/.exec(billId) ?? []
  return number ? `${type}${year ?? ''}${number}` : null
}
export const waDigits = (number: string) => number.replace(/^\D+/, '')

/** One version of a measure, as the listing gives it. */
export interface WaVersion {
  biennium: string
  number: string
  billId: string
  /** Its place among the versions: substitutes first, and engrossments within one. */
  order: number
  /** "B", "JM", ... */
  type: string
  typeName: string
  /** Whether it is one the chambers can still take up, or the one that passed. */
  active: boolean
  title: string
  short: string
  legal: string
  introduced: string
  status: string
  line: string
  date: string
  amendedByOther: boolean
  partialVeto: boolean
  veto: boolean
  prime: string
  companions: string[]
  requestedBy: string[]
  fiscal: string[]
}

export function toWaVersion(n: XmlNode): WaVersion {
  const billId = text(n, 'BillId')
  const number = waNumber(billId)
  if (!number) throw new Error(`Washington lists a measure this can't read: "${billId}"`)
  return {
    biennium: text(n, 'Biennium'), number, billId,
    order: Number(text(n, 'SubstituteVersion')) * 100 + Number(text(n, 'EngrossedVersion')),
    type: text(n, 'ShortLegislationType/ShortLegislationType'),
    typeName: text(n, 'ShortLegislationType/LongLegislationType'),
    active: flag(n, 'Active'),
    title: optional(n, 'LongDescription'),
    short: optional(n, 'ShortDescription'),
    legal: optional(n, 'LegalTitle'),
    introduced: day(text(n, 'IntroducedDate'), 'measure'),
    status: text(n, 'CurrentStatus/Status'),
    line: optional(n, 'CurrentStatus/HistoryLine'),
    date: day(text(n, 'CurrentStatus/ActionDate'), 'status'),
    amendedByOther: flag(n, 'CurrentStatus/AmendedByOppositeBody'),
    partialVeto: flag(n, 'CurrentStatus/PartialVeto'),
    veto: flag(n, 'CurrentStatus/Veto'),
    prime: text(n, 'PrimeSponsorID'),
    companions: (at(n, 'Companions')?.children ?? []).filter(c => text(c, 'Biennium') === text(n, 'Biennium')).map(c => waNumber(text(c, 'BillId'))).filter((c): c is string => c !== null),
    requestedBy: [['RequestedByGovernor', 'Governor'], ['RequestedByDepartment', 'Department'], ['RequestedByBudgetCommittee', 'Budget committee'], ['RequestedByOther', 'Other']].filter(([f]) => flag(n, f)).map(([, who]) => who),
    fiscal: [['StateFiscalNote', 'State'], ['LocalFiscalNote', 'Local']].filter(([f]) => flag(n, f)).map(([, which]) => which),
  }
}

/** What central stores of a measure between passes. An ingest asks for the rest. */
export interface WaRecord {
  biennium: string
  /** "HB1217" */
  number: string
  type: string
  typeName: string
  /** The version that is current: "EHB 1217". */
  billId: string
  /** The version first filed, which has the sponsors: "HB 1217". */
  firstId: string
  title: string
  legal: string
  introduced: string
  status: number
  statusDate: string
  lastAction: string
  lastActionDate: string
  /** "Chapter 209, Laws of 2025" */
  act: string
  sponsored: boolean
  companions: string[]
  requestedBy: string[]
  fiscal: string[]
  /** What else a change to means reading the measure again: its texts, and the hearings to come. */
  texts: string
  hearings: string
}

const LAW = /^C (\d+) L (\d+)/

/** The measures a list of versions is of. */
export function toWaRecords(versions: readonly WaVersion[], extra: (number: string) => { texts: string; hearings: string }): WaRecord[] {
  const by = new Map<string, WaVersion[]>()
  for (const v of versions) by.set(v.number, [...(by.get(v.number) ?? []), v])
  return [...by].map(([number, all]) => {
    const inOrder = [...all].sort((a, b) => a.order - b.order)
    // The versions that are still active always share a status. A version never taken up can lack even a title.
    const current = inOrder.filter(v => v.active).pop() ?? inOrder[inOrder.length - 1]
    const last = (get: (v: WaVersion) => string) => get(current) || [...inOrder].reverse().map(get).find(Boolean) || ''
    const [, chapter, year] = LAW.exec(current.status) ?? []
    // A bill's title is its own. An appointment has only the name of the person appointed, and an initiative its subject.
    const title = last(v => v.title) || last(v => v.short)
    const introduced = inOrder.map(v => v.introduced).find(Boolean) ?? ''
    if (!title || !current.status) throw new Error(`Washington's ${current.billId} of ${current.biennium} has no title or no status`)
    return {
      biennium: current.biennium, number, type: current.type, typeName: current.typeName, billId: current.billId, firstId: inOrder[0].billId,
      title: current.type === 'GA' ? `${current.typeName}: ${title}` : title,
      legal: last(v => v.legal),
      introduced,
      status: waStatus(current), statusDate: current.date || introduced,
      lastAction: current.line || current.status, lastActionDate: current.date || introduced,
      act: year ? `Chapter ${chapter}, Laws of 20${year}${current.partialVeto ? ' (partial veto)' : ''}` : '',
      // An initiative's are its petitioners, whom the services don't name.
      sponsored: current.type !== 'I' && inOrder.some(v => v.prime !== '0'),
      companions: [...new Set(inOrder.flatMap(v => v.companions))],
      requestedBy: [...new Set(inOrder.flatMap(v => v.requestedBy))],
      fiscal: [...new Set(inOrder.flatMap(v => v.fiscal))],
      ...extra(number),
    }
  })
}

// Status.

export const waOwnChamber = (number: string): Chamber => number[0] as Chamber

/**
 * Where a measure is, from its short status and the history line it came
 * with. The short status opens with the chamber that has the measure ("S Ways
 * & Means"), and the line says what happened there. A line can also say only
 * that the measure was carried into the next year, so the status decides where
 * they differ.
 */
export function waStatus(v: Pick<WaVersion, 'number' | 'type' | 'status' | 'line' | 'amendedByOther' | 'veto'>): number {
  const { line } = v
  const [, chamber, place] = /^([HS]) ?(.*)$/.exec(v.status) ?? [undefined, '', v.status]
  if (LAW.test(v.status)) return WA_STATUS.law
  if (v.veto || /^gov vetoed/i.test(v.status) || /^governor vetoed/i.test(line)) return WA_STATUS.vetoed
  if (/^ret to gov/i.test(v.status)) return WA_STATUS.returnedToGovernor
  if (/^governor (signed|partially vetoed)|^chapter \d|^effective date/i.test(line)) return WA_STATUS.signed
  if (/^filed sec/i.test(place) || /^filed with secretary/i.test(line)) return WA_STATUS.filed
  if (/^del(ivered)? to gov/i.test(v.status) || /^delivered to governor/i.test(line)) return WA_STATUS.delivered
  if (v.type === 'GA') {
    if (/^confirmed/i.test(place)) return WA_STATUS.confirmed
    if (/^(resigned|term expired|deceased|withdrawn)/i.test(place)) return WA_STATUS.ended
  }

  const own = chamber === '' || chamber === waOwnChamber(v.number)
  if (/^(speaker|president) signed/i.test(line) || /^passed final passage;/i.test(line)) return WA_STATUS.passed
  // A conference's report is adopted by each chamber in turn, and only what follows says both have.
  if (/conference/i.test(line) || /^conf/i.test(place)) return WA_STATUS.conference
  if (/^(house|senate) (refuses|concurred|receded)|^vote on .* reconsidered/i.test(line) || /^(insists|refuses|concurred|receded)/i.test(place)) return WA_STATUS.amended
  if (/^third reading, fail|^failed/i.test(line) || /^failed/i.test(place)) return WA_STATUS.defeated
  if (/^passed 3rd|^adopted/i.test(place) || /^(third reading, (passed|adopted)|adopted)/i.test(line)) {
    if (v.type === 'R') return WA_STATUS.adopted
    if (own) return WA_STATUS.passedFirst
    return v.amendedByOther ? WA_STATUS.amended : WA_STATUS.passed
  }

  if (/^prefiled/i.test(place)) return WA_STATUS.prefiled
  // Every status with no chamber of its own is one after the Legislature is done.
  if (chamber === '') return WA_STATUS.passed
  if (/^(introduced|held|1st reading|first reading|$)/i.test(place)) return own ? WA_STATUS.introduced : WA_STATUS.passedFirst
  if (/^rules/i.test(place)) return own ? WA_STATUS.firstRules : WA_STATUS.secondRules
  if (/^(2nd|3rd) reading|^amended|calendar|consent/i.test(place)) return own ? WA_STATUS.firstFloor : WA_STATUS.secondFloor
  return own ? WA_STATUS.firstCommittee : WA_STATUS.secondCommittee
}

export const waNativeKey = (r: Pick<WaRecord, 'biennium' | 'number'>) => `${r.biennium}/${r.number}`
export const waRecordHash = (r: WaRecord): Promise<string> => sha256Hex(JSON.stringify(r))
export const waBillUrl = (r: Pick<WaRecord, 'biennium' | 'number' | 'type'>) =>
  `https://app.leg.wa.gov/billsummary?BillNumber=${waDigits(r.number)}&Year=${r.biennium.slice(0, 4)}&Initiative=${r.type === 'I'}`

export function toWaMasterListEntry(r: WaRecord, billId: number, hash: string): SyncEntry {
  return {
    bill_id: billId,
    number: r.number,
    change_hash: hash,
    title: r.title,
    description: r.legal || r.title,
    status: r.status,
    status_date: r.statusDate,
    last_action: r.lastAction,
    last_action_date: r.lastActionDate,
    state_link: waBillUrl(r),
    bill_type: r.type,
  }
}

// History.

export interface WaLine { billId: string; line: string; date: string }
export const toWaLine = (n: XmlNode): WaLine => ({ billId: text(n, 'BillId'), line: text(n, 'HistoryLine'), date: day(text(n, 'ActionDate'), 'history line') })

/**
 * The measure's history. Each version repeats the lines of the ones before,
 * so the current one's come first, and another's only where it has a line the
 * current one lacks.
 */
export function waHistory(r: Pick<WaRecord, 'billId' | 'number'>, lines: readonly WaLine[]): (WaLine & { chamber: Chamber | '' })[] {
  const mine = lines.filter(l => waNumber(l.billId) === r.number)
  const count = (of: readonly WaLine[], l: WaLine) => of.filter(o => o.date === l.date && o.line === l.line).length
  const history = mine.filter(l => l.billId === r.billId)
  for (const billId of new Set(mine.map(l => l.billId))) {
    const theirs = mine.filter(l => l.billId === billId)
    for (const l of theirs) if (count(history, l) < count(theirs, l)) history.push(l)
  }
  history.sort((a, b) => a.date.localeCompare(b.date))

  // A line doesn't name its chamber, so it is followed from the one the measure began in.
  const own = waOwnChamber(r.number)
  let chamber: Chamber | '' = own
  let passed = false
  return history.map(l => {
    if (/^(first reading|read first time)/i.test(l.line) && passed) chamber = own === 'H' ? 'S' : 'H'
    const said = /^house\b|^speaker\b/i.test(l.line) ? 'H' : /^senate\b|^president\b/i.test(l.line) ? 'S' : null
    const by = /^by resolution, returned to (house|senate)/i.exec(l.line)?.[1]
    if (by) {
      chamber = by[0].toUpperCase() as Chamber
      passed = chamber !== own
    }
    const line = { ...l, chamber: said ?? (/^(governor|delivered to|chapter|effective|filed with)/i.test(l.line) ? '' : chamber) }
    if (/^third reading, (passed|adopted)|^adopted/i.test(l.line)) {
      // Once both have passed it, a line may be either's.
      if (passed && chamber !== own) chamber = ''
      passed = true
    }
    return line
  })
}

const REFERRED = /(?:^|, |\. +On motion, )referred to (.+?)\.?$/i
/** "Referred to Rules 2 Review.", "Passed to Rules Committee for second reading.", "By resolution, returned to Senate Rules Committee for third reading." */
const TO_RULES = /\b(?:referred|passed|returned) to (?:house |senate )?rules\b/i
function referrals(history: ReturnType<typeof waHistory>): { date: string; chamber: Chamber | ''; name: string }[] {
  return history.flatMap(l => {
    const name = TO_RULES.test(l.line) ? 'Rules' : REFERRED.exec(l.line)?.[1]
    return name ? [{ date: l.date, chamber: l.chamber, name }] : []
  })
}

/** The day the law takes effect. One that takes effect in parts has an asterisk, and only its history says so. */
const effective = (history: readonly WaLine[]): string | null => {
  const [, m, d, y] = history.map(l => /^effective date (\d+)\/(\d+)\/(\d{4})\.?$/i.exec(l.line)).filter(x => x !== null).pop() ?? []
  return y ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : null
}

// People.

export interface WaMember { id: string; chamber: Chamber; name: string; first: string; last: string; party: string; district: string }
/** A member who changed chambers has a row for each, and the older one can be blank. */
export function toWaMember(n: XmlNode): WaMember | null {
  const chamber = agency(text(n, 'Agency'))
  const name = text(n, 'Name')
  return chamber && name
    ? { id: text(n, 'Id'), chamber, name, first: text(n, 'FirstName'), last: text(n, 'LastName'), party: text(n, 'Party'), district: text(n, 'District') }
    : null
}

export interface WaSponsor { id: string; chamber: Chamber; name: string; primary: boolean; order: number }
export function toWaSponsor(n: XmlNode): WaSponsor {
  const chamber = agency(text(n, 'Agency'))
  if (!chamber) throw new Error(`Washington names a sponsor of neither chamber: ${text(n, 'LongName')}`)
  return { id: text(n, 'Id'), chamber, name: clean(`${text(n, 'FirstName')} ${text(n, 'LastName')}`) || text(n, 'Name'), primary: text(n, 'Type') === 'Primary', order: Number(text(n, 'Order')) }
}

// Votes.

export interface WaVote {
  chamber: Chamber
  billId: string
  motion: string
  sequence: string
  date: string
  yea: number
  nay: number
  absent: number
  excused: number
  members: { id: string; name: string; vote: string }[]
}
export function toWaVote(n: XmlNode): WaVote {
  const chamber = agency(text(n, 'Agency'))
  if (!chamber) throw new Error(`Washington has a roll call of neither chamber on ${text(n, 'BillId')}`)
  const count = (what: string) => {
    const c = Number(text(n, `${what}/Count`))
    if (!Number.isInteger(c)) throw new Error(`Washington has a roll call on ${text(n, 'BillId')} with no ${what} count`)
    return c
  }
  return {
    chamber, billId: text(n, 'BillId'), motion: text(n, 'Motion'), sequence: text(n, 'SequenceNumber'), date: day(text(n, 'VoteDate'), 'roll call'),
    yea: count('YeaVotes'), nay: count('NayVotes'), absent: count('AbsentVotes'), excused: count('ExcusedVotes'),
    members: (at(n, 'Votes')?.children ?? []).map(v => ({ id: text(v, 'MemberId'), name: text(v, 'Name'), vote: text(v, 'VOte') })),
  }
}

const voteId = (vote: string) => ({ Yea: 1, Nay: 2, Absent: 4 })[vote] ?? 3
/** A bill needs a majority of the members elected: 50 of the House's 98, and 25 of the Senate's 49. */
const NEEDED: Readonly<Record<Chamber, number>> = { H: 50, S: 25 }
/** The roll call doesn't say whether the motion carried. The history does for a passage that failed. */
function carried(v: WaVote, history: readonly WaLine[]): boolean {
  if (history.some(l => l.date === v.date && /fail/i.test(l.line) && l.line.includes(`yeas, ${v.yea}; nays, ${v.nay};`))) return false
  return v.yea > v.nay && (!/final passage/i.test(v.motion) || v.yea >= NEEDED[v.chamber])
}
const voteKey = (r: WaRecord, v: WaVote) => `${waNativeKey(r)}/${v.chamber}/${v.date}/${v.sequence}`

// Documents.

export interface WaDocument { name: string; kind: string; title: string; note: string; type: string; class: string; url: string; pdf: string; date: string; changed: string; number: string | null }
const fileUrl = (raw: string) => (raw ? encodeURI(raw.replace(/^http:/, 'https:')) : '')
export function toWaDocument(n: XmlNode): WaDocument {
  const url = fileUrl(text(n, 'HtmUrl'))
  const pdf = fileUrl(text(n, 'PdfUrl'))
  const name = text(n, 'Name')
  if (!(url || pdf).startsWith(`${WA_FILES}/`)) throw new Error(`Washington's document "${name}" has no address this can read: "${url || pdf}"`)
  return {
    name, url, pdf,
    kind: text(n, 'ShortFriendlyName'), title: text(n, 'LongFriendlyName'), note: text(n, 'Description'), type: text(n, 'Type'), class: text(n, 'Class'),
    date: day(text(n, url ? 'HtmCreateDate' : 'PdfCreateDate'), 'document'), changed: text(n, url ? 'HtmLastModifiedDate' : 'PdfLastModifiedDate'),
    number: waNumber(text(n, 'BillId')),
  }
}
/** What a change to a measure's texts moves. */
export const waTextMark = (d: Pick<WaDocument, 'name' | 'changed'>) => `${d.name}@${d.changed}`

const mimeOf = (d: WaDocument) => (d.url ? { mime: 'text/html', mime_id: 1 } : { mime: 'application/pdf', mime_id: 2 })
/** "Engrossed Second Substitute", with "Bill" left off as the page shows it beside the bill. */
function textType(d: WaDocument): { type: string; type_id: number } {
  if (/^original/i.test(d.kind) || d.class === 'Initiatives') return { type: 'Original', type_id: 1 }
  if (/passed legislature/i.test(d.kind)) return { type: 'Passed Legislature', type_id: 5 }
  if (/^session law/i.test(d.kind)) return { type: 'Session Law', type_id: 6 }
  return { type: d.kind.replace(/ bill$/i, ''), type_id: 4 }
}

// Committee meetings.

export interface WaMeeting {
  id: string
  chamber: Chamber | 'J'
  committees: { chamber: Chamber | 'J'; name: string; longName: string }[]
  date: string
  time: string | null
  location: string
  cancelled: boolean
  revised: string
  notes: string
}
export function toWaMeeting(n: XmlNode): WaMeeting {
  const when = text(n, 'Date')
  const committees = (at(n, 'Committees')?.children ?? []).map(c => ({ chamber: agency(text(c, 'Agency')) || 'J' as const, name: text(c, 'Name'), longName: text(c, 'LongName') }))
  const time = when.slice(11, 16)
  return {
    id: text(n, 'AgendaId'), chamber: agency(text(n, 'Agency')) || 'J', committees,
    date: day(when, 'committee meeting'), time: /^\d{2}:\d{2}$/.test(time) && time !== '00:00' ? time : null,
    location: [text(n, 'Room'), text(n, 'Building')].filter(Boolean).join(', '),
    cancelled: flag(n, 'Cancelled'), revised: text(n, 'RevisedDate'), notes: text(n, 'Notes'),
  }
}
export interface WaAgendaItem { kind: string; kindName: string; billId: string; biennium: string; topic: string }
export const toWaAgendaItem = (n: XmlNode): WaAgendaItem => ({
  kind: optional(n, 'HearingType'), kindName: optional(n, 'HearingTypeDescription'), billId: optional(n, 'BillId'), biennium: optional(n, 'Biennium'), topic: optional(n, 'ItemDescription'),
})

export interface WaHearing { kind: string; number: string | null; meeting: WaMeeting }
export const toWaHearing = (n: XmlNode): WaHearing => ({ kind: text(n, 'HearingType'), number: waNumber(text(n, 'BillId')), meeting: toWaMeeting(at(n, 'CommitteeMeeting') ?? n) })

/** The calendar event type (vocabulary.ts) of an item on an agenda. */
function eventType(kind: string): { type_id: number; type: string; kind: CalendarKind } {
  if (/^public/i.test(kind)) return { type_id: 1, type: 'Public Hearing', kind: 'hearing' }
  if (/^exec/i.test(kind)) return { type_id: 2, type: 'Executive Session', kind: 'markup' }
  if (/^work/i.test(kind)) return { type_id: 3, type: 'Work Session', kind: 'meeting' }
  return { type_id: 4, type: 'Committee Meeting', kind: 'meeting' }
}

/** What of a hearing to come a bill's record keeps, so that a move, a cancellation, or a new hearing reads the bill again. */
export const waHearingMark = (m: WaMeeting, i: Pick<WaAgendaItem, 'kind'>) => [m.id, i.kind, m.date, m.time ?? '', m.location, m.cancelled ? 'cancelled' : ''].join('|')

const committeeKey = (c: { chamber: string; name: string }) => `${c.chamber}/${c.name.toLowerCase()}`
export const waMeetingCommittees = (meetings: readonly WaMeeting[]) => [...new Set(meetings.flatMap(m => m.committees.slice(0, 1).map(committeeKey)))]

/** A committee's meeting, with its agenda, as an event on the Legislature's calendar. */
export async function toWaBodyEvent(m: WaMeeting, agenda: readonly WaAgendaItem[], committeeId: (key: string) => number): Promise<BodyEvent> {
  // A meeting that does several things is named for the one the public has the most to do with.
  const [type = eventType('')] = agenda.map(i => eventType(i.kind)).sort((a, b) => a.type_id - b.type_id)
  const [holder, ...others] = m.committees
  const event = {
    kind: type.kind, type: type.type, date: m.date, time: m.time, timezone: WA_ZONE,
    committee: holder ? { committee_id: committeeId(committeeKey(holder)), name: holder.name, chamber: holder.chamber } : null,
    joint_with: others.length > 0 ? others.map(c => c.longName).join(', ') : null,
    location: m.location || null,
    // "House Housing". A joint committee's own name says what it is, and the service puts "Joint" before that too.
    title: holder ? (holder.chamber === 'J' ? holder.name : holder.longName) : 'Committee meeting',
    agenda: agenda.map(i => ({ topic: [i.kindName, i.topic].filter(Boolean).join(': '), bill_number: waNumber(i.billId) })),
  }
  return {
    event_id: m.id, ...event, url: `https://app.leg.wa.gov/committeeschedules/Home/Agenda/${m.id}`,
    event_hash: (await sha256Hex(JSON.stringify([event, m.cancelled]))).slice(0, 32),
    ...(m.cancelled ? { cancelled: true } : {}),
  }
}

// The measure.

/** What an ingest asks for, on top of the record. */
export interface WaDetail {
  history: WaLine[]
  sponsors: WaSponsor[]
  votes: WaVote[]
  hearings: WaHearing[]
  documents: WaDocument[]
  members: WaMember[]
}

export interface WaIds {
  person(key: string): number
  doc(key: string): number
  committee(key: string): number
  rollCall(key: string): number
  bill(key: string): number
}
export interface WaSessionRow { session_id: number; session_name: string; year_start: number; year_end: number }

const docKey = (r: WaRecord, d: WaDocument) => `${r.biennium}/${d.class}/${d.type}/${d.name}`

/** Every id buildWaBill asks WaIds for, by kind. */
export function waIdKeys(r: WaRecord, d: WaDetail): { people: string[]; docs: string[]; committees: string[]; rollCalls: string[]; bills: string[] } {
  return {
    people: [...new Set([...d.sponsors.map(s => s.id), ...d.votes.flatMap(v => v.members.map(m => m.id))])],
    docs: [...new Set(d.documents.map(x => docKey(r, x)))],
    committees: [...new Set(referrals(waHistory(r, d.history)).map(committeeKey))],
    rollCalls: [...new Set(d.votes.map(v => voteKey(r, v)))],
    bills: r.companions.map(c => `${r.biennium}/${c}`),
  }
}

const MAJOR = /^(prefiled|introduced|first reading|third reading|adopted|passed final|confirmed|governor|delivered|chapter|effective|filed with|(house|senate) (concurred|refuses|receded)|resigned)|majority;|referred to|conference committee|substituted/i
const ROLES: Readonly<Record<Chamber, { role: string; role_id: number }>> = { H: { role: 'Rep', role_id: 1 }, S: { role: 'Sen', role_id: 2 } }

export async function buildWaBill(r: WaRecord, d: WaDetail, billId: number, hash: string, session: WaSessionRow, ids: WaIds): Promise<CentralMeasure> {
  const history = waHistory(r, d.history)
  const own = waOwnChamber(r.number)
  const other: Chamber = own === 'H' ? 'S' : 'H'
  const sent = referrals(history).map(x => ({ date: x.date, committee_id: ids.committee(committeeKey(x)), chamber: x.chamber, chamber_id: 0, name: x.name }))
  const holder = r.status === WA_STATUS.firstCommittee || r.status === WA_STATUS.firstRules ? own : r.status === WA_STATUS.secondCommittee || r.status === WA_STATUS.secondRules ? other : null
  const last = sent.filter(x => x.chamber === holder).pop()
  const held = last ? { committee_id: last.committee_id, chamber: last.chamber, chamber_id: 0, name: last.name } : null
  const inSecond = r.status >= WA_STATUS.passedFirst && r.status <= WA_STATUS.secondFloor
  const person = (id: string, chamber: Chamber, name: string) => {
    const known = d.members.filter(m => m.id === id)
    const m = known.find(k => k.chamber === chamber) ?? known[0]
    return {
      people_id: ids.person(id), name: m?.name || name, party: m?.party ?? '', district: m?.district ?? '', ...ROLES[chamber],
      ...(m ? { first_name: m.first, last_name: m.last } : {}),
    }
  }
  const voters = new Map(d.votes.flatMap(v => v.members.map(m => [m.id, person(m.id, v.chamber, m.name)] as const)))
  const byDate = <T extends { date: string }>(a: T, b: T) => a.date.localeCompare(b.date)
  // The list repeats the sponsors for each version of the bill.
  const sponsors = [...d.sponsors].sort((a, b) => a.order - b.order).filter((s, i, all) => all.findIndex(o => o.id === s.id) === i)
  const texts = d.documents.filter(x => x.class === 'Bills' || x.class === 'Initiatives').sort((a, b) => a.changed.localeCompare(b.changed) || a.name.localeCompare(b.name))

  return {
    bill_id: billId,
    bill_number: r.number,
    title: r.title,
    description: r.legal || r.title,
    state: WA_STATE,
    state_id: WA_STATE_ID,
    change_hash: hash,
    status: r.status,
    status_date: r.statusDate,
    bill_type: r.type,
    bill_type_id: r.type,
    body: own,
    body_id: 0,
    current_body: inSecond ? other : own,
    current_body_id: 0,
    url: '',
    state_link: waBillUrl(r),
    pending_committee_id: held?.committee_id ?? 0,
    session_id: session.session_id,
    session,
    committee: held,
    referrals: sent,
    progress: [],
    sponsors: sponsors.map((s, i) => ({ ...person(s.id, s.chamber, s.name), sponsor_type_id: s.primary ? 1 : 2, sponsor_order: i + 1 })),
    people: [...voters.values()],
    history: history.map(l => ({ date: l.date, action: l.line, chamber: l.chamber, chamber_id: 0, importance: MAJOR.test(l.line) ? 1 : 2 })),
    sasts: r.companions.map(c => ({ type_id: 1, type: 'Companion', sast_bill_number: c, sast_bill_id: ids.bill(`${r.biennium}/${c}`) })),
    // The services have no subjects.
    subjects: [],
    votes: [...d.votes].sort((a, b) => byDate(a, b) || Number(a.sequence) - Number(b.sequence)).map(v => ({
      roll_call_id: ids.rollCall(voteKey(r, v)), date: v.date, desc: v.motion, yea: v.yea, nay: v.nay, nv: v.excused, absent: v.absent,
      total: v.yea + v.nay + v.excused + v.absent, passed: carried(v, d.history) ? 1 : 0, chamber: v.chamber, chamber_id: 0, url: '', state_link: '',
      member_votes: v.members.map(m => ({ people_id: ids.person(m.id), vote_id: voteId(m.vote), vote_text: m.vote })),
    })),
    texts: await Promise.all(texts.map(async x => ({
      doc_id: ids.doc(docKey(r, x)), date: x.date, ...textType(x), ...mimeOf(x), url: '', state_link: x.url || x.pdf,
      // There is no checksum. The hash names the document and when it was last changed, so one posted again is read again.
      text_size: 0, text_hash: await sha256Hex(`waleg-doc:${docKey(r, x)}:${x.changed}`),
      alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
    }))),
    calendar: await Promise.all(d.hearings.map(async ({ kind, meeting: m }) => {
      const { type_id, type } = eventType(kind)
      const description = `${m.committees.map(c => c.longName).join(', ')} ${type.toLowerCase()}`.trim()
      return {
        type_id, type, date: m.date, time: m.time ?? '', location: m.location, description, event_id: `${m.id}/${type_id}`,
        event_hash: (await sha256Hex(JSON.stringify([type_id, m.date, m.time, m.location, description]))).slice(0, 32),
        ...(m.cancelled ? { cancelled: true } : {}),
      }
    })),
    amendments: d.documents.filter(x => x.class === 'Amendments').sort(byDate).map(x => ({
      amendment_id: ids.doc(docKey(r, x)), adopted: /(^| )adopted/i.test(x.note) && !/not adopted/i.test(x.note) ? 1 : 0,
      chamber: /^house/i.test(x.type) ? 'H' : /^senate/i.test(x.type) ? 'S' : '', date: x.date, title: x.kind, description: [x.title, x.note].filter(Boolean).join('. '),
      mime: mimeOf(x).mime, url: '', state_link: x.url || x.pdf, amendment_size: 0, amendment_hash: '',
    })),
    supplements: d.documents.filter(x => x.class === 'Bill Reports' || x.class === 'Digests').sort(byDate).map(x => ({
      supplement_id: ids.doc(docKey(r, x)), date: x.date, type_id: 2, type: x.class === 'Digests' ? 'Digest' : 'Bill Report', title: x.kind, description: x.title,
      mime: mimeOf(x).mime, url: '', state_link: x.url || x.pdf, supplement_size: 0, supplement_hash: '',
    })),
    extras: {
      act: r.act || null,
      effective: effective(history),
      requestedBy: r.requestedBy.join(', ') || null,
      fiscalNote: r.fiscal.length === 2 ? 'State and local' : r.fiscal[0] ?? null,
    },
  }
}
