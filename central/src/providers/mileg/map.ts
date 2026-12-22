import { parseXml, sha256Hex, type CentralMeasure, type SyncEntry, type XmlNode } from '../sdk'
import { MILEG_SITE, type MiBillName } from './client'
import { MILEG_STATUS_BASE } from './vocabulary'

/**
 * Pure mapping from the Michigan Legislature's status files and web service
 * (client.ts) to the shapes the central pipeline ingests. No I/O: ids come in
 * through `MiIds`, allocated by the caller.
 */

export const MI_STATE = 'MI'
/** The state_id central already uses for Michigan, so these rows look like MI rows everywhere. */
export const MI_STATE_ID = 22

/** Michigan's status codes (vocabulary.ts), named for the step. */
export const MI_STATUS = {
  introduced: MILEG_STATUS_BASE + 1,
  firstCommittee: MILEG_STATUS_BASE + 2,
  firstFloor: MILEG_STATUS_BASE + 3,
  passedFirst: MILEG_STATUS_BASE + 4,
  secondCommittee: MILEG_STATUS_BASE + 5,
  secondFloor: MILEG_STATUS_BASE + 6,
  returned: MILEG_STATUS_BASE + 7,
  conference: MILEG_STATUS_BASE + 8,
  enrolled: MILEG_STATUS_BASE + 9,
  presented: MILEG_STATUS_BASE + 10,
  defeated: MILEG_STATUS_BASE + 11,
  vetoed: MILEG_STATUS_BASE + 12,
  adopted: MILEG_STATUS_BASE + 13,
  approved: MILEG_STATUS_BASE + 14,
  law: MILEG_STATUS_BASE + 15,
} as const

export interface MiSponsor { name: string; chamber: string; district: string }
export interface MiAction {
  /** YYYY-MM-DD */
  date: string
  /** "H" or "S": whose journal has it. */
  chamber: string
  /** As the journal has it. The Senate writes in capitals. */
  text: string
}

/** One bill or resolution, reduced to what the mapping reads. This is what central stores. */
export interface MiRecord {
  /** "2025-2026" */
  session: string
  /** The year it was introduced, which is part of its name: "2025". */
  year: string
  /** "HB", "HR", "HCR", "HJR", "SB", "SR", "SCR", or "SJR". */
  type: string
  /** As the Legislature pads it: "4002", "0001", or a joint resolution's "C". */
  number: string
  title: string
  /** What it changes in the law: "Amends secs. 2 & 3 of 2018 PA 338 (MCL 408.962 & 408.963)." */
  amends: string
  /** The sponsor first. */
  sponsors: MiSponsor[]
  /** "Labor: benefits" */
  subjects: string[]
  /** The bills it can't take effect without, by file name: "2025-HB-4001". */
  ties: string[]
  act: { number: string; year: string; effective: string } | null
  /** In the Legislature's order. */
  actions: MiAction[]
}

// Reading status files.

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
const all = (n: XmlNode, name: string) => n.children.filter(c => c.name === name)
const text = (n: XmlNode | undefined, name: string) => clean(n?.children.find(c => c.name === name)?.text ?? '')

/**
 * A list's items. Most files wrap each in an element of its own
 * (`<sponsors><Sponsor>…`). A few written before March 2025 repeat the list's
 * element for each item (`<sponsors>…</sponsors><sponsors>…`).
 */
const items = (bill: XmlNode, list: string, item: string): XmlNode[] =>
  all(bill, list).flatMap(l => (l.children.some(c => c.name === item) ? all(l, item) : l.children.length > 0 ? [l] : []))

const CHAMBER: Readonly<Record<string, string>> = { house: 'H', senate: 'S' }

/** "DeBoyer, Rep. Jay" and "Sen. Rosemary Bayer" → "Jay DeBoyer" and "Rosemary Bayer". */
function sponsorName(raw: string): string {
  const [, last, first] = /^(.+), (?:Rep|Sen)\. (.+)$/.exec(raw) ?? []
  return last ? `${first} ${last}` : raw.replace(/^(?:Rep|Sen)\. /, '')
}

