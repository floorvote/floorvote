import { sha256Hex, type CentralMeasure, type SyncEntry } from '../sdk'
import { ALISON_BASE, type AlRow } from './client'
import { ALISON_STATUS_BASE } from './vocabulary'

/**
 * Pure mapping from ALISON's API (client.ts) to the shapes the central
 * pipeline ingests. No I/O: ids come in through `AlIds`, allocated by the
 * caller.
 */

export const AL_STATE = 'AL'
/** The state_id central already uses for Alabama, so these rows look like AL rows everywhere. */
export const AL_STATE_ID = 1

/** Alabama's status codes (vocabulary.ts), named for the step. */
export const AL_STATUS = {
  pending: ALISON_STATUS_BASE + 1,
  firstReading: ALISON_STATUS_BASE + 2,
  inCommittee: ALISON_STATUS_BASE + 3,
  originCommittee: ALISON_STATUS_BASE + 4,
  originReported: ALISON_STATUS_BASE + 5,
  originSecondReading: ALISON_STATUS_BASE + 6,
  originThirdReading: ALISON_STATUS_BASE + 7,
  originCarriedOver: ALISON_STATUS_BASE + 8,
  passedOrigin: ALISON_STATUS_BASE + 9,
  secondFirstReading: ALISON_STATUS_BASE + 10,
  secondCommittee: ALISON_STATUS_BASE + 11,
  secondReported: ALISON_STATUS_BASE + 12,
  secondSecondReading: ALISON_STATUS_BASE + 13,
  secondThirdReading: ALISON_STATUS_BASE + 14,
  secondCarriedOver: ALISON_STATUS_BASE + 15,
  passedSecond: ALISON_STATUS_BASE + 16,
  readyToEnroll: ALISON_STATUS_BASE + 17,
  enrolled: ALISON_STATUS_BASE + 18,
  originPostponed: ALISON_STATUS_BASE + 19,
  secondPostponed: ALISON_STATUS_BASE + 20,
  vetoed: ALISON_STATUS_BASE + 21,
  pocketVeto: ALISON_STATUS_BASE + 22,
  adopted: ALISON_STATUS_BASE + 23,
  confirmed: ALISON_STATUS_BASE + 24,
  enacted: ALISON_STATUS_BASE + 25,
} as const

/** The Legislature's `currentStatus` values, every one its 2023 through 2026 sessions ended with but the two "Carried Over". */
const STATUS_BY_NAME: Readonly<Record<string, number>> = {
  'pending': AL_STATUS.pending,
  'read first time in house of origin': AL_STATUS.firstReading,
  'pending in committee': AL_STATUS.inCommittee,
  'pending committee action in house of origin': AL_STATUS.originCommittee,
  'reported': AL_STATUS.originReported,
  'reported out of committee in house of origin': AL_STATUS.originReported,
  'read second time in house of origin': AL_STATUS.originSecondReading,
  'on third reading in house of origin': AL_STATUS.originThirdReading,
  'passed by house of origin': AL_STATUS.passedOrigin,
  'read first time in second house': AL_STATUS.secondFirstReading,
  'pending committee action in second house': AL_STATUS.secondCommittee,
  'reported out of committee in second house': AL_STATUS.secondReported,
  'read second time in second house': AL_STATUS.secondSecondReading,
  'on third reading in second house': AL_STATUS.secondThirdReading,
  'passed by second house': AL_STATUS.passedSecond,
  'ready to enroll': AL_STATUS.readyToEnroll,
  'enrolled': AL_STATUS.enrolled,
  'indefinitely postponed in house of origin': AL_STATUS.originPostponed,
  'indefinitely postponed in second house': AL_STATUS.secondPostponed,
  'vetoed': AL_STATUS.vetoed,
  'pocket veto': AL_STATUS.pocketVeto,
  'enacted': AL_STATUS.enacted,
}

export interface AlAction {
  date: string
  /** "H", "S", or "" where the row names no house. */
  house: string
  matter: string
  committee?: string
  /** The amendment or substitute the action was on. */
  amendment?: { id: number; number: string; kind: string; url: string }
}
export interface AlNote { id: string; description: string; date: string; url: string }
export interface AlText { kind: 'Introduced' | 'Engrossed' | 'Enrolled' | 'Re-enrolled'; url: string }

