import { getAlList, getAlSessions } from './client'
import {
  AL_STATE, AL_STATE_ID, alIdKeys, alNativeKey, alRecordHash, buildAlBill, toAlMasterListEntry, toAlRecords, type AlRecord,
} from './map'
import { vocabulary } from './vocabulary'
import type { Provider, ProviderRecord, SyncSession } from '../sdk'

/**
 * The Alabama Legislature's public API, ALISON "3rd Party Access" (client.ts,
 * map.ts): lists of a session's instruments, their histories, and fiscal
 * notes. A pass reads all three in full, and a bill is built from its stored
 * record with no further calls. Ids come from central's id table. The API
 * needs no key, and its requests aren't logged as API calls.
 */
export const alison: Provider = {
  id: 'alison',
  displayName: 'Alabama Legislature',
  attribution: {
    name: 'Alabama Legislature',
    url: 'https://alaleg.gov',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // A session has more than 1,600 instruments. Their own queue keeps a cutover from holding up the default provider's.
  ingestQueue: 'ALISON_INGESTOR_QUEUE',
  // A full ingest reads the bill from the stored snapshot, so every bill gets one.
  ingestAll: { perPass: 500 },
  // A pass is about 40 requests. The Legislature seldom acts overnight.
  fullHoursEt: [1, 5, 8, 10, 12, 14, 16, 18, 20, 22],
  states: [AL_STATE],

  /**
   * This year's sessions and next year's, which takes prefiled bills, and in
   * January last year's too. The Legislature's list also has its own test
   * sessions ("Orgtest"), which aren't named as sessions are.
   */
  async listSessions(_state, ctx) {
    const years = sessionYears(ctx.today)
    const rows = (await getAlSessions()).filter(r =>
      typeof r.abbreviation === 'string' && typeof r.name === 'string' && isSessionName(r.name) && years.includes(Number(r.year)))
    const ids = await ctx.ids('session', rows.map(r => r.abbreviation as string))
    return rows.map((r): SyncSession => {
      const name = r.name as string
      return {
        session_id: ids.get(r.abbreviation as string)!,
        session_name: name,
        state_id: AL_STATE_ID,
        year_start: Number(r.year),
        year_end: Number(r.year),
        special: / Regular Session$/.test(name) ? 0 : 1,
        sequence: / Special Session$/.test(name) ? ORDINALS.indexOf(name.split(' ')[1]) + 1 : 0,
        session_tag: r.abbreviation as string,
        prior: 0,
        sine_die: 0,
      }
    })
  },

  selectSessions(sessions, today) {
    const years = sessionYears(today)
    return sessions.filter(s => years.includes(s.yearStart))
  },

  async snapshot(session, ctx) {
    const tag = session.sessionTag
    const instruments = await getAlList('instruments', tag)
    // A session has no instruments until its first are prefiled.
    if (instruments.length === 0) return { records: [] }
    const rows = toAlRecords(instruments, await getAlList('histories', tag), await getAlList('fiscal-notes', tag))
    const ids = await ctx.ids('bill', rows.map(r => alNativeKey(tag, r.number)))
    const records: ProviderRecord[] = []
    for (const r of rows) {
      const nativeKey = alNativeKey(tag, r.number)
      records.push({ billId: ids.get(nativeKey)!, nativeKey, raw: r, hash: await alRecordHash(r) })
    }
    return { records }
  },

  async toEntry(record) {
    return toAlMasterListEntry(record.raw as AlRecord, record.billId, record.hash)
  },

  async fetchMeasure({ billId, sessionId, record, session }, ctx) {
    if (!record || sessionId === null) throw new Error(`bill ${billId} has no stored Alabama record; the Alabama sync has not seen it`)
    const r = record.raw as AlRecord
    const keys = alIdKeys(r)
    const people = await ctx.ids('person', keys.people)
    const docs = await ctx.ids('doc', keys.docs)
    const committees = await ctx.ids('committee', keys.committees)
    const subjects = await ctx.ids('subject', keys.subjects)
    const bills = await ctx.knownIds('bill', keys.bills)
    const year = Number(r.session.slice(0, 4))
    return buildAlBill(r, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? r.session,
      year_start: session?.yearStart ?? year,
      year_end: session?.yearEnd ?? year,
    }, {
      person: key => people.get(key)!,
      doc: key => docs.get(key)!,
      committee: key => committees.get(key)!,
      bill: key => bills.get(key),
      subject: key => subjects.get(key)!,
    })
  },

  vocabulary,
}

const ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth']

/** This year and next, and in January last year too. */
function sessionYears(today: string): number[] {
  const year = Number(today.slice(0, 4))
  return today.slice(5, 7) === '01' ? [year - 1, year, year + 1] : [year, year + 1]
}

/** "2026 Regular Session", "2023 Second Special Session", "2027 Organizational Session". */
const isSessionName = (name: string) => /^\d{4} (?:[A-Z][a-z]+ )?(?:Regular|Special|Organizational) Session$/.test(name)