function toSponsor(n: XmlNode, file: string): MiSponsor {
  const name = sponsorName(text(n, 'name'))
  // "H063A": the chamber, the district, and which of its members this session.
  const [, chamber, district] = /^([HS])(\d+)[A-Z]?$/.exec(text(n, 'sponsorid')) ?? []
  if (!name || !chamber) throw new Error(`Michigan's ${file} has a sponsor without a name or district: ${JSON.stringify([text(n, 'name'), text(n, 'sponsorid')])}`)
  return { name, chamber, district: String(Number(district)) }
}

/** "02/21/2025" and "2025-07-01 00:00:00" → "2025-02-21" and "2025-07-01". */
function effectiveDate(raw: string): string {
  const [, m, d, y] = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(raw) ?? []
  return y ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : /^\d{4}-\d{2}-\d{2}/.exec(raw)?.[0] ?? ''
}

/** "2025-HB-4002" → its year, type, and number, or null for any other name. */
export function parseMiName(name: string): MiBillName | null {
  const [, year, type, number] = /^(\d{4})-([HS](?:B|R|CR|JR))-(\d+|[A-Z]+)$/.exec(name) ?? []
  return year ? { year, type, number } : null
}

/**
 * One status file's record.
 *
 * Throws when the file isn't the bill it is named for, or lacks what every one
 * has (a title, a sponsor, and a history whose every line has a date, a
 * chamber, and words).
 */
export function readMiStatusFile(session: string, name: string, xml: string): MiRecord {
  const bill = parseXml(xml).root
  const id = parseMiName(name)
  if (!id || text(bill, 'objectname') !== name || text(bill, 'session') !== session) {
    throw new Error(`Michigan's ${name} for ${session} holds ${text(bill, 'objectname')} of ${text(bill, 'session')}`)
  }
  const title = text(bill, 'digesttitle')
  const sponsors = items(bill, 'sponsors', 'Sponsor')
    .map((n, i) => ({ order: Number(text(n, 'sequence')) || i + 1, sponsor: toSponsor(n, name) }))
    .sort((a, b) => a.order - b.order).map(s => s.sponsor)
  const actions = items(bill, 'historyitems', 'HistoryItem').map((n, i) => {
    const action = {
      date: text(n, 'historydate').slice(0, 10),
      chamber: CHAMBER[text(n.children.find(c => c.name === 'journal'), 'chamber').toLowerCase()] ?? '',
      text: text(n, 'historyaction'),
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(action.date) || !action.chamber || !action.text) throw new Error(`Michigan's ${name} has a history line without a date, chamber, or words: ${JSON.stringify(action)}`)
    return { order: Number(text(n, 'sequence')) || i + 1, action }
  }).sort((a, b) => a.order - b.order).map(a => a.action)
  if (!title || sponsors.length === 0 || actions.length === 0) throw new Error(`Michigan's ${name} has no title, sponsor, or history`)

  const act = all(bill, 'publicact')[0]
  return {
    session, ...id, title, amends: text(bill, 'amends'), sponsors, actions,
    subjects: [...new Set(items(bill, 'categories', 'Category').map(c => [text(c, 'maincategory'), text(c, 'subcategory')].filter(Boolean).join(': ')).filter(Boolean))].sort(),
    ties: [...new Set(items(bill, 'tiebars', 'TieBar').map(t => text(t, 'objectname')))].filter(t => parseMiName(t) !== null && t !== name).sort(),
    act: text(act, 'panumber') ? { number: text(act, 'panumber'), year: text(act, 'payear'), effective: effectiveDate(text(act, 'effective')) } : null,
  }
}

// Status.