/** One instrument with its history and fiscal notes, reduced to what the mapping reads. This is what central stores. */
export interface AlRecord {
  session: string
  /** "HB1", "SJR12", "SCF5". */
  number: string
  /** "B", "R", or "CF". */
  type: string
  house: string
  title: string
  subject: string
  status: string
  currentHouse: string
  passedOrigin: boolean
  passedSecond: boolean
  lastActionDate: string
  startDate: string
  confirmed: boolean
  sponsor: string
  cosponsors: string[]
  companion: string
  /** Oldest first. */
  texts: AlText[]
  /** Oldest first. */
  actions: AlAction[]
  notes: AlNote[]
  extras: { act: string; actLink: string; actSummary: string; effective: string; effectiveOther: string; board: string; appointedBy: string }
}

// Reading rows.

/** A field's text, trimmed, with its runs of spaces and line breaks closed up. "" for null. */
const text = (r: AlRow, field: string): string => {
  const v = r[field]
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
}
/** A field's day, YYYY-MM-DD. Some fields carry a time too. "" when it has none. */
const day = (r: AlRow, field: string): string => /^\d{4}-\d{2}-\d{2}/.exec(text(r, field))?.[0] ?? ''
const house = (name: string): string => (/^house$/i.test(name) ? 'H' : /^senate$/i.test(name) ? 'S' : '')

function toAction(r: AlRow): AlAction {
  const amendment = text(r, 'amdSubFileUrl') && typeof r.amdId === 'number'
    ? { amendment: { id: r.amdId, number: text(r, 'amdSub'), kind: text(r, 'amdSubType'), url: text(r, 'amdSubFileUrl') } }
    : {}
  const committee = text(r, 'committee')
  return { date: day(r, 'calendarDate'), house: house(text(r, 'body')), matter: text(r, 'matter'), ...(committee ? { committee } : {}), ...amendment }
}

/**
 * A session's records, from its three lists. Rows are put in order here, by
 * the Legislature's own order fields, so the order pages came in changes
 * nothing.
 *
 * Throws when an instrument lacks what every one has (its number, house, type,
 * and status), when a number appears twice, or when there are instruments and
 * no history at all.
 */
