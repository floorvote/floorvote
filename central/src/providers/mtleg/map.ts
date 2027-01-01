import { sha256Hex, type CentralMeasure, type ProviderPerson, type SyncEntry } from '../sdk'
import { mtDocumentUrl, type MtRow } from './client'
import { MTLEG_STATUS_BASE } from './vocabulary'

/**
 * Pure mapping from the Montana Legislature's APIs (client.ts) to the shapes
 * the central pipeline ingests. No I/O: ids come in through `MtIds`, allocated
 * by the caller.
 */

export const MT_STATE = 'MT'
/** The state_id central already uses for Montana, so these rows look like MT rows everywhere. */
export const MT_STATE_ID = 26

/** Montana's status codes (vocabulary.ts), named for the step. */
export const MT_STATUS = {
  introduced: MTLEG_STATUS_BASE + 1,
  firstCommittee: MTLEG_STATUS_BASE + 2,
  firstSecondReading: MTLEG_STATUS_BASE + 3,
  firstThirdReading: MTLEG_STATUS_BASE + 4,
  transmitted: MTLEG_STATUS_BASE + 5,
  secondCommittee: MTLEG_STATUS_BASE + 6,
  secondSecondReading: MTLEG_STATUS_BASE + 7,
  secondThirdReading: MTLEG_STATUS_BASE + 8,
  secondAmendments: MTLEG_STATUS_BASE + 9,
  conference: MTLEG_STATUS_BASE + 10,
  finalization: MTLEG_STATUS_BASE + 11,
  governorAmendments: MTLEG_STATUS_BASE + 12,
  stopped: MTLEG_STATUS_BASE + 13,
  died: MTLEG_STATUS_BASE + 14,
  veto: MTLEG_STATUS_BASE + 15,
  adopted: MTLEG_STATUS_BASE + 16,
  law: MTLEG_STATUS_BASE + 17,
} as const

/** The Legislature's progress categories, by name. "Drafting" is left out: a draft's steps come before the bill has a number. */
const STATUS_BY_CATEGORY: Readonly<Record<string, number>> = {
  'First Chamber Committee Process': MT_STATUS.firstCommittee,
  'First Chamber 2nd Reading Process': MT_STATUS.firstSecondReading,
  'First Chamber 3rd Reading Process': MT_STATUS.firstThirdReading,
  'Transmitted to Second House': MT_STATUS.transmitted,
  'Second Chamber Committee Process': MT_STATUS.secondCommittee,
  'Second Chamber 2nd Reading Process': MT_STATUS.secondSecondReading,
  'Second Chamber 3rd Reading Process': MT_STATUS.secondThirdReading,
  'Conference or Free Conference Committee Process': MT_STATUS.conference,
  'Law Finalization Process': MT_STATUS.finalization,
  'Governor\'s Amendment Process': MT_STATUS.governorAmendments,
  'Progress Stopped': MT_STATUS.stopped,
  'Bill or Draft Died': MT_STATUS.died,
  'Governor\'s Veto Process': MT_STATUS.veto,
  'Became Law': MT_STATUS.law,
}

export interface MtAction {
  id: number
  /** "2025-01-24T14:17:00", Mountain time. */
  at: string
  /** "H", "S", or "" where the status names no chamber. */
  chamber: string
  /** The status's name without its chamber, "2nd Reading". */
  name: string
  /** The Legislature's code for the outcome, "BILL_PASSED", or "". */
  result: string
  /** The progress category it is filed under, or "". */
  category: string
  /** The committee's id, or 0. */
  committee: number
  /** Whether members' votes were taken, on the floor or in committee. */
  floorVote?: 1
  committeeVote?: 1
}
export interface MtMember { id: number; name: string; party: string; chamber: string; district: string }
export interface MtCommittee { id: number; chamber: string; name: string }
export interface MtHearing { id: number; date: string; time: string; location: string; cancelled: boolean; chamber: string; committee: string }

