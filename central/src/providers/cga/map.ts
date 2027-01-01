import { httpUrl, sha256Hex, type CentralMeasure, type SyncEntry } from '../sdk'
import { CGA_SITE, type CtFile, type CtRow } from './client'
import { CGA_STATUS_BASE } from './vocabulary'

/**
 * Pure mapping from the General Assembly's files (client.ts) to the shapes the
 * central pipeline ingests. No I/O: ids come in through `CtIds`, allocated by
 * the caller.
 */

export const CT_STATE = 'CT'
/** The state_id central already uses for Connecticut, so these rows look like CT rows everywhere. */
export const CT_STATE_ID = 7

/** Connecticut's status codes (vocabulary.ts), named for the step. */
export const CT_STATUS = {
  introduced: CGA_STATUS_BASE + 1,
  inCommittee: CGA_STATUS_BASE + 2,
  reported: CGA_STATUS_BASE + 3,
  passedHouse: CGA_STATUS_BASE + 4,
  passedSenate: CGA_STATUS_BASE + 5,
  concurrence: CGA_STATUS_BASE + 6,
  passedBoth: CGA_STATUS_BASE + 7,
  sent: CGA_STATUS_BASE + 8,
  rejected: CGA_STATUS_BASE + 9,
  vetoed: CGA_STATUS_BASE + 10,
  adopted: CGA_STATUS_BASE + 11,
  signed: CGA_STATUS_BASE + 12,
  unsigned: CGA_STATUS_BASE + 13,
} as const

export type Chamber = 'H' | 'S'

export interface CtAction { date: string; code: string; qual1: string; qual2: string }
/** A sponsor: a legislator, a committee, or the Governor. */
export interface CtSponsor {
  /** "S05", "101", "JUD", or "GOV". */
  code: string
  name: string
  last?: string
  first?: string
  party?: string
  url?: string
  primary: boolean
}
export interface CtText { revision: string; name: string }

/** One bill or resolution, reduced to what the mapping reads. This is what central stores. */
export interface CtRecord {
  year: string
  /** "HB05001", "SJ00011". */
  number: string
  title: string
  purpose: string
  filed: string
  lco: string
  act: { kind: 'PA' | 'SA'; number: number } | null
  /** Oldest first. */
  actions: CtAction[]
  texts: CtText[]
  sponsors: CtSponsor[]
  referrals: { date: string; code: string }[]
  /** The name of every committee the record's actions, texts, and referrals mention, by code. */
  committees: Record<string, string>
  subjects: string[]
}

/** A legislator, as a sponsor shows them. `since` is the day this one was first seen in the seat, or "" for whoever held it when the session was first read. */
export interface CtMember { seat: string; first: string; last: string; name: string; party: string; url: string; since: string }

// Reading rows.

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()
const day = (s: string) => /^\d{4}-\d{2}-\d{2}/.exec(s)?.[0] ?? ''

/** Who holds each seat, from the list of legislators. The rest of what it says of them is never read. */
export function toCtMembers(rows: readonly CtRow[]): Omit<CtMember, 'since'>[] {
  const out = rows.map(r => {
    const [first, middle, last, suffix] = [r['first name'], r['middle initial'], r['last name'], r.suffix].map(tidy)
    const district = tidy(r.dist)
    return {
      seat: tidy(r['office code']) === 'S' ? `S${district.slice(-2)}` : district,
      first, last, name: [first, middle && (middle.length === 1 ? `${middle}.` : middle), last, suffix].filter(Boolean).join(' '),
      party: tidy(r.party).charAt(0).toUpperCase(), url: tidy(r.URL),
    }
  }).filter(m => m.last !== '')
  if (new Set(out.map(m => m.seat)).size !== out.length) throw new Error('Connecticut lists two legislators for one seat')
  return out
}

/** More seats than special elections fill at once, of 187. */
const NEW_TERM_SEATS = 12

