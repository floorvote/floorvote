import { execFileSync } from 'node:child_process'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { documentFromFile, publicationSql } from '../../api/legal-publication.mjs'

test('publishes large Unicode documents and deduplicates LF and CRLF revisions', t => {
  const dir = mkdtempSync(join(tmpdir(), 'legal-test-'))
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'draft.md')
  const text = "é 🐾'; DROP TABLE legal_revisions;\n".repeat(6000)
  writeFileSync(file, text)
  const terms = documentFromFile(file)
  writeFileSync(file, text.replaceAll('\n', '\r\n'))
  const privacy = documentFromFile('public=' + file)
  assert.equal(terms.hash, privacy.hash)
  const db = new DatabaseSync(':memory:')
  t.onTestFinished(() => db.close())
  db.exec('CREATE TABLE terms_acceptances (id TEXT)')
  db.exec(readFileSync(new URL('../../api/migrations/0137_legal_documents.sql', import.meta.url), 'utf8'))
  const sql = publicationSql(terms, privacy, '2026-01-01')
  assert.ok(sql.split(';').every(s => Buffer.byteLength(s) < 100000))
  db.exec(sql)
  assert.deepEqual(db.prepare('SELECT content FROM legal_revisions').all().map(r => r.content), [text])
  assert.deepEqual({ ...db.prepare('SELECT terms_updated, terms_public, privacy_public FROM legal_publications').get() },
    { terms_updated: '2026-01-01', terms_public: 0, privacy_public: 1 })
  const mismatch = publicationSql({ ...terms, text: 'X' + text.slice(1) }, privacy, '2026-02-01')
  assert.throws(() => db.exec(mismatch), /NOT NULL/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM legal_publications').get()?.n, 1)
  assert.throws(() => db.exec("UPDATE legal_revisions SET content = 'edited'"), /new legal revision/)
  assert.throws(() => db.exec('UPDATE legal_publications SET terms_public = 1'), /new document pair/)
})

test('checks the example configuration offline without requiring a publication', t => {
  const dir = mkdtempSync(join(tmpdir(), 'legal-check-'))
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const api = new URL('../../api/', import.meta.url)
  writeFileSync(join(dir, 'wrangler.toml'), readFileSync(new URL('wrangler.example.toml', api)))
  execFileSync(process.execPath, [new URL('legal.mjs', api).pathname, 'check', 'dev', '--local'],
    { cwd: dir, stdio: 'pipe', env: { ...process.env, WRANGLER_LOG_PATH: dir } })
})
