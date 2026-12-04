#!/usr/bin/env tsx
/**
 * One-time repair of the doubled child rows an old bulk seed left in central
 * (#1163). Dry run by default: it reads, prints the bills and row counts, and
 * writes nothing. `--apply` deletes the seed-id copies and moves `updated_at`
 * on the repaired bills (see lib/dedupe-seed-child-rows.ts). Safe to run again.
 *
 *   # Run from the repo root, with the Cloudflare token for the account that holds the central D1.
 *   npx tsx scripts/dedupe-seed-child-rows.ts --db-name <d1 name> --env <wrangler env> --remote
 *   npx tsx scripts/dedupe-seed-child-rows.ts --db-name <d1 name> --env <wrangler env> --remote --apply
 *
 * Use `--local` in place of `--remote` for a local D1. Tenants take the
 * repaired bills' history the next time central delivers them: run
 * POST /admin/refresh-metadata/:tenantId (and /refresh-stubs/:tenantId) for each
 * tenant afterwards (docs/internal/sync-pipeline.md).
 */
import { execFileSync } from 'child_process'
import { writeFileSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { applyRepair, planRepair, type RepairDb, type RepairPlan } from './lib/dedupe-seed-child-rows'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const flag = (name: string) => process.argv.includes(`--${name}`)

const dbName = arg('db-name')
const env = arg('env')
const location = flag('remote') ? '--remote' : flag('local') ? '--local' : undefined
if (!dbName || !location) {
  console.error('Usage: tsx scripts/dedupe-seed-child-rows.ts --db-name <d1 name> [--env <wrangler env>] (--remote | --local) [--apply]')
  process.exit(2)
}

const centralDir = resolve(__dirname, '../central')
const wrangler = (extra: string[]) =>
  execFileSync('npx', ['wrangler', 'd1', 'execute', dbName, ...(env ? ['--env', env] : []), location, ...extra], {
    cwd: centralDir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
  })

const db: RepairDb = {
  async query(sql) {
    const out = wrangler(['--json', '--command', sql])
    const parsed = JSON.parse(out.slice(out.indexOf('['))) as { results?: Record<string, unknown>[] }[]
    return parsed.flatMap(b => b.results ?? [])
  },
  async exec(sql) {
    const file = join(tmpdir(), `dedupe-seed-child-rows-${process.pid}.sql`)
    writeFileSync(file, sql)
    try { wrangler(['--file', file]) } finally { unlinkSync(file) }
  },
}

function report(plan: RepairPlan, verb: string) {
  console.log(`${plan.bills.length} bills ${verb}, ${plan.totalRows} seed-id rows:`)
  for (const [t, n] of Object.entries(plan.rows)) console.log(`  ${t}: ${n}`)
  for (const b of plan.bills) console.log(`  bill ${b.billId}: ${Object.entries(b.rows).map(([t, n]) => `${t}=${n}`).join(' ')}`)
}

async function main() {
  if (flag('apply')) {
    const plan = await applyRepair(db, new Date().toISOString().slice(0, 19).replace('T', ' ')) // ts-write-ok: central's stored time format
    report(plan, 'repaired')
    const left = await planRepair(db)
    if (left.bills.length > 0) { console.error(`${left.bills.length} bills still doubled after the repair.`); process.exit(1) }
  } else {
    report(await planRepair(db), 'would be repaired')
    console.log('Dry run: nothing written. Pass --apply to repair.')
  }
}
main().catch(e => { console.error(e); process.exit(1) })
