import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GOVINFO_TYPES, readBillStatusZip } from '../../central/src/providers/govinfo/client'
import { parseBillFile, govinfoNativeKey, type CongressBillType } from '../../central/src/providers/govinfo/map'
import { govinfoStubStatements, type StubBill } from '../../central/src/providers/govinfo/stubSql'
import { readZip } from '../../central/src/providers/govinfo/zip'

/**
 * The library of scripts/seed-govinfo-stubs.ts (#1150): reads a Congress's
 * Bill Status files and writes each bill central does not hold as the stub the
 * snapshot sync would write. The reading is the provider's (zip.ts, map.ts),
 * and so are the statements (stubSql.ts), which is what keeps the two the same
 * stub. See the statements' header for what they write and what they leave be.
 */

export interface StubOptions {
  /** A directory of the Congress's `BILLSTATUS-<congress>-<type>.zip` files and loose `BILLSTATUS-<congress><type><n>.xml` files. Null: download the zips. */
  fromDir: string | null
  /** Where to write. Null only on a dry run. */
  location: '--local' | '--remote' | null
  dryRun: boolean
  /** Native keys (`119/HR3132`) and central bill ids to leave out. */
  skip: Set<string>
  congress: number
  dbName: string
  wranglerEnv: string
  /** Bills to a file the database executes. */
  billsPerFile: number
}

export interface LoadResult {
  read: number
  skipped: number
  loaded: number
  /** Bills read, by Congress's bill type. */
  byType: Record<string, number>
}

const SKIP_ENTRY = /^(\d+|\d+\/[A-Z]+\d+)$/

/** A skip entry as written, trimmed and checked: a native key like `119/HR3132`, or a central bill id. */
function skipEntry(raw: string): string {
  const entry = raw.trim()
  if (!SKIP_ENTRY.test(entry)) throw new Error(`A skip entry is a native key like 119/HR3132 or a central bill id, not "${entry}"`)
  return entry
}

export function parseArgs(argv: string[]): StubOptions {
  const o: StubOptions = {
    fromDir: null, location: null, dryRun: false, skip: new Set(), congress: 119,
    dbName: 'central-bills-ls', wranglerEnv: 'legiscan', billsPerFile: 100,
  }
  let local = false
  let remote = false
  let dbGiven = false
  let envGiven = false
  const value = (i: number, flag: string): string => {
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`)
    return v
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--from-dir') o.fromDir = value(i++, a)
    else if (a === '--local') local = true
    else if (a === '--remote') remote = true
    else if (a === '--dry-run') o.dryRun = true
    else if (a === '--skip') for (const s of value(i++, a).split(',').filter(s => s.trim() !== '')) o.skip.add(skipEntry(s))
    else if (a === '--skip-file') {
      for (const line of readFileSync(value(i++, a), 'utf8').split('\n')) {
        const text = line.replace(/#.*/, '').trim()
        if (text !== '') o.skip.add(skipEntry(text))
      }
    } else if (a === '--congress') o.congress = Number.parseInt(value(i++, a), 10)
    else if (a === '--bills-per-file') o.billsPerFile = Number.parseInt(value(i++, a), 10)
    else if (a === '--db-name') { o.dbName = value(i++, a); dbGiven = true }
    else if (a === '--env') { o.wranglerEnv = value(i++, a); envGiven = true }
    else throw new Error(`Unknown argument: ${a}`)
  }
  if (!Number.isInteger(o.congress) || o.congress < 1) throw new Error('--congress must be a Congress number')
  if (!Number.isInteger(o.billsPerFile) || o.billsPerFile < 1) throw new Error('--bills-per-file must be a positive number')
  if (local && remote) throw new Error('Pass --local or --remote, not both')
  // The defaults are the primary central's database (as seed-legiscan's are), and this load is for one demo's central.
  if (remote && !(dbGiven && envGiven)) {
    throw new Error(`A --remote write needs --db-name and --env, both given (${[dbGiven ? '' : '--db-name', envGiven ? '' : '--env'].filter(Boolean).join(' and ')} missing): the defaults are the primary central's database`)
  }
  if (local || remote) o.location = local ? '--local' : '--remote'
  else if (!o.dryRun) throw new Error('Pass --local or --remote, to say which database to write (or --dry-run to count)')
  return o
}

/** What an operator must know once a load has finished, in the closing output. */
export const AFTER_LOAD = [
  'Do not run the GovInfo snapshot sync on this central now (no forced sync, and not the hourly cron).',
  '  It links every bill it lists to every instance tracking US and queues their keyword matches, so it would link all of these stubs to those instances.',
  '  It would also rewrite a stub whose file has changed without the dated fields, and every stub if the central has a Congress.gov key (CONGRESS_API_KEY).',
].join('\n')