const isBill = (r: Pick<MiRecord, 'type'>) => r.type.endsWith('B')
/** A House or Senate resolution, which only its own chamber takes up. */
const isOneChamber = (r: Pick<MiRecord, 'type'>) => /^[HS]R$/.test(r.type)

/** What one line of the history makes the bill's status, or null when it leaves it as it was. `now` is the status before it. */
function statusOf(r: Pick<MiRecord, 'type'>, a: MiAction, now: number): number | null {
  const t = a.text.toLowerCase()
  const first = a.chamber === r.type[0]

  if (/^assigned [a-z]+ \d/.test(t)) return MI_STATUS.law
  if (/^approved by (the )?governor/.test(t)) return MI_STATUS.approved
  if (/^(pocket )?vetoed/.test(t)) return MI_STATUS.vetoed
  if (/^presented to (the )?governor/.test(t)) return MI_STATUS.presented
  if (/ordered enrolled/.test(t)) return MI_STATUS.enrolled
  if (/^enrollment vacated/.test(t)) return MI_STATUS.returned
  if (/^filed with (the )?secretary of state/.test(t)) return isBill(r) ? null : MI_STATUS.adopted
  if (/conferees|conference committee|^conference report received/.test(t)) return MI_STATUS.conference

  // What a concurrent resolution's second chamber did, as the first records it.
  if (/^adopted by (house|senate) - |concurrence received/.test(t)) return MI_STATUS.adopted
  if (/^returned (to|from) (house|senate)/.test(t)) return isBill(r) || / with /.test(t) ? MI_STATUS.returned : null
  if (/^(passed|adopted)\b(?! by (house|senate))/.test(t)) {
    if (isOneChamber(r)) return MI_STATUS.adopted
    if (first) return now >= MI_STATUS.returned ? null : MI_STATUS.passedFirst
    return r.type.endsWith('CR') ? MI_STATUS.adopted : MI_STATUS.returned
  }
  if (r.type.endsWith('CR') && now === MI_STATUS.returned && first && /^(house|senate) (substitute|amendment).* concurred in/.test(t) && !/nonconcurred/.test(t)) return MI_STATUS.adopted
  if (/^not (passed|adopted)/.test(t)) return MI_STATUS.defeated
  if (/^vote (on (passage|adoption) )?reconsidered$/.test(t)) return first ? MI_STATUS.firstFloor : MI_STATUS.secondFloor

  // A chamber's own work on a bill it still has to pass. Once both have, a referral or a reading doesn't start it over.
  if (now >= MI_STATUS.returned && now !== MI_STATUS.defeated) return null
  if (first && now >= MI_STATUS.passedFirst && now !== MI_STATUS.defeated) return null
  if (/^(re-?referred|referred|reassigned) to (the )?(select )?committee on /.test(t)) return first ? MI_STATUS.firstCommittee : MI_STATUS.secondCommittee
  if (/^(referred to second reading|referred to committee of the whole|placed on (second|third) reading|placed on order of|read a (second|third) time|placed on immediate passage)/.test(t)) {
    return first ? MI_STATUS.firstFloor : MI_STATUS.secondFloor
  }
  return null
}

/** The bill's status and the day it reached it. */
export function miStatus(r: Pick<MiRecord, 'type' | 'actions'>): { status: number; date: string } {
  let status: number = MI_STATUS.introduced
  let date = r.actions[0].date
  for (const a of r.actions) {
    const next = statusOf(r, a, status)
    if (next === null || next === status) continue
    status = next
    date = a.date
  }
  return { status, date }
}

// Names and links.

/** "HB4002", "SB1", "HJRC". */
export const miNumber = (r: Pick<MiRecord, 'type' | 'number'>) => `${r.type}${r.number.replace(/^0+(?=\d)/, '')}`
/** A bill's key in provider_ids and provider_records: "2025-2026/HB4002". */
export const miNativeKey = (r: Pick<MiRecord, 'session' | 'type' | 'number'>) => `${r.session}/${miNumber(r)}`
const objectName = (r: Pick<MiRecord, 'year' | 'type' | 'number'>) => `${r.year}-${r.type}-${r.number}`
export const miBillUrl = (r: Pick<MiRecord, 'year' | 'type' | 'number'>) => `${MILEG_SITE}/Bills/Bill?ObjectName=${objectName(r)}`