/**
 * The members a session has had, with those just listed added. A seat that
 * changes hands keeps its earlier member, so a bill filed before the change
 * stays theirs. Many seats changing at once is a new legislature, whose list
 * came later than its first bills, so it replaces the old one.
 */
export function mergeMembers(kept: readonly CtMember[], listed: readonly Omit<CtMember, 'since'>[], today: string): CtMember[] {
  const moved = listed.filter(m => !kept.some(k => k.seat === m.seat && k.last === m.last && k.first === m.first))
  if (moved.length > NEW_TERM_SEATS) return listed.map(m => ({ ...m, since: '' }))
  const out = [...kept]
  for (const m of listed) {
    const at = out.map(k => k.seat).lastIndexOf(m.seat)
    const held = out[at]
    if (held && held.last === m.last && held.first === m.first) out[at] = { ...m, since: held.since }
    else out.push({ ...m, since: today })
  }
  return out
}

/** Whoever held the seat on the day the bill was filed. */
const memberOn = (members: readonly CtMember[], seat: string, filed: string) =>
  members.filter(m => m.seat === seat && m.since <= filed).pop() ?? members.find(m => m.seat === seat)

/**
 * A session's records, from its files. Rows are put in order here, so the
 * order they came in changes nothing.
 *
 * Throws when a bill's number isn't one of theirs or appears twice, when a
 * bill has no title, or when there are bills and no history.
 */
export function toCtRecords(year: string, files: Record<Exclude<CtFile, 'LegislatorDatabase'>, readonly CtRow[]>, members: readonly CtMember[]): CtRecord[] {
  const bills = files.bill_info.filter(r => r.sess_year === year)
  const by = (rows: readonly CtRow[]) => {
    const out = new Map<string, CtRow[]>()
    for (const r of rows) {
      if (r.sess_year !== undefined && r.sess_year !== year) continue
      const list = out.get(r.bill_num)
      if (list) list.push(r)
      else out.set(r.bill_num, [r])
    }
    return out
  }
  const history = by(files.bill_history)
  if (bills.length > 0 && history.size === 0) throw new Error('Connecticut lists bills and no history')
  const [texts, referrals, introducers, subjects] = [files.bill_description, files.comm_ref, files.introducer, files.subject].map(by)
  const names = new Map(files.committee.map((r): [string, string] => [tidy(r.comm_code), tidy(r.comm_name)]).filter(([code]) => code !== ''))
  const seen = new Set<string>()

  return bills.map((r): CtRecord => {
    const number = tidy(r.bill_num)
    const title = tidy(r.bill_title)
    if (!/^[HS][BJR]\d{5}$/.test(number) || !title) throw new Error(`Connecticut has a bill without a number or title: ${JSON.stringify([number, title])}`)
    if (seen.has(number)) throw new Error(`Connecticut lists ${number} twice`)
    seen.add(number)
    const filed = day(r.filed_date)
    const act = Number(r.pasa_num)

    const actions = (history.get(number) ?? [])
      .map(a => ({ order: Number(a.sort_order), date: day(a.act_date), code: tidy(a.act_desc), qual1: tidy(a.qual1), qual2: tidy(a.qual2) }))
      .filter(a => a.date !== '' && a.code !== '')
      .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order || a.code.localeCompare(b.code))
      .map(({ order: _, ...a }) => a)
    const bill = {
      texts: (texts.get(number) ?? []).map(t => ({ revision: tidy(t.revision), name: tidy(t.description) })).sort((a, b) => a.revision.localeCompare(b.revision)),
      referrals: (referrals.get(number) ?? []).map(c => ({ date: day(c.comm_ref_dt), code: tidy(c.comm_code) })).filter(c => c.code !== '')
        .sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code)),
    }
    const mentioned = [...actions.map(a => a.qual1), ...bill.texts.map(t => t.name.split(' ')[0]), ...bill.referrals.map(c => c.code)]
    return {
      year,
      number,
      title,
      purpose: tidy(r.stmt_purp),
      filed: filed || (actions[0]?.date ?? ''),
      lco: tidy(r.lco_num),
      // "0" is a bill with no act yet.
      act: act > 0 ? { kind: r.pasa_type === 'S' ? 'SA' : 'PA', number: act } : null,
      actions,
      ...bill,
      sponsors: (introducers.get(number) ?? [])
        .map(i => ({ code: tidy(i.intro_code), primary: tidy(i.intro_type) === 'I', order: Number(i.sort_order) }))
        .sort((a, b) => a.order - b.order || a.code.localeCompare(b.code))
        .map(({ code, primary }): CtSponsor => {
          const m = memberOn(members, code, filed)
          if (m) return { code, primary, name: m.name, first: m.first, last: m.last, party: m.party, url: m.url }
          return { code, primary, name: code === 'GOV' ? 'Governor' : names.get(code) ?? code }
        }),
      committees: Object.fromEntries([...new Set(mentioned)].sort().filter(code => names.has(code)).map(code => [code, names.get(code)!])),
      subjects: [...new Set((subjects.get(number) ?? []).map(s => tidy(s.subj_desc)).filter(Boolean))].sort(),
    }
  })
}