export function toAlRecords(instruments: readonly AlRow[], histories: readonly AlRow[], fiscalNotes: readonly AlRow[]): AlRecord[] {
  if (instruments.length > 0 && histories.length === 0) throw new Error('Alabama lists instruments and no history')
  const byNumber = (rows: readonly AlRow[]) => {
    const out = new Map<string, AlRow[]>()
    for (const r of rows) {
      const n = text(r, 'instrumentNbr')
      const list = out.get(n)
      if (list) list.push(r)
      else out.set(n, [r])
    }
    return out
  }
  const historyOf = byNumber(histories)
  const notesOf = byNumber(fiscalNotes)
  const seen = new Set<string>()

  return instruments.map((r): AlRecord => {
    const number = text(r, 'instrumentNbr')
    const own = house(text(r, 'body'))
    const type = text(r, 'instrumentType')
    if (!/^[A-Z]+\d+$/.test(number) || !own || !type || !text(r, 'currentStatus')) {
      throw new Error(`Alabama has an instrument without a number, house, type, or status: ${JSON.stringify([number, own, type])}`)
    }
    if (seen.has(number)) throw new Error(`Alabama lists ${number} twice`)
    seen.add(number)

    const actions = (historyOf.get(number) ?? [])
      .sort((a, b) => day(a, 'calendarDate').localeCompare(day(b, 'calendarDate')) || Number(a.sortOrder) - Number(b.sortOrder) || Number(a.id) - Number(b.id))
      .map(toAction)
      .filter(a => a.matter !== '' && a.date !== '')
    const files: [AlText['kind'], string][] = [
      ['Introduced', text(r, 'introducedFileUrl')], ['Engrossed', text(r, 'engrossedFileUrl')],
      ['Enrolled', text(r, 'enrolledFileUrl')], ['Re-enrolled', text(r, 'reenrolledFileUrl')],
    ]
    return {
      session: text(r, 'sessionAbbreviation'),
      number,
      type,
      house: own,
      title: text(r, 'shortTitle'),
      subject: text(r, 'subject'),
      status: text(r, 'currentStatus'),
      currentHouse: house(text(r, 'currentBody')) || own,
      passedOrigin: r[own === 'H' ? 'passedHouse' : 'passedSenate'] === true,
      passedSecond: r[own === 'H' ? 'passedSenate' : 'passedHouse'] === true,
      lastActionDate: day(r, 'lastActionDate') || (actions[actions.length - 1]?.date ?? ''),
      startDate: day(r, 'prefiledDate') || day(r, 'introducedDate') || day(r, 'firstReadDate') || (actions[0]?.date ?? ''),
      confirmed: day(r, 'confirmedDate') !== '',
      sponsor: text(r, 'sponsorName'),
      cosponsors: text(r, 'cosponsorNames').split(';').map(n => n.trim()).filter(Boolean),
      companion: text(r, 'companionInstrumentNbr'),
      texts: files.filter(f => f[1] !== '').map(([kind, url]) => ({ kind, url })),
      actions,
      notes: (notesOf.get(number) ?? [])
        .map(n => ({ id: text(n, 'displayId'), description: text(n, 'description'), date: day(n, 'releasedDate'), url: text(n, 'fileUrl') }))
        .filter(n => n.id !== '' && n.url !== '')
        .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
      extras: {
        act: text(r, 'actNbr'), actLink: text(r, 'viewEnacted'), actSummary: text(r, 'actSummary'),
        effective: day(r, 'effectiveDateCertain'), effectiveOther: text(r, 'effectiveDateOther'),
        board: text(r, 'boardOrCommission'), appointedBy: text(r, 'apptAuthority'),
      },
    }
  })
}

// Status.

/** Whether one house finishes it: a resolution numbered HR or SR, or a confirmation. A joint resolution (HJR, SJR) needs both. */
const isOneHouse = (r: Pick<AlRecord, 'type' | 'number'>) => r.type === 'CF' || (r.type === 'R' && !/^[HS]JR/.test(r.number))

/**
 * The instrument's status code. The Legislature names the status itself. One
 * it hasn't used at the end of a session since 2023 (a step only seen midway)
 * falls back to which houses have passed the bill, which it flags separately.
 */
export function alStatus(r: Pick<AlRecord, 'type' | 'number' | 'house' | 'currentHouse' | 'status' | 'passedOrigin' | 'passedSecond' | 'confirmed'>): number {
  const name = r.status.toLowerCase()
  if (r.type === 'CF' && r.confirmed) return AL_STATUS.confirmed
  if (/^carried over/.test(name)) return r.currentHouse === r.house ? AL_STATUS.originCarriedOver : AL_STATUS.secondCarriedOver
  const known = STATUS_BY_NAME[name]
  if (known === AL_STATUS.passedOrigin && isOneHouse(r)) return r.type === 'CF' ? AL_STATUS.confirmed : AL_STATUS.adopted
  if (known !== undefined) return known
  if (r.passedSecond) return AL_STATUS.passedSecond
  return r.passedOrigin ? AL_STATUS.passedOrigin : AL_STATUS.pending
}

// Names and links.

const KINDS: Readonly<Record<string, string>> = {
  HB: 'House Bill', SB: 'Senate Bill', HR: 'House Resolution', SR: 'Senate Resolution', HJR: 'House Joint Resolution', SJR: 'Senate Joint Resolution',
}

/** The short title, or "House Resolution 199" for the few resolutions without one. */
export function alTitle(r: Pick<AlRecord, 'title' | 'number'>): string {
  if (r.title) return r.title
  const [, prefix, n] = /^([A-Z]+)(\d+)$/.exec(r.number)!
  return KINDS[prefix] ? `${KINDS[prefix]} ${n}` : r.number
}

export function alBillType(r: Pick<AlRecord, 'type' | 'number'>): { type: string; typeId: string } {
  if (r.type === 'CF') return { type: 'CF', typeId: '4' }
  if (r.type !== 'R') return { type: 'B', typeId: '1' }
  return isOneHouse(r) ? { type: 'R', typeId: '2' } : { type: 'JR', typeId: '3' }
}