const BILL_TYPES: Readonly<Record<string, { type: string; typeId: string }>> = {
  B: { type: 'B', typeId: '1' }, R: { type: 'R', typeId: '2' }, CR: { type: 'CR', typeId: '3' }, JR: { type: 'JR', typeId: '5' },
}
export const miBillType = (r: Pick<MiRecord, 'type'>) => BILL_TYPES[r.type.slice(1)]

/** The record's hash, the change signal. */
export const miRecordHash = (r: MiRecord): Promise<string> => sha256Hex(JSON.stringify(r))

const description = (r: MiRecord) => [r.title, r.amends].filter(Boolean).join(' ')

export function toMiMasterListEntry(r: MiRecord, billId: number, hash: string): SyncEntry {
  const last = r.actions[r.actions.length - 1]
  const { status, date } = miStatus(r)
  return {
    bill_id: billId,
    number: miNumber(r),
    change_hash: hash,
    title: r.title,
    description: description(r),
    status,
    status_date: date,
    last_action: last.text,
    last_action_date: last.date,
    state_link: miBillUrl(r),
    bill_type: miBillType(r).type,
  }
}

/** The Senate's journal is in capitals: "CIVIL RIGHTS, JUDICIARY, AND PUBLIC SAFETY" → "Civil Rights, Judiciary, and Public Safety". */
const inTitleCase = (s: string) => (s !== s.toUpperCase() ? s : s.toLowerCase().replace(/[a-z]+/g, (w, at: number) =>
  (at > 0 && /^(and|of|on|the|for|to|in)$/.test(w) ? w : w[0].toUpperCase() + w.slice(1))))

/** The committee an action refers the bill to, or null. */
function referredTo(a: MiAction): { chamber: string; name: string } | null {
  const [, name] = /^(?:re-?referred|referred|reassigned) to (?:the )?committee on (.+?)(?: with substitute .*)?$/i.exec(a.text) ?? []
  return name ? { chamber: a.chamber, name: inTitleCase(name) } : null
}

// Votes.

export interface MiVote {
  key: string
  date: string
  chamber: string
  desc: string
  yea: number
  nay: number
  excused: number
  notVoting: number
  passed: boolean
}

const ROLL_CALL = /^(.*?)[\s:]*(?:roll call:?\s*)+#\s*(\d+)\s+yeas\s+(\d+)\s+nays\s+(\d+)\s+excused\s+(\d+)\s+not voting\s+(\d+)/i

/**
 * The roll calls a bill's history has: the counts, without who voted which
 * way. Some lines are only a roll call, on the action in the line before
 * ("Senate substitute (S-3) concurred in", then "roll call Roll Call #12 Yeas
 * 81 …"), so that line names the vote.
 */
export function miVotes(r: Pick<MiRecord, 'actions'>): MiVote[] {
  const votes = new Map<string, MiVote>()
  r.actions.forEach((a, i) => {
    const m = ROLL_CALL.exec(a.text)
    if (!m) return
    const [yea, nay, excused, notVoting] = m.slice(3).map(Number)
    const desc = clean(m[1]) || r.actions[i - 1]?.text || 'Roll call'
    // A chamber numbers its roll calls from 1 each year.
    const key = `${a.date.slice(0, 4)}/${a.chamber}/${Number(m[2])}`
    votes.set(key, {
      key, date: a.date, chamber: a.chamber, desc: desc[0].toUpperCase() + desc.slice(1), yea, nay, excused, notVoting,
      passed: !/\bnot (passed|adopted|concurred)|nonconcurred|defeated|not approved|failed/i.test(desc),
    })
  })
  return [...votes.values()]
}

