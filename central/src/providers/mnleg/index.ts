import { getMnStatus, getMnTextPage, listMnSessions, parseMnSession } from './client'
import {
  MN_STATE, MN_STATE_ID, buildMnBill, mnIdKeys, mnName, mnNativeKey, mnRecordHash, readMnStatus, toMnMasterListEntry, type MnRecord,
} from './map'
import { readMirror } from './mirror'
import { mnTextPage } from './text'
import { vocabulary } from './vocabulary'
import { EVERY_HOUR_ET, type Provider, type ProviderRecord, type SyncSession } from '../sdk'

/**
 * Minnesota from the Revisor of Statutes' Bill Status API (client.ts, map.ts).
 * A pass finds the session's new measures and the ones lately acted on, reads
 * their records, and keeps the outline of each in the provider's cache
 * (mirror.ts), since a whole session takes several passes to read. A bill's
 * ingest reads its record again. Ids come from central's id table. The API
 * needs no key, and its requests aren't logged as API calls.
 */
export const mnleg: Provider = {
  id: 'mnleg',
  displayName: 'Minnesota Revisor of Statutes',
  attribution: {
    name: 'Minnesota Office of the Revisor of Statutes',
    url: 'https://www.revisor.mn.gov/bills/',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // An ingest is a request for the record and one for each version, a second apart. Their own queue keeps them from holding up the default provider's.
  ingestQueue: 'MNLEG_INGESTOR_QUEUE',
  // Every bill gets a full ingest, about half an hour's worth at a time.
  ingestAll: { perPass: 500 },
  // The record has every roll call, and is read whole or not at all.
  replacesRollCalls: true,
  // A pass with nothing new is a few minutes of requests at one a second.
  fullHoursEt: EVERY_HOUR_ET,
  states: [MN_STATE],

  /** The two-year session under way and its special sessions, as the bill search lists them. */
  async listSessions(_state, ctx) {
    const start = sessionStart(ctx.today)
    const current = (await listMnSessions()).filter(s => [start, start + 1].includes(parseMnSession(s.tag)!.year))
    const ids = await ctx.ids('session', current.map(s => s.tag))
    return current.map(({ tag, name }): SyncSession => {
      const { special, year } = parseMnSession(tag)!
      return {
        session_id: ids.get(tag)!,
        session_name: special > 0 ? name : `${start}-${start + 1} Regular Session`,
        state_id: MN_STATE_ID,
        year_start: special > 0 ? year : start,
        year_end: special > 0 ? year : start + 1,
        special: special > 0 ? 1 : 0,
        sequence: special,
        session_tag: tag,
        prior: 0,
        sine_die: 0,
      }
    })
  },

  selectSessions(sessions, today) {
    const start = sessionStart(today)
    return sessions.filter(s => s.yearStart === start || s.yearStart === start + 1)
  },

  async snapshot(session, ctx) {
    // The day of the pass and the last read it had. The first pass of each day hands core every bill again, which
    // costs the site nothing, so a bill two passes at once let slip is only a day late.
    const [, day, read] = /^(\d{4}-\d{2}-\d{2})\/(\d+)$/.exec(session.etag ?? '') ?? []
    const since = day === ctx.today ? Number(read) : null
    const mirror = await readMirror(ctx, session.sessionTag, { since, first: session.etag === null, lastDay: day ?? null })
    // The first measures come with the session's first days.
    if (!mirror) return { records: [] }
    if (mirror.left > 0) console.log(`[sync-mnleg] ${session.sessionTag}: ${mirror.left} measures left to read on later passes`)
    if (mirror.records.length === 0) return since === null ? { records: [] } : { records: [], unchanged: true }

    const ids = await ctx.ids('bill', mirror.records.map(mnNativeKey))
    if (ids.size !== mirror.records.length) throw new Error(`Minnesota lists a bill twice in ${session.sessionTag}`)
    const records: ProviderRecord[] = []
    for (const r of mirror.records) records.push({ billId: ids.get(mnNativeKey(r))!, nativeKey: mnNativeKey(r), raw: r, hash: await mnRecordHash(r) })
    return { records, etag: `${ctx.today}/${mirror.read}`, partial: since !== null }
  },

  async toEntry(record) {
    return toMnMasterListEntry(record.raw as MnRecord, record.billId, record.hash)
  },

  async fetchMeasure({ billId, sessionId, record, session }, ctx) {
    if (!record || sessionId === null) throw new Error(`bill ${billId} has no stored Minnesota record; the Minnesota sync has not seen it`)
    const r = record.raw as MnRecord
    const bill = readMnStatus(r.session, mnName(r), await getMnStatus(r.session, mnName(r)))
    const keys = mnIdKeys(bill)
    const people = await ctx.ids('person', keys.people)
    const docs = await ctx.ids('doc', keys.docs)
    const committees = await ctx.ids('committee', keys.committees)
    const rollCalls = await ctx.ids('rollcall', keys.rollCalls)
    const bills = await ctx.ids('bill', keys.bills)
    const year = parseMnSession(r.session)!.year
    return buildMnBill(bill, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? r.session,
      year_start: session?.yearStart ?? year,
      year_end: session?.yearEnd ?? year,
    }, {
      person: key => people.get(key)!,
      doc: key => docs.get(key)!,
      committee: key => committees.get(key)!,
      rollCall: key => rollCalls.get(key)!,
      bill: key => bills.get(key)!,
    })
  },

  /** The version's text without the site's menus (text.ts). */
  async fetchPreferredText({ stateLink }) {
    const html = mnTextPage(await getMnTextPage(stateLink))
    if (html) return { bytes: new TextEncoder().encode(html).buffer as ArrayBuffer, mime: 'text/html' }
    console.warn(`[mnleg] ${stateLink}: no bill text found in the page`)
    return null
  },

  vocabulary,
}

/** The odd year a day's session began in. */
function sessionStart(today: string): number {
  const year = Number(today.slice(0, 4))
  return year % 2 === 1 ? year : year - 1
}