/** The instrument's page: /legislation/HB2-2026RS. */
export const alBillUrl = (r: Pick<AlRecord, 'session' | 'number'>) => `${ALISON_BASE}/legislation/${r.number}-${r.session}`

/** An instrument's key in provider_ids and provider_records: "2026RS/HB2". */
export const alNativeKey = (session: string, number: string) => `${session}/${number}`

/** "RULES", as some rows have it, → "Rules". */
export const alCommitteeName = (name: string) => (/[a-z]/.test(name) ? name : name.toLowerCase().replace(/\b(?!and\b|of\b|the\b)[a-z]/g, c => c.toUpperCase()))

// Referrals.

export interface AlReferral { date: string; house: string; name: string }

/**
 * The committees it went to, in order: from "referred to the House Committee
 * on X", the re-referrals that name one, and a "Pending Committee Action" in
 * another committee than the last, which is all some re-referrals leave.
 */
export function alReferrals(r: Pick<AlRecord, 'actions'>): AlReferral[] {
  const out: AlReferral[] = []
  for (const a of r.actions) {
    const named = /\breferred to (?:the )?(House|Senate) committee on (.+)$/i.exec(a.matter)
    if (named) out.push({ date: a.date, house: house(named[1]), name: alCommitteeName(named[2].trim()) })
    else if (a.committee && a.house && /^(re-?referred|pending committee action)/i.test(a.matter)) {
      const next = { date: a.date, house: a.house, name: alCommitteeName(a.committee) }
      const last = out[out.length - 1]
      if (/^re/i.test(a.matter) || !last || alCommitteeKey(last) !== alCommitteeKey(next)) out.push(next)
    }
  }
  return out
}

// Ids.

/** A committee's native key: its house and name, with case folded. Both houses have a Judiciary committee, and they differ. */
export const alCommitteeKey = (c: Pick<AlReferral, 'house' | 'name'>) => `${c.house}/${c.name.toLowerCase()}`

/** The first year of the four-year term a session falls in: 2023 for 2023 through 2026. */
const termOf = (session: string) => { const y = Number(session.slice(0, 4)); return y - ((y - 2023) % 4 + 4) % 4 }

/**
 * A sponsor's native key: the term, house, and name. The API gives members no
 * id, and a name only as "Boyd (B)", so the term keeps a member from being
 * taken for a later one with the same surname.
 */
const personKey = (r: AlRecord, name: string) => `${termOf(r.session)}/${r.house}/${name.toLowerCase()}`
const sponsorsOf = (r: AlRecord) => [...new Set([r.sponsor, ...r.cosponsors])].filter(Boolean)

const key = (r: AlRecord) => alNativeKey(r.session, r.number)
const textKey = (r: AlRecord, t: AlText) => `${key(r)}/${t.kind.toLowerCase()}`
const amendmentKey = (r: AlRecord, id: number) => `${key(r)}/amendment/${id}`
const noteKey = (r: AlRecord, n: AlNote) => `${key(r)}/note/${n.id}`

interface Amendment { id: number; number: string; kind: string; url: string; date: string; house: string; adopted: boolean }

/** Whether an action adopted the amendment it was on. "Motion to Table - Adopted Roll Call 12" did the opposite. */
const isAdoption = (matter: string) => (/\badopted\b/i.test(matter) || /^adopt$/i.test(matter)) && !/\btable\b|\blost\b|carry over/i.test(matter)

/** Every amendment and substitute the history names, once each, dated by its first action. */
function amendments(r: AlRecord): Amendment[] {
  const out = new Map<number, Amendment>()
  for (const a of r.actions) {
    if (!a.amendment) continue
    const seen = out.get(a.amendment.id)
    const it = seen ?? { ...a.amendment, date: a.date, house: a.house, adopted: false }
    if (!it.kind) it.kind = a.amendment.kind
    if (isAdoption(a.matter)) it.adopted = true
    out.set(it.id, it)
  }
  return [...out.values()]
}

