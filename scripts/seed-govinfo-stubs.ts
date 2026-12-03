#!/usr/bin/env tsx
/**
 * seed-govinfo-stubs.ts — Load a whole Congress's bills into central's D1 from
 * GovInfo's public Bill Status bulk zips, as the stubs the snapshot sync would
 * write, without the snapshot sync (#1150).
 *
 * Why not the sync: it links every new bill to every instance tracking US,
 * queues work that notifies them, and rewrites bills central already holds. This
 * script writes only rows that are not there (`provider_ids`, `provider_records`,
 * `bills`), with a conflict ignored on every table. It links no instance, queues
 * nothing, notifies no one, and never changes a bill central holds. Running it
 * twice changes nothing the second time. It reads each file with the provider's
 * own parser and maps it with the provider's own mapping, so a stub it writes is
 * the stub the sync writes (central/src/providers/govinfo/stubSql.ts), and the
 * sync's next pass finds it unchanged.
 *
 * It needs central to have synced the Congress once: the session's id is read
 * from `provider_ids`, where the sync minted it. No key, no LegiScan request.
 *
 * Usage (from the repo root):
 *   # Count what a load would do, from the zips in a directory. Writes nothing.
 *   npx tsx scripts/seed-govinfo-stubs.ts --from-dir ./bulk --dry-run
 *
 *   # Load into a central's D1 (the local one, or the remote one), skipping bills it already holds
 *   npx tsx scripts/seed-govinfo-stubs.ts --remote --skip-file held.txt \
 *     --db-name central-bills-ls --env legiscan
 *
 * Options:
 *   --from-dir <path>        A directory of BILLSTATUS-<congress>-<type>.zip files, and
 *                            loose BILLSTATUS-<congress><type><n>.xml files. Without it the
 *                            eight zips are downloaded from govinfo.gov (54 MB for the 119th).
 *   --local | --remote       Which database to write (required, except with --dry-run).
 *   --dry-run                Read, count, and write nothing.
 *   --skip <list>            Native keys (119/HR3132) and central bill ids to leave out, comma
 *                            separated. Repeat the flag as needed.
 *   --skip-file <path>       The same, a line each. # starts a comment.
 *   --congress <n>           Default 119.
 *   --bills-per-file <n>     Bills (three statements each) per wrangler execution. Default 100.
 *   --db-name <name>         D1 database (default: central-bills-ls)
 *   --env <env>              Wrangler environment (default: legiscan)
 */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { cleanupTmpFiles, runSql } from './lib/seed-legiscan-db'
import { loadStubs, parseArgs, readBillsFromDir, readBillsFromGovInfo } from './lib/seed-govinfo-stubs'

const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`❌  ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
  const log = (line: string) => console.log(line)
  const bills = opts.fromDir ? readBillsFromDir(opts.fromDir, opts.congress) : readBillsFromGovInfo(opts.congress, log)
  const db = { repoRoot, dbName: opts.dbName, wranglerEnv: opts.wranglerEnv, locationFlag: opts.location ?? '--local' } as const
  log(`Congress ${opts.congress}: ${opts.fromDir ? `reading ${opts.fromDir}` : 'downloading the Bill Status zips from govinfo.gov'}${opts.dryRun ? ' (dry run)' : `, writing ${opts.dbName} (${opts.location})`}`)
  await loadStubs(bills, opts, { run: statements => runSql(statements, db), log })
}

process.on('exit', cleanupTmpFiles)
main().catch((err) => {
  console.error(`❌  ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
