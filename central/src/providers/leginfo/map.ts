import { sha256Hex, type CentralMeasure, type SyncEntry } from '../sdk'

/**
 * Maps a California measure, joined from the bulk file's tables (snapshot.ts),
 * into central's shapes. Field by field, what is used and what is left out is
 * in inventory.ts.
 */
export const CA_STATE = 'CA'
/** The state_id central already uses for California. */
export const CA_STATE_ID = 5
/** The Legislature's website. Bills link to it, and nothing is fetched from it (client.ts). */
export const LEGINFO_BASE = 'https://leginfo.legislature.ca.gov'

export type House = 'A' | 'S'

export interface CaAuthor {
  /** Central's person id. */
  id: number
  name: string
  house: House | ''
  party: string
  /** "048", or '' for a committee. */
  district: string
  /** PRIMARY for the one lead author the Legislature marks as such, else LEAD_AUTHOR, PRINCIPAL_COAUTHOR, or COAUTHOR. */
  part: string
}

export interface CaAction {
  date: string
  text: string
  /** Who has the measure at the action, still the sender when it goes on to the other house: "Assembly", "Senate", "Governor", or "Secretary of State". */
  at: string
  /** The place within it: "Committee", "Floor", "Desk", "Rules", "E&E". */
  place: string
  /** A committee's code ("CX08"), or the order of business ("Third Reading"). */
  item: string
  /** The Legislature's status for the measure after the action. */
  status: string
  /** 1 when the action was later rescinded or reconsidered, so it no longer stands. */
  undone?: 1
}

export interface CaVote {
  key: string
  date: string
  /** The committee's code, or AFLOOR or SFLOOR. */
  code: string
  motion: string
  passed: boolean
  yea: number
  nay: number
  abstain: number
  /** The members, by central's person id. Null for a name the Legislature's member list doesn't have. */
  yeas: (number | null)[]
  nays: (number | null)[]
  none: (number | null)[]
}

export interface CaVersion {
  id: string
  date: string
  /** "Introduced", "Amended Assembly", "Enrolled", "Chaptered". */
  action: string
  /** The CRC-32 of the version's XML, or '' when the file has none for it. */
  crc: string
}

export interface CaHearing { date: string; time: string; location: string; code: string }
export interface CaAnalysis { id: string; by: string; date: string }

/** One measure, joined from the tables. Lists are oldest first. */
export interface CaRecord extends CaHead {
  versions: CaVersion[]
  authors: CaAuthor[]
  actions: CaAction[]
  votes: CaVote[]
  hearings: CaHearing[]
  analyses: CaAnalysis[]
}

interface CaHead {
  /** "202520260AB1". */
  id: string
  type: string
  number: number
  /** 0 for the regular session, else the extraordinary session's number. */
  special: number
  title: string
  status: string
  chapter: { year: string; type: string; session: string; number: string } | null
  flags: { voteRequired: string | null; appropriation: boolean; fiscalCommittee: boolean; localProgram: boolean; urgency: boolean; taxLevy: boolean }
  /** The name of every committee the record names by code. */
  committees: Record<string, string>
}

/**
 * A measure as core stores it. Each list item is one string, its values parted
 * by tabs: a session's 5,000 measures are all in memory during a pass, and as objects
 * the 2025-2026 session's took 137 MB of a Worker's 128, against 33 MB like this.
 */
export interface CaStored extends CaHead {
  versions: string[]
  authors: string[]
  actions: string[]
  votes: string[]
  hearings: string[]
  analyses: string[]
}

const line = (...values: (string | number)[]) => values.join('\t')
const members = (list: (number | null)[]) => list.map(id => id ?? 0).join(' ')
const memberList = (s: string) => s === '' ? [] : s.split(' ').map(id => Number(id) || null)