// Actions.

/** "Judiciary Committee" → "Judiciary", "Joint Committee on Legislative Management" → "Legislative Management". */
export const ctCommitteeName = (name: string) => name.replace(/^(?:Joint )?Committee on /, '').replace(/ Committee$/, '')
const committeeOf = (r: Pick<CtRecord, 'committees'>, code: string) => (Object.hasOwn(r.committees, code) ? ctCommitteeName(r.committees[code]) : null)

/** The clerks' abbreviations, spelled out. Longest first where one holds another. */
const SPELLED: readonly [RegExp, string][] = [
  [/\bPASSED, (?=(?:HOUSE|HO\.|SEN\.) AMEND)/g, 'PASSED AS AMENDED BY '],
  [/\bFAV\. RPT\./g, 'FAVORABLE REPORT'], [/\bFAV\. CHG\. OF REF\./g, 'FAVORABLE CHANGE OF REFERENCE'], [/\bCHG\. (?:OF )?REF\./g, 'CHANGE OF REFERENCE'],
  [/\bREF\./g, 'REFERRED'], [/\bTAB\. FOR CAL\./g, 'TABLED FOR THE CALENDAR'], [/\bTABLED (?:FOR )?CAL\./g, 'TABLED FOR THE CALENDAR'],
  [/\bTABLED FOR HOUSE CALENDAR\b/g, 'TABLED FOR THE CALENDAR, HOUSE'], [/\bFOOT OF CAL\./g, 'FOOT OF THE CALENDAR'],
  [/\bRPTD\./g, 'REPORTED'], [/\bREJ\./g, 'REJECTED'], [/\bTRANS\./g, 'TRANSMITTED '], [/\bCOMM\./g, 'COMMITTEE'],
  [/\bAMEND(?:\.|MENT) SCH\./g, 'AMENDMENT SCHEDULE'], [/\bSEN\./g, 'SENATE'], [/\bHO\.(?=\s|$)/g, 'HOUSE'], [/\bGOV\./g, 'GOVERNOR'], [/\bNO\./g, 'NUMBER'],
  [/\bLCO\b/g, 'LEGISLATIVE COMMISSIONERS\' OFFICE'],
  [/\bOLR, OFA\b/g, 'OFFICE OF LEGISLATIVE RESEARCH AND OFFICE OF FISCAL ANALYSIS'],
]
const SMALL = /^(?:a|an|and|as|at|by|for|from|in|of|on|or|the|to|with)$/

