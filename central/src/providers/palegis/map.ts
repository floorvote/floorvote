import { sha256Hex, type CentralMeasure, type SyncEntry } from '../sdk'
import { PALEGIS_BASE, paNumber, type PaAction, type PaRecord } from './client'
import { PALEGIS_STATUS_BASE } from './vocabulary'

/**
 * Pure mapping from the Pennsylvania General Assembly's bill history export
 * (client.ts) to the shapes the central pipeline ingests. No I/O: ids come in
 * through `PaIds`, allocated by the caller.
 */

export const PA_STATE = 'PA'
/** The state_id central already uses for Pennsylvania, so these rows look like PA rows everywhere. */
export const PA_STATE_ID = 38

/** Pennsylvania's status codes (vocabulary.ts), named for the step. */
export const PA_STATUS = {
  introduced: PALEGIS_STATUS_BASE + 1,
  inCommittee: PALEGIS_STATUS_BASE + 2,
  reported: PALEGIS_STATUS_BASE + 3,
  passedHouse: PALEGIS_STATUS_BASE + 4,
  passedSenate: PALEGIS_STATUS_BASE + 5,
  awaitingConcurrence: PALEGIS_STATUS_BASE + 6,
  passedBoth: PALEGIS_STATUS_BASE + 7,
  presented: PALEGIS_STATUS_BASE + 8,
  filed: PALEGIS_STATUS_BASE + 9,
  defeated: PALEGIS_STATUS_BASE + 10,
  vetoed: PALEGIS_STATUS_BASE + 11,
  adopted: PALEGIS_STATUS_BASE + 12,
  approved: PALEGIS_STATUS_BASE + 13,
  unsigned: PALEGIS_STATUS_BASE + 14,
  overVeto: PALEGIS_STATUS_BASE + 15,
  electorate: PALEGIS_STATUS_BASE + 16,
} as const

// Dates.

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
}
/** "March 24, 2026", "Sept. 17, 2025". */
const WRITTEN_DATE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (\d{1,2}), (\d{4})/g

/** "03/24/26" → "2026-03-24", or null. */
function feedDate(date: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(date)
  return m ? `20${m[3]}-${m[1]}-${m[2]}` : null
}

/** The last date written in an action's text, and where it starts. */
function writtenDate(text: string): { date: string; at: number; end: number } | null {
  const m = [...text.matchAll(WRITTEN_DATE)].pop()
  if (!m) return null
  return { date: `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`, at: m.index, end: m.index + m[0].length }
}

/** An action with its date read and its text cleaned. */
interface Step extends PaAction { on: string; label: string }

/**
 * A pointer to the chamber's journal ("(Remarks see House Journal Page
 * 1405-1410), Oct. 1, 2025"). The General Assembly adds these among the older
 * actions months after the fact. They aren't something that happened to the
 * bill, and core counts history lines to tell when an action is new, so one
 * kept would announce an old action as news.
 */