// What a bill's own requests add.

export interface MiText { name: string; version: string; url: string }
export interface MiAnalysis { name: string; type: string; subject: string; date: string; url: string }
/** What a bill's own requests give, on top of its record. */
export interface MiDetail { texts: MiText[]; analyses: MiAnalysis[] }

/** The site's own path in one of the service's links, which are to http and sometimes the old host. */
const sitePath = (raw: string) => /^https?:\/\/(?:www\.)?legislature\.mi\.gov(\/documents\/.+)$/i.exec(raw)?.[1] ?? null

const FOLDERS: Readonly<Record<string, string>> = { B: 'bill', R: 'resolution', CR: 'concurrentresolution', JR: 'jointresolution' }

/**
 * Where a printed version is. The service puts every one in a folder named
 * "bill" and the version ("billHouse Adopted/Senate/pdf/…"), which is right
 * for a bill's and answers 404 for a resolution's or an act's. The site keeps
 * those in folders of their own ("concurrentresolutionadopted/Senate/pdf/…",
 * "publicact/pdf/…").
 */
function textUrl(type: string, raw: string): string | null {
  const [, session, version, chamber, file] = /^(\/documents\/[\d-]+\/)bill([A-Za-z ]+)\/(House|Senate)\/pdf\/([^/]+\.pdf)$/i.exec(sitePath(raw) ?? '') ?? []
  if (!file) return null
  const words = version.toLowerCase().split(' ')
  const step = words[words.length - 1]
  return `${MILEG_SITE}${session}${step === 'act' ? `${words.join('')}/pdf/` : `${FOLDERS[type.slice(1)]}${step}/${chamber}/pdf/`}${file}`
}

/** A bill's printed versions in the order they are printed, its own chamber's before the other's. The service lists a local act twice. */
export function miTexts(r: Pick<MiRecord, 'type'>, rows: readonly XmlNode[]): MiText[] {
  const texts = rows.filter((n, i) => rows.findIndex(m => text(m, 'ObjectName') === text(n, 'ObjectName')) === i).map(n => {
    const name = text(n, 'ObjectName')
    const version = text(n, 'Version')
    const url = textUrl(r.type, text(n, 'documenturl'))
    if (!name || !version || !url) throw new Error(`Michigan has a document without a name, version, or link: ${JSON.stringify([name, version, text(n, 'documenturl')])}`)
    return { name, version, url, place: PLACE.findIndex(p => p.test(version)), other: /house/i.test(version) !== (r.type[0] === 'H') ? 1 : 0 }
  })
  return texts.sort((a, b) => a.place - b.place || a.other - b.other || a.name.localeCompare(b.name)).map(({ name, version, url }) => ({ name, version, url }))
}

const PLACE = [/^Introduced$/i, /^As Passed|Adopted$/i, /^As Concurred/i, /^Enrolled$/i, /Act$/i]