/** Every id buildAlBill asks AlIds for, by kind. Texts come oldest first, so a newer one's id is higher. */
export function alIdKeys(r: AlRecord): { people: string[]; docs: string[]; committees: string[]; bills: string[]; subjects: string[] } {
  return {
    people: sponsorsOf(r).map(n => personKey(r, n)),
    docs: [
      ...r.texts.map(t => textKey(r, t)),
      ...amendments(r).map(a => amendmentKey(r, a.id)),
      ...r.notes.map(n => noteKey(r, n)),
    ],
    committees: [...new Set(alReferrals(r).map(alCommitteeKey))],
    bills: r.companion ? [alNativeKey(r.session, r.companion)] : [],
    subjects: subjectsOf(r).map(s => s.toLowerCase()),
  }
}

export interface AlIds {
  person(key: string): number
  /** A text, amendment, or fiscal note. */
  doc(key: string): number
  committee(key: string): number
  /** A companion, or undefined for one central hasn't seen. */
  bill(key: string): number | undefined
  subject(key: string): number
}

/** The bill's subject. A resolution's is "Resolutions" and a confirmation's is the nominee's name, which aren't subjects. */
const subjectsOf = (r: AlRecord) => (r.type === 'B' && r.subject ? [r.subject] : [])

/** The record's hash, the change signal. */
export const alRecordHash = (r: AlRecord): Promise<string> => sha256Hex(JSON.stringify(r))

/** A confirmation is titled with the nominee's name, so what they are nominated to is its description. */
const descriptionOf = (r: AlRecord) => (r.type === 'CF' && r.extras.board ? r.extras.board : alTitle(r))

/**
 * An action as the bill page shows it. ALISON keeps the committee and the
 * amendment it names in fields of their own, so "Pending Committee Action in
 * House of Origin" alone wouldn't say which committee. They follow in
 * parentheses, unless the action already has them.
 */
export function alActionText(a: AlAction): string {
  const has = (part: string) => a.matter.toLowerCase().includes(part.toLowerCase())
  const parts = [/committee/i.test(a.matter) ? a.committee : undefined, a.amendment?.number].filter((p): p is string => !!p && !has(p))
  return parts.length > 0 ? `${a.matter} (${parts.join(', ')})` : a.matter
}

export function toAlMasterListEntry(r: AlRecord, billId: number, hash: string): SyncEntry {
  const last = r.actions[r.actions.length - 1]
  return {
    bill_id: billId,
    number: r.number,
    change_hash: hash,
    title: alTitle(r),
    description: descriptionOf(r),
    status: alStatus(r),
    status_date: r.lastActionDate || undefined,
    last_action: last && alActionText(last),
    last_action_date: last?.date,
    state_link: alBillUrl(r),
    bill_type: alBillType(r).type,
  }
}

export interface AlSession { session_id: number; session_name: string; year_start: number; year_end: number }

/** The text type ids central already uses, so sorting by type works the same. */
const TEXT_TYPE_IDS: Readonly<Record<AlText['kind'], number>> = { 'Introduced': 1, 'Engrossed': 4, 'Enrolled': 5, 'Re-enrolled': 5 }

const AMENDMENT_KINDS: Readonly<Record<string, string>> = {
  AMENDMENT: 'Amendment', SUBSTITUTE: 'Substitute', ENGROSSEDSUBSTITUTE: 'Engrossed Substitute',
}

const MAJOR = /^(Read for the first|Reported Out|Motion to Read a Third Time and Pass|Passed|Engrossed$|Enrolled$|Delivered to Governor|Enacted$|Confirm|Assigned Act)|veto|indefinitely postpone|Executive Amendment/i

