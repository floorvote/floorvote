import { httpUrl, sha256Hex, type CentralMeasure, type SyncEntry } from '../sdk'
import type { NdBillRow, NdMemberRow, NdRollCallRow } from './client'
import { NDLEG_STATUS_BASE } from './vocabulary'

/**
 * Pure mapping from the Legislative Assembly's API (client.ts) to the shapes
 * the central pipeline ingests. No I/O: ids come in through `NdIds`,
 * allocated by the caller.
 */

export const ND_STATE = 'ND'
/** The state_id central already uses for North Dakota, so these rows look like ND rows everywhere. */
export const ND_STATE_ID = 34

/** North Dakota's status codes (vocabulary.ts), named for the step. */
export const ND_STATUS = {
  prefiled: NDLEG_STATUS_BASE + 1,
  introduced: NDLEG_STATUS_BASE + 2,
  firstCommittee: NDLEG_STATUS_BASE + 3,
  firstCalendar: NDLEG_STATUS_BASE + 4,
  passedFirst: NDLEG_STATUS_BASE + 5,
  secondCommittee: NDLEG_STATUS_BASE + 6,
  secondCalendar: NDLEG_STATUS_BASE + 7,
  returned: NDLEG_STATUS_BASE + 8,
  conference: NDLEG_STATUS_BASE + 9,
  passedBoth: NDLEG_STATUS_BASE + 10,
  sent: NDLEG_STATUS_BASE + 11,
  failedHouse: NDLEG_STATUS_BASE + 12,
  failedSenate: NDLEG_STATUS_BASE + 13,
  withdrawn: NDLEG_STATUS_BASE + 14,
  vetoed: NDLEG_STATUS_BASE + 15,
  sustained: NDLEG_STATUS_BASE + 16,
  adopted: NDLEG_STATUS_BASE + 17,
  signed: NDLEG_STATUS_BASE + 18,
  itemVeto: NDLEG_STATUS_BASE + 19,
  overridden: NDLEG_STATUS_BASE + 20,
  filed: NDLEG_STATUS_BASE + 21,
  voided: NDLEG_STATUS_BASE + 22,
} as const

export type Chamber = 'H' | 'S'

export interface NdAction { date: string; time: string; text: string; category: string; chamber: Chamber | ''; version: string }
export interface NdVote {
  id: string
  date: string
  chamber: Chamber | ''
  motion: string
  passed: boolean
  yea: number
  nay: number
  absent: number
  /** Who voted which way, by member id. */
  members: Record<string, number[]>
}

/** One bill or resolution, reduced to what the mapping reads. This is what central stores. */
export interface NdRecord {
  /** "69-2025". */
  assembly: string
  /** "HB1001", "HCR3001". */
  number: string
  summary: string
  title: string
  url: string
  /** The bill's pages of testimony and video, once it has had a hearing. */
  testimony: string
  video: string
  agency: string
  /** A member by id, or a committee by name. */
  sponsors: { member: number | null; name: string; chamber: Chamber | ''; primary: boolean }[]
  /** Oldest first. */
  actions: NdAction[]
  versions: { lc: string; name: string; url: string }[]
  /** The roll calls its actions name. */
  rollCalls: string[]
  hearings: { id: number; type: string; date: string; time: string; committee: string; room: string }[]
  votes: NdVote[]
}

export interface NdMember { id: number; key: string; name: string; first: string; last: string; chamber: Chamber; party: string; district: string; url: string }

// Reading rows.

/** The API's text has some hyphens that never break a line, which a search for the plain word would miss. */
const tidy = (s: string | null | undefined) => (s ?? '').replace(/\u2011/g, '-').replace(/\s+/g, ' ').trim()
const chamberOf = (s: string | null): Chamber | '' => (s === 'House' ? 'H' : s === 'Senate' ? 'S' : '')

function when(s: string, what: string): { date: string; time: string } {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(s)
  if (!m) throw new Error(`North Dakota has a date this can't read, ${JSON.stringify(s)}, on ${what}`)
  // An action with no time of its own is given the last second of its day.
  return { date: m[1], time: m[2] === '23:59' || m[2] === '00:00' ? '' : m[2] }
}

/**
 * The members of an assembly. Their ids are new with each assembly, so a
 * member's key is the name in the address of their page, which isn't.
 */