const isJournalNote = (a: PaAction) => /^\(Remarks see /i.test(a.verb)

/**
 * The bill's actions, oldest first, without journal notes. An action's date
 * is the one written in its text, since the date field is sometimes the day
 * the line was entered (a bill signed on July 12 has 07/13/26). "In the
 * Senate" has no date in its text, and takes the field's.
 */
function steps(r: PaRecord, yearStart: string): Step[] {
  const out: Step[] = []
  for (const a of r.actions) {
    if (isJournalNote(a)) continue
    const written = writtenDate(a.text)
    const on = written?.date ?? feedDate(a.date) ?? out[out.length - 1]?.on ?? yearStart
    // The date shows beside the action, so it comes out of the text.
    const label = (written ? `${a.text.slice(0, written.at).replace(/[\s,]+$/, '')}${a.text.slice(written.end)}` : a.text).replace(/\s+/g, ' ').trim()
    // "In the Senate" can be entered a day after the referral that follows it, and didn't happen after it.
    const before = out[out.length - 1]
    if (written && before && before.on > on && !writtenDate(before.text)) before.on = on
    out.push({ ...a, on, label })
  }
  return out
}

// Status.

const isReferral = (a: PaAction) => /^(Re-)?(referred|committed) to$/i.test(a.verb) && a.committee !== ''
const isPassage = (a: PaAction) => /(^|and )final passage,?$/i.test(a.verb) && !/defeated|^Vote/i.test(a.verb)
const isAdoption = (a: PaAction) => /(^|and )adopted,?$/i.test(a.verb)
const isDefeat = (a: PaAction) => /defeated on final passage,?$/i.test(a.verb)

export interface PaStanding {
  status: number
  /** When it took that status. */
  statusDate: string
  /** The committee it waits in. */
  pending: { chamber: string; name: string } | null
}

/**
 * Where a bill stands, read from its actions in order. The export has no
 * status field, but its action names are a fixed list.
 */
export function paStatus(r: PaRecord, yearStart = '2025-01-01'): PaStanding {
  let status: number = PA_STATUS.introduced
  let statusDate = ''
  let pending: PaStanding['pending'] = null
  /** The printed version each chamber passed last. */
  const passed: Record<string, string> = {}
  /** What held before each vote that a later action could take back. */
  const before: { status: number; statusDate: string; passed: Record<string, string> }[] = []

  const become = (next: number, on: string) => { status = next; statusDate = on }
  const pass = (a: Step) => {
    passed[a.chamber] = a.printersNumber
    const other = a.chamber === 'H' ? 'S' : 'H'
    if (r.type === 'R' && r.subType !== 'C') become(PA_STATUS.adopted, a.on)
    else if (passed[other] === undefined) become(a.chamber === 'H' ? PA_STATUS.passedHouse : PA_STATUS.passedSenate, a.on)
    // The two chambers agree once both have passed the same printed version.
    else if (passed[other] === a.printersNumber) become(r.type === 'R' ? PA_STATUS.adopted : PA_STATUS.passedBoth, a.on)
    else become(PA_STATUS.awaitingConcurrence, a.on)
  }

  for (const a of steps(r, yearStart)) {
    if (!statusDate) statusDate = a.on
    const { verb } = a
    if (isReferral(a)) pending = { chamber: a.chamber, name: a.committee }
    else if (!/^Amended in (House|Senate) Committee|^Corrective Reprint|^Resolution to discharge|^In the /i.test(verb)) pending = null

    if (isPassage(a) || isAdoption(a)) {
      before.push({ status, statusDate, passed: { ...passed } })
      pass(a)
    } else if (/^(House|Senate) concurred in /i.test(verb)) {
      before.push({ status, statusDate, passed: { ...passed } })
      passed[a.chamber] = a.printersNumber
      // Agreeing to the other chamber's version settles it. Agreeing with changes of its own sends it back.
      const own = a.chamber === 'H' ? 'House' : 'Senate'
      const changed = new RegExp(`as (further )?amended by the ${own}`, 'i').test(a.text)
      if (changed) become(PA_STATUS.awaitingConcurrence, a.on)
      else become(r.type === 'R' ? PA_STATUS.adopted : PA_STATUS.passedBoth, a.on)
    } else if (isDefeat(a)) {
      before.push({ status, statusDate, passed: { ...passed } })
      become(PA_STATUS.defeated, a.on)
    } else if (/reconsidered,?$/i.test(verb) && /final passage|adopt|concurrence|third consideration/i.test(verb)) {
      const back = before.pop()
      if (back) {
        become(back.status, back.statusDate)
        for (const c of ['H', 'S']) delete passed[c]
        Object.assign(passed, back.passed)
      }
    } else if (/^Presented to the Governor/i.test(verb)) become(PA_STATUS.presented, a.on)
    else if (/^Approved by the Governor/i.test(verb)) become(PA_STATUS.approved, a.on)
    else if (/^Became Law without/i.test(verb)) become(PA_STATUS.unsigned, a.on)
    else if (/^Vetoed by the Governor/i.test(verb)) become(PA_STATUS.vetoed, a.on)
    // A vetoed bill gets an act number only when both chambers override the veto.
    else if (/^Act No\./i.test(verb) && status === PA_STATUS.vetoed) become(PA_STATUS.overVeto, a.on)
    else if (/^Filed in the Office of the Secretary/i.test(verb)) become(PA_STATUS.filed, a.on)
    else if (/^Approved by the Electorate/i.test(verb)) become(PA_STATUS.electorate, a.on)
    else if (status <= PA_STATUS.reported) {
      // Committee steps count until the first chamber votes.
      if (isReferral(a)) become(PA_STATUS.inCommittee, a.on)
      else if (/^(Re-)?reported /i.test(verb)) become(PA_STATUS.reported, a.on)
    }
  }
  return { status, statusDate, pending }
}

// Names.

const SMALL_WORDS = new Set(['and', 'of', 'the', 'for', 'on', 'in', 'to'])

/** "TOURISM, RECREATION AND ECONOMIC DEVELOPMENT" → "Tourism, Recreation and Economic Development". */
export function paCommitteeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
    .replace(/[a-z]+/g, (w, at: number) => (at > 0 && SMALL_WORDS.has(w) ? w : w[0].toUpperCase() + w.slice(1)))
}

