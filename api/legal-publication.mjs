import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

export function documentFromFile(spec) {
  if (spec === 'off') return null
  const [, visibility, path] = /^(?:(members|public)=)?(.+)$/.exec(spec) ?? []
  if (!path) throw new Error('Specify a Markdown path or off.')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(readFileSync(path)).replace(/\r\n?/g, '\n')
  if (!text.trim() || text.includes('\0') || Buffer.byteLength(text) > 1_900_000) {
    throw new Error('Expected nonempty UTF-8 Markdown up to 1.9 MB.')
  }
  return { text, hash: createHash('sha256').update(text).digest('hex'), public: visibility === 'public' }
}

// Use hex literals so arbitrary Markdown never becomes SQL. Stay below D1's
// 100 KB statement limit, including for multi-byte characters. Only the last
// INSERT makes the new pair visible. Never overwrite a published revision.
export function publicationSql(terms, privacy, date) {
  if (date !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid material change date')
  const statements = []
  for (const doc of [terms, privacy]) {
    if (!doc) continue
    const stage = 'legal_stage_' + randomUUID().replaceAll('-', '')
    statements.push(`CREATE TABLE ${stage} (part TEXT NOT NULL)`)
    const chars = Array.from(doc.text)
    for (let i = 0; i < chars.length; i += 10000) {
      const hex = Buffer.from(chars.slice(i, i + 10000).join('')).toString('hex')
      statements.push(`INSERT INTO ${stage} VALUES (CAST(X'${hex}' AS TEXT))`)
    }
    statements.push(`INSERT INTO legal_revisions (hash, content)
      SELECT '${doc.hash}', group_concat(part, '') FROM (SELECT part FROM ${stage} ORDER BY rowid) WHERE true
      ON CONFLICT(hash) DO NOTHING`)
    // Abort before publishing if even one saved character differs, including
    // when the revision was already present. SQLite substr counts code points,
    // as does Array.from above. The staging column rejects NULL.
    statements.push(`INSERT INTO ${stage} (part)
      SELECT NULL WHERE NOT EXISTS (
        SELECT 1 FROM legal_revisions r WHERE r.hash = '${doc.hash}'
          AND length(r.content) = ${chars.length}
          AND NOT EXISTS (
            SELECT 1 FROM ${stage} s
            WHERE s.part <> substr(r.content, 1 + (s.rowid - 1) * 10000, 10000)
          )
      )`, `DROP TABLE ${stage}`)
  }
  const hash = doc => doc ? `'${doc.hash}'` : 'NULL'
  statements.push(`INSERT INTO legal_publications (terms_updated, terms_hash, privacy_hash, terms_public, privacy_public)
    VALUES ('${date}', ${hash(terms)}, ${hash(privacy)}, ${Number(!!terms?.public)}, ${Number(!!privacy?.public)})`)
  return statements.join(';\n') + ';\n'
}
