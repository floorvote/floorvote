import {
  getWaDocumentPage, getWaDocuments, getWaHearings, getWaHistory, getWaMeetings, getWaMembers, getWaRollCalls, getWaSponsors,
} from './client'
import {
  WA_STATE, WA_STATE_ID, buildWaBill, toWaBodyEvent, toWaDocument, toWaHearing, toWaLine, toWaMasterListEntry, toWaMeeting, toWaMember, toWaSponsor, toWaVote,
  waDigits, waIdKeys, waMeetingCommittees, waNativeKey, waRecordHash, type WaDetail, type WaMember, type WaRecord,
} from './map'
import { readAgendas, readWaPass } from './pass'
import { waTextPage } from './text'
import { vocabulary } from './vocabulary'
import type { Provider, ProviderContext, ProviderRecord, SyncSession } from '../sdk'

/**
 * The Washington State Legislature's web services (client.ts, map.ts). A pass
 * lists a biennium's measures, or only those that changed (pass.ts). A bill's
 * ingest then asks for its history, sponsors, votes, hearings, and documents.
 * Ids come from central's id table. The services need no key, and their
 * requests aren't logged as API calls.
 */
export const waleg: Provider = {
  id: 'waleg',
  displayName: 'Washington State Legislature',
  attribution: {
    name: 'Washington State Legislature',
    url: 'https://leg.wa.gov',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // An ingest is up to five requests and its texts, a second apart. Their own queue keeps them from holding up the default provider's.
  ingestQueue: 'WALEG_INGESTOR_QUEUE',
  // Every bill gets a full ingest, about an hour's worth at a time.
  ingestAll: { perPass: 400 },
  // The roll calls are read whole or the ingest fails, so a measure always names every one.
  replacesRollCalls: true,
  // The Legislature's day, from 5 in the morning to 10 at night there, and one pass overnight.
  fullHoursEt: [1, 4, ...Array.from({ length: 16 }, (_, h) => h + 8)],
  states: [WA_STATE],

  /** The biennium under way and, once bills are being filed for it, the next. The services have no list of them. */
  async listSessions(_state, ctx) {
    const tags = bienniums(ctx.today)
    const ids = await ctx.ids('session', tags)
    return tags.map((tag): SyncSession => {
      const start = Number(tag.slice(0, 4))
      return {
        session_id: ids.get(tag)!,
        // Special sessions take up the same bills, and are part of it.
        session_name: `${start}-${start + 1} Regular Session`,
        state_id: WA_STATE_ID,
        year_start: start,
        year_end: start + 1,
        special: 0,
        sequence: 0,
        session_tag: tag,
        prior: 0,
        sine_die: 0,
      }
    })
  },

  selectSessions(sessions, today) {
    const tags = bienniums(today)
    return sessions.filter(s => tags.includes(s.sessionTag ?? ''))
  },

  async snapshot(session, ctx) {
    const pass = await readWaPass(ctx, session.sessionTag, session.etag)
    if (!pass) return { records: [], unchanged: true }
    const ids = await ctx.ids('bill', pass.records.map(waNativeKey))
    const records: ProviderRecord[] = []
    for (const r of pass.records) records.push({ billId: ids.get(waNativeKey(r))!, nativeKey: waNativeKey(r), raw: r, hash: await waRecordHash(r) })
    // A biennium has no bills until its first are filed.
    if (records.length === 0 && !pass.partial) return { records }
    return { records, etag: `${ctx.today}/${pass.read}`, partial: pass.partial }
  },

  async toEntry(record) {
    return toWaMasterListEntry(record.raw as WaRecord, record.billId, record.hash)
  },

  async fetchMeasure({ billId, sessionId, record, session }, ctx) {
    if (!record || sessionId === null) throw new Error(`bill ${billId} has no stored Washington record; the Washington sync has not seen it`)
    const r = record.raw as WaRecord
    const { biennium, number } = r
    const start = Number(biennium.slice(0, 4))
    const digits = waDigits(number)
    const history = await getWaHistory(biennium, digits, `${start - 1}-01-01`, `${start + 2}-12-31`, toWaLine)
    // A floor resolution has no hearing, and only a line with a count comes with a roll call.
    const floorOnly = r.type === 'R'
    const detail: WaDetail = {
      history,
      sponsors: r.sponsored ? await getWaSponsors(biennium, r.firstId, toWaSponsor) : [],
      votes: history.some(l => /yeas, \d/.test(l.line)) ? await getWaRollCalls(biennium, digits, toWaVote) : [],
      hearings: floorOnly ? [] : (await getWaHearings(biennium, digits, toWaHearing)).filter(h => h.number === number),
      documents: (await getWaDocuments(biennium, r.type === 'I' ? `INITIATIVE ${r.firstId.split(' ')[1]}` : digits, toWaDocument)).filter(d => r.type === 'I' || d.number === number),
      members: await members(ctx, biennium),
    }
    if (history.length === 0) throw new Error(`Washington gave no history for ${waNativeKey(r)}`)
    const keys = waIdKeys(r, detail)
    const people = await ctx.ids('person', keys.people)
    const docs = await ctx.ids('doc', keys.docs)
    const committees = await ctx.ids('committee', keys.committees)
    const rollCalls = await ctx.ids('rollcall', keys.rollCalls)
    const bills = await ctx.ids('bill', keys.bills)
    return buildWaBill(r, detail, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? biennium,
      year_start: session?.yearStart ?? start,
      year_end: session?.yearEnd ?? start + 1,
    }, {
      person: key => people.get(key)!,
      doc: key => docs.get(key)!,
      committee: key => committees.get(key)!,
      rollCall: key => rollCalls.get(key)!,
      bill: key => bills.get(key)!,
    })
  },

  /** The version's page with the law it strikes and adds marked (text.ts). */
  async fetchPreferredText({ stateLink }) {
    if (!/\.html?$/i.test(stateLink)) return null
    const html = waTextPage(await getWaDocumentPage(stateLink))
    if (html) return { bytes: new TextEncoder().encode(html).buffer as ArrayBuffer, mime: 'text/html' }
    console.warn(`[waleg] ${stateLink}: no bill text found in the page`)
    return null
  },

  /** Every committee meeting, with its agenda. */
  async listBodyEvents(_state, { from, to }, ctx) {
    const meetings = (await getWaMeetings(from, to, toWaMeeting)).filter(m => m.date >= from && m.date <= to)
    const read = await readAgendas(ctx, meetings)
    const committees = await ctx.ids('committee', waMeetingCommittees(meetings))
    return Promise.all(read.map(({ meeting, agenda }) => toWaBodyEvent(meeting, agenda, key => committees.get(key)!)))
  },

  vocabulary,
}

/** The bienniums to sync, as the services name them: "2025-26". Bills are filed from the December before one begins. */
function bienniums(today: string): string[] {
  const year = Number(today.slice(0, 4))
  const start = year % 2 === 1 ? year : year - 1
  const tag = (y: number) => `${y}-${String(y + 1).slice(2)}`
  return year % 2 === 0 && today.slice(5, 7) === '12' ? [tag(start), tag(start + 2)] : [tag(start)]
}

/** The biennium's members, asked for once a day: what a bill says of a sponsor or voter leaves out the party. */
async function members(ctx: ProviderContext, biennium: string): Promise<WaMember[]> {
  const key = `members/${biennium}`
  const kept = (await ctx.cache.list(key)).get(key)
  if (kept) {
    const { day, list } = JSON.parse(kept) as { day: string; list: WaMember[] }
    if (day === ctx.today) return list
  }
  const list = (await getWaMembers(biennium, toWaMember)).filter(m => m !== null)
  if (list.length === 0) throw new Error(`Washington lists no members for ${biennium}`)
  await ctx.cache.put({ [key]: JSON.stringify({ day: ctx.today, list }) })
  return list
}
