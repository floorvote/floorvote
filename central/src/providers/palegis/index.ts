import { getPaDocument, getPaSession, paSessionExists, type PaRecord } from './client'
import {
  buildPaBill, PA_STATE, PA_STATE_ID, paCommitteeKey, paIdKeys, paNativeKey, paRecordHash, toPaMasterListEntry,
} from './map'
import { paDocumentUrl, paTextPage } from './text'
import { vocabulary } from './vocabulary'
import { EVERY_HOUR_ET, type Provider, type ProviderRecord, type SyncSession } from '../sdk'

/** How many special sessions to look for in a two-year session. The most since 1969 is two. */
const SPECIALS = [1, 2]

/**
 * The Pennsylvania General Assembly's bill history export (client.ts, map.ts):
 * one zipped XML file per session with every bill and resolution, rebuilt
 * hourly, so a pass is one request and a bill is built from its stored record
 * with no further calls. Ids come from central's id table. The data needs no
 * key, and its requests aren't logged as API calls.
 */
export const palegis: Provider = {
  id: 'palegis',
  displayName: 'Pennsylvania General Assembly',
  attribution: {
    name: 'Pennsylvania General Assembly',
    url: 'https://www.palegis.us',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // A two-year session has more than 5,000 measures. Their own queue keeps a cutover from holding up the default provider's.
  ingestQueue: 'PALEGIS_INGESTOR_QUEUE',
  // A full ingest reads the bill from the stored snapshot, so every bill gets one.
  ingestAll: { perPass: 500 },
  // The file is rebuilt hourly, and a pass is one 1.7 MB download.
  fullHoursEt: EVERY_HOUR_ET,
  // A record without its actions fails the pass, so a measure always names every vote the export has.
  replacesRollCalls: true,
  states: [PA_STATE],

  /**
   * The current two-year session and its special sessions (one HEAD request
   * each). Through January of an odd year that includes the session just
   * ended, since the new one's file appears only with its first bills.
   */
  async listSessions(_state, ctx) {
    const tags: string[] = []
    for (const year of currentSessionYears(ctx.today)) {
      for (const n of [0, ...SPECIALS]) {
        if (await paSessionExists(`${year}_${n}`)) tags.push(`${year}_${n}`)
      }
    }
    const ids = await ctx.ids('session', tags)
    return tags.map((tag): SyncSession => {
      const [year, special] = tag.split('_').map(Number)
      return {
        session_id: ids.get(tag)!,
        session_name: sessionName(year, special),
        state_id: PA_STATE_ID,
        year_start: year,
        year_end: year + 1,
        special: special > 0 ? 1 : 0,
        sequence: special,
        session_tag: tag,
        prior: 0,
        sine_die: 0,
      }
    })
  },

  selectSessions(sessions, today) {
    const years = currentSessionYears(today)
    return sessions.filter(s => years.includes(s.yearStart))
  },

  async snapshot(session, ctx) {
    const tag = session.sessionTag
    const rows = await getPaSession(tag)
    if (!rows) return { records: [] }
    const ids = await ctx.ids('bill', rows.map(r => paNativeKey(tag, r)))
    const records: ProviderRecord[] = []
    for (const r of rows) {
      const nativeKey = paNativeKey(tag, r)
      records.push({ billId: ids.get(nativeKey)!, nativeKey, raw: r, hash: await paRecordHash(r) })
    }
    return { records }
  },

  async toEntry(record) {
    return toPaMasterListEntry(record.raw as PaRecord, record.nativeKey.split('/')[0], record.billId, record.hash)
  },

  async fetchMeasure({ billId, sessionId, nativeKey, record, session }, ctx) {
    if (!record || !nativeKey || sessionId === null) throw new Error(`bill ${billId} has no stored PA record; the Pennsylvania sync has not seen it`)
    const r = record.raw as PaRecord
    const tag = nativeKey.split('/')[0]
    const [year, special] = tag.split('_').map(Number)
    const keys = paIdKeys(tag, r)
    const people = await ctx.ids('person', keys.people)
    const docs = await ctx.ids('doc', keys.docs)
    const committees = await ctx.ids('committee', keys.committees)
    const rollCalls = await ctx.ids('rollcall', keys.rollCalls)
    return buildPaBill(r, tag, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? sessionName(year, special),
      year_start: session?.yearStart ?? year,
      year_end: session?.yearEnd ?? year + 1,
    }, {
      person: key => people.get(key)!,
      doc: key => docs.get(key)!,
      committee: (chamber, name) => committees.get(paCommitteeKey(chamber, name))!,
      rollCall: key => rollCalls.get(key)!,
    })
  },

  /** The version's word processor file as a web page (text.ts). Without one, core stores the PDF. */
  async fetchPreferredText({ stateLink }) {
    const url = paDocumentUrl(stateLink)
    const file = url && await getPaDocument(url)
    const page = file && await paTextPage(file)
    return page ? { bytes: new TextEncoder().encode(page).buffer as ArrayBuffer, mime: 'text/html' } : null
  },

  vocabulary,
}

/** The first years of the two-year sessions to sync: the one today falls in, and in January of an odd year the one before. */
function currentSessionYears(today: string): number[] {
  const year = Number(today.slice(0, 4))
  const start = year % 2 === 1 ? year : year - 1
  return today.slice(0, 7) === `${start}-01` ? [start - 2, start] : [start]
}

/** "2025-2026 Regular Session", "2023-2024 Special Session 1". */
function sessionName(year: number, special: number): string {
  return `${year}-${year + 1} ${special > 0 ? `Special Session ${special}` : 'Regular Session'}`
}
