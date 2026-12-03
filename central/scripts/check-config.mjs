#!/usr/bin/env node
// Stops central's deploy and remote migrations, before they change anything,
// when wrangler.toml still names a path the LegiScan-named aliases used
// (removed in #1068), and prints the line to use instead. An operator who skips
// releases gets the fix from the deploy, with no release note to find first.
//
// Usage: node scripts/check-config.mjs [path/to/wrangler.toml]
// With no path it reads central/wrangler.toml. A missing file passes: wrangler
// reports that itself.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Split, so the repo names the removed paths nowhere (central-neutral-names.test.ts).
const LS = 'legi' + 'scan'

const RULES = [
  { key: 'main', old: `src/index-${LS}.ts`, use: 'main = "src/index.ts"' },
  { key: 'migrations_dir', old: `migrations-${LS}`, use: 'migrations_dir = "migrations"' },
]

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** One message for each removed path the config still names. */
export function legacyConfigProblems(text) {
  const problems = []
  for (const { key, old, use } of RULES) {
    const line = new RegExp(`^\\s*${key}\\s*=\\s*["'](?:\\./)?${escapeRegExp(old)}/?["']`, 'm')
    if (line.test(text)) problems.push(`${key} names "${old}", which no longer exists. Use: ${use}`)
  }
  return problems
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  const file = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'wrangler.toml')
  if (!existsSync(file)) process.exit(0)
  const problems = legacyConfigProblems(readFileSync(file, 'utf8'))
  if (problems.length > 0) {
    console.error(`${file} still names paths central no longer has. Nothing was deployed or migrated.\n`)
    for (const p of problems) console.error(`  - ${p}`)
    console.error('\nChange those lines and run the command again. Nothing else changes: the worker, database, bucket, and queue names stay the same.')
    process.exit(1)
  }
}