/** One bill or resolution, reduced to what the mapping reads. This is what central stores. */
export interface MtRecord {
  id: number
  /** "20251": the session's ordinals, which its documents and our keys use. */
  session: string
  /** The API's number for the session, which the Legislature's website uses. */
  sessionId: number
  /** "69". */
  legislature: string
  /** "HB", "SB", "HJ", "SJ", "HR", or "SR". */
  type: string
  number: number
  title: string
  /** "LC0196". */
  draft: string
  chapter: number | null
  /** How many printed versions it has. A new one changes the record. */
  versions: number
  /** The sponsor first. */
  sponsors: MtMember[]
  /** Oldest first, from its introduction on. */
  actions: MtAction[]
  committees: MtCommittee[]
  subjects: string[]
  /** Hearings still to come when the record was read, so one that moves changes the record. */
  upcoming: MtHearing[]
}

// Reading rows.

const obj = (v: unknown): MtRow => (v !== null && typeof v === 'object' ? v as MtRow : {})
const list = (v: unknown): MtRow[] => (Array.isArray(v) ? v as MtRow[] : [])
const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
const num = (v: unknown): number => (typeof v === 'number' ? v : 0)
const chamberOf = (v: unknown): string => (v === 'HOUSE' ? 'H' : v === 'SENATE' ? 'S' : '')

/** "(H) Business and Labor" → "Business and Labor". */
const withoutChamber = (name: string) => name.replace(/^\((?:H|S|J|LC)\)\s*/, '')

export function toMember(r: MtRow): MtMember {
  const member = {
    id: num(r.id),
    name: [r.firstName, r.middleName, r.lastName, r.nameSuffix].map(str).filter(Boolean).join(' '),
    party: str(obj(r.politicalParty).code),
    chamber: chamberOf(r.chamber),
    district: String(obj(r.district).number ?? ''),
  }
  if (!member.id || !str(r.lastName)) throw new Error(`Montana has a legislator without an id or name: ${JSON.stringify([r.id, r.lastName])}`)
  return member
}

export function toCommittee(r: MtRow): MtCommittee {
  const name = withoutChamber(str(obj(obj(r.committeeDetails).committeeCode).name))
  if (!num(r.id) || !name) throw new Error(`Montana has a committee without an id or name: ${JSON.stringify([r.id, name])}`)
  return { id: num(r.id), chamber: chamberOf(r.chamber), name }
}

export function toHearing(r: MtRow): MtHearing {
  const meeting = obj(r.committeeMeeting)
  const at = str(meeting.meetingTime)
  if (!num(r.id) || !num(r.billId) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at)) throw new Error(`Montana has a hearing without an id, bill, or time: ${JSON.stringify([r.id, r.billId, at])}`)
  const committee = toCommittee(obj(meeting.standingCommittee))
  return {
    id: num(r.id), date: at.slice(0, 10), time: at.slice(11, 16), location: str(meeting.location),
    cancelled: r.status === 'CANCELED' || meeting.status === 'CANCELED',
    chamber: committee.chamber, committee: committee.name,
  }
}

function toAction(s: MtRow): MtAction {
  const code = obj(s.billStatusCode)
  const full = str(code.name)
  const at = str(s.timeStamp)
  if (!num(s.id) || !full || !/^\d{4}-\d{2}-\d{2}T/.test(at)) throw new Error(`Montana has a status without an id, name, or time: ${JSON.stringify([s.id, full, at])}`)
  return {
    id: num(s.id), at: at.slice(0, 19), chamber: /^\((H|S)\)/.exec(full)?.[1] ?? '', name: withoutChamber(full),
    result: str(s.result), category: str(obj(s.billProgressCategory).description), committee: num(s.standingCommitteeId),
    ...(s.vote ? { floorVote: 1 as const } : {}), ...(s.executiveActionId ? { committeeVote: 1 as const } : {}),
  }
}

export interface MtSessionLists {
  session: { id: number; ordinals: string; legislature: string }
  bills: readonly MtRow[]
  cosponsors: readonly MtRow[]
  legislators: readonly MtRow[]
  committees: readonly MtRow[]
  hearings: readonly MtRow[]
}

/**
 * A session's records. Each bill's lists are put in order here, so the order
 * the API gave them in changes nothing.
 *
 * Throws when a bill lacks what every one has (its number, type, title,
 * sponsor, and statuses), is of another session, or names a sponsor or
 * committee the session's lists don't have.
 */
