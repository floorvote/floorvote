import type { ProviderContext } from '../sdk'
import { MN_CHAMBERS, MN_KINDS, SEARCH_LIMIT, getMnStatus, searchMnActions, searchMnNumbers, type MnKind, type MnName } from './client'
import { MN_STATUS, mnRecord, mnRecordHash, readMnStatus, type MnRecord } from './map'

/**
 * Every measure of a session as last read, kept in the provider's cache.
 *
 * A session has some 10,600 measures, and each has a record of its own with no
 * list of the ones that changed. The search does find the measures a chamber
 * acted on in a day, so a pass asks for the last few days and reads those
 * again. Three things that search misses are covered by reading some measures
 * again in turn: a later action on a day already read, the Governor's actions
 * (the search doesn't date them), and whatever changes without an action.
 *
 * The index says, for each measure, what was read and when. Reads are
 * numbered from 1, and a pass's ETag holds the number: the next pass gives
 * core the measures that changed since. A pass that fails after reading loses
 * nothing, and a full read (after a claim, or on a forced run) comes from here.
 */
export const READS_PER_PASS = 400
/** Of those, how many may go to measures already read that lately had an action or wait on the Governor. */
export const RECHECKS_PER_PASS = 200
/** Any others are read again in turn, the longest unread first, so that a whole session comes around in this many passes: about eight days. */
export const PASSES_PER_ROUND = 200
/** How many days of actions a pass asks for, today's included. A pass after a longer gap asks for the days between too. */
const DAYS = 4
const MOST_DAYS = 14
/** A measure waiting on something the search doesn't date is read often for this many days after its last action. */
const WAIT_DAYS = 45
/** Records are kept as they come, so a pass that is cut off keeps what it read. */
const KEEP_EVERY = 50
/** Measures to a piece of the index: about 70 bytes each, well under what one D1 value may hold. */
const INDEX_PIECE = 1000

interface Kept {
  /** The start of its record's hash, or '' until it is read. */
  hash: string
  /** The day of its last action, as read. */
  last: string
  /** The number of the read that last read it, or 0. */
  checked: number
  /** The number of the read that last changed its record. */
  changed: number
  /** 1 while both chambers have acted and the bill waits for what the search doesn't date. */
  waiting: 0 | 1
}
type Index = Map<MnName, Kept>

const recordPrefix = (session: string) => `record/${session}/`
/** Ends in a slash, so that no key is the start of another's. */
const recordKey = (session: string, name: MnName) => `${recordPrefix(session)}${name}/`
const indexPrefix = (session: string) => `index/${session}/`

const WAITING: ReadonlySet<number> = new Set([MN_STATUS.returned, MN_STATUS.conference, MN_STATUS.passed, MN_STATUS.presented, MN_STATUS.approved])

async function loadIndex(ctx: ProviderContext, session: string): Promise<Index> {
  const index: Index = new Map()
  for (const piece of (await ctx.cache.list(indexPrefix(session))).values()) {
    for (const [name, hash, last, checked, changed, waiting] of JSON.parse(piece) as [string, string, string, number, number, 0 | 1][]) {
      index.set(name, { hash, last, checked, changed, waiting })
    }
  }
  return index
}

/** Names keep their place in the index, so a piece is written only when one of its measures was read. */
async function keepIndex(ctx: ProviderContext, session: string, index: Index, touched: ReadonlySet<MnName>): Promise<void> {
  const rows = [...index].map(([name, k]) => [name, k.hash, k.last, k.checked, k.changed, k.waiting] as const)
  const put: Record<string, string> = {}
  for (let i = 0; i < rows.length; i += INDEX_PIECE) {
    const piece = rows.slice(i, i + INDEX_PIECE)
    if (piece.some(([name]) => touched.has(name))) put[`${indexPrefix(session)}${String(i / INDEX_PIECE).padStart(3, '0')}`] = JSON.stringify(piece)
  }
  if (Object.keys(put).length > 0) await ctx.cache.put(put)
}

const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10) // ts-write-ok: a calendar day for a search, never stored

/** Above any bill's number: the longest session had fewer than 6,000 of one type. */
const HIGHEST_NUMBER = 99999
const numberOf = (name: MnName) => Number(name.split('/')[2])

/** The measures numbered after the last one known, of every kind. Lower numbers that come late are found by the day they were introduced. */
async function findNew(session: string, index: Index): Promise<MnName[]> {
  const highest = new Map<string, number>()
  for (const name of index.keys()) {
    const type = name.split('/')[1]
    highest.set(type, Math.max(highest.get(type) ?? 0, numberOf(name)))
  }
  const found: MnName[] = []
  for (const kind of Object.keys(MN_KINDS) as MnKind[]) {
    for (const chamber of MN_CHAMBERS) {
      const from = (highest.get(MN_KINDS[kind][chamber]) ?? 0) + 1
      // The search gives the highest numbers first, so a long answer is asked again for the numbers below it.
      for (let to = HIGHEST_NUMBER, more = true; more && to >= from;) {
        const names = await searchMnNumbers(session, chamber, kind, from, to)
        found.push(...names)
        more = names.length >= SEARCH_LIMIT
        const lowest = Math.min(...names.map(numberOf))
        if (more && lowest > to - 1) throw new Error(`Minnesota's bill search answered ${from}-${to} with a bill numbered ${lowest}`)
        to = lowest - 1
      }
    }
  }
  return found.sort((a, b) => numberOf(a) - numberOf(b))
}

