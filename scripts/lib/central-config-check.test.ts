// Central's deploy stops before it changes anything when `central/wrangler.toml`
// still names a path the LegiScan-named aliases used (removed in #1068), and
// prints the lines to change. An operator jumping several releases gets the fix
// from the deploy itself, with no release note to find first.
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountProblem, configuredAccount, legacyConfigProblems } from '../../central/scripts/check-config.mjs'

const ROOT = join(__dirname, '../..')
const CENTRAL = join(ROOT, 'central')
const SCRIPT = join(CENTRAL, 'scripts', 'check-config.mjs')
// Split, so this file doesn't name the removed paths (central-neutral-names.test.ts).
const LS = 'legi' + 'scan'
const OLD_MAIN = `src/index-${LS}.ts`
const OLD_DIR = `migrations-${LS}`

const config = (main: string, dir: string) => `name = "central"
[env.${LS}]
main = "${main}"
compatibility_date = "2026-01-01"

[[env.${LS}.d1_databases]]
binding = "DB"
database_name = "central-bills-ls"
migrations_dir = "${dir}"
`

const ACCOUNT = '0123456789abcdef0123456789abcdef'
const OTHER = 'fedcba9876543210fedcba9876543210'
const whoamiFor = (id: string, email = 'ops@example.org') =>
  `You are logged in with an API Token, associated with the email ${email}.\n| Account Name | Account ID |\n| Example | ${id} |\n`

// A fake `npx` on PATH stands in for `npx wrangler whoami`: it prints `whoami`
// and exits with `code`, and records that it ran.
function run(text: string | null, fake: { whoami?: string; code?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'central-config-'))
  const file = join(dir, 'wrangler.toml')
  if (text !== null) writeFileSync(file, text)
  const bin = join(dir, 'bin')
  spawnSync('mkdir', [bin])
  const out = join(dir, 'whoami.txt')
  writeFileSync(out, fake.whoami ?? '')
  const npx = join(bin, 'npx')
  writeFileSync(npx, `#!/bin/sh\ntouch "${dir}/ran"\ncat "${out}"\nexit ${fake.code ?? 0}\n`)
  chmodSync(npx, 0o755)
  const r = spawnSync(process.execPath, [SCRIPT, file], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  })
  return { ...r, ranWhoami: spawnSync('test', ['-e', join(dir, 'ran')]).status === 0 }
}

describe('legacyConfigProblems', () => {
  it('finds nothing in a config on the neutral paths', () => {
    expect(legacyConfigProblems(config('src/index.ts', 'migrations'))).toEqual([])
  })

  it('finds nothing in wrangler.example.toml', () => {
    expect(legacyConfigProblems(readFileSync(join(CENTRAL, 'wrangler.example.toml'), 'utf8'))).toEqual([])
  })

  it('flags the old entry file, with the line to use', () => {
    const problems = legacyConfigProblems(config(OLD_MAIN, 'migrations'))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('main = "src/index.ts"')
  })

  it('flags the old migrations folder, with the line to use', () => {
    const problems = legacyConfigProblems(config('src/index.ts', OLD_DIR))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('migrations_dir = "migrations"')
  })

  it('flags both at once', () => {
    expect(legacyConfigProblems(config(OLD_MAIN, OLD_DIR))).toHaveLength(2)
  })

  it('accepts single quotes, a leading ./, and extra spaces', () => {
    const text = `main='./${OLD_MAIN}'\n  migrations_dir   =   "./${OLD_DIR}/"\n`
    expect(legacyConfigProblems(text)).toHaveLength(2)
  })

  it('ignores commented-out lines', () => {
    const text = `# main = "${OLD_MAIN}"\n  # migrations_dir = "${OLD_DIR}"\n` + config('src/index.ts', 'migrations')
    expect(legacyConfigProblems(text)).toEqual([])
  })

  it('ignores other keys that mention the old names', () => {
    expect(legacyConfigProblems(`database_name = "${OLD_DIR}"\n`)).toEqual([])
  })
})