export function toMtRecords(lists: MtSessionLists): MtRecord[] {
  const members = new Map(lists.legislators.map(toMember).map(m => [m.id, m]))
  const committees = new Map(lists.committees.map(toCommittee).map(c => [c.id, c]))
  const group = <T>(rows: readonly MtRow[], bill: (r: MtRow) => unknown, read: (r: MtRow) => T) => {
    const out = new Map<unknown, T[]>()
    for (const r of rows) out.set(bill(r), [...(out.get(bill(r)) ?? []), read(r)])
    return out
  }
  const cosponsors = group(lists.cosponsors, r => obj(r.bill).id, r => ({ row: num(r.id), member: num(r.cosponsorId) }))
  const hearings = group(lists.hearings, r => r.billId, toHearing)

  return lists.bills.map((b): MtRecord => {
    const draft = obj(b.draft)
    const type = str(obj(b.billType).code)
    const number = num(b.billNumber)
    const title = str(draft.shortTitle)
    const actions = list(draft.billStatuses)
      .filter(s => !/^\(LC\)/.test(str(obj(s.billStatusCode).name)))
      .map(toAction)
      .sort((x, y) => x.at.localeCompare(y.at) || x.id - y.id)
    if (b.sessionId !== lists.session.id) throw new Error(`Montana's bills for ${lists.session.ordinals} have one of session ${String(b.sessionId)}`)
    if (!num(b.id) || !/^[HS][BJR]$/.test(type) || !number || !title || actions.length === 0) {
      throw new Error(`Montana has a bill without an id, type, number, title, or status: ${JSON.stringify([b.id, type, number, title, actions.length])}`)
    }
    const member = (id: number) => {
      const m = members.get(id)
      if (!m) throw new Error(`Montana's ${type} ${number} names legislator ${id}, whom the session's list doesn't have`)
      return m
    }
    const cos = (cosponsors.get(b.id) ?? []).sort((x, y) => x.row - y.row).map(c => c.member)
    return {
      id: num(b.id),
      session: lists.session.ordinals,
      sessionId: lists.session.id,
      legislature: lists.session.legislature,
      type,
      number,
      title,
      draft: str(draft.draftNumber),
      chapter: num(b.sessionLawChapterNumber) || null,
      versions: num(b.versionNumber),
      sponsors: [...new Set([num(b.sponsorId), ...cos])].filter(Boolean).map(member),
      actions,
      committees: [...new Set(actions.map(a => a.committee).filter(Boolean))].map(id => {
        const c = committees.get(id)
        if (!c) throw new Error(`Montana's ${type} ${number} names committee ${id}, which the session's list doesn't have`)
        return c
      }),
      subjects: [...new Set(list(draft.subjects).map(s => str(obj(s.subjectCode).description)).filter(Boolean))].sort(),
      upcoming: (hearings.get(b.id) ?? []).sort((x, y) => x.date.localeCompare(y.date) || x.time.localeCompare(y.time) || x.id - y.id),
    }
  })
}

// Status.

/** What one action makes the bill's status, or null when it leaves it as it was (a fiscal note, a motion). */
function statusOf(a: MtAction): number | null {
  if (a.name === 'Introduced') return MT_STATUS.introduced
  if (/^Transmitted to (House|Senate)$/.test(a.name)) return MT_STATUS.transmitted
  // The Legislature files these under the first chamber's 2nd and 3rd readings, which would send the bill back a chamber.
  if (/^Returned to (House|Senate) with Amendments$|(House|Senate) Amendments$/.test(a.name) && a.category !== 'Progress Stopped') return MT_STATUS.secondAmendments
  // It codes many reports of a committee that concurred as "not concurred", under "Progress Stopped". The committee's own vote is right.
  if (a.name === 'Committee Report' && a.category === 'Progress Stopped') return null
  return STATUS_BY_CATEGORY[a.category] ?? null
}

/** The bill's status and the day it reached it. */
export function mtStatus(r: Pick<MtRecord, 'type' | 'actions'>): { status: number; date: string } {
  let status: number = MT_STATUS.introduced
  let date = r.actions[0].at.slice(0, 10)
  for (const a of r.actions) {
    let next = statusOf(a)
    // A resolution is filed under "Became Law" when it is filed with the Secretary of State.
    if (next === MT_STATUS.law && !r.type.endsWith('B')) next = MT_STATUS.adopted
    if (next === null || next === status) continue
    status = next
    date = a.at.slice(0, 10)
  }
  return { status, date }
}

