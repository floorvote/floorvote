import { getCtFile, type CtFile, type CtRow } from './client'
import {
  buildCtBill, CT_STATE, CT_STATE_ID, ctIdKeys, ctNativeKey, ctRecordHash, mergeMembers, toCtMasterListEntry, toCtMembers, toCtRecords,
  type CtMember, type CtRecord,
} from './map'
import { vocabulary } from './vocabulary'
import { EVERY_HOUR_ET, httpUrl, type Provider, type ProviderContext, type ProviderRecord, type SyncSession } from '../sdk'

/**
 * The Connecticut General Assembly's data files (client.ts, map.ts): CSV files
 * of the current session's bills, actions, texts, referrals, sponsors, and
 * subjects, rebuilt every hour. A pass reads them all, and a bill is built from
 * its stored record with no further calls. Ids come from central's id table.
 * The files need no key, and their requests aren't logged as API calls.
 */
export const cga: Provider = {
  id: 'cga',
  displayName: 'Connecticut General Assembly',
  attribution: {
    name: 'Connecticut General Assembly',
    url: 'https://www.cga.ct.gov',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // A long session has more than 4,000 bills. Their own queue keeps a cutover from holding up the default provider's.
  ingestQueue: 'CGA_INGESTOR_QUEUE',
  // A full ingest reads the bill from the stored snapshot, so every bill gets one.
  ingestAll: { perPass: 500 },
  // The files are rebuilt hourly, and a pass is eight requests.
  fullHoursEt: EVERY_HOUR_ET,
  states: [CT_STATE],

  /** This year's session, and in January last year's too, since the files change over with the new session's first bills. */
  async listSessions(_state, ctx) {
    const years = sessionYears(ctx.today)
    const ids = await ctx.ids('session', years.map(String))
    return years.map((year): SyncSession => ({
      session_id: ids.get(String(year))!,
      // A special session's bills are numbered on from the regular one's, in the same files.
      session_name: `${year} Regular Session`,
      state_id: CT_STATE_ID,
      year_start: year,
      year_end: year,
      special: 0,
      sequence: 0,
      session_tag: String(year),
      prior: 0,
      sine_die: 0,
    }))
  },

  selectSessions(sessions, today) {
    const years = sessionYears(today)
    return sessions.filter(s => years.includes(s.yearStart))
  },

  async snapshot(session, ctx) {
    const year = session.sessionTag
    const bill_info = await getCtFile('bill_info')
    // The files hold one session at a time. A session has none until its first bills, and again once the next has some.
    if (!bill_info.some(r => r.sess_year === year)) return { records: [] }
    const files: Partial<Record<CtFile, CtRow[]>> = { bill_info }
    for (const file of ['bill_history', 'bill_description', 'comm_ref', 'introducer', 'subject', 'committee'] as const) files[file] = await getCtFile(file)
    const rows = toCtRecords(year, files as Record<CtFile, CtRow[]>, await members(ctx, year))
    const ids = await ctx.ids('bill', rows.map(ctNativeKey))
    const records: ProviderRecord[] = []
    for (const r of rows) records.push({ billId: ids.get(ctNativeKey(r))!, nativeKey: ctNativeKey(r), raw: r, hash: await ctRecordHash(r) })
    return { records }
  },

  async toEntry(record) {
    return toCtMasterListEntry(record.raw as CtRecord, record.billId, record.hash)
  },

  async fetchMeasure({ billId, sessionId, record, session }, ctx) {
    if (!record || sessionId === null) throw new Error(`bill ${billId} has no stored Connecticut record; the Connecticut sync has not seen it`)
    const r = record.raw as CtRecord
    const keys = ctIdKeys(r)
    const people = await ctx.ids('person', keys.people)
    const docs = await ctx.ids('doc', keys.docs)
    const committees = await ctx.ids('committee', keys.committees)
    const subjects = await ctx.ids('subject', keys.subjects)
    const year = Number(r.year)
    return buildCtBill(r, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? `${year} Regular Session`,
      year_start: session?.yearStart ?? year,
      year_end: session?.yearEnd ?? year,
    }, {
      person: key => people.get(key)!,
      doc: key => docs.get(key)!,
      committee: key => committees.get(key)!,
      subject: key => subjects.get(key)!,
    })
  },

  /** The member's page at their caucus, which the General Assembly's list links to. */
  profileUrl: person => httpUrl(person.bio?.social?.biography) || null,

  vocabulary,
}

/** This year, and in January last year too. */
function sessionYears(today: string): number[] {
  const year = Number(today.slice(0, 4))
  return today.slice(5, 7) === '01' ? [year - 1, year] : [year]
}

/**
 * The members a session has had. Sponsors are named by seat, and the list says
 * only who holds each one now, so central keeps it by session: a seat that
 * changes hands doesn't move its earlier bills to the new member, and a session
 * that is over keeps its own members.
 */
async function members(ctx: ProviderContext, year: string): Promise<CtMember[]> {
  const key = `members/${year}`
  const text = (await ctx.cache.list(key)).get(key)
  const kept = text ? JSON.parse(text) as CtMember[] : []
  if (kept.length > 0 && ctx.today.slice(0, 4) !== year) return kept
  const now = mergeMembers(kept, toCtMembers(await getCtFile('LegislatorDatabase')), ctx.today)
  if (JSON.stringify(now) !== text) await ctx.cache.put({ [key]: JSON.stringify(now) })
  return now
}