/** "J. HARRIS" → "J. Harris", "O'MARA" → "O'Mara", "McNEILL" → "McNeill". The export has surnames only, in capitals. */
export function paSponsorName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
    .replace(/(Mc|Mac)?([A-Z]+)/g, (_m, prefix: string | undefined, rest: string) => (prefix ?? '') + rest[0] + rest.slice(1).toLowerCase())
}

/** "HB0017" → "HB17". */
export function paDisplayNumber(r: Pick<PaRecord, 'body' | 'type' | 'number'>): string {
  return `${r.body}${r.type}${Number(r.number)}`
}

/** The bill's key in provider_ids and provider_records: "2025_0/HB0017". */
export function paNativeKey(tag: string, r: Pick<PaRecord, 'body' | 'type' | 'number'>): string {
  return `${tag}/${paNumber(r)}`
}

/** The bill's page: /legislation/bills/2025/hb17, and /legislation/bills/2023/1/hb1 in a special session. */
export function paBillUrl(tag: string, r: Pick<PaRecord, 'body' | 'type' | 'number'>): string {
  const [year, special] = tag.split('_')
  return `${PALEGIS_BASE}/legislation/bills/${year}/${special === '0' ? '' : `${special}/`}${paDisplayNumber(r).toLowerCase()}`
}

/** Joint resolutions propose constitutional amendments, and are numbered as bills. */
export function paBillType(r: Pick<PaRecord, 'type' | 'subType'>): { type: string; typeId: string } {
  if (r.type === 'R') return r.subType === 'C' ? { type: 'CR', typeId: '4' } : { type: 'R', typeId: '2' }
  return r.subType === 'J' ? { type: 'JR', typeId: '3' } : { type: 'B', typeId: '1' }
}

// Ids.

/**
 * A committee's native key: its chamber and its name, with case and spacing
 * folded. Both chambers have an Appropriations committee, and they differ.
 */
export function paCommitteeKey(chamber: string, name: string): string {
  return `${chamber}/${name.trim().replace(/\s+/g, ' ').toLowerCase()}`
}

/**
 * A sponsor's native key: the chamber, district, and name. The district tells
 * two members of one surname apart, and the name tells a member from the one
 * who held the seat before.
 */
function personKey(s: PaRecord['sponsors'][number]): string {
  return `${s.body}/${Number(s.district)}/${s.name.toUpperCase()}`
}

/** A bill whose sponsors all withdrew lists "SPONSORS WITHDRAWN", from district 600, in their place. */
const members = (r: PaRecord) => r.sponsors.filter(s => !/^SPONSORS? WITHDRAWN$/i.test(s.name))

const textKey = (tag: string, r: PaRecord, printersNumber: string) => `${paNativeKey(tag, r)}/PN${printersNumber}`
/** Amendment numbers run through a session, but one amendment may be listed on two bills. */
const amendmentKey = (tag: string, r: PaRecord, number: string) => `${paNativeKey(tag, r)}/${number}`
const documentKey = (tag: string, r: PaRecord, d: PaRecord['documents'][number]) => `${paNativeKey(tag, r)}/PN${d.printersNumber}/${d.name.toLowerCase()}`

interface Vote { key: string; step: Step; yea: number; nay: number }

/**
 * The actions with a vote. The export numbers no roll calls, so a vote's key
 * is its bill, date, chamber, and action, and its place among the votes that
 * share all four (a day's several amendments).
 */
