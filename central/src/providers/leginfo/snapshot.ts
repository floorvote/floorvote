import { openExport, readTable, readVersionXml, tablesIn, type CaExport, type CaFile, type CaRow } from './client'
import { CA_STATE_ID, CA_TYPES, caRecordHash, houseOfCode, pack, type CaAuthor, type CaStored, type CaVote } from './map'
import { titleOf } from './render'
import { keepTextIndex, lobOf, type IndexedVersion } from './text'
import { errorText, type ProviderContext, type ProviderPerson, type ProviderRecord } from '../sdk'

/**
 * Joins the bulk file's tables into one record per measure of a session. The
 * tables are read one at a time and only what a record needs is kept, so the
 * file's 100 MB of tables never sits in memory.
 */

/** A session's tag: the first year of the two, and 0 or the extraordinary session's number. */
export const caTag = (year: string | number, special: string | number) => `${year}_${special}`

/** Where House and Senate resolutions' titles come from: their XML, one request each. The most to read in a pass. */
const TITLES_PER_PASS = 150

const day = (v: string | null) => (v ?? '').slice(0, 10)
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const tidy = (v: string | null) => (v ?? '').replace(/\s+/g, ' ').trim()
const yes = (v: string | null) => v === 'Yes'

type Ctx = Pick<ProviderContext, 'ids' | 'cache'>

/** The sessions the file has measures of, by tag. */
export async function sessionTags(file: CaFile): Promise<string[]> {
  const tags = new Set<string>()
  await readTable(await openExport(file), 'BILL_TBL', b => { if (CA_TYPES.includes(b[3] ?? '')) tags.add(caTag(b[1]!.slice(0, 4), b[2] ?? '0')) })
  return [...tags].sort()
}

export async function caSnapshot(file: CaFile, tag: string, ctx: Ctx): Promise<{ records: ProviderRecord[]; people: ProviderPerson[]; complete: boolean }> {
  const e = await openExport(file)
  const records = new Map<string, CaStored>()
  const latest = new Map<string, string>()
  const skipped = new Set<string>()
  await readTable(e, 'BILL_TBL', b => {
    if (caTag(b[1]!.slice(0, 4), b[2] ?? '0') !== tag) return
    const [id, , special, type, number] = b as string[]
    if (!CA_TYPES.includes(type)) { skipped.add(type); return }
    if (!/^\d+$/.test(number)) throw new Error(`California's ${id} has no number`)
    if (b[10]) latest.set(id, b[10])
    records.set(id, {
      id, type, number: Number(number), special: Number(special ?? 0), title: '', status: b[17] ?? '',
      chapter: b[9] ? { year: b[6] ?? '', type: b[7] ?? '', session: b[8] ?? '', number: b[9] } : null,
      flags: { voteRequired: null, appropriation: false, fiscalCommittee: false, localProgram: false, urgency: false, taxLevy: false },
      versions: [], authors: [], actions: [], committees: {}, votes: [], hearings: [], analyses: [],
    })
  })
  if (skipped.size > 0) console.log(`[leginfo] ${tag}: left out rows of type ${[...skipped].join(', ')}`)
  if (records.size === 0) return { records: [], people: [], complete: true }
  await checkTables(e, tag, ctx)

  const index = await readVersions(e, records, latest)
  const { people, idOf } = await readPeople(e, ctx)
  await readAuthors(e, records, latest, idOf, ctx)
  await readActions(e, records)
  await readVotes(e, records, idOf)
  await readHearings(e, records, tag)
  await readTable(e, 'BILL_ANALYSIS_TBL', a => {
    records.get(a[1]!)?.analyses.push(pack.analysis({ id: a[0]!, by: a[5] ?? 'Bill', date: day(a[7]) }))
  })
  await nameCommittees(e, records)

  await keepTextIndex(ctx, tag, file, index)
  const complete = await fillTitles(records, latest, index, file, tag, ctx)

  const ids = await ctx.ids('bill', [...records.keys()])
  const out: ProviderRecord[] = []
  for (const [nativeKey, r] of records) {
    if (r.actions.length === 0 && r.versions.length === 0) throw new Error(`California's ${nativeKey} has no actions and no text`)
    const analysis = (l: string) => { const [id, date] = l.split('\t'); return `${date} ${id.padStart(12, '0')}` }
    r.analyses.sort((a, b) => compare(analysis(a), analysis(b)))
    out.push({ billId: ids.get(nativeKey)!, nativeKey, raw: r, hash: await caRecordHash(r) })
  }
  return { records: out, people, complete }
}