/** One item of each of a stored record's lists, as its string. No value holds a tab, which is what parts the file's own columns. */
export const pack = {
  version: (v: CaVersion) => line(v.id, v.date, v.action, v.crc),
  author: (a: CaAuthor) => line(a.id, a.name, a.house, a.party, a.district, a.part),
  action: (a: CaAction) => line(a.date, a.at, a.place, a.item, a.status, a.undone ?? '', a.text),
  vote: (v: CaVote) => line(v.key, v.date, v.code, v.motion, v.passed ? 1 : 0, v.yea, v.nay, v.abstain, members(v.yeas), members(v.nays), members(v.none)),
  hearing: (h: CaHearing) => line(h.date, h.time, h.code, h.location),
  analysis: (a: CaAnalysis) => line(a.id, a.date, a.by),
}

export function unpack(s: CaStored): CaRecord {
  const each = <T>(list: string[], read: (v: string[]) => T) => list.map(l => read(l.split('\t')))
  return {
    ...s,
    versions: each(s.versions, ([id, date, action, crc]) => ({ id, date, action, crc })),
    authors: each(s.authors, ([id, name, house, party, district, part]) => ({ id: Number(id), name, house: house as House | '', party, district, part })),
    actions: each(s.actions, ([date, at, place, item, status, undone, text]) => ({ date, at, place, item, status, text, ...(undone ? { undone: 1 as const } : {}) })),
    votes: each(s.votes, ([key, date, code, motion, passed, yea, nay, abstain, yeas, nays, none]) => ({
      key, date, code, motion, passed: passed === '1', yea: Number(yea), nay: Number(nay), abstain: Number(abstain),
      yeas: memberList(yeas), nays: memberList(nays), none: memberList(none),
    })),
    hearings: each(s.hearings, ([date, time, code, location]) => ({ date, time, code, location })),
    analyses: each(s.analyses, ([id, date, by]) => ({ id, date, by })),
  }
}

/** The measure types to list. The file also holds a few rows for the houses' own use ("GRP"). */
export const CA_TYPES: readonly string[] = ['AB', 'SB', 'ACA', 'SCA', 'ACR', 'SCR', 'AJR', 'SJR', 'HR', 'SR']

/** The house a measure starts in. HR is the Assembly's House Resolution. */
export const originOf = (type: string): House => type.startsWith('S') ? 'S' : 'A'
const houseAt = (at: string): House | null => at === 'Assembly' ? 'A' : at === 'Senate' ? 'S' : null
const HOUSE_NAME: Record<House, string> = { A: 'Assembly', S: 'Senate' }
const COMMITTEE = /^C[SXZ]\d/
/** The house a committee or floor code belongs to: CX08 and AFLOOR are the Assembly's, CS60 and SFLOOR the Senate's. */
export const houseOfCode = (code: string): House | '' => /^(CX|AF)/.test(code) ? 'A' : /^(CS|SF)/.test(code) ? 'S' : ''

/** "AB 1" is AB1, and in the first extraordinary session ABX1-1, as the Legislature writes them. */
export function caDisplayNumber(r: Pick<CaRecord, 'type' | 'number' | 'special'>): string {
  return r.special > 0 ? `${r.type}X${r.special}-${r.number}` : `${r.type}${r.number}`
}

export const caBillUrl = (id: string) => `${LEGINFO_BASE}/faces/billNavClient.xhtml?bill_id=${id}`

/**
 * A version's page on the Legislature's website. The version is a fragment, as
 * the site's own links have it, which also keeps core from fetching the page
 * (`isVersionAddressable`). Its text comes from the bulk file (text.ts).
 */
export const caTextUrl = (billId: string, versionId: string) =>
  `${LEGINFO_BASE}/faces/billTextClient.xhtml?bill_id=${billId}#${versionId.slice(-5)}`

/** The version a text link names: bill 202520260AB1's #99INT is version 20250AB199INT. */
export function versionOfUrl(url: string): { billId: string; versionId: string } | null {
  const m = /\?bill_id=((\d{4})\d{4}(\d[A-Z]+\d+))#(\d{2}[A-Z]{3})$/.exec(url)
  return m ? { billId: m[1], versionId: `${m[2]}${m[3]}${m[4]}` } : null
}

/** A committee's native key: its house and name, with case and spacing folded. The codes are the file's own. */
export const caCommitteeKey = (house: string, name: string) => `${house}/${name.trim().replace(/\s+/g, ' ').toLowerCase()}`

