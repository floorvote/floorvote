import {
  getMtBills, getMtCommitteeVotes, getMtCommittees, getMtCosponsors, getMtDocument, getMtHearings, getMtHearingsFrom, getMtLegislators, getMtSessions, getMtVersions, getMtVotes,
} from './client'
import {
  MT_STATE, MT_STATE_ID, buildMtBill, mtCommitteeVotes, mtFloorVotes, mtIdKeys, mtNativeKey, mtRecordHash, mtTexts, toHearing, toMember, toMtMasterListEntry, toMtPerson, toMtRecords,
  type MtDetail, type MtRecord,
} from './map'
import { vocabulary } from './vocabulary'
import type { Provider, ProviderPerson, ProviderRecord, SyncSession } from '../sdk'

/**
 * The Montana Legislature's public REST APIs (client.ts, map.ts). A pass reads
 * a session's bills with their statuses, sponsors, and the hearings still to
 * come. A bill's ingest then asks for what the lists don't have: its printed
 * versions, votes, and hearings. Ids come from central's id table. The APIs
 * need no key, and their requests aren't logged as API calls.
 */
export const mtleg: Provider = {
  id: 'mtleg',
  displayName: 'Montana Legislature',
  attribution: {
    name: 'Montana Legislature',
    url: 'https://www.legmt.gov',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // An ingest is up to four requests and its texts, ten seconds apart. Their own queue keeps them from holding up the default provider's.
  ingestQueue: 'MTLEG_INGESTOR_QUEUE',
  // Every bill gets a full ingest, a few hours' worth at a time at the pace the API asks for.
  ingestAll: { perPass: 200 },
  // A vote list is read whole or the ingest fails, so a measure always names every vote the API has.
  replacesRollCalls: true,
  // A pass is about 15 requests, ten seconds apart.
  fullHoursEt: [2, 9, 11, 13, 15, 17, 19, 21, 23],
  states: [MT_STATE],

  async listSessions(_state, ctx) {
    const rows = (await getMtSessions()).map(sessionOf)
    const ids = await ctx.ids('session', rows.map(s => s.ordinals))
    return rows.map((s): SyncSession => ({
      session_id: ids.get(s.ordinals)!,
      session_name: s.name,
      state_id: MT_STATE_ID,
      year_start: s.year,
      year_end: s.year,
      special: s.special ? 1 : 0,
      sequence: 0,
      session_tag: s.ordinals,
      prior: 0,
      sine_die: 0,
    }))
  },

  /**
   * This year's sessions and next year's, whose bills are filed from the
   * autumn before. The regular session meets in odd years.
   */
  selectSessions(sessions, today) {
    const year = Number(today.slice(0, 4))
    return sessions.filter(s => s.yearStart === year || s.yearStart === year + 1)
  },

  async snapshot(session, ctx) {
    const found = (await getMtSessions()).map(sessionOf).find(s => s.ordinals === session.sessionTag)
    if (!found) throw new Error(`Montana no longer lists session ${session.sessionTag}`)
    const bills = await getMtBills(found.id)
    // A session has no numbered bills until its first are introduced.
    if (bills.length === 0) return { records: [] }
    const rows = toMtRecords({
      session: found,
      bills,
      cosponsors: await getMtCosponsors(bills.map(b => b.id as number)),
      legislators: await getMtLegislators(found.id),
      committees: await getMtCommittees(found.id),
      hearings: await getMtHearingsFrom(found.id, ctx.today),
    })
    const ids = await ctx.ids('bill', rows.map(mtNativeKey))
    if (ids.size !== rows.length) throw new Error(`Montana lists a bill twice in ${session.sessionTag}`)
    const records: ProviderRecord[] = []
    for (const r of rows) records.push({ billId: ids.get(mtNativeKey(r))!, nativeKey: mtNativeKey(r), raw: r, hash: await mtRecordHash(r) })
    return { records }
  },

  async toEntry(record) {
    return toMtMasterListEntry(record.raw as MtRecord, record.billId, record.hash)
  },

  async fetchMeasure({ billId, sessionId, record, session }, ctx) {
    if (!record || sessionId === null) throw new Error(`bill ${billId} has no stored Montana record; the Montana sync has not seen it`)
    const r = record.raw as MtRecord
    const has = (test: (a: MtRecord['actions'][number]) => boolean) => r.actions.some(test)
    const detail: MtDetail = {
      texts: mtTexts(await getMtVersions(r.legislature, r.session, r.type, r.number)),
      votes: [
        ...(has(a => a.committeeVote === 1) ? mtCommitteeVotes(someVotes(r, await getMtCommitteeVotes(r.id))) : []),
        ...(has(a => a.floorVote === 1) ? mtFloorVotes(someVotes(r, await getMtVotes(r.id))) : []),
      ].sort((a, b) => a.date.localeCompare(b.date)),
      hearings: r.upcoming.length > 0 || has(a => a.name === 'Hearing') ? (await getMtHearings(r.id)).map(toHearing) : [],
    }
    const keys = mtIdKeys(r, detail)
    const people = await ctx.ids('person', keys.people)
    const docs = await ctx.ids('doc', keys.docs)
    const committees = await ctx.ids('committee', keys.committees)
    const subjects = await ctx.ids('subject', keys.subjects)
    const rollCalls = await ctx.ids('rollcall', keys.rollCalls)
    const year = Number(r.session.slice(0, 4))
    return buildMtBill(r, detail, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? r.session,
      year_start: session?.yearStart ?? year,
      year_end: session?.yearEnd ?? year,
    }, {
      person: key => people.get(key)!,
      doc: key => docs.get(key)!,
      committee: key => committees.get(key)!,
      subject: key => subjects.get(key)!,
      rollCall: key => rollCalls.get(key)!,
    })
  },

  /** The text itself, read here so that it keeps to the API's pace. */
  async fetchPreferredText({ stateLink }) {
    return { bytes: await getMtDocument(stateLink), mime: 'application/pdf' }
  },

  /** Every legislator of the sessions being synced, so a member's vote shows under a name. */
  async listPeople(sessions, ctx) {
    const wanted = new Set(sessions.map(s => s.sessionTag))
    const members = new Map<number, ReturnType<typeof toMember>>()
    for (const s of (await getMtSessions()).map(sessionOf)) {
      if (wanted.has(s.ordinals)) for (const m of (await getMtLegislators(s.id)).map(toMember)) members.set(m.id, m)
    }
    const ids = await ctx.ids('person', [...members.keys()].map(String))
    return [...members.values()].map((m): ProviderPerson => toMtPerson(m, ids.get(String(m.id))!))
  },

  vocabulary,
}

/** A bill's vote rows, asked for only when a status says it has some, so none means the answer is wrong. */
function someVotes<T>(r: MtRecord, rows: T[]): T[] {
  if (rows.length === 0) throw new Error(`Montana gave no votes for ${mtNativeKey(r)}, whose statuses have some`)
  return rows
}

/** A session row: "20251" is 2025's first, and the 69th Legislature's. */
function sessionOf(r: Readonly<Record<string, unknown>>) {
  const ordinals = typeof r.ordinals === 'string' ? r.ordinals : ''
  const legislature = (r.legislature as { ordinals?: unknown } | null)?.ordinals
  if (typeof r.id !== 'number' || !/^\d{4}\d+$/.test(ordinals) || typeof legislature !== 'string') {
    throw new Error(`Montana has a session without an id, number, or legislature: ${JSON.stringify([r.id, ordinals, legislature])}`)
  }
  const year = Number(ordinals.slice(0, 4))
  const special = r.type !== 'REGULAR'
  return { id: r.id, ordinals, legislature, year, special, name: `${year} ${special ? 'Special' : 'Regular'} Session` }
}