/** A table is left out of the file until it has rows, so one that had rows and is gone means a broken file. */
async function checkTables(e: CaExport, tag: string, ctx: Ctx): Promise<void> {
  const key = `tables/${tag}`
  const now = tablesIn(e)
  const kept = (await ctx.cache.list(key)).get(key)
  const before = kept ? JSON.parse(kept) as string[] : []
  const gone = before.filter(t => !now.includes(t))
  if (gone.length > 0) throw new Error(`California's ${e.file.name} has lost ${gone.join(', ')}`)
  if (now.length > before.length) await ctx.cache.put({ [key]: JSON.stringify(now) })
}

async function readVersions(e: CaExport, records: Map<string, CaStored>, latest: Map<string, string>): Promise<IndexedVersion[]> {
  const index: IndexedVersion[] = []
  /** Versions count down from 99, so the highest number is the oldest. */
  const order = new Map<string, number>()
  await readTable(e, 'BILL_VERSION_TBL', v => {
    const r = records.get(v[1]!)
    if (!r) return
    const id = v[0]!
    const entry = e.zip.entries.get(lobOf(v[14]))
    order.set(id, Number(v[2]))
    r.versions.push(pack.version({ id, date: day(v[3]), action: v[4] ?? '', crc: entry?.crc ?? '' }))
    if (entry) index.push({ id, number: r.number, entry })
    if (latest.get(r.id) !== id) return
    r.title = tidy(v[6])
    r.flags = {
      voteRequired: v[7], appropriation: yes(v[8]), fiscalCommittee: yes(v[9]), localProgram: yes(v[10]), urgency: yes(v[12]), taxLevy: yes(v[13]),
    }
  })
  for (const r of records.values()) r.versions.sort((a, b) => order.get(b.split('\t')[0])! - order.get(a.split('\t')[0])!)
  return index
}

type IdOf = (house: string, authorName: string) => { id: number; name: string; party: string; district: string } | null

/** The session's members. The other tables name one by house and the short name in AUTHOR_NAME ("Blanca Rubio", "Ward"). */
async function readPeople(e: CaExport, ctx: Ctx): Promise<{ people: ProviderPerson[]; idOf: IdOf }> {
  const rows: { key: string; house: string; author: string; first: string; middle: string | null; last: string; name: string; party: string; district: string }[] = []
  await readTable(e, 'LEGISLATOR_TBL', l => {
    // A vacant seat has no name.
    if (!l[4] || !l[6]) return
    const house = l[3] ?? ''
    const first = l[5] ?? ''
    const last = l[6]
    rows.push({
      key: `${house}/${last}/${first}`, house, author: l[4], first, middle: l[7], last,
      // The suffix column also holds a degree.
      name: [first, last, /^(jr|sr|i+v?)\.?$/i.test(l[8] ?? '') ? l[8] : ''].filter(Boolean).join(' '),
      party: ({ DEM: 'D', REP: 'R' } as Record<string, string>)[l[11] ?? ''] ?? (l[11] ? 'I' : ''),
      district: (l[0] ?? '').replace(/\D/g, '').padStart(3, '0'),
    })
  })
  const ids = await ctx.ids('person', [...new Set(rows.map(r => r.key))])
  const byName = new Map(rows.map(r => [`${r.house}/${r.author}`, { id: ids.get(r.key)!, name: r.name, party: r.party, district: r.district }]))
  return {
    people: rows.map(r => ({
      people_id: ids.get(r.key)!, name: r.name, state_id: CA_STATE_ID, role: r.house === 'S' ? 'Sen' : 'Rep', role_id: r.house === 'S' ? 2 : 1,
      first_name: r.first, middle_name: r.middle, last_name: r.last,
    })),
    idOf: (house, name) => byName.get(`${house}/${name}`) ?? null,
  }
}

