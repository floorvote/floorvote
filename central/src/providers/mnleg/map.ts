import { parseXml, sha256Hex, type CentralMeasure, type SyncEntry, type XmlNode } from '../sdk'
import { MN_SITE, parseMnSession, type MnName } from './client'
import { MNLEG_STATUS_BASE } from './vocabulary'

/**
 * Pure mapping from the Minnesota Revisor's status records (client.ts) to the
 * shapes the central pipeline ingests. No I/O: ids come in through `MnIds`,
 * allocated by the caller.
 */

export const MN_STATE = 'MN'
/** The state_id central already uses for Minnesota, so these rows look like MN rows everywhere. */
export const MN_STATE_ID = 23

/** Minnesota's status codes (vocabulary.ts), named for the step. */
export const MN_STATUS = {
  introduced: MNLEG_STATUS_BASE + 1,
  firstCommittee: MNLEG_STATUS_BASE + 2,
  firstFloor: MNLEG_STATUS_BASE + 3,
  passedFirst: MNLEG_STATUS_BASE + 4,
  secondCommittee: MNLEG_STATUS_BASE + 5,
  secondFloor: MNLEG_STATUS_BASE + 6,
  returned: MNLEG_STATUS_BASE + 7,
  conference: MNLEG_STATUS_BASE + 8,
  passed: MNLEG_STATUS_BASE + 9,
  presented: MNLEG_STATUS_BASE + 10,
  withdrawn: MNLEG_STATUS_BASE + 11,
  postponed: MNLEG_STATUS_BASE + 12,
  defeated: MNLEG_STATUS_BASE + 13,
  vetoed: MNLEG_STATUS_BASE + 14,
  adopted: MNLEG_STATUS_BASE + 15,
  approved: MNLEG_STATUS_BASE + 16,
  law: MNLEG_STATUS_BASE + 17,
} as const

export type Chamber = 'H' | 'S'
export interface MnAction {
  /** YYYY-MM-DD. A line the record gives no date for has the one of the line before it. */
  date: string
  /** Whose journal has it. */
  chamber: Chamber
  /** "Committee report, to adopt and re-refer to" */
  text: string
  /** What the record adds to it: names, another bill's number, or a note. */
  note: string
  committee: string
  /** "132-0" */
  tally: string
}
export interface MnVersion { url: string; date: string; kind: string; engrossment: number }
export interface MnBill {
  /** "0942025" */
  session: string
  /** The year it was introduced, which is part of its address: "2026". */
  year: string
  /** "HF", "SF", "HR", "SR", "HC", or "SC". */
  type: string
  number: string
  title: string
  /** The bill filed in the other chamber with it: "SF690". */
  companion: string
  /** The bill that took its place or whose place it took: "HF289". */
  substitution: string
  law: string
  /** Its own chamber's authors first, chief author first. The record has surnames alone. */
  authors: { chamber: Chamber; name: string }[]
  versions: MnVersion[]
  /** Each chamber's journal, in its order. */
  journals: Record<Chamber, MnAction[]>
}

/** What central stores of a bill between passes. An ingest reads the whole record again. */
export interface MnRecord {
  session: string
  year: string
  type: string
  number: string
  title: string
  status: number
  statusDate: string
  lastAction: string
  lastActionDate: string
  /** The hash of everything the mapping reads, so that any change to it is one here. */
  digest: string
}

// Reading status records.

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
const child = (n: XmlNode | undefined, name: string) => n?.children.find(c => c.name === name)
const all = (n: XmlNode | undefined, name: string) => n?.children.filter(c => c.name === name) ?? []
const text = (n: XmlNode | undefined, name: string) => clean(child(n, name)?.text ?? '')

const CHAMBERS: readonly [Chamber, string][] = [['H', 'HOUSE'], ['S', 'SENATE']]
export const mnOwnChamber = (type: string): Chamber => type[0] as Chamber

