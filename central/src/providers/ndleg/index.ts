import { getNdAssemblies, getNdFile, ndFilesChanged } from './client'
import {
  addNdVotes, buildNdBill, ND_STATE, ND_STATE_ID, ndIdKeys, ndNativeKey, ndRecordHash, toNdMasterListEntry, toNdMembers, toNdRecords, type NdMember, type NdRecord,
} from './map'
import { vocabulary } from './vocabulary'
import { EVERY_HOUR_ET, httpUrl, type Provider, type ProviderContext, type ProviderRecord, type SyncSession } from '../sdk'

/**
 * The North Dakota Legislative Assembly's API (client.ts, map.ts): JSON files
 * of an assembly's bills, roll calls, and members. A pass reads them when one
 * has changed, and a bill is built from its stored record with no further
 * calls. Ids come from central's id table. The API needs no key, and its
 * requests aren't logged as API calls.
 */
export const ndleg: Provider = {
  id: 'ndleg',
  displayName: 'North Dakota Legislative Assembly',
  attribution: {
    name: 'North Dakota Legislative Assembly',
    url: 'https://ndlegis.gov',
  },
  coverage: { maintainers: ['anotherpanacea-eng'] },
  envKeys: [],
  // A session has about 1,000 bills, each with several PDFs. Their own queue keeps a cutover from holding up the default provider's.
  ingestQueue: 'NDLEG_INGESTOR_QUEUE',
  // A full ingest reads the bill from the stored snapshot, so every bill gets one.
  ingestAll: { perPass: 500 },
  // A pass with nothing new is four small requests.
  fullHoursEt: EVERY_HOUR_ET,
  // The roll calls are read whole or the pass fails, so a bill always names every one the API has.
  replacesRollCalls: true,
  states: [ND_STATE],

  /**
   * The regular and special sessions of the two newest assemblies. An
   * assembly's bills are filed from the December before it convenes, and the
   * one before it is current until then.
   */
  async listSessions(_state, ctx) {
    const [newest, before] = await getNdAssemblies()
    const convened = newest.sessions.some(s => s.type === 'Regular' && s.start <= ctx.today)
    const rows = [newest, before].filter(a => a !== undefined).flatMap(a => a.sessions.filter(s => s.type !== 'Organizational').map(s => ({ a, s })))
    const ids = await ctx.ids('session', rows.map(({ s }) => s.id))
    return rows.map(({ a, s }): SyncSession => {
      const special = s.type === 'Special'
      const year = special ? Number(s.start.slice(0, 4)) : a.biennium_start
      return {
        session_id: ids.get(s.id)!,
        session_name: `${a.assembly_name}, ${s.name}`,
        state_id: ND_STATE_ID,
        year_start: year,
        year_end: special ? year : a.biennium_start + 1,
        special: special ? 1 : 0,
        // "202502" is the assembly's second session, and its first special one.
        sequence: special ? Number(s.id.slice(4)) - 1 : 0,
        session_tag: `${a.assembly_year}/${s.id}`,
        prior: a !== newest && convened ? 1 : 0,
        sine_die: 0,
      }
    })
  },

  selectSessions(sessions) {
    return sessions.filter(s => !s.prior)
  },

  async snapshot(session, ctx) {
    const [assembly, id] = session.sessionTag.split('/')
    const etag = await ndFilesChanged(assembly)
    if (etag !== null && session.etag === etag) return { records: [], unchanged: true }
    const members = toNdMembers(assembly, await getNdFile(assembly, 'members'))
    // Each file is some 10 MB at a session's end, so each is reduced to what the mapping reads before the next is asked for.
    const rows = toNdRecords(assembly, id, await getNdFile(assembly, 'bills'))
    addNdVotes(rows, await getNdFile(assembly, 'roll_call'))
    await ctx.cache.put({ [membersKey(assembly)]: JSON.stringify(members) })
    const ids = await ctx.ids('bill', rows.map(ndNativeKey))
    const records: ProviderRecord[] = []
    for (const r of rows) records.push({ billId: ids.get(ndNativeKey(r))!, nativeKey: ndNativeKey(r), raw: r, hash: await ndRecordHash(r) })
    return { records, etag }
  },

  async toEntry(record) {
    return toNdMasterListEntry(record.raw as NdRecord, record.billId, record.hash)
  },

  async fetchMeasure({ billId, sessionId, record, session }, ctx) {
    if (!record || sessionId === null) throw new Error(`bill ${billId} has no stored North Dakota record; the North Dakota sync has not seen it`)
    const r = record.raw as NdRecord
    const members = await membersOf(ctx, r.assembly)
    const keys = ndIdKeys(r, members)
    const people = await ctx.ids('person', keys.people)
    const docs = await ctx.ids('doc', keys.docs)
    const committees = await ctx.ids('committee', keys.committees)
    const rollCalls = await ctx.ids('rollcall', keys.rollCalls)
    const year = Number(r.assembly.split('-')[1])
    return buildNdBill(r, billId, record.hash, {
      session_id: sessionId,
      session_name: session?.sessionName ?? `${year} Regular Session`,
      year_start: session?.yearStart ?? year,
      year_end: session?.yearEnd ?? year + 1,
    }, members, {
      person: key => people.get(key)!,
      doc: key => docs.get(key)!,
      committee: key => committees.get(key)!,
      rollCall: key => rollCalls.get(key)!,
    })
  },

  /** The member's page at the Legislature. */
  profileUrl: person => httpUrl(person.bio?.social?.biography) || null,

  vocabulary,
}

const membersKey = (assembly: string) => `members/${assembly}`

/** An assembly's members, kept by the pass that read the bills. */
async function membersOf(ctx: ProviderContext, assembly: string): Promise<Map<number, NdMember>> {
  const key = membersKey(assembly)
  const text = (await ctx.cache.list(key)).get(key)
  if (!text) throw new Error(`North Dakota's members of ${assembly} aren't stored; the North Dakota sync has not read them`)
  return new Map((JSON.parse(text) as NdMember[]).map(m => [m.id, m]))
}
