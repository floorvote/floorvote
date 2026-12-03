import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildZip } from '../../central/test/helpers/govinfoZip'
import { parseBillFile } from '../../central/src/providers/govinfo/map'
import { loadStubs, parseArgs, readBillsFromDir, type LoadResult, type StubOptions } from './seed-govinfo-stubs'

// The script that loads a Congress's bills into central without the snapshot sync (#1150), from recorded Bill Status
// files. The statements themselves are tested against the sync in central/test/cron/govinfo-stub-sql.test.ts.

const FIXTURES = fileURLToPath(new URL('../../central/test/fixtures/govinfo', import.meta.url))
const fixture = (name: string) => readFileSync(join(FIXTURES, `BILLSTATUS-119${name}.xml`), 'utf8')

/** A directory with the House bills as a zip, the Senate bills as loose files, and something else the script leaves alone. */
function sourceDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'govinfo-stubs-'))
  writeFileSync(join(dir, 'BILLSTATUS-119-hr.zip'), buildZip([
    { name: 'BILLSTATUS-119hr837.xml', data: fixture('hr837') },
    { name: 'BILLSTATUS-119hr7895.xml', data: fixture('hr7895') },
  ]))
  writeFileSync(join(dir, 'BILLSTATUS-119s2503.xml'), fixture('s2503'))
  writeFileSync(join(dir, 'README.txt'), 'not a Bill Status file')
  return dir
}

const options = (over: Partial<StubOptions> = {}): StubOptions => ({
  fromDir: null, location: '--local', dryRun: false, skip: new Set(), congress: 119,
  dbName: 'central-bills-ls', wranglerEnv: 'legiscan', billsPerFile: 100, ...over,
})

describe('parseArgs', () => {
  it('reads the source, the place to write, the skip list, and the dry run', () => {
    const o = parseArgs(['--from-dir', '/data', '--remote', '--db-name', 'central-demo', '--env', 'demo', '--skip', '119/HR2,3000000001', '--skip', '119/S5', '--dry-run', '--congress', '118', '--bills-per-file', '40'])
    expect(o).toMatchObject({ fromDir: '/data', location: '--remote', dryRun: true, congress: 118, billsPerFile: 40, dbName: 'central-demo', wranglerEnv: 'demo' })
    expect([...o.skip].sort()).toEqual(['119/HR2', '119/S5', '3000000001'])
  })

  it('reads a skip file, a line a key or an id, with comments and blank lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'govinfo-skip-'))
    writeFileSync(join(dir, 'skip.txt'), '# loaded by hand\n119/HR3132\n\n 3000000004 \n')
    expect([...parseArgs(['--local', '--skip-file', join(dir, 'skip.txt')]).skip].sort()).toEqual(['119/HR3132', '3000000004'])
  })

  it('makes a write say where it goes, and a dry run need not', () => {
    expect(() => parseArgs(['--from-dir', '/data'])).toThrow(/--local or --remote/)
    expect(() => parseArgs(['--local', '--remote'])).toThrow(/--local or --remote/)
    expect(parseArgs(['--from-dir', '/data', '--dry-run']).dryRun).toBe(true)
  })

  // The defaults are the primary central's database (seed-legiscan's): a remote write must name its own.
  it('refuses a remote write that does not name both the database and the environment', () => {
    expect(() => parseArgs(['--remote'])).toThrow(/--db-name and --env/)
    expect(() => parseArgs(['--remote', '--db-name', 'central-demo'])).toThrow(/--env/)
    expect(() => parseArgs(['--remote', '--env', 'demo'])).toThrow(/--db-name/)
    expect(parseArgs(['--remote', '--db-name', 'central-demo', '--env', 'demo'])).toMatchObject({ location: '--remote', dbName: 'central-demo', wranglerEnv: 'demo' })
    // A local write and a dry run touch no remote database, so the defaults stand.
    expect(parseArgs(['--local'])).toMatchObject({ dbName: 'central-bills-ls', wranglerEnv: 'legiscan' })
    expect(parseArgs(['--dry-run']).location).toBeNull()
  })

  it('refuses what it does not know, so a typo does not become a write', () => {
    expect(() => parseArgs(['--local', '--tenant', 'demo'])).toThrow(/Unknown argument: --tenant/)
    expect(() => parseArgs(['--local', '--skip-sync'])).toThrow(/Unknown argument/)
  })

  it('refuses a malformed skip entry', () => {
    expect(() => parseArgs(['--local', '--skip', 'HR3132'])).toThrow(/skip/)
  })
})

