import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach } from 'vitest'

// The statements that load a Congress's bills into central without the snapshot sync (#1150): the rows they write
// are the rows the sync writes for the same recorded Bill Status files, they write only rows that are not there,
// and they link no instance and queue nothing. Recorded files in, central's D1 out, the sync as the oracle.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { govinfo } from '../../src/providers/govinfo'
import { parseBillFile, type CongressBillType } from '../../src/providers/govinfo/map'
import { govinfoStubStatements, type StubBill } from '../../src/providers/govinfo/stubSql'
import { mainSeam, resetCentral } from '../helpers/mainSeam'
import { BILL_TYPES, buildListing, buildZip, fileType, fixtureFiles, serveZip } from '../helpers/govinfoZip'

const LAST_MODIFIED = 'Sat, 17 Oct 2026 00:19:30 GMT'
const MODIFIED = '2026-10-17T00:19:30Z'
const seam = mainSeam(govinfo, { tenantId: 'usteam' })

const zipOf = (type: string) => buildZip([...fixtureFiles].filter(([name]) => fileType(name) === type).map(([name, data]) => ({ name, data })))

beforeEach(async () => {
  await resetCentral('2026-10-19T09:00:00Z')
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    const zip = /bulkdata\/BILLSTATUS\/119\/([a-z]+)\/BILLSTATUS-119-\1\.zip$/.exec(url)
    if (zip) return serveZip(zipOf(zip[1]), { headers: { 'last-modified': LAST_MODIFIED } }).response
    const listing = /bulkdata\/json\/BILLSTATUS\/119\/([a-z]+)$/.exec(url)
    if (listing) {
      const type = listing[1] as typeof BILL_TYPES[number]
      return new Response(buildListing(119, type,
        [...fixtureFiles].filter(([name]) => fileType(name) === type).map(([name]): [string, string] => [name, '2026-07-18T23:27:00Z']),
        new Date(LAST_MODIFIED).toISOString()), { headers: { 'content-type': 'application/json' } })
    }
    return new Response('not found', { status: 404 })
  })
})

/** Every Bill Status file the tests record, as the script reads them. */
async function recorded(): Promise<StubBill[]> {
  const out: StubBill[] = []
  for (const [name, xml] of fixtureFiles) {
    const type = fileType(name).toUpperCase() as CongressBillType
    out.push(await parseBillFile(name, xml, { congress: 119, type }, MODIFIED))
  }
  return out
}

const run = async (statements: string[]) => {
  if (statements.length > 0) await env.DB.batch(statements.map(s => env.DB.prepare(s)))
}

/** What a load leaves in central, by native key: no central id, no timestamp, which differ by when and in what order they were written. */
async function stored() {
  const all = async (sql: string) => (await env.DB.prepare(sql).all()).results as Record<string, unknown>[]
  const strip = ({ bill_id: _b, created_at: _c, updated_at: _u, id: _i, ...rest }: Record<string, unknown>) => rest
  return {
    ids: (await all(`SELECT kind, native_key FROM provider_ids WHERE provider = 'govinfo' AND kind = 'bill' ORDER BY native_key`)),
    records: (await all(`SELECT * FROM provider_records ORDER BY native_key`)).map(strip),
    bills: (await all(`SELECT i.native_key AS native_key, b.* FROM bills b JOIN provider_ids i ON i.id = b.bill_id ORDER BY i.native_key`)).map(strip),
  }
}

const count = async (from: string) => (await env.DB.prepare(`SELECT count(*) AS n FROM ${from}`).first<{ n: number }>())!.n

/** Everything in the tables a load writes, timestamps and ids too. */
async function everything() {
  const all = async (sql: string) => (await env.DB.prepare(sql).all()).results
  return [await all('SELECT * FROM provider_ids ORDER BY id'), await all('SELECT * FROM provider_records ORDER BY bill_id'), await all('SELECT * FROM bills ORDER BY bill_id'),
    await all('SELECT * FROM bill_tenants'), await all('SELECT * FROM sessions')]
}

/** The state a central with the session's id but no bill is in. */
async function withSession(id: number) {
  await env.DB.prepare(`INSERT INTO provider_ids (id, provider, kind, native_key) VALUES (?, 'govinfo', 'session', '119')`).bind(id).run()
}

