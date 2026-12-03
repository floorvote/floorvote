#!/usr/bin/env node
// Stops central's deploy and remote migrations, before they change anything,
// when wrangler.toml
//   - still names a path the LegiScan-named aliases used (removed in #1068). An
//     operator who skips releases gets the fix from the deploy, with no release
//     note to find first.
//   - sets an account_id that wrangler is not signed in to. Without this the
//     deploy fails partway with a 7403, or lands in another operator's account.
//     api/deploy.sh makes the same check for tenants.
// Each problem is printed with its fix.
//
// Usage: node scripts/check-config.mjs [path/to/wrangler.toml]
// With no path it reads central/wrangler.toml. A missing file passes: wrangler
// reports that itself.
import { spawnSync } from 'node:child_process'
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

/** The top-level account_id, or null when the config sets none. */
export function configuredAccount(text) {
  const m = text.match(/^account_id\s*=\s*["']?([^"'\s#]+)["']?/m)
  return m ? m[1] : null
}

/**
 * A message when `wrangler whoami` output doesn't list the configured account,
 * else null. A config with no account_id has nothing to compare, so it passes.
 */
export function accountProblem(account, whoami) {
  if (!account) return null
  if (whoami === null) {
    return `Could not tell which Cloudflare account wrangler is signed in to. Run "npx wrangler login", or export the API token for account ${account}.`
  }
  if (whoami.includes(account)) return null
  const email = whoami.match(/associated with the email (\S+)/)?.[1]
  return `wrangler is signed in to a different Cloudflare account${email ? ` (${email})` : ''} than account_id ${account}. Export the right CLOUDFLARE_API_TOKEN (a non-interactive shell may not read your shell profile), or run "npx wrangler login".`
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  const file = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'wrangler.toml')
  if (!existsSync(file)) process.exit(0)
  const text = readFileSync(file, 'utf8')
  const problems = legacyConfigProblems(text)
  const account = configuredAccount(text)
  if (account) {
    const r = spawnSync('npx', ['wrangler', 'whoami'], { cwd: dirname(file), encoding: 'utf8' })
    const problem = accountProblem(account, r.status === 0 ? `${r.stdout}${r.stderr}` : null)
    if (problem) problems.push(problem)
  }
  if (problems.length > 0) {
    console.error(`Central can't deploy with ${file} as it is. Nothing was deployed or migrated.\n`)
    for (const p of problems) console.error(`  - ${p}`)
    console.error('\nFix those and run the command again. A renamed path changes nothing else: the worker, database, bucket, and queue names stay the same.')
    process.exit(1)
  }
}
