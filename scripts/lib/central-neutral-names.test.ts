// Central's provider-neutral names (#393): `src/index.ts`, `migrations/`, and
// the `*:central` npm scripts. The LegiScan-named aliases that #393 kept for a
// release are gone (#627).
//
// Three seams: nothing in the repo names a removed path or script, every npm
// script runs the commands it always did, and wrangler itself migrates and
// builds the worker through a config that names the neutral paths.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(__dirname, '../..')
const CENTRAL = join(ROOT, 'central')
const NEUTRAL_DIR = join(CENTRAL, 'migrations')
// The LegiScan name the removed paths carried. Split, so this file doesn't name them.
const LS = 'legi' + 'scan'

// Every central migration that existed when the neutral names arrived. D1
// records an applied migration by its filename, so renaming any of these would
// make an already-migrated database apply it a second time.
const MIGRATIONS_AT_RENAME = [
  '0001_initial.sql', '0002_api_call_log_v2.sql', '0003_session_sync_log.sql', '0004_match_tracking.sql',
  '0005_bill_amendments_and_change_log.sql', '0006_texts_fetched_at.sql', '0007_admin_dashboard.sql',
  '0008_admin_sessions_name.sql', '0009_tenant_stats.sql', '0010_settings.sql', '0011_resend_usage_daily.sql',
  '0012_tenant_stats_probe.sql', '0013_tenants_queue_id.sql', '0014_tenant_stats_excluded.sql',
  '0015_bill_calendar_date_idx.sql', '0016_bill_texts_fetch_error.sql', '0017_tenant_ai_personalized.sql',
  '0018_tenant_stats_ai_stalled.sql', '0019_tenant_stats_ai_stalled_oldest.sql', '0020_legiscan_limit_10k.sql',
  '0021_lims_records.sql', '0021_session_votes_dataset.sql', '0025_source_provenance.sql', '0026_source_ids.sql',
  '0027_provider_column.sql', '0028_provider_record_details.sql', '0029_drop_lims_records.sql',
  '0030_state_providers.sql', '0031_session_slugs.sql', '0032_bill_extras.sql', '0033_bill_history_video.sql',
  '0034_bill_calendar_identity.sql', '0035_committee_provider.sql', '0036_cutovers.sql', '0037_body_events.sql',
  '0038_session_snapshot_etag.sql', '0039_superadmin_profiles.sql', '0040_texts_requested_at.sql',
  '0041_bill_detail_refresh.sql', '0042_provider_cache.sql', '0043_bill_sasts_companion_index.sql',
  '0044_call_log_indexes.sql', '0045_session_sync_log_status.sql', '0046_bill_tenant_fetch_requests.sql',
  '0048_bill_first_ingest_tries.sql', '0049_bill_first_ingest_queued_at.sql',
]

function sqlFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
}

describe('central migrations folder', () => {
  it('is a real folder holding the migrations, with no LegiScan-named path beside it', () => {
    expect(existsSync(NEUTRAL_DIR) && lstatSync(NEUTRAL_DIR).isDirectory()).toBe(true)
    expect(sqlFiles(NEUTRAL_DIR).length).toBeGreaterThan(0)
    expect(readdirSync(CENTRAL).filter(f => /legiscan/i.test(f))).toEqual([])
    expect(existsSync(join(CENTRAL, 'src', `index-${LS}.ts`))).toBe(false)
  })

  it('keeps every migration filename that existed at the rename', () => {
    const neutral = sqlFiles(NEUTRAL_DIR)
    expect(MIGRATIONS_AT_RENAME.filter(f => !neutral.includes(f))).toEqual([])
  })
})

// --- npm scripts --------------------------------------------------------------

type Scripts = Record<string, string>

function centralScripts(): Scripts {
  return JSON.parse(readFileSync(join(CENTRAL, 'package.json'), 'utf8')).scripts
}

// The commands `npm run <name>` ends up running, in order: its pre hook, each
// `&&` step (following `npm run <script>` into central's own scripts), and its
// post hook. A step that changes directory runs another package's scripts, so
// it is kept whole.
function leafCommands(scripts: Scripts, name: string, depth = 0): string[] {
  if (depth > 10) throw new Error(`npm script loop at ${name}`)
  const body = scripts[name]
  if (body === undefined) throw new Error(`no npm script named ${name}`)
  const own = body.includes('cd ')
    ? [body]
    : body.split('&&').map(s => s.trim()).flatMap(step => {
      const m = /^npm run ([\w:.-]+)$/.exec(step)
      return m && scripts[m[1]] !== undefined ? leafCommands(scripts, m[1], depth + 1) : [step]
    })
  const hook = (h: string) => (scripts[h] !== undefined ? leafCommands(scripts, h, depth + 1) : [])
  return [...hook(`pre${name}`), ...own, ...hook(`post${name}`)]
}