/** The authors of each measure's latest version. */
async function readAuthors(e: CaExport, records: Map<string, CaStored>, latest: Map<string, string>, idOf: IdOf, ctx: Ctx): Promise<void> {
  const billOf = new Map([...latest].map(([bill, version]) => [version, bill]))
  /** Committees, and the few names typed another way than the member list has them. */
  const unlisted: { r: CaStored; at: number; author: CaAuthor; key: string }[] = []
  await readTable(e, 'BILL_VERSION_AUTHORS_TBL', a => {
    const r = records.get(billOf.get(a[0]!) ?? '')
    if (!r || !a[3]) return
    const house = a[2] === 'SENATE' ? 'S' : a[2] === 'ASSEMBLY' ? 'A' : ''
    // A few names carry what stood before them in the printed list (": Rogers", "Senator Seyarto").
    const name = a[3].replace(/^[:\s]+|^(Senator|Assembly Member)\s+/g, '').trim()
    const part = a[9] === 'Y' ? 'PRIMARY' : a[4] ?? ''
    const member = a[1] === 'Legislator' ? idOf(house, name) : null
    const author: CaAuthor = member
      ? { ...member, house, part }
      : { id: 0, name: a[1] === 'Committee' && house ? `${house === 'S' ? 'Senate' : 'Assembly'} ${name}` : name, house, party: '', district: '', part }
    if (!member) unlisted.push({ r, at: r.authors.length, author, key: `${house}/${name}` })
    r.authors.push(pack.author(author))
  })
  if (unlisted.length === 0) return
  const ids = await ctx.ids('person', [...new Set(unlisted.map(u => u.key))])
  for (const u of unlisted) u.r.authors[u.at] = pack.author({ ...u.author, id: ids.get(u.key)! })
}

async function readActions(e: CaExport, records: Map<string, CaStored>): Promise<void> {
  // A day's actions run by sequence, and one sequence number can repeat, so then by the row's id. Each action is
  // sorted behind those three, at a fixed width, which are then cut off.
  const pad = (v: string | null) => (v ?? '').padStart(12, '0')
  await readTable(e, 'BILL_HISTORY_TBL', h => {
    const r = records.get(h[0]!)
    if (!r) return
    const date = day(h[2])
    r.actions.push(date + pad(h[6]) + pad(h[1]) + pack.action({
      date, text: tidy(h[3]), at: h[9] ?? '', place: h[10] ?? '', item: h[11] ?? '', status: h[12] ?? '',
      ...(h[8] === 'Rescinded' || h[8] === 'Reconsidered' ? { undone: 1 as const } : {}),
    }))
  })
  for (const r of records.values()) r.actions = r.actions.sort(compare).map(a => a.slice(34))
}

async function readVotes(e: CaExport, records: Map<string, CaStored>, idOf: IdOf): Promise<void> {
  const votes = new Map<string, { r: CaStored; vote: CaVote }>()
  const wanted = new Set<string>()
  const keyOf = (bill: string | null, code: string | null, at: string | null, seq: string | null, motion: string | null) => `${bill}|${code}|${at}|${seq}|${motion}`
  await readTable(e, 'BILL_SUMMARY_VOTE_TBL', s => {
    const r = records.get(s[0]!)
    if (!r) return
    const [, code, at, seq, motion] = s as string[]
    const vote: CaVote = {
      key: `${code}/${at}/${seq}/${motion}`, date: day(at), code, motion, passed: /PASS/i.test(s[8] ?? ''),
      yea: Number(s[5] ?? 0), nay: Number(s[6] ?? 0), abstain: Number(s[7] ?? 0), yeas: [], nays: [], none: [],
    }
    votes.set(keyOf(s[0], code, at, seq, motion), { r, vote })
    wanted.add(motion)
  })
  if (votes.size === 0) return
  // The motion table goes back to 1999, so only the motions voted on are kept.
  const motions = new Map<string, string>()
  await readTable(e, 'BILL_MOTION_TBL', m => { if (wanted.has(m[0]!)) motions.set(m[0]!, tidy(m[1])) })
  await readTable(e, 'BILL_DETAIL_VOTE_TBL', d => {
    const found = votes.get(keyOf(d[0], d[1], d[3], d[4], d[6]))
    if (!found) return
    const id = idOf(houseOfCode(d[1]!), d[2] ?? '')?.id ?? null
    const list = d[5] === 'AYE' ? found.vote.yeas : d[5] === 'NOE' ? found.vote.nays : found.vote.none
    list.push(id)
  })
  for (const { r, vote } of votes.values()) {
    vote.motion = motions.get(vote.motion) || 'Vote'
    // The file lists members in no fixed order, and an order that changes nightly would read as a change to the bill.
    for (const list of [vote.yeas, vote.nays, vote.none]) list.sort((a, b) => (a ?? 0) - (b ?? 0))
    r.votes.push(pack.vote(vote))
  }
  // A vote's key has its committee first, then its date and time.
  const order = (l: string) => { const [key, date] = l.split('\t'); return `${date} ${key}` }
  for (const r of records.values()) r.votes.sort((a, b) => compare(order(a), order(b)))
}

