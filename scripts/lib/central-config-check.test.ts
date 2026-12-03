// Central's deploy stops before it changes anything when `central/wrangler.toml`
// still names a path the LegiScan-named aliases used (removed in #1068), and
// prints the lines to change. An operator jumping several releases gets the fix
// from the deploy itself, with no release note to find first.
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error: a plain .mjs script with no type declarations
import { legacyConfigProblems } from '../../central/scripts/check-config.mjs'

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

function run(text: string | null) {
  const dir = mkdtempSync(join(tmpdir(), 'central-config-'))
  const file = join(dir, 'wrangler.toml')
  if (text !== null) writeFileSync(file, text)
  return spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' })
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