const BUILD_WEB = 'cd web && npm install && npm run build'
const MIGRATE_REMOTE = 'wrangler d1 migrations apply central-bills-ls --remote --env legiscan'
const MIGRATE_LOCAL = 'wrangler d1 migrations apply central-bills-ls --local --env legiscan'
const DEPLOY = 'wrangler deploy --env legiscan'
// No inline SMOKE_BASE_URL: the smoke check reads it from the environment, so a
// fork can set it (or blank it) inline on its own copy of the script.
const SMOKE = 'node scripts/smoke-text.mjs'
const BACKUP = 'bash scripts/backup-config.sh'
// Stops before remote migrations, and so before a deploy, on a config that names a removed path.
const CHECK_CONFIG = 'node scripts/check-config.mjs'
const FULL_DEPLOY = [BUILD_WEB, CHECK_CONFIG, MIGRATE_REMOTE, DEPLOY, SMOKE, BACKUP]

// What each script runs. `deploy` and the `migrate:` pair were generic aliases
// of the neutral names, and stay.
const EXPECTED: Record<string, string[]> = {
  'deploy': FULL_DEPLOY,
  'deploy:central': FULL_DEPLOY,
  'postdeploy:central': [BACKUP],
  'smoke:central': [SMOKE],
  'migrate:local': [MIGRATE_LOCAL],
  'migrate:remote': [CHECK_CONFIG, MIGRATE_REMOTE],
  'migrate:central:local': [MIGRATE_LOCAL],
  'migrate:central:remote': [CHECK_CONFIG, MIGRATE_REMOTE],
}

describe('central npm scripts', () => {
  it.each(Object.entries(EXPECTED))('npm run %s runs the commands it always did', (name, expected) => {
    expect(leafCommands(centralScripts(), name)).toEqual(expected)
  })

  it('keeps smoke:central a bare command, so a fork can override SMOKE_BASE_URL inline on it', () => {
    expect(centralScripts()['smoke:central']).toBe(SMOKE)
  })

  it('has no LegiScan-named script left', () => {
    const names = Object.keys(centralScripts())
    expect(names.filter(n => /legiscan/i.test(n))).toEqual([])
    for (const [name, body] of Object.entries(centralScripts())) {
      expect(body, name).not.toMatch(/npm run \S*legiscan/)
    }
  })

  it('backs up the config once per deploy, whichever name runs it', () => {
    const scripts = centralScripts()
    for (const name of ['deploy', 'deploy:central']) {
      expect(leafCommands(scripts, name).filter(c => c === BACKUP), name).toHaveLength(1)
    }
  })
})

// --- example config, docs, and helpers -----------------------------------------

// The names #393 kept as aliases and #627 removed.
const OLD_NAME = new RegExp(['index-', 'migrations-', 'deploy:', 'migrate:', 'smoke:', 'postdeploy:'].map(head => head + LS).join('|'))
const RELEASE_NOTE = 'docs/internal/release-notes-next.md'

function trackedFiles(): string[] {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout.split('\0').filter(Boolean)
}