/** "4/29/2025" and "Chapter 12 04/30/25" → "2025-04-29" and "2025-04-30". */
const DATE = /\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/
function dateIn(raw: string): string {
  const [, m, d, y] = DATE.exec(raw) ?? []
  return y ? `${y.length === 2 ? `20${y}` : y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : ''
}

function journal(bill: XmlNode, chamber: Chamber, element: string, name: string): MnAction[] {
  const lines = all(child(child(bill, 'ACTIONS'), element), 'ACTION').map(n => {
    const [note, when] = [text(n, 'ACTION_DESCRIPTION'), text(n, 'ACTION_DATE')]
    const line = { text: text(n, 'ACTION_TEXT'), note, committee: text(n, 'COMMITTEE_NAME'), tally: text(n, 'ROLL_CALL'), chamber, date: /^\d{4}-\d{2}-\d{2}/.exec(when)?.[0] ?? '' }
    if (!line.text || (when && !line.date)) throw new Error(`Minnesota's ${name} has an action without words, or with a date this can't read: ${JSON.stringify([line.text, when])}`)
    // What the Governor does says when in the note. The few with a journal date too were entered a day or so later.
    const told = EXECUTIVE.test(line.text) ? dateIn(note) : ''
    if (told) {
      line.date = told
      line.note = clean(note.replace(DATE, ''))
    }
    return line
  })
  const first = lines.find(l => l.date)?.date
  if (lines.length > 0 && !first) throw new Error(`Minnesota's ${name} has no dated action`)
  let date = first!
  for (const l of lines) date = l.date ||= date
  return lines
}

const EXECUTIVE = /^(presented to governor|presentment date|governor|secretary of state|chapter number|line item veto)/i
const EFFECTIVE = /^effective date/i

/**
 * One measure's status record. Throws when it is another measure's, or lacks
 * what every one has: a description and an action with a date.
 */
export function readMnStatus(session: string, name: MnName, xml: string): MnBill {
  const bill = parseXml(xml).root
  const [year, type, number] = name.split('/')
  const { legislature, special } = parseMnSession(session)!
  const holds = `${text(bill, 'SESSION_NUMBER')}/${text(bill, 'SESSION_YEAR')}/${text(bill, 'SESSION_TYPE')}/${text(bill, 'FILE_TYPE')}/${text(bill, 'FILE_NUMBER')}`
  if (bill.name !== 'BILL' || holds !== `${legislature}/${year}/${special}/${type}/${number}`) throw new Error(`Minnesota's ${name} of ${session} holds ${holds}`)

  const own = mnOwnChamber(type)
  const order = [...CHAMBERS].sort(([a], [b]) => Number(b === own) - Number(a === own))
  const journals = { H: journal(bill, 'H', 'HOUSE', name), S: journal(bill, 'S', 'SENATE', name) }
  const title = text(bill, 'DESCRIPTION')
  if (!title || journals[own].length === 0) throw new Error(`Minnesota's ${name} of ${session} has no description or no action in its own chamber`)
  const other = (kind: string) => (text(bill, `${kind}_NUMBER`) ? `${text(bill, `${kind}_TYPE`)}${text(bill, `${kind}_NUMBER`)}` : '')
  return {
    session, year, type, number, title, journals,
    companion: other('COMPANION'),
    substitution: other('SUBSTITUTION'),
    // A record with no law has "None" here.
    law: /^\d+$/.test(text(bill, 'LAW_NUMBER')) ? `${text(bill, 'LAW_TYPE') || 'Chapter'} ${text(bill, 'LAW_NUMBER')}` : '',
    authors: order.flatMap(([chamber, element]) => all(child(child(bill, 'AUTHORS'), element), 'AUTHOR').map(n => ({ chamber, name: text(n, 'MEMBER_NAME') }))).filter(a => a.name),
    versions: all(child(bill, 'TEXT_VERSION_LIST'), 'DOCUMENT').map(n => {
      const v = { url: text(n, 'HTML_URI').replace(/^(?=www\.)/, 'https://'), date: text(n, 'DATE_INSERT').slice(0, 10), kind: text(n, 'DOCUMENT_TYPE'), engrossment: Number(text(n, 'DOCUMENT_ENGROSSMENT')) }
      if (!v.url.startsWith(`${MN_SITE}/bills/`) || !/^\d{4}-\d{2}-\d{2}$/.test(v.date)) throw new Error(`Minnesota's ${name} has a version without a link or date: ${JSON.stringify([v.url, v.date])}`)
      return v
    }).sort((a, b) => a.date.localeCompare(b.date)),
  }
}