describe('readBillsFromDir', () => {
  it('reads the zips and the loose files of a directory with the provider\'s own parser', async () => {
    const dir = sourceDir()
    try {
      const got: { key: string; hash: string; record: unknown }[] = []
      for await (const b of readBillsFromDir(dir, 119)) got.push({ key: `${b.record.congress}/${b.record.type}${b.record.number}`, hash: b.hash, record: b.record })
      expect(got.map(g => g.key).sort()).toEqual(['119/HR7895', '119/HR837', '119/S2503'])
      const expected = await parseBillFile('x', fixture('hr837'), { congress: 119, type: 'HR' }, null)
      // The loader asks for the dated fields the production sync's records do not have.
      expect(got.find(g => g.key === '119/HR837')!.record).toMatchObject({ progress: expect.any(Array), actions: expect.any(Array) })
      expect(got.find(g => g.key === '119/HR837')).toMatchObject({ hash: expected.hash, record: expect.objectContaining({ title: expected.record.title, introducedDate: '2025-01-31' }) })
    } finally { rmSync(dir, { recursive: true }) }
  })

  it('fails on a file that is not the bill it says, so nothing it holds is written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'govinfo-bad-'))
    try {
      writeFileSync(join(dir, 'BILLSTATUS-119-s.zip'), buildZip([{ name: 'BILLSTATUS-119hr837.xml', data: fixture('hr837') }]))
      await expect((async () => { for await (const _ of readBillsFromDir(dir, 119)) { /* read */ } })()).rejects.toThrow(/HR in the S zip|isn't a valid Bill Status file/)
    } finally { rmSync(dir, { recursive: true }) }
  })
})

describe('loadStubs', () => {
  const load = async (opts: StubOptions, files: string[][] = []) => {
    const dir = sourceDir()
    try {
      const ran: string[][] = []
      const logs: string[] = []
      const result: LoadResult = await loadStubs(readBillsFromDir(dir, 119), opts, { run: s => { ran.push(s) }, log: l => logs.push(l) })
      files.push(...ran)
      return { result, ran, logs }
    } finally { rmSync(dir, { recursive: true }) }
  }

  it('writes each bill as statements on provider_ids, provider_records, and bills, and nothing else', async () => {
    const { result, ran } = await load(options())
    expect(result).toMatchObject({ read: 3, skipped: 0, loaded: 3 })
    const all = ran.flat()
    expect(all.length).toBe(9)
    for (const s of all) expect(s).toMatch(/^INSERT (OR IGNORE )?INTO (provider_ids|provider_records|bills) /)
    // Whatever the bills' own words are, the statements themselves touch no link and queue nothing.
    const skeleton = all.map(s => s.replace(/'(?:[^']|'')*'/g, "''")).join('\n')
    expect(skeleton).not.toMatch(/bill_tenants|tenants|queue|DELETE|UPDATE|REPLACE/i)
    // Conflicts are ignored on every table.
    for (const s of all) expect(s).toMatch(/OR IGNORE|ON CONFLICT[^;]* DO NOTHING/)
  })

  it('writes in files of whole bills, so a bill is never split across two', async () => {
    const { ran } = await load(options({ billsPerFile: 2 }))
    expect(ran.map(r => r.length)).toEqual([6, 3])
  })

  it('leaves out the bills on the skip list', async () => {
    const { result, ran } = await load(options({ skip: new Set(['119/HR837']) }))
    expect(result).toMatchObject({ read: 3, skipped: 1, loaded: 2 })
    expect(ran.flat().join('\n')).not.toContain('119/HR837')
  })

  it('counts and writes nothing on a dry run', async () => {
    const { result, ran, logs } = await load(options({ dryRun: true, skip: new Set(['119/S2503']) }))
    expect(ran).toEqual([])
    expect(result).toMatchObject({ read: 3, skipped: 1, loaded: 2, byType: { HR: 2, S: 1 } })
    expect(logs.join('\n')).toMatch(/dry run/i)
    expect(logs.join('\n')).toMatch(/3 read, 1 skipped, 2 to load/)
  })

  it('says a dry run cannot apply id skips, when there are any', async () => {
    const { logs } = await load(options({ dryRun: true, skip: new Set(['3000000001']) }))
    expect(logs.join('\n')).toMatch(/id skips not applied in a dry run/)
    expect((await load(options({ dryRun: true, skip: new Set(['119/S2503']) }))).logs.join('\n')).not.toMatch(/id skips/)
  })

  // The sync, run on the central later, would link every loaded bill to every instance tracking US.
  it('ends a write by saying the snapshot sync must not run on that central, and why', async () => {
    const written = (await load(options())).logs.join('\n')
    expect(written).toMatch(/GovInfo snapshot sync/)
    expect(written).toMatch(/every instance tracking US/)
    expect(written).toMatch(/Congress\.gov key/)
    expect((await load(options({ dryRun: true }))).logs.join('\n')).not.toMatch(/must not run/)
  })
})