function votes(tag: string, r: PaRecord, all: readonly Step[]): Vote[] {
  const count = new Map<string, number>()
  return all.flatMap((step): Vote[] => {
    const tally = /^\((\d+)-(\d+)\)$/.exec(step.vote)
    if (!tally) return []
    const verb = step.verb.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')
    const base = `${paNativeKey(tag, r)}/${step.on}/${step.chamber}/${verb}`
    const n = (count.get(base) ?? 0) + 1
    count.set(base, n)
    return [{ key: `${base}/${n}`, step, yea: Number(tally[1]), nay: Number(tally[2]) }]
  })
}

/** Whether the motion voted on carried. The action says when one failed; a few motions need more than most of the votes. */
function carried(v: Vote): boolean {
  const failed = /defeated|non-concurred/i.test(v.step.label) && !/reconsidered/i.test(v.step.label)
  return !failed && v.yea > v.nay
}

/** Every id buildPaBill asks PaIds for, by kind. Texts come oldest first, so a newer one's id is higher. */
export function paIdKeys(tag: string, r: PaRecord): { people: string[]; docs: string[]; committees: string[]; rollCalls: string[] } {
  return {
    people: members(r).map(personKey),
    docs: [
      ...[...r.texts].reverse().map(t => textKey(tag, r, t.number)),
      ...r.amendments.map(a => amendmentKey(tag, r, a.number)),
      ...r.documents.map(d => documentKey(tag, r, d)),
    ],
    committees: [...new Set(r.actions.filter(isReferral).map(a => paCommitteeKey(a.chamber, a.committee)))],
    rollCalls: votes(tag, r, steps(r, yearStartOf(tag))).map(v => v.key),
  }
}

export interface PaIds {
  /** By personKey. */
  person(key: string): number
  /** A text, amendment, or fiscal note. */
  doc(key: string): number
  committee(chamber: string, name: string): number
  rollCall(key: string): number
}

const yearStartOf = (tag: string) => `${tag.slice(0, 4)}-01-01`

/** The record's hash, the change signal. Journal notes are left out, since nothing shown comes from them. */
export function paRecordHash(r: PaRecord): Promise<string> {
  return sha256Hex(JSON.stringify({ ...r, actions: r.actions.filter(a => !isJournalNote(a)) }))
}

export function toPaMasterListEntry(r: PaRecord, tag: string, billId: number, hash: string): SyncEntry {
  const last = steps(r, yearStartOf(tag)).pop()
  const { status, statusDate } = paStatus(r, yearStartOf(tag))
  return {
    bill_id: billId,
    number: paDisplayNumber(r),
    change_hash: hash,
    title: r.shortTitle,
    description: r.shortTitle,
    status,
    status_date: statusDate || undefined,
    last_action: last?.label,
    last_action_date: last?.on,
    state_link: paBillUrl(tag, r),
    bill_type: paBillType(r).type,
  }
}

/** "Act No. 22 of 2026" → "Act 22 of 2026". */
function actExtra(all: readonly Step[]): string | null {
  const m = /^Act No\.\s*(\S+ of \d{4})/i.exec(all.filter(a => /^Act No\./i.test(a.verb)).pop()?.text ?? '')
  return m ? `Act ${m[1]}` : null
}

export interface PaSession { session_id: number; session_name: string; year_start: number; year_end: number }