/** Hearings name the bill, committee, and day. The committee's agenda for the day has the time and room. */
async function readHearings(e: CaExport, records: Map<string, CaStored>, tag: string): Promise<void> {
  const agendas = new Map<string, { time: string; location: string }>()
  const from = `${Number(tag.slice(0, 4)) - 1}-12-01`
  await readTable(e, 'COMMITTEE_AGENDA_TBL', a => {
    const key = `${a[0]}|${day(a[2])}`
    // The table goes back to 2011. A day with two agendas keeps the first.
    if (day(a[2]) < from || agendas.has(key)) return
    agendas.set(key, agendaPlace(a))
  })
  await readTable(e, 'COMMITTEE_HEARING_TBL', h => {
    const r = records.get(h[0]!)
    const date = day(h[3])
    const code = h[4] ?? ''
    if (!r || !date || !code) return
    const hearing = pack.hearing({ date, code, ...(agendas.get(`${code}|${date}`) ?? { time: '', location: '' }) })
    if (!r.hearings.includes(hearing)) r.hearings.push(hearing)
  })
  for (const r of records.values()) r.hearings.sort(compare)
}

/** A clock time, "1:30 p.m.", as 13:30. Any other ("Upon adjournment of Session") goes with the room. */
export function agendaPlace(a: CaRow): { time: string; location: string } {
  const said = tidy(a[3])
  const lines = [a[4], a[5], a[6]].filter(Boolean).join(', ')
  const room = tidy(lines || [a[7], a[8]].filter(Boolean).join(' '))
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(a\.?m|p\.?m|noon)\b/i.exec(said)
  const hour = m ? Number(m[1]) % 12 + (/^a/i.test(m[3]) ? 0 : 12) : null
  const plain = m !== null && /^\.?$/.test(said.slice(m[0].length))
  return {
    time: hour === null ? '' : `${String(hour).padStart(2, '0')}:${m![2] ?? '00'}`,
    location: said && !plain ? [room, said].filter(Boolean).join(', ') : room,
  }
}

async function nameCommittees(e: CaExport, records: Map<string, CaStored>): Promise<void> {
  const names = new Map<string, string>()
  await readTable(e, 'LOCATION_CODE_TBL', l => { if (l[1]?.startsWith('C')) names.set(l[1], l[5] ?? l[4] ?? l[1]) })
  for (const r of records.values()) {
    const codes = new Set([...r.actions.map(a => a.split('\t')[3]), ...r.votes.map(v => v.split('\t')[2]), ...r.hearings.map(h => h.split('\t')[2])])
    for (const code of [...codes].sort()) {
      const name = names.get(code)
      if (name) r.committees[code] = name
    }
  }
}

/**
 * House and Senate resolutions have no subject in the tables, so their title
 * ("Relative to Black History Month") is read from their text and kept. A pass reads a
 * limited number. Until every one is read the snapshot says it is incomplete,
 * so the next pass goes on.
 */
async function fillTitles(
  records: Map<string, CaStored>, latest: Map<string, string>, index: IndexedVersion[], file: CaFile, tag: string, ctx: Ctx,
): Promise<boolean> {
  const untitled = [...records.values()].filter(r => r.title === '')
  if (untitled.length === 0) return true
  const kept = await ctx.cache.list(`title/${tag}/`)
  const entries = new Map(index.map(v => [v.id, v.entry]))
  const put: Record<string, string> = {}
  let left = TITLES_PER_PASS
  let complete = true
  for (const r of untitled) {
    const version = latest.get(r.id) ?? ''
    const key = `title/${tag}/${version}`
    let title = kept.get(key) ?? ''
    const entry = entries.get(version)
    if (!title && entry) {
      if (left === 0) {
        complete = false
      } else {
        left--
        try {
          title = titleOf(await readVersionXml(file, version, entry))
          if (title) put[key] = title
        } catch (err) {
          complete = false
          console.warn(`[leginfo] ${r.id}: its title couldn't be read (${errorText(err)}); trying again next pass`)
        }
      }
    }
    r.title = title || `${r.type === 'HR' ? 'House' : r.type === 'SR' ? 'Senate' : r.type} Resolution ${r.number}`
  }
  if (Object.keys(put).length > 0) await ctx.cache.put(put)
  return complete
}