// Status.

export interface CaStep extends CaAction {
  /** The status after the action. */
  code: number
  /** The house that acted, or '' for the Governor and the Secretary of State. */
  by: House | ''
}

/**
 * Walk the actions, oldest first, giving each the status it left the measure
 * with and the house that took it. An action's `at` is the house that acted,
 * even for the one that sends the measure to the other.
 */
export function caSteps(r: Pick<CaRecord, 'type' | 'actions'>): CaStep[] {
  const simple = r.type === 'HR' || r.type === 'SR'
  let code = 601
  /** The status to go back to when a failure is reconsidered. */
  let standing = 601
  let vetoed = false
  let where: House = originOf(r.type)
  return r.actions.map((a): CaStep => {
    const house = houseAt(a.at)
    const governor = /^(vetoed|approved) by the governor/i.test(a.text)
    const by: House | '' = governor ? '' : house ?? (a.at ? '' : where)
    if (house) where = house
    if (a.undone || !a.status) return { ...a, code, by }

    const next = (() => {
      switch (a.status) {
        case 'Chaptered': return 616
        case 'Signed by Governor': return 615
        case 'Vetoed': vetoed = true; return 613
      }
      // The Legislature may take a veto up, and the bill reads as in floor process again. It stays vetoed until enacted.
      if (vetoed) return 613
      switch (a.status) {
        case 'Died': return 612
        case 'Failed': return 611
        case 'Failed Passage in Committee': return 610
        case 'Enrolled': return a.at === 'Governor' ? 608 : 609
        case 'Passed':
          if (simple) return 614
          if (a.item === 'Enrollment') return 607
          return by === 'S' ? 605 : 604
      }
      if (a.item === 'Enrollment') return 607
      if (a.item === 'Unfinished Business' || /concurrence in (senate|assembly) amendments pending/i.test(a.text)) return 606
      // A measure keeps the furthest a house has taken it while the other's committees and floor work on it.
      if (standing >= 604) return standing
      if (a.place === 'Committee' || a.status === 'In Committee Process') return 602
      if (a.status === 'In Floor Process') return 603
      return standing === 601 ? 601 : 602
    })()
    code = next
    if (next < 610 || next > 612) standing = next
    return { ...a, code, by }
  })
}

/**
 * The measure's status and when it was reached. The bill's own row has the
 * Legislature's current status, and it agreed with the last action on all but
 * the measures with no action in the whole 2025-2026 session, so one that
 * doesn't is treated as an action the history hasn't caught up with.
 */
export function caStatus(r: Pick<CaRecord, 'type' | 'actions' | 'status'>): { status: number; statusDate: string } {
  let actions = r.actions
  const last = actions.filter(a => a.status).pop()
  if (r.status && last && r.status !== last.status) {
    actions = [...actions, { ...last, text: '', undone: undefined, status: r.status, date: actions[actions.length - 1].date }]
  }
  let status = 601
  let statusDate = actions[0]?.date ?? r.actions[0]?.date ?? ''
  for (const s of caSteps({ type: r.type, actions })) {
    if (s.code !== status) statusDate = s.date
    status = s.code
  }
  return { status, statusDate }
}

interface Referral { date: string; house: House; code: string }

/** Each time the measure entered a committee other than the one it was in, and the committee it is in now. */
function caReferrals(r: CaRecord): { referrals: Referral[]; held: Referral | null } {
  const referrals: Referral[] = []
  let held = null as Referral | null
  for (const a of r.actions) {
    if (!a.at) continue
    const house = houseAt(a.at)
    if (a.place !== 'Committee' || !house || !COMMITTEE.test(a.item)) { held = null; continue }
    if (held?.code === a.item) continue
    held = { date: a.date, house, code: a.item }
    referrals.push(held)
  }
  // A measure that died in committee is no longer before it.
  const over = caStatus(r).status
  return { referrals, held: over === 612 || over >= 613 ? null : held }
}

// Ids.