// Names and links.

/** "BILL_PASSED_AS_AMENDED" → "Bill Passed as Amended". */
export const mtWords = (code: string) => code.toLowerCase().split('_').filter(Boolean)
  .map((w, i) => (i > 0 && /^(as|on|in|of|from|by|be|to)$/.test(w) ? w : w[0].toUpperCase() + w.slice(1))).join(' ')

export const mtNumber = (r: Pick<MtRecord, 'type' | 'number'>) => `${r.type}${r.number}`
/** A bill's key in provider_ids and provider_records: "20251/HB135". */
export const mtNativeKey = (r: Pick<MtRecord, 'session' | 'type' | 'number'>) => `${r.session}/${mtNumber(r)}`
/** The bill's page on the Legislature's Bill Explorer, which is by draft number. */
export const mtBillUrl = (r: Pick<MtRecord, 'sessionId' | 'draft'>) => `https://bills.legmt.gov/#/laws/bill/${r.sessionId}/${r.draft}?open_tab=sum`

const BILL_TYPES: Readonly<Record<string, { type: string; typeId: string }>> = {
  B: { type: 'B', typeId: '1' }, R: { type: 'R', typeId: '2' }, J: { type: 'JR', typeId: '3' },
}
export const mtBillType = (r: Pick<MtRecord, 'type'>) => BILL_TYPES[r.type[1]]

/** An action as the history shows it: its name, committee, and outcome. */
function actionText(r: MtRecord, a: MtAction): string {
  const committee = r.committees.find(c => c.id === a.committee)
  const result = a.result && a.name !== 'Committee Report' ? `: ${mtWords(a.result)}` : ''
  return `${a.name}${committee ? `, ${committee.name}` : ''}${result}`
}

/** The record's hash, the change signal. */
export const mtRecordHash = (r: MtRecord): Promise<string> => sha256Hex(JSON.stringify(r))

export function toMtMasterListEntry(r: MtRecord, billId: number, hash: string): SyncEntry {
  const last = r.actions[r.actions.length - 1]
  const { status, date } = mtStatus(r)
  return {
    bill_id: billId,
    number: mtNumber(r),
    change_hash: hash,
    title: r.title,
    description: r.title,
    status,
    status_date: date,
    last_action: actionText(r, last),
    last_action_date: last.at.slice(0, 10),
    state_link: mtBillUrl(r),
    bill_type: mtBillType(r).type,
  }
}

const ROLES: Readonly<Record<string, { role: string; role_id: number }>> = { H: { role: 'Rep', role_id: 1 }, S: { role: 'Sen', role_id: 2 } }

export const toMtPerson = (m: MtMember, id: number): ProviderPerson => ({ people_id: id, name: m.name, state_id: MT_STATE_ID, ...ROLES[m.chamber] })

// What a bill's own requests add.

export interface MtText { id: number; version: string; date: string }

/**
 * A bill's printed versions, oldest first, from the names of its files:
 * "HB0135_1.pdf" is the introduced text, "_2" and on are later ones, and "_X"
 * is the final one. The Legislature saves a version again and again,
 * unchanged ("HB0135_2(4).pdf"), so the first file saved stands for all of
 * them. Files with any other name (a budget amendment's draft) are left out.
 */