/** "FAVORABLE REPORT, TABLED" → "Favorable Report, Tabled". Words in `keep` stay as they are there. */
function titleCase(s: string, keep: ReadonlySet<string> = new Set()): string {
  let first = true
  return s.replace(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu, word => {
    const start = first
    first = false
    if (keep.has(word) || /\d/.test(word) || /^(?:II|III|IV|VI|VII|VIII|IX|XI|XII)$/.test(word)) return word
    const low = word.toLowerCase()
    return !start && SMALL.test(low) ? low : low.replace(/^(?:o['’](?=\p{L}{2}))?\p{L}/u, c => c.toUpperCase())
  })
}

/** An action as the bill page shows it, with the abbreviations spelled out and the committee, date, or number it carries. */
export function ctActionText(r: Pick<CtRecord, 'committees'>, a: CtAction): string {
  let code = a.code
  for (const [short, long] of SPELLED) code = code.replace(short, long)
  let said = titleCase(tidy(code).replace(/ ?\/ ?/g, ' / ').replace(/,(?=\S)/g, ', ')).replace(/[\s:]+$/, '')
  const committee = committeeOf(r, a.qual1)
  if (committee) return `${said}${/ (?:on|to)$/i.test(said) ? '' : ','} ${committee}`
  // "RULES SUSPENDED" and the like carry nothing more. An action that ends in "on" with an unknown committee keeps its code.
  if (/^\d{4}$/.test(a.qual1) && /HEARING|FILED/i.test(a.code)) said += ` ${a.qual1.slice(0, 2)}/${a.qual1.slice(2)}`
  else if (a.qual1 === 'JF' || a.qual1 === 'JFS') said += `, Joint Favorable${a.qual1 === 'JFS' ? ' Substitute' : ''}`
  else if (/OLR, OFA/.test(a.code) && a.qual1) return `${said} (${tidy(`${a.qual1} ${a.qual2}`)})`
  else if (a.qual1) said += ` ${a.qual1}`
  if (!a.qual2) return said
  return /^\d+$/.test(a.qual2) && /AMEND/.test(a.code) ? `${said} (LCO ${a.qual2})` : `${said} ${a.qual2}`
}

/** The house that took an action, where the action says: "HOUSE PASSED", "SEN. ADOPTED HO. AMEND. SCH.", "ADOPTED, SENATE", "REF. BY HOUSE TO COMMITTEE ON". */
export function ctChamber(code: string): Chamber | '' {
  const m = /^(HOUSE|SEN(?:ATE\b|\.))/i.exec(code) ?? /\b(HOUSE|SEN(?:ATE\b|\.)) (?:TO|COMM)/i.exec(code)
    ?? /(?:, |\bCAL\. |FOR )(HOUSE|HO\.|SEN(?:ATE\b|\.))(?: CALENDAR)?$/i.exec(code)
  return m ? (/^H/i.test(m[1]) ? 'H' : 'S') : ''
}

// Status.

const house = (r: Pick<CtRecord, 'number'>) => r.number[0] as Chamber
/** Whether one house finishes it: a resolution numbered HR or SR. */
const isOneHouse = (r: Pick<CtRecord, 'number'>) => r.number[1] === 'R'

/** The bill's status, and the day of the action that gave it: what each action in turn makes of the one before. */
export function ctStatus(r: Pick<CtRecord, 'number' | 'actions'>): { status: number; date: string } {
  let status: number = CT_STATUS.introduced
  let date = ''
  const passed = new Set<Chamber>()
  const become = (next: number, a: CtAction) => { if (next !== status) { status = next; date = a.date } }
  const inOneHouse = (h: Chamber) => (h === 'H' ? CT_STATUS.passedHouse : CT_STATUS.passedSenate)

  for (const a of r.actions) {
    const c = a.code.toUpperCase()
    const by = ctChamber(c)
    const done = status >= CT_STATUS.vetoed
    if (/^SIGNED BY GOVERNOR/.test(c)) become(CT_STATUS.signed, a)
    else if (/WITHOUT .*SIGNATURE/.test(c)) become(CT_STATUS.unsigned, a)
    // The Governor can veto a line and sign the rest.
    else if (/VETOED/.test(c) && !/^LINE ITEM/.test(c)) become(CT_STATUS.vetoed, a)
    else if (done) continue
    else if (/TRANSMITTED (?:BY SECRETARY OF THE STATE )?TO (?:THE )?GOV|TRANSMITTAL TO THE GOV/.test(c)) become(CT_STATUS.sent, a)
    else if (status === CT_STATUS.sent) continue
    else if (/IN CONCURRENCE/.test(c)) become(isOneHouse(r) || r.number[1] === 'J' ? CT_STATUS.adopted : CT_STATUS.passedBoth, a)
    else if (/^(?:PUBLIC|SPECIAL) ACT\b/.test(c)) become(CT_STATUS.passedBoth, a)
    else if (/^(?:HOUSE|SENATE|SEN\.) PASSED\b|^ADOPTED, (?:HOUSE|SENATE)$/.test(c)) {
      passed.add(by as Chamber)
      if (isOneHouse(r)) become(CT_STATUS.adopted, a)
      // A second house that agrees says "in concurrence" next. Until it does, the first house's passage stands.
      else if (passed.size === 1) become(inOneHouse(by as Chamber), a)
    } else if (/DISAGREEING ACTION/.test(c)) become(CT_STATUS.concurrence, a)
    else if (/^REJECTED, (?:HOUSE|SENATE)$|^(?:HOUSE|SENATE|SEN\.) (?:REJECTED|REJ\.|DEFEATED)$/.test(c)) become(CT_STATUS.rejected, a)
    else if (/^(?:HOUSE|SENATE) RECONSIDERED/.test(c)) {
      passed.delete(by as Chamber)
      const [left] = passed
      become(left ? inOneHouse(left) : CT_STATUS.reported, a)
    } else if (passed.size > 0) continue
    else if (/\b(?:REF\.|REFERRED|RECOMMITTED|TRANSMITTAL) .*\bCOMM|FAV\. CHG\. OF REF|CHG\. REF|RECOMMITTED TO/.test(c)) become(CT_STATUS.inCommittee, a)
    else if (/FAV\. RPT|TABLED FOR HOUSE CALENDAR|CALENDAR NUMBER|^FILE NO/.test(c)) become(CT_STATUS.reported, a)
  }
  return { status, date: date || r.actions[0]?.date || '' }
}

// Names and links.

/** The number as links write it: "HB-05001". */
const dashed = (number: string) => `${number.slice(0, 2)}-${number.slice(2)}`

/**
 * The title, which the files give in capitals. A word the statement of
 * purpose writes in capitals too, such as "DNA", keeps them.
 */
export function ctTitle(r: Pick<CtRecord, 'title' | 'purpose'>): string {
  if (/[a-z]/.test(r.title)) return r.title
  return titleCase(r.title, new Set(r.purpose.match(/\b[A-Z][A-Z0-9]+\b/g) ?? []))
}

export function ctBillType(r: Pick<CtRecord, 'number'>): { type: string; typeId: string } {
  if (r.number[1] === 'B') return { type: 'B', typeId: '1' }
  return r.number[1] === 'J' ? { type: 'JR', typeId: '3' } : { type: 'R', typeId: '2' }
}

/** The bill's page. */
export const ctBillUrl = (r: Pick<CtRecord, 'number' | 'year'>) =>
  `${CGA_SITE}/asp/cgabillstatus/cgabillstatus.asp?selBillType=Bill&bill_num=${r.number}&which_year=${r.year}`

/** A bill's key in provider_ids and provider_records: "2026/HB05001". */
export const ctNativeKey = (r: Pick<CtRecord, 'number' | 'year'>) => `${r.year}/${r.number}`

interface Text { key: string; type: string; typeId: number; date: string; url: string }

/** Its printed versions, oldest first: as filed, as each committee sent it on, and the act it became. */
export function ctTexts(r: CtRecord): Text[] {
  const own = house(r)
  // Every version after the first comes from a committee's vote, or from a committee drafting it, in order.
  const made = r.actions.filter(a => /^(?:Joint|House|Senate) Favorable|^DRAFTED BY COMMITTEE/i.test(a.code)).map(a => a.date)
  const out = r.texts.map((t, i): Text => {
    const [first, ...rest] = t.name.split(' ')
    const committee = committeeOf(r, first)
    return {
      key: t.revision, type: i === 0 ? 'Introduced' : committee ? `${committee}: ${rest.join(' ')}` : t.name, typeId: i === 0 ? 1 : 2,
      date: (i === 0 ? r.filed : made[i - 1]) || r.filed,
      url: `${CGA_SITE}/${r.year}/TOB/${own}/PDF/${r.year}${dashed(r.number)}-${t.revision}-${own}B.PDF`,
    }
  })
  if (r.act) {
    const { kind, number } = r.act
    out.push({
      key: `${kind}${number}`, type: kind === 'PA' ? 'Public Act' : 'Special Act', typeId: 6,
      date: r.actions.filter(a => /^(?:PUBLIC|SPECIAL) ACT$/i.test(a.code)).pop()?.date ?? r.actions[r.actions.length - 1]?.date ?? r.filed,
      url: `${CGA_SITE}/${r.year}/ACT/${kind}/PDF/${r.year}${kind}-${String(number).padStart(5, '0')}-R00${dashed(r.number)}-${kind}.PDF`,
    })
  }
  return out
}

interface Note { key: string; type: string; typeId: number; date: string; title: string; url: string }

/** The fiscal note and bill analysis printed with each of its file copies. */
export function ctNotes(r: CtRecord): Note[] {
  const copies = r.actions.filter(a => a.code === 'FILE NO.' && /^\d+$/.test(a.qual1))
  return copies.flatMap(({ date, qual1 }, i) => ([['FN', 'Fiscal Note', 1], ['BA', 'Analysis', 2]] as const).map(([kind, type, typeId]) => ({
    key: `${kind}/${qual1}`, type, typeId, date, title: `${type}, File ${qual1}`,
    url: `${CGA_SITE}/${r.year}/${kind}/PDF/${r.year}${dashed(r.number)}-R${String(i).padStart(2, '0')}${qual1.padStart(4, '0')}-${kind}.PDF`,
  })))
}

interface Amendment { key: string; house: Chamber; schedule: string; lco: string; date: string; adopted: boolean }

/** The amendments each house took up, by the schedule letter it gave them. */
export function ctAmendments(r: CtRecord): Amendment[] {
  const out = new Map<string, Amendment>()
  for (const a of r.actions) {
    const m = /^(?:HOUSE|SEN(?:ATE|\.)) +(ADOPTED|REJECTED|REJ\.|DESIGNATED) +(HOUSE|HO\.|SEN(?:ATE|\.)) AMEND\. SCH\.$/i.exec(a.code)
      ?? /^(AMENDMENT WITHDRAWN),? +(HOUSE|SEN(?:ATE|\.)) AMEND(?:\.|MENT) SCH\.$/i.exec(a.code)
    if (!m) continue
    const from: Chamber = /^H/i.test(m[2]) ? 'H' : 'S'
    for (const schedule of a.qual1.split(',').map(s => s.trim()).filter(s => /^[A-Z]{1,2}$/.test(s))) {
      const key = `${from}/${schedule}`
      const it = out.get(key) ?? { key, house: from, schedule, lco: '', date: a.date, adopted: false }
      if (/^\d+$/.test(a.qual2) && !it.lco) it.lco = a.qual2
      // Only its own house's vote is its adoption. The other house votes on it again.
      if (ctChamber(a.code) === from && /^ADOPTED$/i.test(m[1])) it.adopted = true
      out.set(key, it)
    }
  }
  return [...out.values()]
}

/** "PUBLIC HEARING 0313", said on the 9th of March, is on the 13th of March of the session's year. */
export function ctHearings(r: CtRecord): { date: string; committee: string | null }[] {
  const out = new Map<string, { date: string; committee: string | null }>()
  let last: string | null = null
  for (const a of r.actions) {
    if (/\bREF|TRANSMITTAL TO COMM|CHANGE OF REFERENCE/i.test(a.code)) last = committeeOf(r, a.qual1) ?? last
    const on = a.code === 'PUBLIC HEARING' && /^(0[1-9]|1[0-2])([0-3]\d)$/.exec(a.qual1)
    if (on) out.set(`${r.year}-${on[1]}-${on[2]}`, { date: `${r.year}-${on[1]}-${on[2]}`, committee: last })
  }
  return [...out.values()]
}

// Ids.

/** A legislator's native key: the seat and last name, so a seat's next holder is someone else. A committee's or the Governor's is its code. */
const personKey = (s: CtSponsor) => (s.last ? `${s.code}/${s.last.toLowerCase()}` : s.code)
const textKey = (r: CtRecord, key: string) => `${ctNativeKey(r)}/${key}`

/** Every native key a bill needs a central id for. */
export function ctIdKeys(r: CtRecord): { people: string[]; docs: string[]; committees: string[]; subjects: string[] } {
  return {
    people: [...new Set(r.sponsors.map(personKey))],
    docs: [...ctTexts(r), ...ctNotes(r), ...ctAmendments(r)].map(d => textKey(r, d.key)),
    committees: [...new Set(r.referrals.map(c => c.code))],
    subjects: r.subjects.map(s => s.toLowerCase()),
  }
}

export interface CtIds {
  person: (key: string) => number
  doc: (key: string) => number
  committee: (key: string) => number
  subject: (key: string) => number
}

// The measure.

export const ctRecordHash = (r: CtRecord): Promise<string> => sha256Hex(JSON.stringify(r))

export function toCtMasterListEntry(r: CtRecord, billId: number, hash: string): SyncEntry {
  const last = r.actions[r.actions.length - 1]
  const { status, date } = ctStatus(r)
  return {
    bill_id: billId,
    number: r.number,
    change_hash: hash,
    title: ctTitle(r),
    description: r.purpose || ctTitle(r),
    status,
    status_date: date || undefined,
    last_action: last && ctActionText(r, last),
    last_action_date: last?.date,
    state_link: ctBillUrl(r),
    bill_type: ctBillType(r).type,
  }
}

export interface CtSession { session_id: number; session_name: string; year_start: number; year_end: number }

const MAJOR = /^(?:REF\. TO JOINT|NOMINATION REFERRED|Joint Favorable|House Favorable|Senate Favorable|(?:HOUSE|SENATE|SEN\.) PASSED|ADOPTED,|PUBLIC ACT|SPECIAL ACT|SIGNED)|IN CONCURRENCE|VETO|SIGNATURE|TO GOVERNOR/i

export async function buildCtBill(r: CtRecord, billId: number, hash: string, session: CtSession, ids: CtIds): Promise<CentralMeasure> {
  const type = ctBillType(r)
  const { status, date } = ctStatus(r)
  // The standing committees are joint, each with members of both houses.
  const committee = (code: string) => ({ committee_id: ids.committee(code), chamber: 'J', chamber_id: 0, name: committeeOf(r, code) ?? code })
  const held = status === CT_STATUS.inCommittee && r.referrals.length > 0 ? committee(r.referrals[r.referrals.length - 1].code) : null
  const act = r.act && `${r.act.kind === 'PA' ? 'Public' : 'Special'} Act ${r.year.slice(2)}-${r.act.number}`

  return {
    bill_id: billId,
    bill_number: r.number,
    title: ctTitle(r),
    description: r.purpose || ctTitle(r),
    state: CT_STATE,
    state_id: CT_STATE_ID,
    change_hash: hash,
    status,
    status_date: date,
    bill_type: type.type,
    bill_type_id: type.typeId,
    body: house(r),
    body_id: 0,
    current_body: r.actions.reduce<string>((at, a) => ctChamber(a.code) || at, house(r)),
    current_body_id: 0,
    url: '',
    state_link: ctBillUrl(r),
    pending_committee_id: held?.committee_id ?? 0,
    session_id: session.session_id,
    session,
    committee: held,
    referrals: r.referrals.map(c => ({ date: c.date, ...committee(c.code) })),
    progress: [],
    sponsors: r.sponsors.map((s, i) => {
      const biography = httpUrl(s.url)
      return {
        people_id: ids.person(personKey(s)), name: s.name, party: s.party ?? '',
        ...(s.last === undefined
          ? { role: s.code === 'GOV' ? 'Governor' : 'Joint Committee', role_id: 3, district: '' }
          : {
              role: s.code[0] === 'S' ? 'Sen' : 'Rep', role_id: s.code[0] === 'S' ? 2 : 1,
              district: s.code[0] === 'S' ? `SD-${s.code.slice(1).padStart(3, '0')}` : `HD-${s.code}`,
              first_name: s.first, last_name: s.last, ...(biography ? { bio: { social: { biography } } } : {}),
            }),
        sponsor_type_id: s.primary ? 1 : 2, sponsor_order: i + 1,
      }
    }),
    history: r.actions.map(a => ({ date: a.date, action: ctActionText(r, a), chamber: ctChamber(a.code), chamber_id: 0, importance: MAJOR.test(a.code) ? 1 : 2 })),
    sasts: [],
    subjects: r.subjects.map(name => ({ subject_id: ids.subject(name.toLowerCase()), subject_name: name })),
    // The files have no roll calls.
    votes: [],
    texts: await Promise.all(ctTexts(r).map(async t => {
      const docId = ids.doc(textKey(r, t.key))
      return {
        doc_id: docId, date: t.date, type: t.type, type_id: t.typeId, mime: 'application/pdf', mime_id: 2, url: '', state_link: t.url,
        // The files have no checksum, so the hash names the document by its id: stable, and new with each version.
        text_size: 0, text_hash: await sha256Hex(`cga-doc:${docId}`),
        alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
      }
    })),
    calendar: await Promise.all(ctHearings(r).map(async h => ({
      type_id: 1, type: 'Public hearing', date: h.date, time: '', location: '',
      description: h.committee ? `${h.committee} public hearing` : 'Public hearing',
      event_hash: (await sha256Hex(`${ctNativeKey(r)} ${h.date} ${h.committee ?? ''}`)).slice(0, 32),
    }))),
    amendments: ctAmendments(r).map(a => ({
      amendment_id: ids.doc(textKey(r, a.key)), adopted: a.adopted ? 1 : 0, chamber: a.house, date: a.date,
      title: `${a.house === 'H' ? 'House' : 'Senate'} Amendment Schedule ${a.schedule}`, description: a.lco && `LCO ${a.lco}`,
      mime: 'application/pdf', url: '',
      state_link: `${CGA_SITE}/${r.year}/amd/${house(r)}/pdf/${r.year}${dashed(r.number)}-R00${a.house}${a.schedule}-AMD.pdf`,
      amendment_size: 0, amendment_hash: '',
    })),
    supplements: ctNotes(r).map(n => ({
      supplement_id: ids.doc(textKey(r, n.key)), date: n.date, type_id: n.typeId, type: n.type, title: n.title, description: '',
      mime: 'application/pdf', url: '', state_link: n.url, supplement_size: 0, supplement_hash: '',
    })),
    extras: { act: act || null, lco: r.lco || null },
  }
}