// Status.

interface Step { status: number; date: string }
const oneChamber = (type: string) => type.endsWith('R')
const concurrent = (type: string) => type.endsWith('C')

const PASSED = /^(bill was passed|third reading passed|bill passed|adopted|resolution was adopted)/i

/**
 * How far one chamber has taken a measure it hasn't passed, or the line where
 * it passed. `at` is where in the journal that was.
 */
function inChamber(lines: readonly MnAction[]): { step: 'introduced' | 'committee' | 'floor' | 'defeated' | 'withdrawn' | 'postponed' | 'passed'; date: string; at: number } | null {
  if (lines.length === 0) return null
  let now: NonNullable<ReturnType<typeof inChamber>> = { step: 'introduced', date: lines[0].date, at: 0 }
  for (const [at, a] of lines.entries()) {
    const t = a.text
    const move = (step: typeof now.step) => { if (step !== now.step) now = { step, date: a.date, at } }
    if (PASSED.test(t)) return { step: 'passed', date: a.date, at }
    if (/^bill was not passed|failed to pass/i.test(t)) move('defeated')
    // A lost bill the chamber votes to reconsider is before it again.
    else if (now.step === 'defeated' && /^motion for reconsideration/i.test(t) && /^motion prevailed/i.test(lines[at + 1]?.text ?? '')) move('floor')
    else if (/indefinitely postponed/i.test(t)) move('postponed')
    else if (/returned to author|return bill to author, motion prevailed/i.test(t)) move('withdrawn')
    // A committee named by a motion that failed, or whose vote is the next line.
    else if (a.committee) {
      if (!/did not prevail/i.test(t) && (!/^motion to (re-?refer|recall)( and re-refer)?( to)?$/i.test(t) || /^motion prevailed/i.test(lines[at + 1]?.text ?? ''))) move('committee')
    } else if (/^(second reading|third reading|special order|comm(ittee)? report\W+(to (adopt|pass)|rule 45|subst)|taken from table|house rule 1\.\d+, placed on|placed on general orders)/i.test(t)) move('floor')
  }
  return now
}