describe('removed LegiScan-named paths and scripts', () => {
  it('are named by no file in the repo, in its path or its text, except the release note', () => {
    const offenders: string[] = []
    for (const file of trackedFiles()) {
      if (file === RELEASE_NOTE || !existsSync(join(ROOT, file))) continue
      if (OLD_NAME.test(file)) offenders.push(`${file} (path)`)
      const st = lstatSync(join(ROOT, file))
      if (!st.isFile() || st.size > 2_000_000) continue
      const buf = readFileSync(join(ROOT, file))
      if (buf.includes(0)) continue
      buf.toString('utf8').split('\n').forEach((line, i) => {
        if (OLD_NAME.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim().slice(0, 140)}`)
      })
    }
    expect(offenders).toEqual([])
  })
})

describe('operator-facing config and docs', () => {
  it('names the neutral entry file and migrations folder in wrangler.example.toml', () => {
    const example = readFileSync(join(CENTRAL, 'wrangler.example.toml'), 'utf8')
    expect(example).toMatch(/^main = "src\/index\.ts"$/m)
    expect(example).toMatch(/^migrations_dir = "migrations"$/m)
  })

  it('has a release note telling operators to switch their wrangler.toml', () => {
    const note = readFileSync(join(ROOT, 'docs/internal/release-notes-next.md'), 'utf8')
    expect(note).toContain('main = "src/index.ts"')
    expect(note).toContain('migrations_dir = "migrations"')
    expect(note).toContain('npm run deploy:central')
    expect(note).toContain(`src/index-${LS}.ts`)
    expect(note).toContain(`migrations-${LS}/`)
    expect(note).toMatch(/fails to deploy/)
    expect(note).toMatch(/before you upgrade/)
  })
})

// --- wrangler rehearsal -------------------------------------------------------

// Wrangler from the root install, which the scripts suite's CI job has. It
// resolves central's imports up the tree, so central's own install isn't needed.
const WRANGLER = join(ROOT, 'node_modules/wrangler/bin/wrangler.js')

function wranglerConfig(main: string, migrationsDir: string): string {
  // Absolute paths, so the config can live in a temp dir and still name
  // central's files exactly as central/wrangler.toml does.
  return [
    'name = "rehearsal-central"',
    `main = "${join(CENTRAL, main)}"`,
    'compatibility_date = "2026-06-18"',
    'compatibility_flags = ["nodejs_compat"]',
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "central-bills-ls"',
    'database_id = "00000000-0000-4000-8000-000000000393"',
    `migrations_dir = "${join(CENTRAL, migrationsDir)}"`,
    '',
  ].join('\n')
}

describe('a local deploy rehearsal with wrangler', () => {
  let tmp: string
  let neutralConfig: string
  let removedConfig: string

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'central-neutral-names-'))
    neutralConfig = join(tmp, 'neutral.toml')
    removedConfig = join(tmp, 'removed.toml')
    writeFileSync(neutralConfig, wranglerConfig('src/index.ts', 'migrations'))
    writeFileSync(removedConfig, wranglerConfig(`src/index-${LS}.ts`, `migrations-${LS}`))
  })
  afterAll(() => { rmSync(tmp, { recursive: true, force: true }) })

  function wrangler(args: string[]): Promise<{ status: number | null; out: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [WRANGLER, ...args], {
        cwd: tmp,
        env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(tmp, 'logs'), NO_COLOR: '1' },
      })
      let out = ''
      child.stdout.on('data', (d: Buffer) => { out += d })
      child.stderr.on('data', (d: Buffer) => { out += d })
      child.on('error', reject)
      child.on('close', status => resolve({ status, out }))
    })
  }

  // The migration names wrangler's table lists, in order.
  const pending = (out: string) => [...out.matchAll(/│ (\d{4}_\S+\.sql) /g)].map(m => m[1])

  it('migrates a database from the neutral folder, then finds nothing left to apply', async () => {
    const files = sqlFiles(NEUTRAL_DIR)
    expect(files.length).toBeGreaterThan(0)
    const persist = join(tmp, 'neutral')
    const run = async (command: 'list' | 'apply') => {
      const r = await wrangler(['d1', 'migrations', command, 'central-bills-ls', '--local', '-c', neutralConfig, '--persist-to', persist])
      expect(r.status, r.out).toBe(0)
      return r.out
    }
    // wrangler prints the pending table, then the results table.
    expect([...new Set(pending(await run('apply')))]).toEqual(files)
    const again = await run('list')
    expect(pending(again)).toEqual([])
    expect(again).toContain('No migrations to apply')
  }, 300_000)

  it('builds the worker, with its entrypoints, from the neutral entry file', async () => {
    const outdir = join(tmp, 'build-neutral')
    const r = await wrangler(['deploy', '--dry-run', '-c', neutralConfig, '--outdir', outdir, '--metafile', join(outdir, 'meta.json')])
    expect(r.status, r.out).toBe(0)
    const meta = JSON.parse(readFileSync(join(outdir, 'meta.json'), 'utf8')) as {
      outputs: Record<string, { exports?: string[]; entryPoint?: string }>
    }
    const entry = Object.values(meta.outputs).find(o => o.entryPoint)
    expect(entry?.exports).toEqual(expect.arrayContaining(['default', 'TenantApi', 'StatsApi']))
  }, 300_000)

  it('refuses a config that still names the removed entry file, so an operator learns to switch before deploying', async () => {
    const r = await wrangler(['deploy', '--dry-run', '-c', removedConfig, '--outdir', join(tmp, 'build-removed')])
    expect(r.status, r.out).not.toBe(0)
  }, 300_000)
})
