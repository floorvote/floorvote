import { getMgaSession, mgaSessionExists, type MgaRecord } from './client'
import {
  assignMgaCommitteeIds, buildMgaBill, MD_STATE_ID, MGA_STATE, mgaDocKeys, mgaNativeKey, mgaPersonKey, mgaRecordHash, mgaSponsorNames, mgaSubjectKeys, toMgaMasterListEntry,
} from './map'
import { vocabulary } from './vocabulary'
import { EVERY_HOUR_ET, type Provider, type ProviderRecord, type SyncSession } from '../sdk'

/**
 * The Maryland General Assembly's public data (client.ts, map.ts): one JSON file
 * per session with every bill, so a pass is one request and a bill is built
 * from its stored record with no further calls. The request carries the ETag
 * of the last file read, so an unchanged file costs a 304 and no download,
 * and the pass runs on the records stored from the last read. Ids
 * come from central's id table. The data needs no key, and its requests
 * aren't logged as API calls.
 */
export const mga: Provider = {
  id: 'mga',
  displayName: 'Maryland General Assembly',
  attribution: {
    name: 'Maryland General Assembly',
    url: 'https://mgaleg.maryland.gov',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // A cutover queues thousands of bills; their own queue keeps them from holding up LegiScan's.
  ingestQueue: 'MGA_INGESTOR_QUEUE',
  // A full ingest reads the bill from the stored snapshot, so every bill gets one (#835).
  ingestAll: { perPass: 500 },
  // An unchanged pass is one conditional request answered 304, so every hour is cheap.
  fullHoursEt: EVERY_HOUR_ET,
  // The file carries no votes, so a bill's roll calls are always none.
  replacesRollCalls: true,
  states: [MGA_STATE],

  /**
   * The sessions the MGA has published for this year and next: the regular
   * session and up to two special sessions this year (one HEAD request each),
   * and next year's regular session once its prefiles appear.
   */
  async listSessions(_state, ctx) {
    const year = Number(ctx.today.slice(0, 4))
    const codes: string[] = []
    for (const code of [`${year}RS`, `${year}S1`, `${year}S2`, `${year + 1}RS`]) {
      if (await mgaSessionExists(code)) codes.push(code)
    }
    const ids = await ctx.ids('session', codes)
    return codes.map((code): SyncSession => {
      const sessionYear = Number(code.slice(0, 4))
      return {
        session_id: ids.get(code)!,
        session_name: sessionName(code),
        state_id: MD_STATE_ID,
        year_start: sessionYear,
        year_end: sessionYear,
        special: /S\d+$/.test(code) ? 1 : 0,
        // The number after S: 2026S2 is 2.
        sequence: Number(/S(\d+)$/.exec(code)?.[1] ?? 0),
        session_tag: code,
        prior: 0,
        sine_die: 0,
      }
    })
  },

  // This year's sessions keep syncing after sine die: the Governor signs and
  // vetoes into late May. Next year's regular session appears with its prefiles.
  selectSessions(sessions, today) {
    const year = Number(today.slice(0, 4))
    return sessions.filter(s => s.yearStart >= year)
  },

  async snapshot(session, ctx) {
    const code = session.sessionTag
    const file = await getMgaSession(code, session.etag)
    if (!file) return { records: [] }
    if (file.unchanged) return { records: [], unchanged: true }
    const rows = file.records
    const ids = await ctx.ids('bill', rows.map(r => mgaNativeKey(code, r.BillNumber)))
    const records = await Promise.all(rows.map(async (r): Promise<ProviderRecord> => ({
      billId: ids.get(mgaNativeKey(code, r.BillNumber))!,
      nativeKey: mgaNativeKey(code, r.BillNumber),
      raw: r,
      hash: await mgaRecordHash(r),
    })))
    return { records, etag: file.etag }
  },

  async toEntry(record, stored) {
    const code = record.nativeKey.split('/')[0]
    return toMgaMasterListEntry(record.raw as MgaRecord, code, record.billId, record.hash, stored.description)
  },

  async fetchMeasure({ billId, sessionId, nativeKey, record, session }, ctx) {
    if (!record || !nativeKey || sessionId === null) throw new Error(`bill ${billId} has no stored MGA record; the MGA sync has not seen it`)
    const r = record.raw as MgaRecord
    const code = nativeKey.split('/')[0]
    const year = Number(code.slice(0, 4))

    const people = await ctx.ids('person', mgaSponsorNames(r).map(name => mgaPersonKey(code, name)))
    const docs = await ctx.ids('doc', mgaDocKeys(code, r))
    const subjects = await ctx.ids('subject', mgaSubjectKeys(r))
    const crossfile = r.CrossfileBillNumber?.trim()
    const crossfileKey = crossfile ? mgaNativeKey(code, crossfile) : undefined
    const crossfileId = crossfileKey ? (await ctx.ids('bill', [crossfileKey])).get(crossfileKey) : undefined
    const measure = await buildMgaBill(r, code, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? sessionName(code),
      year_start: session?.yearStart ?? year,
      year_end: session?.yearEnd ?? year,
    }, {
      bill: n => (n === crossfile ? crossfileId : undefined),
      person: name => people.get(mgaPersonKey(code, name))!,
      doc: key => docs.get(key)!,
      subject: key => subjects.get(key)!,
    })
    await assignMgaCommitteeIds(measure, ctx.ids)
    return measure
  },

  vocabulary,
}

/** "2026RS" → "2026 Regular Session", "2021S1" → "2021 Special Session 1". */
function sessionName(code: string): string {
  const m = /^(\d{4})(RS|S(\d+))$/.exec(code)
  if (!m) return code
  return m[2] === 'RS' ? `${m[1]} Regular Session` : `${m[1]} Special Session ${m[3]}`
}