export async function buildAlBill(r: AlRecord, billId: number, hash: string, session: AlSession, ids: AlIds): Promise<CentralMeasure> {
  const type = alBillType(r)
  const status = alStatus(r)
  const committee = (c: AlReferral) => ({ committee_id: ids.committee(alCommitteeKey(c)), chamber: c.house, chamber_id: 0, name: c.name })
  const referrals = alReferrals(r)
  const waiting = status === AL_STATUS.inCommittee || status === AL_STATUS.originCommittee || status === AL_STATUS.secondCommittee
  const held = waiting && referrals.length > 0 ? committee(referrals[referrals.length - 1]) : null
  const companion = r.companion ? ids.bill(alNativeKey(r.session, r.companion)) : undefined

  // The API dates no text, so each takes the date of the action that made it. A few engrossed
  // bills have no such action, and take the day their own house passed them.
  const madeOn = (t: AlText) => {
    const on = (match: (a: AlAction) => boolean) => r.actions.filter(match).pop()?.date
    if (t.kind === 'Introduced') return r.startDate
    if (t.kind === 'Engrossed') {
      return on(a => /^engrossed$/i.test(a.matter)) ?? on(a => a.house === r.house && /read a third time and pass/i.test(a.matter)) ?? r.startDate
    }
    return on(a => /^enrolled$/i.test(a.matter)) ?? r.lastActionDate
  }

  return {
    bill_id: billId,
    bill_number: r.number,
    title: alTitle(r),
    description: descriptionOf(r),
    state: AL_STATE,
    state_id: AL_STATE_ID,
    change_hash: hash,
    status,
    status_date: r.lastActionDate,
    bill_type: type.type,
    bill_type_id: type.typeId,
    body: r.house,
    body_id: 0,
    current_body: r.currentHouse,
    current_body_id: 0,
    url: '',
    state_link: alBillUrl(r),
    pending_committee_id: held?.committee_id ?? 0,
    session_id: session.session_id,
    session,
    committee: held,
    referrals: referrals.map(c => ({ date: c.date, ...committee(c) })),
    progress: [],
    // The API gives a sponsor's name alone, with no party or district.
    sponsors: sponsorsOf(r).map((name, i) => ({
      people_id: ids.person(personKey(r, name)), name, party: '',
      role: r.house === 'S' ? 'Sen' : 'Rep', role_id: r.house === 'S' ? 2 : 1, district: '',
      sponsor_type_id: name === r.sponsor ? 1 : 2, sponsor_order: i + 1,
    })),
    history: r.actions.map(a => ({ date: a.date, action: alActionText(a), chamber: a.house, chamber_id: 0, importance: MAJOR.test(a.matter) ? 1 : 2 })),
    sasts: companion === undefined ? [] : [{ type_id: 1, type: 'Companion', sast_bill_number: r.companion, sast_bill_id: companion }],
    subjects: subjectsOf(r).map(name => ({ subject_id: ids.subject(name.toLowerCase()), subject_name: name })),
    // The API numbers each roll call and has no tally, so there are none to list. The history has the numbers.
    votes: [],
    texts: await Promise.all(r.texts.map(async t => {
      const docId = ids.doc(textKey(r, t))
      return {
        doc_id: docId, date: madeOn(t), type: t.kind, type_id: TEXT_TYPE_IDS[t.kind],
        mime: 'application/pdf', mime_id: 2, url: '', state_link: t.url,
        // The API has no checksum, so the hash names the document by its id: stable, and new with each version.
        text_size: 0, text_hash: await sha256Hex(`alison-doc:${docId}`),
        alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
      }
    })),
    // No `calendar`: the provider doesn't read hearings, so it is no evidence that there are none.
    amendments: amendments(r).map(a => ({
      amendment_id: ids.doc(amendmentKey(r, a.id)), adopted: a.adopted ? 1 : 0, chamber: a.house, date: a.date,
      title: `${AMENDMENT_KINDS[a.kind] ?? 'Amendment'} ${a.number}`, description: '',
      mime: 'application/pdf', url: '', state_link: a.url, amendment_size: 0, amendment_hash: '',
    })),
    supplements: r.notes.map(n => ({
      supplement_id: ids.doc(noteKey(r, n)), date: n.date || r.startDate, type_id: 1, type: 'Fiscal Note',
      title: n.description ? `Fiscal Note, ${n.description}` : 'Fiscal Note', description: '',
      mime: 'application/pdf', url: '', state_link: n.url, supplement_size: 0, supplement_hash: '',
    })),
    extras: Object.fromEntries(Object.entries(r.extras).map(([k, v]) => [k, v || null])),
  }
}
