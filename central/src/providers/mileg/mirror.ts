import type { ProviderContext } from '../sdk'
import { MI_CHAMBERS, getMiStatusFile, listMiStatusFiles, type MiListed } from './client'
import { readMiStatusFile, type MiRecord } from './map'

/**
 * The status files as last read, kept in the provider's cache.
 *
 * A session ends with some 4,500 files, one request each at the one request a
 * second the site allows, so its first read takes longer than a pass may run.
 * Each pass reads up to READS_PER_PASS of the files its folders list as new or
 * rewritten, and keeps them here: every bill's record under
 * `record/<session>/<name>`, and one index that says which version of each
 * file was read, and in which read. Reads are numbered from 1, and a pass's
 * ETag holds the number: the next pass gives core the bills read since. So a pass that fails after reading loses nothing, and a full
 * read (after a claim, or on a forced run) comes from here, with a request
 * only for what is new.
 */
export const READS_PER_PASS = 400
/** Records are kept as they come, so a pass that is cut off keeps what it read. */
const KEEP_EVERY = 50
/** Names to a piece of the index: about 45 bytes each, well under what one D1 value may hold. */
const INDEX_PIECE = 1000

interface Kept {
  /** The file's version (MiListed.version) when it was read. */
  version: string
  /** The number of the read that last changed its record. */
  read: number
}
type Index = Map<string, Kept>

const recordKey = (session: string, name: string) => `record/${session}/${name}`
const indexPrefix = (session: string) => `index/${session}/`

async function loadIndex(ctx: ProviderContext, session: string): Promise<Index> {
  const index: Index = new Map()
  for (const piece of (await ctx.cache.list(indexPrefix(session))).values()) {
    for (const [name, version, read] of JSON.parse(piece) as [string, string, number][]) index.set(name, { version, read })
  }
  return index
}

/** Names keep their place in the index, so a piece changes only when one of its files does. */
async function keepIndex(ctx: ProviderContext, session: string, index: Index, changed: ReadonlySet<string>): Promise<void> {
  const rows = [...index].map(([name, { version, read }]) => [name, version, read] as const)
  const put: Record<string, string> = {}
  for (let i = 0; i < rows.length; i += INDEX_PIECE) {
    const piece = rows.slice(i, i + INDEX_PIECE)
    if (piece.some(([name]) => changed.has(name))) put[`${indexPrefix(session)}${String(i / INDEX_PIECE).padStart(3, '0')}`] = JSON.stringify(piece)
  }
  if (Object.keys(put).length > 0) await ctx.cache.put(put)
}

export interface MirrorRead {
  /** The read's number, for the next pass's `since`. */
  read: number
  /** Listed files not read yet. */
  left: number
  /** Every record when `since` was null, and otherwise those read after it. */
  records: MiRecord[]
}

/**
 * Read what is new in a session's folders, and return the records core lacks.
 * Null when the session has no folders yet. `first` is a session core holds no
 * ETag for, so none of its bills may be there yet.
 *
 * A listed file that can't be read fails the pass, with what was read before
 * it kept. A file that is no longer listed stays as it was.
 */
export async function readMirror(ctx: ProviderContext, session: string, { since, first }: { since: number | null; first: boolean }): Promise<MirrorRead | null> {
  const listed: MiListed[] = []
  for (const chamber of MI_CHAMBERS) listed.push(...await listMiStatusFiles(session, chamber) ?? [])
  const index = await loadIndex(ctx, session)
  if (listed.length === 0) {
    if (index.size > 0) throw new Error(`Michigan no longer lists any status files for ${session}`)
    return null
  }

  const before = [...index.values()].reduce((max, k) => Math.max(max, k.read), 0)
  const read = before + 1
  const wanted = listed.filter(f => index.get(f.name)?.version !== f.version)
  // Until every file has been read once, core has none of the session's bills, and nothing else is asking the site for anything.
  const firstRead = listed.some(f => !index.has(f.name)) && first
  let pending: { file: MiListed; record: MiRecord }[] = []
  const keep = async () => {
    if (pending.length === 0) return
    // The records first: an index that names a version not kept would never be read again.
    await ctx.cache.put(Object.fromEntries(pending.map(({ file, record }) => [recordKey(session, file.name), JSON.stringify(record)])))
    for (const { file } of pending) index.set(file.name, { version: file.version, read })
    await keepIndex(ctx, session, index, new Set(pending.map(p => p.file.name)))
    pending = []
  }
  try {
    for (const file of wanted.slice(0, READS_PER_PASS)) {
      pending.push({ file, record: readMiStatusFile(session, file.name, await getMiStatusFile(session, file, firstRead)) })
      if (pending.length >= KEEP_EVERY) await keep()
    }
  } finally {
    await keep()
  }

  const left = listed.filter(f => !index.has(f.name)).length
  // A first read hands core nothing until it is whole: a cutover would leave behind every bill it lacks.
  if (first && left > 0) return { read, left, records: [] }
  const records: MiRecord[] = []
  if (since === null) {
    for (const value of (await ctx.cache.list(`record/${session}/`)).values()) records.push(JSON.parse(value) as MiRecord)
  } else {
    for (const [name, kept] of index) {
      if (kept.read <= since) continue
      const value = (await ctx.cache.list(recordKey(session, name))).get(recordKey(session, name))
      if (value) records.push(JSON.parse(value) as MiRecord)
    }
  }
  return { read: Math.max(before, ...[...index.values()].map(k => k.read)), left, records }
}