describe('the statements that load a Congress without the snapshot sync', () => {
  it('write the rows the snapshot sync writes for the same files', async () => {
    await seam.addTenant('US', ['no bill has these words'])
    expect((await seam.claim('US')).status).toBe(200)
    await seam.sync()
    const bySync = await stored()
    const sessionId = (await env.DB.prepare(`SELECT id FROM provider_ids WHERE provider = 'govinfo' AND kind = 'session'`).first<{ id: number }>())!.id
    expect(bySync.bills.length).toBe(fixtureFiles.size)

    await resetCentral('2026-10-19T09:00:00Z')
    await withSession(sessionId)
    await run(govinfoStubStatements(await recorded()))
    expect(await stored()).toEqual(bySync)
  })

  it('leave the snapshot sync nothing to change in a bill they wrote, so its next pass rewrites none of them', async () => {
    await seam.addTenant('US', ['no bill has these words'])
    expect((await seam.claim('US')).status).toBe(200)
    const sessionId = 3000000001
    await withSession(sessionId)
    await run(govinfoStubStatements(await recorded()))
    const rows = async () => [
      (await env.DB.prepare('SELECT * FROM provider_ids ORDER BY id').all()).results,
      (await env.DB.prepare('SELECT * FROM provider_records ORDER BY bill_id').all()).results,
      (await env.DB.prepare('SELECT * FROM bills ORDER BY bill_id').all()).results,
    ]
    const before = await rows()
    expect(before[2]).toHaveLength(fixtureFiles.size)
    await seam.sync()
    expect(await rows()).toEqual(before)
  })

  it('write nothing the second time', async () => {
    await withSession(3000000001)
    const statements = govinfoStubStatements(await recorded())
    await run(statements)
    const once = await everything()
    expect(await count('bills')).toBe(fixtureFiles.size)
    await run(statements)
    expect(await everything()).toEqual(once)
  })

  it('never rewrite a bill central already holds, whatever its record says', async () => {
    await withSession(3000000001)
    // hr3132 is already there, under a title and a hash of its own, as a tracked bill's ingest leaves it.
    await env.DB.prepare(`INSERT INTO provider_ids (id, provider, kind, native_key) VALUES (3000000002, 'govinfo', 'bill', '119/HR3132')`).run()
    await env.DB.prepare(`INSERT INTO provider_records (bill_id, provider, native_key, session_id, raw_json, raw_hash) VALUES (3000000002, 'govinfo', '119/HR3132', 3000000001, '{"old":true}', 'old-hash')`).run()
    await env.DB.prepare(`INSERT INTO bills (bill_id, change_hash, session_id, state, state_id, bill_number, title, status, provider) VALUES (3000000002, 'old-hash', 3000000001, 'US', 0, 'HB3132', 'As ingested', 402, 'govinfo')`).run()
    const rowsOf = async () => [
      await env.DB.prepare('SELECT * FROM provider_ids WHERE id = 3000000002').all(),
      await env.DB.prepare('SELECT * FROM provider_records WHERE bill_id = 3000000002').all(),
      await env.DB.prepare('SELECT * FROM bills WHERE bill_id = 3000000002').all(),
    ].map(r => r.results)
    const before = await rowsOf()
    await run(govinfoStubStatements(await recorded()))
    // The rest of the files were loaded, and the one bill that was there is as it was.
    expect(await count('bills')).toBe(fixtureFiles.size)
    expect(await rowsOf()).toEqual(before)
  })

  it('leave out the bills they are told to skip, by native key or by central id', async () => {
    await withSession(3000000001)
    await env.DB.prepare(`INSERT INTO provider_ids (id, provider, kind, native_key) VALUES (3000000005, 'govinfo', 'bill', '119/HR361')`).run()
    await run(govinfoStubStatements(await recorded(), { skip: new Set(['119/HR2', '3000000005']) }))
    const { ids, bills } = await stored()
    const keys = ids.map(i => i.native_key)
    expect(keys).not.toContain('119/HR2')
    expect(bills.map(b => b.native_key)).not.toContain('119/HR2')
    // The id names a bill whose key is HR361: central has it, so it gets no row from the load.
    expect(bills.map(b => b.native_key)).not.toContain('119/HR361')
    expect(bills).toHaveLength(fixtureFiles.size - 2)
  })

  it('link no instance and queue nothing', async () => {
    await seam.addTenant('US', ['veterans'])
    await withSession(3000000001)
    await run(govinfoStubStatements(await recorded()))
    expect(await count('bills')).toBe(fixtureFiles.size)
    expect(await count('bill_tenants')).toBe(0)
    expect(await count('bills WHERE texts_fetched_at IS NOT NULL')).toBe(0)
  })

  it('fail when the session is not in central, so no bill is written without one', async () => {
    await expect(run(govinfoStubStatements(await recorded()))).rejects.toThrow()
    expect((await env.DB.prepare('SELECT count(*) AS n FROM bills').first<{ n: number }>())!.n).toBe(0)
  })

  it('keep every statement one statement of bounded size, far under D1\'s 100 KB', async () => {
    for (const s of govinfoStubStatements(await recorded())) {
      expect(s.length).toBeLessThan(50_000)
      expect(s.trimEnd().endsWith(';')).toBe(true)
    }
  })
})