/** The bill's status and the day it reached it. */
export function mnStatus(b: Pick<MnBill, 'type' | 'journals'>): Step {
  const own = b.journals[mnOwnChamber(b.type)]
  const second = b.journals[mnOwnChamber(b.type) === 'H' ? 'S' : 'H']
  const both = [...own, ...second]
  const last = (test: RegExp, lines: readonly MnAction[] = both): Step['date'] | null => lines.filter(a => test.test(a.text)).map(a => a.date).sort().pop() ?? null
  const step = (status: number, date: string): Step => ({ status, date })

  // What the Governor did, which both chambers' records have. A veto overridden is filed as a law after it.
  const filed = last(/^secretary of state/i)
  const vetoed = last(/^governor('s action)? veto/i)
  if (filed && (!vetoed || filed > vetoed)) return step(MN_STATUS.law, filed)
  if (vetoed) return step(MN_STATUS.vetoed, vetoed)
  const approved = last(/^governor('s action)? approval/i)
  if (approved) return step(MN_STATUS.approved, approved)
  const presented = last(/^(presented to governor|presentment date)/i)
  if (presented) return step(MN_STATUS.presented, presented)

  const first = inChamber(own)!
  const IN_FIRST = {
    introduced: MN_STATUS.introduced, committee: MN_STATUS.firstCommittee, floor: MN_STATUS.firstFloor, defeated: MN_STATUS.defeated,
    withdrawn: MN_STATUS.withdrawn, postponed: MN_STATUS.postponed, passed: oneChamber(b.type) ? MN_STATUS.adopted : MN_STATUS.passedFirst,
  }
  if (first.step !== 'passed' || oneChamber(b.type)) return step(IN_FIRST[first.step], first.date)

  // After it passed: what its own chamber says came back, and what was done about it.
  const since = own.slice(first.at + 1)
  const back = since.findIndex(a => /^returned from (senate|house)/i.test(a.text))
  if (back >= 0) {
    if (!/amendment/i.test(since[back].text)) return step(concurrent(b.type) ? MN_STATUS.adopted : MN_STATUS.passed, since[back].date)
    const after = since.slice(back)
    const concurred = after.find(a => /repassed as amended by the (senate|house)|^(senate|house) concurred/i.test(a.text))
    if (concurred) return step(concurrent(b.type) ? MN_STATUS.adopted : MN_STATUS.passed, concurred.date)
    const discharged = last(/conference committee discharged/i)
    if (discharged) return step(MN_STATUS.returned, since[back].date)
    // A conference's report goes to both chambers. A bill sent back to conference starts that over.
    const restarted = last(/^new conference committee|returned? .*to conference/i) ?? ''
    const adopted = (test: RegExp) => both.filter(a => test.test(a.text) && a.date >= restarted).map(a => a.date).sort().pop()
    const house = adopted(/^bill was repassed as amended by conference|^house adopted [hs]cc report and repassed/i)
    const senate = adopted(/^senate adopted (conference committee report, bill repassed|cc report and repassed)|^senate concurrence and repassage/i)
    if (house && senate) return step(MN_STATUS.passed, house > senate ? house : senate)
    const conferees = after.find(a => /conferees|conference committee|\bCC\b/i.test(a.text))
    return conferees ? step(MN_STATUS.conference, conferees.date) : step(MN_STATUS.returned, since[back].date)
  }

  const there = inChamber(second)
  if (!there || there.step === 'introduced') return step(MN_STATUS.passedFirst, first.date)
  const IN_SECOND = {
    committee: MN_STATUS.secondCommittee, floor: MN_STATUS.secondFloor, defeated: MN_STATUS.defeated, withdrawn: MN_STATUS.withdrawn, postponed: MN_STATUS.postponed,
    passed: MN_STATUS.returned,
  }
  return step(IN_SECOND[there.step], there.date)
}

// Names and links.

export const mnNumber = (r: Pick<MnBill, 'type' | 'number'>) => `${r.type}${r.number}`
/** A bill's key in provider_ids and provider_records: "0942025/HF129". */
export const mnNativeKey = (r: Pick<MnBill, 'session' | 'type' | 'number'>) => `${r.session}/${mnNumber(r)}`
export const mnName = (r: Pick<MnBill, 'year' | 'type' | 'number'>): MnName => `${r.year}/${r.type}/${r.number}`
export function mnBillUrl(r: Pick<MnBill, 'session' | 'year' | 'type' | 'number'>): string {
  const { legislature, special } = parseMnSession(r.session)!
  return `${MN_SITE}/bills/${legislature}/${r.year}/${special}/${r.type}/${r.number}/`
}

const BILL_TYPES: Readonly<Record<string, { type: string; typeId: string }>> = { F: { type: 'B', typeId: '1' }, R: { type: 'R', typeId: '2' }, C: { type: 'CR', typeId: '3' } }
export const mnBillType = (r: Pick<MnBill, 'type'>) => BILL_TYPES[r.type[1]]

// History.

/** A line as the bill page shows it: "Committee report, to adopt and re-refer to Health Finance and Policy". */
export function mnActionText(a: Pick<MnAction, 'text' | 'note' | 'committee' | 'tally'>): string {
  // What follows finishes the phrase ("referred to", "Author added", "Chapter number") or comments on it.
  let said = a.text
  if (a.committee) said += `${/(\bto|re-refer)$/i.test(a.text) ? ' ' : ': '}${a.committee}`
  if (a.note) said += `${/^[(a-z]/.test(a.note) || (!a.committee && FINISHED_BY_NOTE.test(a.text)) ? ' ' : ': '}${a.note}`
  return a.tally ? `${said} (${a.tally})` : said
}
const FINISHED_BY_NOTE = /(\bto|\bwith|added|stricken|\bfor|number|\bsee|see also|secretary of state)$/i

/**
 * Both journals as one history, by day, and by journal within one, the bill's
 * own chamber first. Each has the Governor's part, so it is taken from the
 * bill's own chamber. The effective date is an extra.
 */
export function mnHistory(b: Pick<MnBill, 'type' | 'journals'>): MnAction[] {
  const own = mnOwnChamber(b.type)
  const mine = b.journals[own].filter(a => !EFFECTIVE.test(a.text))
  const told = mine.some(a => EXECUTIVE.test(a.text))
  const theirs = b.journals[own === 'H' ? 'S' : 'H'].filter(a => !EFFECTIVE.test(a.text) && !(told && EXECUTIVE.test(a.text)))
  return [...mine, ...theirs].map((a, i) => ({ a, i })).sort((x, y) => x.a.date.localeCompare(y.a.date) || Number(EXECUTIVE.test(x.a.text)) - Number(EXECUTIVE.test(y.a.text)) || x.i - y.i).map(x => x.a)
}

/** The day the law takes effect, when the record names one. Most of the longer ones say "various dates". */
export function mnEffective(b: Pick<MnBill, 'journals'>): string | null {
  const dates = [...b.journals.S, ...b.journals.H].filter(a => EFFECTIVE.test(a.text)).map(a => a.note).filter(Boolean)
  const whole = dates.map(d => (new RegExp(`^${DATE.source}$`).test(d) ? dateIn(d) : '')).filter(Boolean)
  return whole[0] ?? null
}

/** "Chapter 92 of 2026": laws are numbered through a session, and cited by the year they were enacted. */
function mnAct(b: MnBill): string | null {
  const { status, date } = mnStatus(b)
  if (!b.law || (status !== MN_STATUS.law && status !== MN_STATUS.approved)) return null
  const { special } = parseMnSession(b.session)!
  return `${b.law} of ${date.slice(0, 4)}${special ? `, ${ordinal(special)} Special Session` : ''}`
}

const ordinal = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`

// Votes.

export interface MnVote { key: string; date: string; chamber: Chamber; desc: string; yea: number; nay: number; passed: boolean }

/**
 * The roll calls the journals have: the counts, without who voted which way.
 * A chamber's journal also has the other's votes on a conference report, which
 * are left to the other's own.
 */
export function mnVotes(b: Pick<MnBill, 'journals'>): MnVote[] {
  const votes: MnVote[] = []
  for (const [chamber] of CHAMBERS) {
    const lines = b.journals[chamber].filter(a => !/^\(|^effective/i.test(a.text))
    let before: MnVote | undefined
    lines.forEach((a, i) => {
      const [, yea, nay] = /^(\d+)-(\d+)$/.exec(a.tally) ?? []
      if (!nay || new RegExp(`^${chamber === 'H' ? 'senate' : 'house'} `, 'i').test(a.text)) return
      // The Senate gives one vote twice: on a conference's report, and on the bill it amends.
      if (before && before.date === a.date && before.yea === Number(yea) && before.nay === Number(nay) && /^third reading/i.test(a.text)) return
      // "Motion prevailed" is on the motion in the line before.
      const motion = /^motion (prevailed|did not prevail)$/i.test(a.text) && lines[i - 1]?.date === a.date && /^motion (to|for) /i.test(lines[i - 1].text) ? lines[i - 1] : null
      const said = mnActionText({ ...a, tally: '' })
      const nth = votes.filter(v => v.chamber === chamber && v.date === a.date).length + 1
      before = {
        key: `${a.date}/${chamber}/${nth}`, date: a.date, chamber, yea: Number(yea), nay: Number(nay),
        desc: motion ? `${mnActionText({ ...motion, tally: '' })}: ${said[0].toLowerCase()}${said.slice(1)}` : said,
        passed: !/not passed|failed|did not prevail/i.test(a.text),
      }
      votes.push(before)
    })
  }
  return votes.sort((a, b) => a.date.localeCompare(b.date))
}

// What central stores between passes.

export async function mnRecord(b: MnBill): Promise<MnRecord> {
  const { status, date } = mnStatus(b)
  const history = mnHistory(b)
  const last = history[history.length - 1]
  return {
    session: b.session, year: b.year, type: b.type, number: b.number, title: b.title,
    status, statusDate: date, lastAction: mnActionText(last), lastActionDate: last.date, digest: await sha256Hex(JSON.stringify(b)),
  }
}

/** The record's hash, the change signal. */
export const mnRecordHash = (r: MnRecord): Promise<string> => sha256Hex(JSON.stringify(r))

export function toMnMasterListEntry(r: MnRecord, billId: number, hash: string): SyncEntry {
  return {
    bill_id: billId,
    number: mnNumber(r),
    change_hash: hash,
    title: r.title,
    description: r.title,
    status: r.status,
    status_date: r.statusDate,
    last_action: r.lastAction,
    last_action_date: r.lastActionDate,
    state_link: mnBillUrl(r),
    bill_type: mnBillType(r).type,
  }
}

// Texts.

function versionType(v: MnVersion): { type: string; type_id: number } {
  if (v.kind === 'ccr') return { type: 'Conference Committee Report', type_id: 3 }
  if (v.kind === 'ue') return { type: `${ordinal(v.engrossment)} Unofficial Engrossment`, type_id: 4 }
  return v.engrossment > 0 ? { type: `${ordinal(v.engrossment)} Engrossment`, type_id: 4 } : { type: 'Introduced', type_id: 1 }
}

// Ids.

/** The record names an author by surname, which can be someone else's in another session, so a person's key has the session. */
const personKey = (b: Pick<MnBill, 'session'>, a: { chamber: Chamber; name: string }) => `${b.session}/${a.chamber}/${a.name.toLowerCase()}`
const committeeKey = (a: Pick<MnAction, 'chamber' | 'committee'>) => `${a.chamber}/${a.committee.toLowerCase()}`
const docKey = (v: MnVersion) => v.url.slice(`${MN_SITE}/bills/`.length)
const relatedBills = (b: MnBill): { type: string; number: string }[] => {
  const related = [{ type: 'Companion', number: b.companion }, { type: 'Substituted', number: b.substitution }].filter(r => r.number && r.number !== mnNumber(b))
  // A bill's companion is usually the one substituted for it, and is listed once.
  return related.filter((r, i) => related.findIndex(o => o.number === r.number) === i)
}
const referrals = (b: MnBill) => mnHistory(b).filter(a => a.committee && !/did not prevail|^motion to/i.test(a.text))

/** Every id buildMnBill asks MnIds for, by kind. */
export function mnIdKeys(b: MnBill): { people: string[]; docs: string[]; committees: string[]; rollCalls: string[]; bills: string[] } {
  return {
    people: [...new Set(b.authors.map(a => personKey(b, a)))],
    docs: [...new Set(b.versions.map(docKey))],
    committees: [...new Set(referrals(b).map(committeeKey))],
    rollCalls: mnVotes(b).map(v => `${mnNativeKey(b)}/${v.key}`),
    bills: relatedBills(b).map(r => `${b.session}/${r.number}`),
  }
}

export interface MnIds {
  person(key: string): number
  doc(key: string): number
  committee(key: string): number
  rollCall(key: string): number
  bill(key: string): number
}

export interface MnSessionRow { session_id: number; session_name: string; year_start: number; year_end: number }

const MAJOR = /^(introduc|bill was|bill repassed|third reading (passed|repassed|failed)|adopted|resolution was|committee report|comm report|referred to|received from|returned from|presented|presentment|governor|secretary of state|chapter)|re-?refer|conference|concur|indefinitely postponed|substituted|veto|returned to/i
const ROLES: Readonly<Record<Chamber, { role: string; role_id: number }>> = { H: { role: 'Rep', role_id: 1 }, S: { role: 'Sen', role_id: 2 } }

export async function buildMnBill(b: MnBill, billId: number, hash: string, session: MnSessionRow, ids: MnIds): Promise<CentralMeasure> {
  const { status, date: statusDate } = mnStatus(b)
  const type = mnBillType(b)
  const own = mnOwnChamber(b.type)
  const other: Chamber = own === 'H' ? 'S' : 'H'
  const sent = referrals(b).map(a => ({ date: a.date, committee_id: ids.committee(committeeKey(a)), chamber: a.chamber, chamber_id: 0, name: a.committee }))
  const holder = status === MN_STATUS.firstCommittee ? own : status === MN_STATUS.secondCommittee ? other : null
  const last = sent.filter(r => r.chamber === holder).pop()
  const held = last ? { committee_id: last.committee_id, chamber: last.chamber, chamber_id: 0, name: last.name } : null
  const inSecond = status >= MN_STATUS.passedFirst && status <= MN_STATUS.secondFloor
  const seen = new Set<string>()

  return {
    bill_id: billId,
    bill_number: mnNumber(b),
    title: b.title,
    description: b.title,
    state: MN_STATE,
    state_id: MN_STATE_ID,
    change_hash: hash,
    status,
    status_date: statusDate,
    bill_type: type.type,
    bill_type_id: type.typeId,
    body: own,
    body_id: 0,
    current_body: inSecond ? other : own,
    current_body_id: 0,
    url: '',
    state_link: mnBillUrl(b),
    pending_committee_id: held?.committee_id ?? 0,
    session_id: session.session_id,
    session,
    committee: held,
    referrals: sent,
    progress: [],
    sponsors: b.authors.filter(a => !seen.has(personKey(b, a)) && seen.add(personKey(b, a))).map((a, i) => ({
      people_id: ids.person(personKey(b, a)), name: a.name, party: '', district: '', ...ROLES[a.chamber],
      sponsor_type_id: i === 0 ? 1 : 2, sponsor_order: i + 1,
    })),
    history: mnHistory(b).map(a => ({ date: a.date, action: mnActionText(a), chamber: a.chamber, chamber_id: 0, importance: MAJOR.test(a.text) ? 1 : 2 })),
    sasts: relatedBills(b).map(r => ({ type_id: 0, type: r.type, sast_bill_number: r.number, sast_bill_id: ids.bill(`${b.session}/${r.number}`) })),
    // The records have no subjects.
    subjects: [],
    votes: mnVotes(b).map(v => ({
      roll_call_id: ids.rollCall(`${mnNativeKey(b)}/${v.key}`), date: v.date, desc: v.desc, yea: v.yea, nay: v.nay, nv: 0, absent: 0,
      total: v.yea + v.nay, passed: v.passed ? 1 : 0, chamber: v.chamber, chamber_id: 0, url: '', state_link: '',
    })),
    texts: await Promise.all(b.versions.map(async v => ({
      doc_id: ids.doc(docKey(v)), date: v.date, ...versionType(v),
      mime: 'text/html', mime_id: 1, url: '', state_link: v.url,
      // The record has no checksum. The hash names the version and the day it was posted, so one posted again is read again.
      text_size: 0, text_hash: await sha256Hex(`mnleg-doc:${docKey(v)}:${v.date}`),
      alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
    }))),
    // No `calendar`: the records say nothing about hearings, so they are no evidence that there are none.
    amendments: [],
    supplements: [],
    extras: { act: mnAct(b), effective: mnEffective(b) },
  }
}