const upper = (type: string) => type.toUpperCase() as CongressBillType
const utf8 = new TextDecoder('utf-8', { fatal: true })

/** One zip's bills, each parsed as the sync parses it. `modified` is the zip's own build time, when it is known. */
async function billsOfZip(read: (onFile: (name: string, xml: string) => Promise<void>) => Promise<unknown>, congress: number, type: string): Promise<StubBill[]> {
  const out: StubBill[] = []
  await read(async (name, xml) => { out.push(await parseBillFile(name, xml, { congress, type: upper(type) }, null, { dated: true })) })
  return out
}

/** A zip's bytes as a response a network would give: a piece at a time, since the zip reader unpacks as the pieces come. */
function servedInPieces(bytes: Uint8Array): Response {
  const PIECE = 64 * 1024
  let at = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close()
      controller.enqueue(bytes.subarray(at, at + PIECE))
      at += PIECE
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'application/zip', 'content-length': String(bytes.length) } })
}

/**
 * The bills of a directory: each `BILLSTATUS-<congress>-<type>.zip`, then each loose
 * `BILLSTATUS-<congress><type><n>.xml`. A zip is read a file at a time and a bill
 * is its compact record, so a House zip of 11,000 files holds a few MB at once.
 */
export async function* readBillsFromDir(dir: string, congress: number): AsyncGenerator<StubBill> {
  if (!existsSync(dir)) throw new Error(`${dir} does not exist`)
  const names = readdirSync(dir).sort()
  const zips = names.map(n => new RegExp(`^BILLSTATUS-${congress}-([a-z]+)\\.zip$`).exec(n)).filter((m): m is RegExpExecArray => m !== null)
  for (const [name, type] of zips.map(m => [m[0], m[1]] as const)) {
    const res = servedInPieces(readFileSync(join(dir, name)))
    yield* await billsOfZip(onFile => readZip(res, (entry, data) => onFile(entry, utf8.decode(data))), congress, type)
  }
  for (const name of names) {
    const m = new RegExp(`^BILLSTATUS-${congress}([a-z]+)\\d+\\.xml$`).exec(name)
    if (m) yield await parseBillFile(name, readFileSync(join(dir, name), 'utf8'), { congress, type: upper(m[1]) }, null, { dated: true })
  }
}

/** The bills of the Congress's eight zips, downloaded from GovInfo one at a time. A type with no zip yet has no bills. */
export async function* readBillsFromGovInfo(congress: number, log: (line: string) => void): AsyncGenerator<StubBill> {
  for (const type of GOVINFO_TYPES) {
    const out: StubBill[] = []
    const zip = await readBillStatusZip(congress, type, async (name, xml, modified) => {
      out.push(await parseBillFile(name, xml, { congress, type: upper(type) }, modified, { dated: true }))
    })
    if (!zip.found) log(`  The ${type} zip answered 404: no ${type} bills`)
    yield* out
  }
}

/**
 * Write the bills central does not hold, a file of `billsPerFile` whole bills at a time. `run` executes
 * one file's statements, and does not return until they have landed. A dry run reads and counts, and writes nothing.
 */
export async function loadStubs(
  bills: AsyncIterable<StubBill>,
  opts: StubOptions,
  io: { run: (statements: string[]) => void; log: (line: string) => void },
): Promise<LoadResult> {
  const result: LoadResult = { read: 0, skipped: 0, loaded: 0, byType: {} }
  let pending: StubBill[] = []
  const flush = () => {
    if (pending.length === 0) return
    if (!opts.dryRun) io.run(govinfoStubStatements(pending, { skip: opts.skip }))
    result.loaded += pending.length
    io.log(`  ${opts.dryRun ? 'Would load' : 'Loaded'} ${result.loaded} bills`)
    pending = []
  }
  for await (const bill of bills) {
    result.read++
    result.byType[bill.record.type] = (result.byType[bill.record.type] ?? 0) + 1
    if (opts.skip.has(govinfoNativeKey(bill.record.congress, bill.record.type, bill.record.number))) {
      result.skipped++
      continue
    }
    pending.push(bill)
    if (pending.length >= opts.billsPerFile) flush()
  }
  flush()
  const idSkips = [...opts.skip].some(s => /^\d+$/.test(s))
  io.log(`${opts.dryRun ? 'Dry run: nothing written. ' : ''}${result.read} read, ${result.skipped} skipped, ${result.loaded} ${opts.dryRun ? 'to load' : 'loaded'}${opts.dryRun && idSkips ? ' (id skips not applied in a dry run)' : ''}`)
  io.log(`  By type: ${Object.entries(result.byType).map(([t, n]) => `${t} ${n}`).join(', ')}`)
  if (!opts.dryRun) io.log(AFTER_LOAD)
  return result
}