export function mtTexts(files: readonly MtRow[]): MtText[] {
  const out = new Map<string, MtText>()
  for (const f of files) {
    const version = /^[HS][BJR]\d+_(\d+|X)(?:\(\d+\))?\.pdf$/i.exec(str(f.fileName))?.[1].toUpperCase()
    const date = /^\d{4}-\d{2}-\d{2}/.exec(str(f.creation) || str(f.date))?.[0]
    if (!version || !date || !num(f.id)) continue
    const seen = out.get(version)
    if (!seen || num(f.id) < seen.id) out.set(version, { id: num(f.id), version, date })
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
}

export interface MtVote {
  key: string
  date: string
  desc: string
  chamber: string
  passed: boolean
  members: { id: number; vote: string }[]
}

/** Whether an outcome's code is the motion's success. */
const isPassed = (result: string) => !/(^|_)NOT?_|FAILED|REJECTED/.test(result)

/** The floor votes, from the bill's votes. */
export function mtFloorVotes(rows: readonly MtRow[]): MtVote[] {
  return rows.map(v => {
    const status = obj(v.billStatus)
    const step = str(obj(status.billStatusCode).name)
    const result = str(status.result)
    const members = list(v.legislatorVotes).map(m => ({ id: num(m.legislatorId), vote: str(m.voteType) }))
    const { yea, nay } = mtTally(members)
    return {
      key: `floor/${num(v.id)}`, date: str(v.dateTime).slice(0, 10),
      desc: [withoutChamber(step), str(v.motion)].filter(Boolean).join(': '),
      chamber: chamberOf(obj(v.systemId).chamber) || chamberOf(obj(status.billStatusCode).chamber),
      passed: result ? isPassed(result) : yea > nay, members,
    }
  }).filter(v => v.members.length > 0 && v.date !== '')
}

/** The committee votes, from the bill's executive actions. */
export function mtCommitteeVotes(rows: readonly MtRow[]): MtVote[] {
  return rows.map(v => {
    const meeting = obj(v.standingCommitteeMeeting)
    const committee = toCommittee(obj(meeting.standingCommittee))
    const members = list(v.legislatorVotes).map(m => ({ id: num(obj(m.membership).legislatorId), vote: str(m.committeeVote) }))
    const { yea, nay } = mtTally(members)
    return {
      key: `committee/${num(v.id)}`, date: (str(v.voteTime) || str(meeting.meetingTime)).slice(0, 10),
      desc: `${committee.name}: ${mtWords(str(v.motion))}`, chamber: committee.chamber, passed: yea > nay, members,
    }
  }).filter(v => v.members.length > 0 && v.date !== '')
}

/** A member's vote as central's ids have it: 1 yea, 2 nay, 3 not voting, 4 absent. "YES_EXCUSED" and "NO_BY_PROXY" were cast. */
const voteId = (vote: string) => (/^YES/.test(vote) ? 1 : /^NO(_EXCUSED|_BY_PROXY)?$/.test(vote) ? 2 : vote === 'ABSENT' ? 4 : 3)
export function mtTally(members: readonly { vote: string }[]) {
  const count = (id: number) => members.filter(m => voteId(m.vote) === id).length
  return { yea: count(1), nay: count(2), nv: count(3), absent: count(4) }
}

/** What a bill's own requests give, on top of its record. */
export interface MtDetail { texts: MtText[]; votes: MtVote[]; hearings: MtHearing[] }

// Ids.

const personKey = (id: number) => String(id)
const committeeKey = (id: number) => String(id)
const docKey = (t: MtText) => String(t.id)
/** The bill is part of a vote's key, since one vote can be on several. */
const voteKey = (r: MtRecord, v: MtVote) => `${mtNativeKey(r)}/${v.key}`

/** Every id buildMtBill asks MtIds for, by kind. */
export function mtIdKeys(r: MtRecord, d: MtDetail): { people: string[]; docs: string[]; committees: string[]; subjects: string[]; rollCalls: string[] } {
  return {
    people: [...new Set([...r.sponsors.map(s => s.id), ...d.votes.flatMap(v => v.members.map(m => m.id))])].map(personKey),
    docs: d.texts.map(docKey),
    committees: r.committees.map(c => committeeKey(c.id)),
    subjects: r.subjects.map(s => s.toLowerCase()),
    rollCalls: d.votes.map(v => voteKey(r, v)),
  }
}

export interface MtIds {
  person(key: string): number
  doc(key: string): number
  committee(key: string): number
  subject(key: string): number
  rollCall(key: string): number
}

export interface MtSession { session_id: number; session_name: string; year_start: number; year_end: number }

const MAJOR = /^(Introduced|2nd Reading|3rd Reading|Transmitted|Tabled|Died|Signed|Veto|Returned to|Chapter|Filed|Missed Deadline|Bill Withdrawn)|Conference/

export async function buildMtBill(r: MtRecord, d: MtDetail, billId: number, hash: string, session: MtSession, ids: MtIds): Promise<CentralMeasure> {
  const { status, date: statusDate } = mtStatus(r)
  const type = mtBillType(r)
  const committee = (id: number) => {
    const c = r.committees.find(k => k.id === id)!
    return { committee_id: ids.committee(committeeKey(id)), chamber: c.chamber, chamber_id: 0, name: c.name }
  }
  const referrals = r.actions.filter(a => a.committee && /^Re?referred to Committee$|^Referred to Committee$/.test(a.name))
  const waiting = status === MT_STATUS.firstCommittee || status === MT_STATUS.secondCommittee
  const held = waiting && referrals.length > 0 ? committee(referrals[referrals.length - 1].committee) : null
  const inSecond = status >= MT_STATUS.transmitted && status <= MT_STATUS.secondThirdReading
  const own = r.type[0]
  const enrolled = r.actions.find(a => a.name === 'Sent to Enrolling')?.at.slice(0, 10)
  const textType = (t: MtText) => {
    if (t.version === 'X') return { type: type.type === 'B' ? 'Chaptered' : 'Final', type_id: type.type === 'B' ? 6 : 5 }
    if (t.version === '1') return { type: 'Introduced', type_id: 1 }
    return enrolled && t.date >= enrolled ? { type: 'Enrolled', type_id: 5 } : { type: 'Amended', type_id: 3 }
  }

  return {
    bill_id: billId,
    bill_number: mtNumber(r),
    title: r.title,
    description: r.title,
    state: MT_STATE,
    state_id: MT_STATE_ID,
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
    state_link: mtBillUrl(r),
    pending_committee_id: held?.committee_id ?? 0,
    session_id: session.session_id,
    session,
    committee: held,
    referrals: referrals.map(a => ({ date: a.at.slice(0, 10), ...committee(a.committee) })),
    progress: [],
    sponsors: r.sponsors.map((m, i) => ({
      people_id: ids.person(personKey(m.id)), name: m.name, party: m.party, district: m.district,
      role: ROLES[m.chamber]?.role ?? '', role_id: ROLES[m.chamber]?.role_id ?? 0,
      sponsor_type_id: i === 0 ? 1 : 2, sponsor_order: i + 1,
    })),
    history: r.actions.map(a => ({ date: a.at.slice(0, 10), action: actionText(r, a), chamber: a.chamber, chamber_id: 0, importance: MAJOR.test(a.name) ? 1 : 2 })),
    sasts: [],
    subjects: r.subjects.map(name => ({ subject_id: ids.subject(name.toLowerCase()), subject_name: name })),
    votes: d.votes.map(v => ({
      roll_call_id: ids.rollCall(voteKey(r, v)), date: v.date, desc: v.desc, ...mtTally(v.members), total: v.members.length,
      passed: v.passed ? 1 : 0, chamber: v.chamber, chamber_id: 0, url: '', state_link: '',
      member_votes: v.members.map(m => ({ people_id: ids.person(personKey(m.id)), vote_id: voteId(m.vote), vote_text: mtWords(m.vote) })),
    })),
    texts: await Promise.all(d.texts.map(async t => {
      const docId = ids.doc(docKey(t))
      return {
        doc_id: docId, date: t.date, ...textType(t),
        mime: 'application/pdf', mime_id: 2, url: '', state_link: mtDocumentUrl(t.id),
        // The API has no checksum, so the hash names the document by its id: stable, and new with each version.
        text_size: 0, text_hash: await sha256Hex(`mtleg-doc:${docId}`),
        alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
      }
    })),
    calendar: await Promise.all(d.hearings.map(async h => {
      const description = `${h.chamber === 'H' ? 'House ' : h.chamber === 'S' ? 'Senate ' : ''}${h.committee} hearing`
      return {
        type_id: 1, type: 'Hearing', date: h.date, time: h.time, location: h.location, description, event_id: String(h.id),
        event_hash: (await sha256Hex(`1|${h.date}|${h.time}|${h.location}|${description}`)).slice(0, 32),
        ...(h.cancelled ? { cancelled: true } : {}),
      }
    })),
    amendments: [],
    supplements: [],
    extras: { chapter: r.chapter === null ? null : String(r.chapter), draft: r.draft || null },
  }
}