export async function buildPaBill(
  r: PaRecord, tag: string, billId: number, hash: string, session: PaSession, ids: PaIds,
): Promise<CentralMeasure> {
  const yearStart = yearStartOf(tag)
  const all = steps(r, yearStart)
  const { status, statusDate, pending } = paStatus(r, yearStart)
  const type = paBillType(r)

  // The export dates no printed version, so each takes the date of the first action on it, and never one
  // before the version it replaced (a bill can go back to an earlier printer's number).
  const printed = new Map<string, string>()
  let newest = all[0]?.on ?? yearStart
  for (const t of [...r.texts].reverse()) {
    const first = all.find(a => a.printersNumber === t.number)?.on
    if (first && first > newest) newest = first
    printed.set(t.number, newest)
  }
  const texts: CentralMeasure['texts'] = await Promise.all([...r.texts].reverse().map(async t => {
    const docId = ids.doc(textKey(tag, r, t.number))
    return {
      doc_id: docId, date: printed.get(t.number)!, type: `Printer's No. ${Number(t.number)}`, type_id: 1,
      mime: 'application/pdf', mime_id: 2, url: '', state_link: t.url,
      // The export has no checksum, so the hash names the document by its id: stable, and new with each printed version.
      text_size: 0, text_hash: await sha256Hex(`palegis-doc:${docId}`),
      alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
    }
  }))

  const sponsors: CentralMeasure['sponsors'] = members(r).map((s, i) => ({
    people_id: ids.person(personKey(s)), name: paSponsorName(s.name), party: s.party,
    role: s.body === 'S' ? 'Sen' : 'Rep', role_id: s.body === 'S' ? 2 : 1,
    district: `${s.body}D-${String(Number(s.district)).padStart(3, '0')}`,
    sponsor_type_id: i === 0 ? 1 : 2, sponsor_order: i + 1,
  }))

  const committee = (chamber: string, name: string) => ({
    committee_id: ids.committee(chamber, name), chamber, chamber_id: 0, name: paCommitteeName(name),
  })
  const held = pending ? committee(pending.chamber, pending.name) : null

  return {
    bill_id: billId,
    bill_number: paDisplayNumber(r),
    title: r.shortTitle,
    description: r.shortTitle,
    state: PA_STATE,
    state_id: PA_STATE_ID,
    change_hash: hash,
    status,
    status_date: statusDate,
    bill_type: type.type,
    bill_type_id: type.typeId,
    body: r.body,
    body_id: 0,
    current_body: all.filter(a => a.chamber !== 'E').pop()?.chamber ?? r.body,
    current_body_id: 0,
    url: '',
    state_link: paBillUrl(tag, r),
    pending_committee_id: held?.committee_id ?? 0,
    session_id: session.session_id,
    session,
    committee: held,
    referrals: all.filter(isReferral).map(a => ({ date: a.on, ...committee(a.chamber, a.committee) })),
    progress: [],
    sponsors,
    history: all.map(a => ({
      date: a.on, action: a.label, chamber: a.chamber === 'E' ? '' : a.chamber, chamber_id: 0,
      importance: a.chamber === 'E' || isReferral(a) || isPassage(a) || isAdoption(a) || isDefeat(a) || /concurred in /i.test(a.verb) ? 1 : 2,
    })),
    sasts: [],
    subjects: [],
    votes: votes(tag, r, all).map(v => ({
      roll_call_id: ids.rollCall(v.key), date: v.step.on, desc: v.step.label.replace(/\s*\(\d+-\d+\)$/, ''),
      yea: v.yea, nay: v.nay, nv: 0, absent: 0, total: v.yea + v.nay, passed: carried(v) ? 1 : 0,
      chamber: v.step.chamber, chamber_id: 0, url: '', state_link: paBillUrl(tag, r),
    })),
    texts,
    // No `calendar`: the export says nothing about hearings, so it is no evidence that there are none.
    amendments: r.amendments.map(a => ({
      // The export doesn't say whether an amendment was adopted, so none is marked adopted.
      amendment_id: ids.doc(amendmentKey(tag, r, a.number)), adopted: 0, chamber: a.chamber, date: feedDate(a.date) ?? '',
      title: `Amendment ${a.number} to Printer's No. ${Number(a.amendsPN)}`, description: '',
      mime: 'application/pdf', url: '', state_link: a.url, amendment_size: 0, amendment_hash: '',
    })),
    supplements: r.documents.map(d => ({
      supplement_id: ids.doc(documentKey(tag, r, d)), date: printed.get(d.printersNumber) ?? all[0]?.on ?? yearStart,
      type_id: /fiscal/i.test(d.name) ? 1 : 2, type: /fiscal/i.test(d.name) ? 'Fiscal Note' : d.name,
      title: `${d.name}, Printer's No. ${Number(d.printersNumber)}`, description: '',
      mime: 'application/pdf', url: '', state_link: d.url, supplement_size: 0, supplement_hash: '',
    })),
    extras: {
      act: actExtra(all),
      memo: r.memo?.title ?? null,
      memoLink: r.memo?.url ?? null,
    },
  }
}