export interface MirrorRead {
  /** The last read's number, for the next pass's `since`. */
  read: number
  /** Measures listed and not read yet. */
  left: number
  /** Every record when `since` was null, and otherwise those that changed after it. */
  records: MnRecord[]
}

/**
 * Read what is new or may have changed in a session, and return the records
 * core lacks. Null when the session has no measures yet. `first` is a session
 * core holds no ETag for, so none of its bills may be there yet, and
 * `lastDay` is the day of the pass before.
 *
 * A search that errs fails the pass before anything is read. A record that
 * can't be read fails it too, with what was read before kept. A measure the
 * search no longer gives stays as it was.
 */
export async function readMirror(
  ctx: ProviderContext, session: string, { since, first, lastDay }: { since: number | null; first: boolean; lastDay: string | null },
): Promise<MirrorRead | null> {
  const index = await loadIndex(ctx, session)
  // A session's first read, which takes several passes, is of measures never read. What the chambers did meanwhile is asked for after it.
  const starting = index.size === 0 || (first && [...index.values()].some(k => k.checked === 0))
  const touched = new Set<MnName>()
  const know = (name: MnName) => {
    if (index.has(name)) return
    index.set(name, { hash: '', last: '', checked: 0, changed: 0, waiting: 0 })
    touched.add(name)
  }
  for (const name of await findNew(session, index)) know(name)
  if (index.size === 0) return null

  const oldest = lastDay && lastDay < daysBefore(ctx.today, DAYS - 1) ? daysBefore(lastDay, 1) : daysBefore(ctx.today, DAYS - 1)
  const missed = new Set<MnName>()
  const lately = new Set<MnName>()
  if (!starting) {
    for (let back = 0; back < MOST_DAYS && daysBefore(ctx.today, back) >= oldest; back++) {
      const day = daysBefore(ctx.today, back)
      for (const chamber of MN_CHAMBERS) {
        const names = await searchMnActions(session, chamber, day)
        if (names.length >= SEARCH_LIMIT) console.warn(`[sync-mnleg] ${session}: the search gives only ${SEARCH_LIMIT} of the ${chamber}'s actions on ${day}; the rest are read in turn`)
        for (const name of names) {
          know(name)
          ;(index.get(name)!.last < day ? missed : lately).add(name)
        }
      }
    }
  }

  const before = Math.max(...[...index.values()].map(k => k.checked))
  const read = before + 1
  const names = [...index.keys()]
  const longestUnread = names.filter(n => index.get(n)!.checked > 0 && !missed.has(n)).sort((a, b) => index.get(a)!.checked - index.get(b)!.checked)
  const waitingSince = daysBefore(ctx.today, WAIT_DAYS)
  const soon = longestUnread.filter(n => lately.has(n) || (index.get(n)!.waiting === 1 && index.get(n)!.last >= waitingSince)).slice(0, RECHECKS_PER_PASS)
  const chosen = new Set(soon)
  const turns = longestUnread.filter(n => !chosen.has(n)).slice(0, Math.ceil(names.length / PASSES_PER_ROUND))
  const wanted = [...new Set([...names.filter(n => index.get(n)!.checked === 0), ...missed])]
  // The first read is of new measures alone.
  const reading = [...wanted, ...(first && wanted.length > 0 ? [] : [...soon, ...turns])].slice(0, READS_PER_PASS)

  let pending: Record<string, string> = {}
  const keep = async () => {
    // The records first: an index that names one not kept would call it unchanged.
    if (Object.keys(pending).length > 0) await ctx.cache.put(pending)
    if (touched.size > 0) await keepIndex(ctx, session, index, touched)
    pending = {}
    touched.clear()
  }
  try {
    for (const [i, name] of reading.entries()) {
      const record = await mnRecord(readMnStatus(session, name, await getMnStatus(session, name)))
      const hash = (await mnRecordHash(record)).slice(0, 16)
      const was = index.get(name)!
      if (was.hash !== hash) pending[recordKey(session, name)] = JSON.stringify(record)
      index.set(name, { hash, last: record.lastActionDate, checked: read, changed: was.hash !== hash ? read : was.changed, waiting: WAITING.has(record.status) ? 1 : 0 })
      touched.add(name)
      if ((i + 1) % KEEP_EVERY === 0) await keep()
    }
  } finally {
    await keep()
  }

  const left = [...index.values()].filter(k => k.checked === 0).length
  const done = Math.max(...[...index.values()].map(k => k.checked))
  // A first read hands core nothing until it is whole: a cutover would leave behind every bill it lacks.
  if (first && left > 0) return { read: done, left, records: [] }
  const records: MnRecord[] = []
  if (since === null) {
    for (const value of (await ctx.cache.list(recordPrefix(session))).values()) records.push(JSON.parse(value) as MnRecord)
  } else {
    for (const [name, kept] of index) {
      if (kept.changed <= since) continue
      const value = (await ctx.cache.list(recordKey(session, name))).get(recordKey(session, name))
      if (value) records.push(JSON.parse(value) as MnRecord)
    }
  }
  return { read: done, left, records }
}