export function toNdMembers(assembly: string, rows: readonly NdMemberRow[]): NdMember[] {
  return rows.map(r => {
    const [last, first = ''] = tidy(r.name).split(', ')
    const slug = /\/biography\/([^/?#]+)/.exec(r.url)?.[1]
    return {
      id: r.id, key: slug ?? `${assembly}/${r.id}`, name: `${first} ${last}`.trim(), first, last,
      chamber: r.chamber === 'Senate' ? 'S' as const : 'H' as const, party: tidy(r.party).charAt(0).toUpperCase(), district: tidy(r.district), url: tidy(r.url),
    }
  })
}

/** An assembly's bills in one of its sessions. Throws on a bill whose number isn't one of theirs, or that has no title or comes twice. */
export function toNdRecords(assembly: string, session: string, bills: readonly NdBillRow[]): NdRecord[] {
  const seen = new Set<string>()
  return bills.filter(b => b.session_id === session).map((b): NdRecord => {
    const number = b.name.replace(/\s+/g, '')
    const title = tidy(b.title)
    if (!/^[HS](?:B|R|CR|MR)\d+$/.test(number) || !title) throw new Error(`North Dakota has a bill without a number or title: ${JSON.stringify([number, title])}`)
    if (seen.has(number)) throw new Error(`North Dakota lists ${number} twice`)
    seen.add(number)
    return {
      assembly,
      number,
      summary: tidy(b.summary),
      title,
      url: b.url,
      testimony: b.hearings.length > 0 ? tidy(b.testimony_url) : '',
      video: b.hearings.length > 0 ? tidy(b.video_url) : '',
      agency: tidy(b.agency),
      sponsors: b.sponsors.map(s => ({ member: s.type === 'legislator' ? s.id : null, name: tidy(s.name), chamber: chamberOf(s.chamber), primary: s.primary })),
      actions: b.actions
        .map(a => ({ id: a.id, ...when(a.date, number), text: tidy(a.description), category: tidy(a.category), chamber: chamberOf(a.chamber), version: a.bill_version ?? '' }))
        // The API lists them in order, which their ids aren't always. This only makes sure of the days.
        .map((a, i) => ({ a, i })).sort((x, y) => x.a.date.localeCompare(y.a.date) || x.i - y.i)
        .map(({ a: { id: _, ...a } }) => a),
      versions: b.versions.map(v => ({ lc: v.lc_number, name: tidy(v.description), url: v.document_url })).sort((a, c) => a.lc.localeCompare(c.lc)),
      rollCalls: b.actions.flatMap(a => a.roll_call?.id ?? []).sort(),
      hearings: b.hearings
        .map(h => ({ id: h.id, type: tidy(h.type), ...when(h.date, number), committee: tidy(h.committee?.name), room: tidy(h.room) }))
        .sort((a, c) => a.date.localeCompare(c.date) || a.time.localeCompare(c.time) || a.id - c.id),
      votes: [],
    }
  })
}

function toNdVote(v: NdRollCallRow): NdVote {
  const members: Record<string, number[]> = {}
  for (const m of v.member_votes) (members[m.vote] ??= []).push(m.member_id)
  return {
    id: v.id, date: when(v.date, v.id).date, chamber: chamberOf(v.chamber), motion: `${tidy(v.description)}${v.division ? `, Division ${v.division}` : ''}`,
    passed: v.passed, yea: v.total_yeas, nay: v.total_nays, absent: v.total_absent, members,
  }
}

const voteTally = (v: Pick<NdVote, 'chamber' | 'date' | 'yea' | 'nay'>) => `${v.chamber} ${v.date} ${v.yea}-${v.nay}`
const tally = (v: NdRollCallRow) => voteTally({ chamber: chamberOf(v.chamber), date: when(v.date, v.id).date, yea: v.total_yeas, nay: v.total_nays })
/** "Second reading, passed, yeas 80 nays 12". */
function actionTally(a: NdAction): string {
  const m = /yeas (\d+),? nays (\d+)/i.exec(a.text)
  return m ? voteTally({ chamber: a.chamber, date: a.date, yea: Number(m[1]), nay: Number(m[2]) }) : ''
}

/**
 * Gives each bill its roll calls: those that name it, and those its actions
 * name. A consent calendar's vote names no bill, and is every one of its
 * bills'.
 */
export function addNdVotes(records: readonly NdRecord[], rows: readonly NdRollCallRow[]): void {
  const byNumber = new Map(records.map(r => [r.number, r]))
  const byRollCall = new Map<string, NdRecord[]>()
  const unnamed: NdRollCallRow[] = []
  const give = (v: NdRollCallRow, bills: Iterable<NdRecord>) => { for (const r of bills) r.votes.push(toNdVote(v)) }
  for (const r of records) for (const id of r.rollCalls) byRollCall.set(id, [...byRollCall.get(id) ?? [], r])
  for (const v of rows) {
    const named = v.bill ? byNumber.get(v.bill.replace(/\s+/g, '')) : undefined
    const bills = new Set([...(named ? [named] : []), ...byRollCall.get(v.id) ?? []])
    if (!v.bill && bills.size === 0) unnamed.push(v)
    if (bills.size > 0) give(v, bills)
  }
  // Final votes that neither names. One is a bill's only if no other bill, and no other vote, has its chamber, day, and count.
  for (const v of unnamed) {
    const same = unnamed.filter(o => tally(o) === tally(v))
    const bills = records.filter(r => r.actions.some(a => (a.category === 'Passed' || a.category === 'Failed') && actionTally(a) === tally(v)) && !r.votes.some(o => voteTally(o) === tally(v)))
    if (same.length === 1 && bills.length === 1) give(v, bills)
  }
  for (const r of records) {
    r.votes.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    const missing = r.rollCalls.filter(id => !r.votes.some(v => v.id === id))
    if (missing.length > 0) throw new Error(`North Dakota's ${r.number} names a roll call, ${missing[0]}, that its roll calls don't have`)
  }
}

// Status.

const house = (r: Pick<NdRecord, 'number'>) => r.number[0] as Chamber
const isBill = (r: Pick<NdRecord, 'number'>) => r.number[1] === 'B'
/** Whether one chamber finishes it: a resolution or memorial resolution, but not a concurrent one. */
const isOneChamber = (r: Pick<NdRecord, 'number'>) => /^.M?R\d/.test(r.number)

/** The bill's status, and the day of the action that gave it: what each action in turn makes of the one before. */
export function ndStatus(r: Pick<NdRecord, 'number' | 'actions'>): { status: number; date: string } {
  let status: number = r.actions.length > 0 ? ND_STATUS.introduced : ND_STATUS.prefiled
  let date = r.actions[0]?.date ?? ''
  const own = house(r)
  /** The chambers that have passed the bill in its present form. */
  let agreed = new Set<Chamber>()
  /** Whether the other chamber has the bill, or has had it. */
  let crossed = false
  let inConference = false
  /** The chambers that have passed it over the Governor's veto. */
  const over = new Set<Chamber>()
  const become = (next: number, a: NdAction) => { if (next !== status) { status = next; date = a.date } }

  for (const a of r.actions) {
    const c = a.chamber || own
    const mine = c === own
    switch (a.category) {
      case 'Introduced': case 'Introduced (emergency)': case 'Rereferred':
        if (!mine) crossed = true
        if (/referred/i.test(a.text)) become(mine ? ND_STATUS.firstCommittee : ND_STATUS.secondCommittee, a)
        break
      case 'Committee report':
        if (/conference committee/i.test(a.text)) { inConference = true; if (agreed.size < 2) become(ND_STATUS.conference, a) }
        else become(mine ? ND_STATUS.firstCalendar : ND_STATUS.secondCalendar, a)
        break
      case 'Placed on calendar':
        become(mine ? ND_STATUS.firstCalendar : ND_STATUS.secondCalendar, a)
        break
      case 'Conference committee':
        inConference = true
        agreed = new Set()
        become(ND_STATUS.conference, a)
        break
      case 'Passed':
        if (/over veto/i.test(a.text)) {
          over.add(c)
          if (over.size === 2) become(ND_STATUS.overridden, a)
          break
        }
        // The second chamber's amendments make another bill of it, for the first to agree to.
        if (!mine && !inConference && /as amended/i.test(a.text)) agreed = new Set()
        agreed.add(c)
        if (isOneChamber(r)) become(ND_STATUS.adopted, a)
        else if (agreed.size === 2) become(isBill(r) ? ND_STATUS.passedBoth : ND_STATUS.adopted, a)
        else if (inConference) become(ND_STATUS.conference, a)
        else become(mine ? ND_STATUS.passedFirst : ND_STATUS.returned, a)
        break
      case 'Not concurred':
        become(ND_STATUS.returned, a)
        break
      case 'Failed':
        become(c === 'H' ? ND_STATUS.failedHouse : ND_STATUS.failedSenate, a)
        break
      case 'Reconsider':
        // "Motion to reconsider failed" and "Motion to reconsider laid on table" change nothing.
        if (!/^reconsidered/i.test(a.text)) break
        agreed.delete(c)
        become(inConference ? ND_STATUS.conference : mine ? ND_STATUS.firstCalendar : ND_STATUS.secondCalendar, a)
        break
      case 'Withdrawn': become(ND_STATUS.withdrawn, a); break
      case 'Delivered to Governor': become(ND_STATUS.sent, a); break
      case 'Governor signed': become(ND_STATUS.signed, a); break
      case 'Governor signed (Item veto)': become(ND_STATUS.itemVeto, a); break
      case 'Vetoed by Governor': become(ND_STATUS.vetoed, a); break
      case 'Veto sustained': become(ND_STATUS.sustained, a); break
      case 'Filed with Secretary of State':
        // A bill is filed whatever the Governor did with it. One filed with nothing said between became law unsigned.
        if (status === ND_STATUS.sent) become(ND_STATUS.filed, a)
        // Only a resolution both chambers agreed to is filed, and the last of a conference's votes isn't always in the actions.
        else if (!isBill(r)) become(ND_STATUS.adopted, a)
        break
      case 'Voided by judicial action': become(ND_STATUS.voided, a); break
    }
  }
  return { status, date }
}

// Names and links.

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** The Legislature's own summary, "Relating to fair treatment of victims.", without its first words. A bill that has none is known by its title. */
export const ndTitle = (r: Pick<NdRecord, 'summary' | 'title'>) => capital((r.summary || r.title).replace(/^relating to /i, ''))

export function ndBillType(r: Pick<NdRecord, 'number'>): string {
  return /^.([A-Z]+)/.exec(r.number)![1]
}

/** A bill's key in provider_ids and provider_records: "69-2025/HB1001". Its number is its own for the whole assembly, special sessions too. */
export const ndNativeKey = (r: Pick<NdRecord, 'assembly' | 'number'>) => `${r.assembly}/${r.number}`

/** The committee an action sends the bill to. */
function referrals(r: NdRecord): { date: string; chamber: Chamber; name: string }[] {
  return r.actions.flatMap(a => {
    const name = /^(?:Introduced|Rereferred)/.test(a.category) && /referred (?:to )?(.+?)(?: Committee?)?$/i.exec(a.text)?.[1]
    return name ? [{ date: a.date, chamber: a.chamber || house(r), name }] : []
  })
}

/** An action as the Legislature words it. A hearing also names its committee. */
export function ndActionText(r: Pick<NdRecord, 'hearings'>, a: NdAction): string {
  if (a.category !== 'Committee hearing') return a.text
  const held = r.hearings.filter(h => h.date === a.date && (h.time === a.time || !a.time) && h.committee)
  const names = [...new Set(held.map(h => h.committee.replace(/^(?:House|Senate) /, '')))]
  return names.length === 1 ? `${a.text} (${names[0]})` : a.text
}

interface Doc { key: string; name: string; date: string; url: string }

/** A version's name without its capitals: "First engrossment with Senate Amendments", "Senate Concurrent Resolution No. 4017 with House Amendments". */
const textName = (name: string) => {
  const words = (s: string) => (/\bNO\./.test(name) ? s.split(' ').map(w => capital(w.toLowerCase())).join(' ') : capital(s.toLowerCase()))
  return name.replace(/^[A-Z]{2,}\.?(?: [A-Z]{2,}\b\.?)*/, words)
}

/**
 * Its printed versions, oldest first, and the amendments drafted to them. A
 * version's number ends in three zeros ("25.0145.02000"), and an amendment's
 * counts up from the version it amends ("25.0145.02001").
 */
export function ndDocuments(r: NdRecord): { texts: (Doc & { typeId: number })[]; amendments: (Doc & { chamber: Chamber | ''; adopted: boolean })[] } {
  const texts: ReturnType<typeof ndDocuments>['texts'] = []
  const amendments: ReturnType<typeof ndDocuments>['amendments'] = []
  let date = r.actions[0]?.date ?? ''
  for (const v of r.versions) {
    const at = r.actions.findIndex(a => a.version === v.lc)
    const own = at >= 0 ? r.actions[at] : null
    if (v.lc.endsWith('000')) {
      // One that no action names came after the version before it.
      if (own && own.date > date) date = own.date
      const typeId = /^introduced/i.test(v.name) ? 1 : /^enroll/i.test(v.name) ? 5 : / with /i.test(v.name) ? 3 : 4
      texts.push({ key: v.lc, name: textName(v.name), date, url: v.url, typeId })
    } else {
      const next = own && r.actions.slice(at + 1).find(a => a.chamber === own.chamber && a.category !== 'Committee hearing')
      amendments.push({
        key: v.lc, name: v.name, date: own?.date ?? date, url: v.url, chamber: own?.chamber || (/\bhouse\b/i.test(v.name) ? 'H' : /\bsenat/i.test(v.name) ? 'S' : ''),
        adopted: /^adopted/i.test(v.name) || own?.category === 'Amendment adopted' || next?.category === 'Amendment adopted',
      })
    }
  }
  return { texts, amendments }
}

const EVENT_TYPES: Readonly<Record<string, { type_id: number; type: string }>> = {
  'Bill Hearing': { type_id: 1, type: 'Bill Hearing' }, 'Committee Work': { type_id: 2, type: 'Committee Work' }, 'Conference Committee': { type_id: 3, type: 'Conference Committee' },
}
const eventType = (type: string) => EVENT_TYPES[type] ?? { type_id: 4, type: 'Committee Meeting' }

// Ids.

const committeeKey = (c: { chamber: string; name: string }) => `${c.chamber}/${c.name.toLowerCase()}`
const sponsorKey = (s: { chamber: string; name: string }) => `committee/${s.chamber}/${s.name.toLowerCase()}`
const docKey = (r: NdRecord, lc: string) => `${r.assembly}/${lc}`

/** Every native key a bill needs a central id for. */
export function ndIdKeys(r: NdRecord, members: ReadonlyMap<number, NdMember>): { people: string[]; docs: string[]; committees: string[]; rollCalls: string[] } {
  const named = [...r.sponsors.map(s => s.member), ...r.votes.flatMap(v => Object.values(v.members).flat())]
  return {
    people: [...new Set([...named.flatMap(id => (id === null ? [] : [memberOf(members, id).key])), ...r.sponsors.filter(s => s.member === null).map(sponsorKey)])],
    docs: r.versions.map(v => docKey(r, v.lc)),
    committees: [...new Set(referrals(r).map(committeeKey))],
    rollCalls: r.votes.map(v => v.id),
  }
}

export interface NdIds {
  person: (key: string) => number
  doc: (key: string) => number
  committee: (key: string) => number
  rollCall: (key: string) => number
}

function memberOf(members: ReadonlyMap<number, NdMember>, id: number): NdMember {
  const m = members.get(id)
  if (!m) throw new Error(`North Dakota names a member, ${id}, that its list of members doesn't have`)
  return m
}

// The measure.

export const ndRecordHash = (r: NdRecord): Promise<string> => sha256Hex(JSON.stringify(r))

export function toNdMasterListEntry(r: NdRecord, billId: number, hash: string): SyncEntry {
  const last = r.actions[r.actions.length - 1]
  const { status, date } = ndStatus(r)
  return {
    bill_id: billId,
    number: r.number,
    change_hash: hash,
    title: ndTitle(r),
    description: r.title,
    status,
    status_date: date || undefined,
    last_action: last && ndActionText(r, last),
    last_action_date: last?.date,
    state_link: r.url,
    bill_type: ndBillType(r),
  }
}

export interface NdSession { session_id: number; session_name: string; year_start: number; year_end: number }

const MAJOR = /^(?:Introduced|Rereferred|Committee report|Amendment adopted|Passed|Failed|Withdrawn|Concurred|Not concurred|Conference committee|Reconsider|Delivered|Governor signed|Vetoed|Veto|Division|Emergency clause|Voided)/
/** Central's numbers for Yea, Nay, and Absent, which the Legislature has for a member absent or excused and not voting. */
const VOTE_IDS: Readonly<Record<string, number>> = { Yea: 1, Nay: 2, Absent: 4 }

export async function buildNdBill(
  r: NdRecord, billId: number, hash: string, session: NdSession, members: ReadonlyMap<number, NdMember>, ids: NdIds,
): Promise<CentralMeasure> {
  const type = ndBillType(r)
  const { status, date } = ndStatus(r)
  const own = house(r)
  const other: Chamber = own === 'H' ? 'S' : 'H'
  const sent = referrals(r).map(c => ({ date: c.date, committee_id: ids.committee(committeeKey(c)), chamber: c.chamber, chamber_id: 0, name: c.name }))
  const holder = status === ND_STATUS.firstCommittee ? own : status === ND_STATUS.secondCommittee ? other : null
  const last = sent.filter(c => c.chamber === holder).pop()
  const held = last ? { committee_id: last.committee_id, chamber: last.chamber, chamber_id: 0, name: last.name } : null
  const { texts, amendments } = ndDocuments(r)
  const person = (m: NdMember) => {
    const biography = httpUrl(m.url)
    return {
      people_id: ids.person(m.key), name: m.name, party: m.party, role: m.chamber === 'S' ? 'Sen' : 'Rep', role_id: m.chamber === 'S' ? 2 : 1,
      district: `${m.chamber}D-${m.district.replace(/^\d+/, d => d.padStart(3, '0'))}`, first_name: m.first, last_name: m.last,
      ...(biography ? { bio: { social: { biography } } } : {}),
    }
  }
  const voters = [...new Set(r.votes.flatMap(v => Object.values(v.members).flat()))].map(id => person(memberOf(members, id)))

  return {
    bill_id: billId,
    bill_number: r.number,
    title: ndTitle(r),
    description: r.title,
    state: ND_STATE,
    state_id: ND_STATE_ID,
    change_hash: hash,
    status,
    status_date: date,
    bill_type: type,
    bill_type_id: type,
    body: own,
    body_id: 0,
    current_body: r.actions.reduce<string>((at, a) => a.chamber || at, own),
    current_body_id: 0,
    url: '',
    state_link: r.url,
    pending_committee_id: held?.committee_id ?? 0,
    session_id: session.session_id,
    session,
    committee: held,
    referrals: sent,
    progress: [],
    sponsors: r.sponsors.map((s, i) => ({
      ...(s.member === null
        ? { people_id: ids.person(sponsorKey(s)), name: s.name, party: '', role: 'Committee', role_id: 3, district: '' }
        : person(memberOf(members, s.member))),
      sponsor_type_id: s.primary ? 1 : 2, sponsor_order: i + 1,
    })),
    people: voters,
    history: r.actions.map(a => ({ date: a.date, action: ndActionText(r, a), chamber: a.chamber, chamber_id: 0, importance: MAJOR.test(a.category) ? 1 : 2 })),
    sasts: [],
    // The API has none.
    subjects: [],
    votes: r.votes.map(v => ({
      roll_call_id: ids.rollCall(v.id), date: v.date, desc: v.motion, yea: v.yea, nay: v.nay, nv: 0, absent: v.absent, total: v.yea + v.nay + v.absent,
      passed: v.passed ? 1 : 0, chamber: v.chamber, chamber_id: 0, url: '', state_link: '',
      member_votes: Object.entries(v.members).flatMap(([vote, who]) => who.map(id => ({ people_id: ids.person(memberOf(members, id).key), vote_id: VOTE_IDS[vote] ?? 3, vote_text: vote }))),
    })),
    texts: await Promise.all(texts.map(async t => ({
      doc_id: ids.doc(docKey(r, t.key)), date: t.date, type: t.name, type_id: t.typeId, mime: 'application/pdf', mime_id: 2, url: '', state_link: t.url,
      // The API has no checksum. A version's number is its own, and a changed bill gets another.
      text_size: 0, text_hash: await sha256Hex(`ndleg-doc:${docKey(r, t.key)}`),
      alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
    }))),
    calendar: await Promise.all(r.hearings.map(async h => {
      const { type_id, type: kind } = eventType(h.type)
      const description = `${h.committee} ${kind.toLowerCase()}`.trim()
      return {
        type_id, type: kind, date: h.date, time: h.time, location: h.room, description, event_id: `${type_id}/${h.id}`,
        event_hash: (await sha256Hex(JSON.stringify([type_id, h.date, h.time, h.room, description]))).slice(0, 32),
      }
    })),
    amendments: amendments.map(a => ({
      amendment_id: ids.doc(docKey(r, a.key)), adopted: a.adopted ? 1 : 0, chamber: a.chamber, date: a.date, title: `Amendment ${a.key}`, description: a.name,
      mime: 'application/pdf', url: '', state_link: a.url, amendment_size: 0, amendment_hash: '',
    })),
    // Fiscal notes aren't in the API.
    supplements: [],
    extras: { agency: r.agency || null, testimony: r.testimony || null, video: r.video || null },
  }
}