/** Every id buildCaBill asks CaIds for, by kind. Texts come oldest first, so a newer one's id is higher. */
export function caIdKeys(r: CaRecord): { docs: string[]; committees: string[]; rollCalls: string[] } {
  return {
    docs: [...r.versions.map(v => v.id), ...r.analyses.map(a => `analysis/${a.id}`)],
    committees: [...new Set(caReferrals(r).referrals.map(f => caCommitteeKey(f.house, r.committees[f.code] ?? f.code)))],
    rollCalls: r.votes.map(v => `${r.id}/${v.key}`),
  }
}

export interface CaIds {
  /** A version's id, or an analysis's as "analysis/123". */
  doc(key: string): number
  committee(key: string): number
  rollCall(key: string): number
}

export const caRecordHash = (r: CaStored): Promise<string> => sha256Hex(JSON.stringify(r))

export function toCaMasterListEntry(r: CaRecord, billId: number, hash: string): SyncEntry {
  const last = r.actions[r.actions.length - 1]
  const { status, statusDate } = caStatus(r)
  return {
    bill_id: billId,
    number: caDisplayNumber(r),
    change_hash: hash,
    title: r.title,
    description: r.title,
    status,
    status_date: statusDate || undefined,
    last_action: last?.text,
    last_action_date: last?.date,
    state_link: caBillUrl(r.id),
    bill_type: r.type,
  }
}

/** "Chapter 472, Statutes of 2025", "Resolution Chapter 12, Statutes of 2026". */
function chapterExtra(c: CaRecord['chapter']): string | null {
  if (!c) return null
  const session = c.session && c.session !== '0' ? ` (Extraordinary Session ${c.session})` : ''
  return `${c.type === 'CHR' ? 'Resolution Chapter' : 'Chapter'} ${c.number}, Statutes of ${c.year}${session}`
}

const TEXT_TYPES: [RegExp, number][] = [[/^introduced/i, 1], [/^amended/i, 3], [/^enrolled/i, 5], [/^chaptered/i, 6]]
const PART_ORDER = ['PRIMARY', 'LEAD_AUTHOR', 'PRINCIPAL_COAUTHOR', 'COAUTHOR']

/** "ASSEMBLY FLOOR ANALYSIS" and "Sen. Floor Analyses" name themselves; a committee's is named for it. */
function analysisTitle(by: string): string {
  if (!/analys[ei]s/i.test(by)) return `${by} analysis`
  return by === by.toUpperCase() ? by.charAt(0) + by.slice(1).toLowerCase() : by
}

export interface CaSession { session_id: number; session_name: string; year_start: number; year_end: number }