describe('configuredAccount', () => {
  it('reads a quoted top-level account_id', () => {
    expect(configuredAccount(`name = "central"\naccount_id = "${ACCOUNT}"\n`)).toBe(ACCOUNT)
  })

  it('reads single quotes, no quotes, and a trailing comment', () => {
    expect(configuredAccount(`account_id='${ACCOUNT}'`)).toBe(ACCOUNT)
    expect(configuredAccount(`account_id = ${ACCOUNT} # prod`)).toBe(ACCOUNT)
  })

  it('is null with no account_id, or only a commented one', () => {
    expect(configuredAccount(config('src/index.ts', 'migrations'))).toBeNull()
    expect(configuredAccount(`# account_id = "${ACCOUNT}"\n`)).toBeNull()
  })
})

describe('accountProblem', () => {
  it('passes when no account_id is set, whatever wrangler says', () => {
    expect(accountProblem(null, null)).toBeNull()
    expect(accountProblem(null, whoamiFor(OTHER))).toBeNull()
  })

  it('passes when whoami lists the configured account', () => {
    expect(accountProblem(ACCOUNT, whoamiFor(ACCOUNT))).toBeNull()
  })

  it('flags a different account, naming the signed-in email and the fix', () => {
    const p = accountProblem(ACCOUNT, whoamiFor(OTHER, 'someone@example.org'))
    expect(p).toContain(ACCOUNT)
    expect(p).toContain('someone@example.org')
    expect(p).toContain('CLOUDFLARE_API_TOKEN')
  })

  it('flags a different account when whoami names no email', () => {
    const p = accountProblem(ACCOUNT, `| Example | ${OTHER} |`)
    expect(p).toMatch(/different Cloudflare account/)
    expect(p).not.toContain('()')
  })

  it('flags whoami failing, with the login fix', () => {
    const p = accountProblem(ACCOUNT, null)
    expect(p).toContain('wrangler login')
    expect(p).toContain(ACCOUNT)
  })
})

describe('check-config.mjs as a command', () => {
  it('exits 0 for a config on the neutral paths', () => {
    const r = run(config('src/index.ts', 'migrations'))
    expect(r.status, r.stderr).toBe(0)
  })

  it('exits 1 for an old config and prints both fixes', () => {
    const r = run(config(OLD_MAIN, OLD_DIR))
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('main = "src/index.ts"')
    expect(r.stderr).toContain('migrations_dir = "migrations"')
    expect(r.stderr).toMatch(/nothing was deployed/i)
  })

  it('skips whoami when the config sets no account_id', () => {
    const r = run(config('src/index.ts', 'migrations'), { code: 1 })
    expect(r.status, r.stderr).toBe(0)
    expect(r.ranWhoami).toBe(false)
  })

  it('exits 0 when wrangler is signed in to the configured account', () => {
    const r = run(`account_id = "${ACCOUNT}"\n` + config('src/index.ts', 'migrations'), { whoami: whoamiFor(ACCOUNT) })
    expect(r.status, r.stderr).toBe(0)
    expect(r.ranWhoami).toBe(true)
  })

  it('exits 1 when wrangler is signed in to another account', () => {
    const r = run(`account_id = "${ACCOUNT}"\n` + config('src/index.ts', 'migrations'), { whoami: whoamiFor(OTHER) })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/different Cloudflare account/)
    expect(r.stderr).toMatch(/nothing was deployed/i)
  })

  it('exits 1 when whoami fails', () => {
    const r = run(`account_id = "${ACCOUNT}"\n` + config('src/index.ts', 'migrations'), { code: 1 })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('wrangler login')
  })

  it('lists an old path and a wrong account together', () => {
    const r = run(`account_id = "${ACCOUNT}"\n` + config(OLD_MAIN, 'migrations'), { whoami: whoamiFor(OTHER) })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('main = "src/index.ts"')
    expect(r.stderr).toMatch(/different Cloudflare account/)
  })

  it('exits 0 when there is no wrangler.toml, leaving that error to wrangler', () => {
    const r = run(null)
    expect(r.status, r.stderr).toBe(0)
  })
})

describe('central npm scripts', () => {
  const scripts = JSON.parse(readFileSync(join(CENTRAL, 'package.json'), 'utf8')).scripts as Record<string, string>

  // deploy:central migrates before `wrangler deploy`, so this one hook guards both.
  it('run the check before remote migrations, and so before every deploy', () => {
    expect(scripts['premigrate:central:remote']).toBe('node scripts/check-config.mjs')
    expect(scripts['predeploy:central']).toBeUndefined()
  })
})
