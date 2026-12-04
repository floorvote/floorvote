#!/usr/bin/env tsx
/**
 * Report on, and optionally repair, the doubled child rows an old bulk seed left
 * in central (#1163). Dry run by default: it reads, prints the bills and row
 * counts, and writes nothing. `--apply` deletes the seed-id copies that match an
 * ingest row and records the repaired bills in pending_bill_resends, which central's
 * hourly job sends to tenants (see lib/dedupe-seed-child-rows.ts). Safe to run again.
 * Central migration 0053 does the same on deploy, so a deploy is all a hoster needs.
 * This is the optional dry-run preview, and a manual repair.
 *
 *   # Run from the repo root, with the Cloudflare token for the account that holds the central D1.
 *   npx tsx scripts/dedupe-seed-child-rows.ts --db-name <d1 name> --env <wrangler env> --remote --ids-out ids.json
 *   # Before an apply, note a restore point:
 *   (cd central && npx wrangler d1 time-travel info <d1 name> --env <wrangler env>)
 *   npx tsx scripts/dedupe-seed-child-rows.ts --db-name <d1 name> --env <wrangler env> --remote --apply --ids-out ids.json
 *
 * `--ids-out <file>` writes `{"billIds":[...]}` for the listed bills, the body of
 * a manual resend (an `--apply` already queues them for the hourly job):
 *
 *   curl -X POST "$CENTRAL/api/admin/resend-bills" -H "x-admin-secret: $ADMIN_SECRET" \
 *     -H "content-type: application/json" -d @ids.json
 *
 * Use `--local` in place of `--remote` for a local D1.
 */
import { execFileSync } from 'child_process'
import { writeFileSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { applyRepair, planRepair, type RepairDb, type RepairPlan } from './lib/dedupe-seed-child-rows'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0) return undefined
  const v = process.argv[i + 1]
  if (v === undefined || v.startsWith('--')) { console.error(`--${name} needs a value`); process.exit(2) }
  return v
}
const flag = (name: string) => process.argv.includes(`--${name}`)

const dbName = arg('db-name')
const env = arg('env')
const idsOut = arg('ids-out')
const location = flag('remote') ? '--remote' : flag('local') ? '--local' : undefined
if (!dbName || !location) {
  console.error('Usage: tsx scripts/dedupe-seed-child-rows.ts --db-name <d1 name> [--env <wrangler env>] (--remote | --local) [--apply] [--ids-out <file>]')
  process.exit(2)
}

const centralDir = resolve(import.meta.dirname, '../central')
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

const line = (rows: Record<string, number>) => Object.entries(rows).map(([t, n]) => `${t}=${n}`).join(' ')

function report(plan: RepairPlan, verb: string) {
  console.log(`${plan.bills.length} bills ${verb}, ${plan.totalRows} seed-id rows:`)
  for (const [t, n] of Object.entries(plan.rows)) console.log(`  ${t}: ${n}`)
  for (const b of plan.bills) console.log(`  bill ${b.billId}: ${line(b.rows)}`)
  console.log(`\n${plan.unmatched.length} bills hold both id schemes but have seed rows no ingest row matches (left alone; look at these by hand):`)
  for (const b of plan.unmatched) console.log(`  bill ${b.billId}: ${line(b.rows)}`)
  if (plan.bills.length > 0) console.log(`\nBill ids: ${JSON.stringify(plan.bills.map(b => b.billId))}`)
}

function writeIds(plan: RepairPlan) {
  if (!idsOut) return
  writeFileSync(idsOut, JSON.stringify({ billIds: plan.bills.map(b => b.billId) }))
  console.log(`Wrote ${plan.bills.length} bill ids to ${idsOut}`)
}

async function main() {
  if (flag('apply')) {
    const plan = await applyRepair(db)
    report(plan, 'repaired')
    writeIds(plan)
    const left = await planRepair(db)
    if (left.bills.length > 0) { console.error(`${left.bills.length} bills still repairable after the repair.`); process.exit(1) }
  } else {
    const plan = await planRepair(db)
    report(plan, 'would be repaired')
    writeIds(plan)
    console.log('Dry run: nothing written. Pass --apply to repair.')
  }
}
main().catch(e => { console.error(e); process.exit(1) })
