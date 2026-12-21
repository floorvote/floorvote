import { env, applyD1Migrations } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { legiscanMigrations, parseMigrations, setupDb, type MigrationFiles } from '../helpers/migrations'
import { lisTextDocKey } from '../../src/providers/lis/map'

// A central upgrading onto session-scoped LIS text keys: built from the
// migrations before 0056, holding texts keyed by the LIS text id alone, then
// migrated. Each stored text keeps its doc id, now under the session of the
// bill that holds it, so the next ingest of that bill finds it, and a copy of
// the bill in another session mints doc ids of its own.

const before0056: MigrationFiles = Object.fromEntries(
  Object.entries(legiscanMigrations).filter(([path]) => path.split('/').pop()! < '0056'))

// id, provider, kind, native key
const IDS: [number, string, string, string][] = [
  [5000000010, 'lis', 'doc', 'text:10'], // held by the 2026 copy of HB1
  [5000000011, 'lis', 'doc', 'text:11'], // held by the 2027 copy of HB1
  [5000000012, 'lis', 'doc', 'text:12'], // minted, but no bill holds it
  [5000000013, 'lis', 'doc', 'https://lis.blob.core.windows.net/files/9.PDF'], // a fiscal impact statement
  [5000000014, 'mga', 'doc', 'text:10'], // another provider's key that looks alike
  [5000000015, 'lis', 'doc', 'text:15'], // held by a bill with no provider record
]

beforeEach(async () => {
  await setupDb(before0056)
  await env.DB.batch([
    ...IDS.map(([id, provider, kind, key]) => env.DB.prepare(
      'INSERT INTO provider_ids (id, provider, kind, native_key) VALUES (?, ?, ?, ?)').bind(id, provider, kind, key)),
    ...([[4000000101, '20261/HB1', 4000000001], [4000000102, '20271/HB1', 4000000003]] as const).map(([billId, key, session]) =>
      env.DB.prepare(`INSERT INTO provider_records (bill_id, provider, native_key, session_id, raw_json, raw_hash)
        VALUES (?, 'lis', ?, ?, '{}', 'h')`).bind(billId, key, session)),
    ...([[5000000010, 4000000101], [5000000011, 4000000102], [5000000013, 4000000101], [5000000015, 4000000199]] as const).map(([docId, billId]) =>
      env.DB.prepare(`INSERT INTO bill_texts (doc_id, bill_id, date, type) VALUES (?, ?, '2026-01-14', 'Introduced')`).bind(docId, billId)),
  ])
  await applyD1Migrations(env.DB, parseMigrations(legiscanMigrations))
})

const keys = async () => Object.fromEntries((await env.DB.prepare('SELECT id, provider, native_key FROM provider_ids WHERE id >= 5000000000')
  .all<{ id: number; provider: string; native_key: string }>()).results.map(r => [r.id, `${r.provider} ${r.native_key}`]))

describe('LIS text keys on an upgraded central', () => {
  it('moves each stored text\'s key under the session of the bill that holds it, keeping its id', async () => {
    expect(await keys()).toMatchObject({
      5000000010: `lis ${lisTextDocKey('20261', 10)}`,
      5000000011: `lis ${lisTextDocKey('20271', 11)}`,
    })
  })

  it('leaves a key no bill holds, a fiscal impact statement\'s, and another provider\'s as they were', async () => {
    expect(await keys()).toMatchObject({
      5000000012: 'lis text:12',
      5000000013: 'lis https://lis.blob.core.windows.net/files/9.PDF',
      5000000014: 'mga text:10',
      5000000015: 'lis text:15',
    })
  })

  it('changes nothing when it runs again', async () => {
    const once = await keys()
    const sql = Object.entries(legiscanMigrations).find(([path]) => path.endsWith('/0056_lis_text_doc_keys.sql'))![1]
    for (const q of parseMigrations({ '0056.sql': sql })[0].queries) await env.DB.prepare(q).run()
    expect(await keys()).toEqual(once)
  })

  it('lets the other session\'s copy mint a new id for the same text id', async () => {
    await env.DB.prepare('INSERT INTO provider_ids (provider, kind, native_key) VALUES (?, ?, ?)')
      .bind('lis', 'doc', lisTextDocKey('20271', 10)).run()
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM provider_ids WHERE provider = 'lis' AND native_key LIKE 'text:%:10'`).first('n')
    expect(n).toBe(2)
  })
})