export async function buildCaBill(
  r: CaRecord, billId: number, hash: string, session: CaSession, ids: CaIds,
): Promise<CentralMeasure> {
  const steps = caSteps(r)
  const { status, statusDate } = caStatus(r)
  const { referrals, held } = caReferrals(r)
  const committee = (f: Referral) => {
    const name = r.committees[f.code] ?? f.code
    return { committee_id: ids.committee(caCommitteeKey(f.house, name)), chamber: f.house, chamber_id: 0, name }
  }
  const pending = held ? committee(held) : null
  const origin = originOf(r.type)
  const authors = [...r.authors].sort((a, b) => PART_ORDER.indexOf(a.part) - PART_ORDER.indexOf(b.part))

  const texts: CentralMeasure['texts'] = await Promise.all(r.versions.map(async v => ({
    doc_id: ids.doc(v.id), date: v.date, type: v.action, type_id: TEXT_TYPES.find(([p]) => p.test(v.action))?.[1] ?? 0,
    mime: 'text/html', mime_id: 1, url: '', state_link: caTextUrl(r.id, v.id),
    // The file's checksum of the version's XML, so a version the Legislature corrects is read again.
    text_size: 0, text_hash: await sha256Hex(`leginfo-text:${v.id}:${v.crc}`),
    alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
  })))

  const calendar: CentralMeasure['calendar'] = await Promise.all(r.hearings.map(async h => {
    const house = houseOfCode(h.code)
    const name = r.committees[h.code] ?? h.code
    const description = `${house ? `${HOUSE_NAME[house]} ` : ''}${name} hearing`
    return {
      type_id: 1, type: 'Hearing', date: h.date, time: h.time, location: h.location, description,
      event_hash: (await sha256Hex(`1|${h.date}|${h.time}|${h.location}|${description}`)).slice(0, 32),
    }
  }))

  return {
    bill_id: billId,
    bill_number: caDisplayNumber(r),
    title: r.title,
    description: r.title,
    state: CA_STATE,
    state_id: CA_STATE_ID,
    change_hash: hash,
    status,
    status_date: statusDate,
    bill_type: r.type,
    bill_type_id: String(CA_TYPES.indexOf(r.type) + 1),
    body: origin,
    body_id: 0,
    current_body: houseAt(r.actions.filter(a => houseAt(a.at)).pop()?.at ?? '') ?? origin,
    current_body_id: 0,
    url: '',
    state_link: caBillUrl(r.id),
    pending_committee_id: pending?.committee_id ?? 0,
    session_id: session.session_id,
    session,
    committee: pending,
    referrals: referrals.map(f => ({ date: f.date, ...committee(f) })),
    progress: [],
    sponsors: authors.map((a, i) => ({
      people_id: a.id, name: a.name, party: a.party,
      role: a.district ? (a.house === 'S' ? 'Sen' : 'Rep') : '', role_id: a.district ? (a.house === 'S' ? 2 : 1) : 0,
      district: a.district ? `${a.house === 'S' ? 'SD' : 'HD'}-${a.district}` : '',
      sponsor_type_id: a.part === 'PRIMARY' || a.part === 'LEAD_AUTHOR' ? 1 : 2, sponsor_order: i + 1,
    })),
    history: steps.map((s, i) => ({
      date: s.date, action: s.text, chamber: s.by, chamber_id: 0,
      importance: s.code !== (steps[i - 1]?.code ?? 0) || (s.place === 'Committee' && s.item !== steps[i - 1]?.item) ? 1 : 2,
    })),
    sasts: [],
    subjects: [],
    votes: r.votes.map(v => ({
      roll_call_id: ids.rollCall(`${r.id}/${v.key}`), date: v.date,
      desc: /FLOOR$/.test(v.code) || !r.committees[v.code] ? v.motion : `${r.committees[v.code]}: ${v.motion}`,
      yea: v.yea, nay: v.nay,
      // Senate committees report no count of members who didn't vote, but list them.
      nv: Math.max(v.abstain, v.none.length), absent: 0, total: v.yea + v.nay + Math.max(v.abstain, v.none.length),
      passed: v.passed ? 1 : 0, chamber: houseOfCode(v.code), chamber_id: 0, url: '', state_link: caBillUrl(r.id),
      member_votes: [
        ...v.yeas.map(id => ({ people_id: id, vote_id: 1, vote_text: 'Yea' })),
        ...v.nays.map(id => ({ people_id: id, vote_id: 2, vote_text: 'Nay' })),
        ...v.none.map(id => ({ people_id: id, vote_id: 3, vote_text: 'Not Voting' })),
      ],
    })),
    texts,
    calendar,
    amendments: [],
    supplements: r.analyses.map(a => ({
      supplement_id: ids.doc(`analysis/${a.id}`), date: a.date, type_id: 2, type: 'Analysis', title: analysisTitle(a.by), description: '',
      mime: 'text/html', url: '', state_link: `${LEGINFO_BASE}/faces/billAnalysisClient.xhtml?bill_id=${r.id}`,
      supplement_size: 0, supplement_hash: '',
    })),
    extras: {
      chapter: chapterExtra(r.chapter),
      voteRequired: r.flags.voteRequired,
      urgency: r.flags.urgency ? 'Yes' : null,
      taxLevy: r.flags.taxLevy ? 'Yes' : null,
      appropriation: r.flags.appropriation ? 'Yes' : null,
      localProgram: r.flags.localProgram ? 'Yes' : null,
      fiscalCommittee: r.flags.fiscalCommittee ? 'Yes' : null,
    },
  }
}