/** The analyses by the House Fiscal Agency, the House's legislative analysts, and the Senate Fiscal Agency. */
export function miAnalyses(rows: readonly XmlNode[]): MiAnalysis[] {
  return rows.map(n => {
    const name = text(n, 'analysisobjectname')
    const path = sitePath(text(n, 'pdfurl'))
    const subject = text(n, 'objectsubject')
    if (!name || !path) throw new Error(`Michigan has an analysis without a name or link: ${JSON.stringify([name, text(n, 'pdfurl')])}`)
    // "Summary as Introduced (01/14/2025)", "SUMMARY OF INTRODUCED BILL IN COMMITTEE (Date Completed: 1-14-25)"
    const [, m, d, y] = /\((?:Date Completed: *)?(\d{1,2})[-/](\d{1,2})[-/](\d{4}|\d{2})\)\s*$/i.exec(subject) ?? []
    return {
      name, url: MILEG_SITE + path, type: text(n, 'objecttype') || 'Analysis',
      subject: clean(subject.replace(/\((?:Date Completed: *)?[\d/-]+\)\s*$/i, '')) || 'Analysis',
      date: y ? `${y.length === 2 ? `20${y}` : y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : '',
    }
  }).sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name))
}

/**
 * The day a version was printed, near enough: the service gives none, so this
 * is the day of the action that made it.
 */
function versionDate(r: MiRecord, t: MiText): string {
  const last = (test: (a: MiAction) => boolean) => [...r.actions].reverse().find(test)?.date
  const v = t.version.toLowerCase()
  const chamber = /house/.test(v) ? 'H' : /senate/.test(v) ? 'S' : r.type[0]
  const passed = () => last(a => a.chamber === chamber && /^(passed|adopted)\b(?! by (house|senate))/i.test(a.text))
  return (/act$/.test(v) ? last(a => /^assigned /i.test(a.text))
    : /^enrolled$/.test(v) ? last(a => /ordered enrolled/i.test(a.text))
      : /^as concurred/.test(v) ? last(a => a.chamber === chamber && /concurred in/i.test(a.text)) ?? passed()
        : /^introduced$/.test(v) ? null : passed()) ?? (/^introduced$/.test(v) ? r.actions[0].date : r.actions[r.actions.length - 1].date)
}

function textType(r: MiRecord, t: MiText): { type: string; type_id: number } {
  const v = t.version
  if (/^Introduced$/i.test(v)) return { type: 'Introduced', type_id: 1 }
  if (/^Enrolled$/i.test(v)) return { type: 'Enrolled', type_id: 5 }
  if (/Act$/i.test(v)) return { type: 'Chaptered', type_id: 6 }
  return isBill(r) || r.type.endsWith('JR') ? { type: v, type_id: 4 } : { type: v, type_id: 5 }
}

// Ids.

/** The files number a sponsor by district, which is someone else after an election, so a person's key is the name. */
const personKey = (s: MiSponsor) => s.name.toLowerCase()
const committeeKey = (c: { chamber: string; name: string }) => `${c.chamber}/${c.name.toLowerCase()}`
const tieKey = (r: MiRecord, tie: string) => miNativeKey({ session: r.session, ...parseMiName(tie)! })

/** Every id buildMiBill asks MiIds for, by kind. */
export function miIdKeys(r: MiRecord, d: MiDetail): { people: string[]; docs: string[]; committees: string[]; subjects: string[]; rollCalls: string[]; bills: string[] } {
  const committees = r.actions.map(referredTo).filter(c => c !== null).map(committeeKey)
  return {
    people: [...new Set(r.sponsors.map(personKey))],
    docs: [...new Set([...d.texts, ...d.analyses].map(t => t.name))],
    committees: [...new Set(committees)],
    subjects: r.subjects.map(s => s.toLowerCase()),
    rollCalls: miVotes(r).map(v => `${miNativeKey(r)}/${v.key}`),
    bills: r.ties.map(t => tieKey(r, t)),
  }
}

export interface MiIds {
  person(key: string): number
  doc(key: string): number
  committee(key: string): number
  subject(key: string): number
  rollCall(key: string): number
  bill(key: string): number
}

export interface MiSession { session_id: number; session_name: string; year_start: number; year_end: number }

const MAJOR = /^(introduced|passed|adopted|not (passed|adopted)|presented|approved|vetoed|pocket|assigned|referred to committee on|reported|returned (to|from)|transmitted|filed with)|ordered enrolled|conference|concurred in/i
const ROLES: Readonly<Record<string, { role: string; role_id: number }>> = { H: { role: 'Rep', role_id: 1 }, S: { role: 'Sen', role_id: 2 } }

export async function buildMiBill(r: MiRecord, d: MiDetail, billId: number, hash: string, session: MiSession, ids: MiIds): Promise<CentralMeasure> {
  const { status, date: statusDate } = miStatus(r)
  const type = miBillType(r)
  const referrals = r.actions.flatMap(a => {
    const c = referredTo(a)
    return c ? [{ date: a.date, committee_id: ids.committee(committeeKey(c)), chamber: c.chamber, chamber_id: 0, name: c.name }] : []
  })
  const waiting = status === MI_STATUS.firstCommittee || status === MI_STATUS.secondCommittee
  const last = waiting ? referrals[referrals.length - 1] : undefined
  const held = last ? { committee_id: last.committee_id, chamber: last.chamber, chamber_id: 0, name: last.name } : null
  const own = r.type[0]
  const inSecond = status >= MI_STATUS.passedFirst && status <= MI_STATUS.secondFloor
  // The act's number doesn't say which kind it is. The history does: "assigned PA 2'25", "assigned LA 1'25".
  const actKind = r.actions.map(a => /^assigned ([a-z]+) \d/i.exec(a.text)?.[1].toUpperCase()).find(Boolean) ?? 'PA'

  return {
    bill_id: billId,
    bill_number: miNumber(r),
    title: r.title,
    description: description(r),
    state: MI_STATE,
    state_id: MI_STATE_ID,
    change_hash: hash,
    status,
    status_date: statusDate,
    bill_type: type.type,
    bill_type_id: type.typeId,
    body: own,
    body_id: 0,
    current_body: inSecond ? (own === 'H' ? 'S' : 'H') : own,
    current_body_id: 0,
    url: '',
    state_link: miBillUrl(r),
    pending_committee_id: held?.committee_id ?? 0,
    session_id: session.session_id,
    session,
    committee: held,
    referrals,
    progress: [],
    sponsors: r.sponsors.map((s, i) => ({
      people_id: ids.person(personKey(s)), name: s.name, party: '', district: s.district, ...ROLES[s.chamber],
      sponsor_type_id: i === 0 ? 1 : 2, sponsor_order: i + 1,
    })),
    history: r.actions.map(a => ({ date: a.date, action: a.text, chamber: a.chamber, chamber_id: 0, importance: MAJOR.test(a.text) ? 1 : 2 })),
    sasts: r.ties.map(t => ({ type_id: 0, type: 'Tie-barred', sast_bill_number: miNumber(parseMiName(t)!), sast_bill_id: ids.bill(tieKey(r, t)) })),
    subjects: r.subjects.map(name => ({ subject_id: ids.subject(name.toLowerCase()), subject_name: name })),
    votes: miVotes(r).map(v => ({
      roll_call_id: ids.rollCall(`${miNativeKey(r)}/${v.key}`), date: v.date, desc: v.desc, yea: v.yea, nay: v.nay, nv: v.notVoting, absent: v.excused,
      total: v.yea + v.nay + v.notVoting + v.excused, passed: v.passed ? 1 : 0, chamber: v.chamber, chamber_id: 0, url: '', state_link: '',
    })),
    texts: await Promise.all(d.texts.map(async t => {
      const date = versionDate(r, t)
      return {
        doc_id: ids.doc(t.name), date, ...textType(r, t),
        mime: 'application/pdf', mime_id: 2, url: '', state_link: t.url,
        // The service has no checksum. The hash names the document by its name and date, so a version printed again is read again.
        text_size: 0, text_hash: await sha256Hex(`mileg-doc:${t.name}:${date}`),
        alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
      }
    })),
    // No `calendar`: the files say nothing about hearings, so they are no evidence that there are none.
    amendments: [],
    supplements: d.analyses.map(a => ({
      supplement_id: ids.doc(a.name), date: a.date || r.actions[0].date, type_id: /fiscal/i.test(a.type) ? 1 : 2, type: a.type, title: a.subject, description: '',
      mime: 'application/pdf', url: '', state_link: a.url, supplement_size: 0, supplement_hash: '',
    })),
    extras: { act: r.act ? `${actKind} ${r.act.number} of ${r.act.year}` : null, effective: r.act?.effective || null },
  }
}
