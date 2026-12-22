import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unstable_readConfig as readConfig } from 'wrangler'
import { documentFromFile, publicationSql } from './legal-publication.mjs'

const [action, env, target, ...files] = process.argv.slice(2)
if (!['check', 'publish'].includes(action) || !env || !['--remote', '--local'].includes(target)
  || files.length !== (action === 'publish' ? 2 : 0)) {
  throw new Error('Usage from api/: node legal.mjs publish ENV --local|--remote TERMS PRIVACY')
}
const config = readConfig({ config: 'wrangler.toml', env })
const date = config.vars.LEGAL_TERMS_UPDATED ?? ''
const demo = config.vars.DEMO_MODE === 'true'
if (typeof date !== 'string' || (date && (demo || !/^\d{4}-\d{2}-\d{2}$/.test(date)))) {
  throw new Error('Check LEGAL_TERMS_UPDATED. Use YYYY-MM-DD and leave demos disarmed.')
}
const legacy = ['TERMS OF USE', 'PRIVACY POLICY'].some(name => existsSync('../docs/legal/' + name + '.md'))
if (action === 'check' && !date && (!legacy || demo)) process.exit(0)
const db = config.d1_databases.find(entry => entry.binding === 'DB')
if (!db?.database_name) throw new Error('Expected a named D1 binding DB.')
const args = ['wrangler', 'd1', 'execute', db.database_name, '--env', env, target]
function current() {
  const query = `SELECT terms_hash, privacy_hash, terms_public, privacy_public
    FROM legal_publications WHERE terms_updated = '${date}' ORDER BY id DESC LIMIT 1`
  return JSON.parse(execFileSync('npx', [...args, '--json', '--command', query], { encoding: 'utf8' }))[0].results[0]
}
if (action === 'check') {
  let row
  try { row = current() } catch { /* missing migration or inaccessible D1 */ }
  if (!row || (date && !(row.terms_hash && row.privacy_hash))) {
    throw new Error(`Verify D1 access and the instance files. From api/ run:
npx wrangler d1 migrations apply ${db.database_name} --env ${env} ${target}
node legal.mjs publish ${env} ${target} "members=../docs/legal/TERMS OF USE.md" "members=../docs/legal/PRIVACY POLICY.md"
See docs/internal/database.md for the import steps and https://floorvote.org/docs/setup/legal for visibility options.`)
  }
} else {
  const [terms, privacy] = files.map(documentFromFile)
  if (demo || (date && !(terms && privacy))) throw new Error('Demos cannot publish. An armed instance needs both documents.')
  const dir = mkdtempSync(join(tmpdir(), 'floorvote-legal-'))
  try {
    const file = join(dir, 'publish.sql')
    writeFileSync(file, publicationSql(terms, privacy, date), { mode: 0o600 })
    execFileSync('npx', [...args, '--file', file, '--yes'], { stdio: 'inherit' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const row = current()
  for (const [key, doc] of [['terms', terms], ['privacy', privacy]]) {
    if (row?.[key + '_hash'] !== (doc?.hash ?? null) || row[key + '_public'] !== Number(!!doc?.public)) {
      throw new Error('Could not verify publication. Check D1 before continuing.')
    }
  }
  console.log('Verified publication for', env, row)
}
