import { findMiDocument, getMiAnalyses, getMiDocument, getMiDocuments } from './client'
import {
  MI_STATE, MI_STATE_ID, buildMiBill, miAnalyses, miIdKeys, miNativeKey, miRecordHash, miTexts, toMiMasterListEntry,
  type MiDetail, type MiRecord,
} from './map'
import { readMirror } from './mirror'
import { miPageUrl, miTextPage } from './text'
import { vocabulary } from './vocabulary'
import { EVERY_HOUR_ET, type Provider, type ProviderRecord, type SyncSession } from '../sdk'

/**
 * The Michigan Legislature's status files and web service (client.ts, map.ts).
 * A pass lists the session's status files and reads those that are new or
 * rewritten, keeping each in the provider's cache (mirror.ts), since a whole
 * session takes several passes to read. A bill's ingest then asks the web
 * service for its printed versions and analyses. Ids come from central's id
 * table. The site needs no key, and its requests aren't logged as API calls.
 */
export const mileg: Provider = {
  id: 'mileg',
  displayName: 'Michigan Legislature',
  attribution: {
    name: 'Michigan Legislature',
    url: 'https://legislature.mi.gov',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // An ingest is two requests and its texts, two seconds apart. Their own queue keeps them from holding up the default provider's.
  ingestQueue: 'MILEG_INGESTOR_QUEUE',
  // Every bill gets a full ingest, about an hour's worth at a time.
  ingestAll: { perPass: 200 },
  // The history has every roll call, and a file is read whole or not at all.
  replacesRollCalls: true,
  // A pass with nothing new is two requests.
  fullHoursEt: EVERY_HOUR_ET,
  states: [MI_STATE],

  /** The two-year session under way. Michigan's begins each odd January, and special sessions are part of it. */
  async listSessions(_state, ctx) {
    const start = sessionStart(ctx.today)
    const tag = `${start}-${start + 1}`
    return [{
      session_id: (await ctx.ids('session', [tag])).get(tag)!,
      session_name: `${tag} Regular Session`,
      state_id: MI_STATE_ID,
      year_start: start,
      year_end: start + 1,
      special: 0,
      sequence: 0,
      session_tag: tag,
      prior: 0,
      sine_die: 0,
    } satisfies SyncSession]
  },

  selectSessions(sessions, today) {
    return sessions.filter(s => s.yearStart === sessionStart(today))
  },

  async snapshot(session, ctx) {
    // The day of the pass and the last read it had. The first pass of each day hands core every bill again, which
    // costs the site nothing, so a bill two passes at once let slip is only a day late.
    const [, day, read] = /^(\d{4}-\d{2}-\d{2})\/(\d+)$/.exec(session.etag ?? '') ?? []
    const since = day === ctx.today ? Number(read) : null
    const mirror = await readMirror(ctx, session.sessionTag, { since, first: session.etag === null })
    // The folders appear with a session's first bills.
    if (!mirror) return { records: [] }
    if (mirror.left > 0) console.log(`[sync-mileg] ${session.sessionTag}: ${mirror.left} status files left to read on later passes`)
    if (mirror.records.length === 0) return since === null ? { records: [] } : { records: [], unchanged: true }

    const ids = await ctx.ids('bill', mirror.records.map(miNativeKey))
    if (ids.size !== mirror.records.length) throw new Error(`Michigan lists a bill twice in ${session.sessionTag}`)
    const records: ProviderRecord[] = []
    for (const r of mirror.records) records.push({ billId: ids.get(miNativeKey(r))!, nativeKey: miNativeKey(r), raw: r, hash: await miRecordHash(r) })
    return { records, etag: `${ctx.today}/${mirror.read}`, partial: since !== null }
  },

  async toEntry(record) {
    return toMiMasterListEntry(record.raw as MiRecord, record.billId, record.hash)
  },

  async fetchMeasure({ billId, sessionId, record, session }, ctx) {
    if (!record || sessionId === null) throw new Error(`bill ${billId} has no stored Michigan record; the Michigan sync has not seen it`)
    const r = record.raw as MiRecord
    const detail: MiDetail = { texts: miTexts(r, await getMiDocuments(r)), analyses: miAnalyses(await getMiAnalyses(r)) }
    const keys = miIdKeys(r, detail)
    const people = await ctx.ids('person', keys.people)
    const docs = await ctx.ids('doc', keys.docs)
    const committees = await ctx.ids('committee', keys.committees)
    const subjects = await ctx.ids('subject', keys.subjects)
    const rollCalls = await ctx.ids('rollcall', keys.rollCalls)
    const bills = await ctx.ids('bill', keys.bills)
    const year = Number(r.session.slice(0, 4))
    return buildMiBill(r, detail, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? r.session,
      year_start: session?.yearStart ?? year,
      year_end: session?.yearEnd ?? year + 1,
    }, {
      person: key => people.get(key)!,
      doc: key => docs.get(key)!,
      committee: key => committees.get(key)!,
      subject: key => subjects.get(key)!,
      rollCall: key => rollCalls.get(key)!,
      bill: key => bills.get(key)!,
    })
  },

  /** The version's web page with its marks kept (text.ts), or its PDF where the site has no page. Both are read here, at the site's pace. */
  async fetchPreferredText({ stateLink }) {
    const url = miPageUrl(stateLink)
    const file = url && await findMiDocument(url)
    const page = file && miTextPage(file)
    if (page) return { bytes: new TextEncoder().encode(page).buffer as ArrayBuffer, mime: 'text/html' }
    return { bytes: await getMiDocument(stateLink), mime: 'application/pdf' }
  },

  vocabulary,
}

/** The odd year a day's session began in. */
function sessionStart(today: string): number {
  const year = Number(today.slice(0, 4))
  return year % 2 === 1 ? year : year - 1
}
