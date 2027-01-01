import { newestDaily } from './client'
import {
  buildCaBill, CA_STATE, CA_STATE_ID, caIdKeys, toCaMasterListEntry, unpack, type CaStored,
} from './map'
import { caSnapshot, sessionTags } from './snapshot'
import { fetchCaText } from './text'
import { vocabulary } from './vocabulary'
import type { Provider, SyncSession } from '../sdk'

/**
 * The California Legislature's bulk data (client.ts, snapshot.ts, map.ts): one
 * zip a night with the whole session, of which a pass reads the tables. A bill
 * is built from its stored record with no further calls, and its text comes
 * from the same zip (text.ts). Ids come from central's id table. The data
 * needs no key, and its requests aren't logged as API calls.
 */
export const leginfo: Provider = {
  id: 'leginfo',
  displayName: 'California Legislative Information',
  attribution: {
    name: 'California Legislative Information',
    url: 'https://leginfo.legislature.ca.gov',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // A two-year session has more than 5,000 measures. Their own queue keeps a cutover from holding up the default provider's.
  ingestQueue: 'LEGINFO_INGESTOR_QUEUE',
  // A full ingest reads the bill from the stored snapshot, so every bill gets one.
  ingestAll: { perPass: 500 },
  // The night's file is written about 12:20 AM ET. The later passes catch a late one, and retry what failed.
  fullHoursEt: [1, 5, 9, 13, 17, 21],
  // The vote tables are read whole or the pass fails, so a measure always names every vote the file has.
  replacesRollCalls: true,
  states: [CA_STATE],

  /**
   * The sessions in the newest file: the current two-year session, and its
   * extraordinary sessions once they have measures. The file moves to the new
   * session in the December it convenes.
   */
  async listSessions(_state, ctx) {
    const tags = await sessionTags(await newestDaily())
    const ids = await ctx.ids('session', tags)
    return tags.map((tag): SyncSession => {
      const [year, special] = tag.split('_').map(Number)
      return {
        session_id: ids.get(tag)!,
        session_name: sessionName(year, special),
        state_id: CA_STATE_ID,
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

  selectSessions(sessions) {
    return sessions.filter(s => !s.prior)
  },

  async snapshot(session, ctx) {
    const file = await newestDaily()
    const etag = `${file.name} ${file.etag}`
    if (session.etag === etag) return { records: [], unchanged: true }
    const { records, people, complete } = await caSnapshot(file, session.sessionTag, ctx)
    // With titles still to read, no ETag, so the next pass reads the file again and goes on.
    return { records, people, etag: complete ? etag : null }
  },

  async toEntry(record) {
    return toCaMasterListEntry(unpack(record.raw as CaStored), record.billId, record.hash)
  },

  async fetchMeasure({ billId, sessionId, record, session }, ctx) {
    if (!record || sessionId === null) throw new Error(`bill ${billId} has no stored California record; the California sync has not seen it`)
    const r = unpack(record.raw as CaStored)
    const year = Number(r.id.slice(0, 4))
    const keys = caIdKeys(r)
    const docs = await ctx.ids('doc', keys.docs)
    const committees = await ctx.ids('committee', keys.committees)
    const rollCalls = await ctx.ids('rollcall', keys.rollCalls)
    return buildCaBill(r, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? sessionName(year, r.special),
      year_start: session?.yearStart ?? year,
      year_end: session?.yearEnd ?? year + 1,
    }, {
      doc: key => docs.get(key)!,
      committee: key => committees.get(key)!,
      rollCall: key => rollCalls.get(key)!,
    })
  },

  async fetchPreferredText({ stateLink }, ctx) {
    const html = await fetchCaText(stateLink, ctx)
    return html ? { bytes: new TextEncoder().encode(html).buffer as ArrayBuffer, mime: 'text/html' } : null
  },

  vocabulary,
}

/** "2025-2026 Regular Session", "2025-2026 Extraordinary Session 1". */
function sessionName(year: number, special: number): string {
  return `${year}-${year + 1} ${special > 0 ? `Extraordinary Session ${special}` : 'Regular Session'}`
}
