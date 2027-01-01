import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// California from the Legislature's bulk file at the main seam: the recorded
// file in, with the network stubbed at fetch, and central's bill API and the
// notifications queued for tenants out.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { leginfo } from '../../src/providers/leginfo'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { mainSeam, resetCentral } from '../helpers/mainSeam'
import { exportOf, row, serveFile, type ServedFile } from '../helpers/leginfoExport'

const BASE = 'https://downloads.leginfo.legislature.ca.gov/pubinfo_daily_'

/** The files on the server, by day. One missing answers 404. */
let files: Record<string, ServedFile>
let calls: { method: string; url: string }[]
let version = 0
const night = (bytes = exportOf(), modified = 'Tue, 22 Dec 2026 05:20:12 GMT'): ServedFile => ({ bytes, modified, etag: `"v${++version}"` })

const seam = mainSeam(leginfo, { tenantId: 'cateam' })
const { makeRun, queuedIds, sentToTenant, getJson, sync, syncAndIngest } = seam
const claim = () => seam.claim('CA')
const bill = async (number: string) => getJson(`/bills/${toLegacyHandle(await seam.billIdOf(number))}`)
const gets = () => calls.filter(c => c.method === 'GET').length

beforeEach(async () => {
  await resetCentral()
  files = { Mon: night(), Sun: { ...night(new Uint8Array([1])), modified: 'Sun, 20 Dec 2026 05:20:12 GMT' } }
  calls = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    calls.push({ method: init?.method ?? 'GET', url })
    if (!url.startsWith(BASE)) throw new Error(`no network in this test: ${url}`)
    const file = files[url.slice(BASE.length, -4)]
    return file ? serveFile(file, init) : new Response('Not Found', { status: 404 })
  })
  await seam.addTenant('CA', ['adaptive reuse', 'wildfires'])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('California from the Legislature', () => {
  it('stays on the default provider until California is claimed', async () => {
    expect(await sync()).toEqual([])
    expect(calls).toEqual([])
  })

  it('syncs both sessions from the newest file once claimed, and never touches the website', async () => {
    expect((await claim()).status).toBe(200)
    const run = makeRun()
    expect((await sync(run)).map(r => [r.sessionName, r.records]).sort()).toEqual([['2025-2026 Extraordinary Session 1', 1], ['2025-2026 Regular Session', 8]])
    expect(queuedIds(run)).toHaveLength(9)
    await seam.consume(seam.queued(run), run)
    expect(calls.every(c => c.url.startsWith(BASE))).toBe(true)
    expect(calls.filter(c => c.method === 'GET' && !c.url.endsWith('Mon.zip'))).toEqual([])

    const act = await bill('AB507')
    expect(act).toMatchObject({
      number: 'AB507', title: 'Adaptive reuse: streamlining: incentives.', state: 'CA', status: 'Chaptered', statusStage: 'enacted', billType: 'AB',
      lastAction: 'Chaptered by Secretary of State - Chapter 493, Statutes of 2025.', lastActionDate: '2025-10-10',
      stateUrl: 'https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=202520260AB507',
    })
    expect(Object.fromEntries(act.extras.fields.map((f: any) => [f.key, f.value]))).toEqual({
      chapter: 'Chapter 493, Statutes of 2025', voteRequired: 'Majority', localProgram: 'Yes', fiscalCommittee: 'Yes',
    })
    expect(act.sponsors.map((s: any) => [s.name, s.primary])[0]).toEqual(['Matt Haney', true])
    expect(act.texts.map((t: any) => t.type ?? t.note)).toHaveLength(6)
    expect(sentToTenant(run).filter((m: any) => !m.stubOnly).map((m: any) => m.billId)).toContain(toLegacyHandle(await seam.billIdOf('AB507')))
  })

  it('lists no row that isn\'t a measure', async () => {
    await claim()
    await sync()
    await expect(seam.billIdOf('GRP1')).rejects.toThrow('no bill')
  })

  it('reads a bill\'s text out of the file, and a resolution\'s title', async () => {
    await claim()
    await syncAndIngest()
    const resolution = await bill('SR8')
    expect(resolution.title).toMatch(/^Relative to /)
    expect(resolution.textR2Key).toMatch(/\.html$/)
    const stored = await (await (env as any).BILLS_BUCKET.get(resolution.textR2Key)).text()
    expect(stored).toContain('<h1>SR 8</h1>')
    expect(stored).toContain('WHEREAS')
    // The file has no text for this one's version, so its title falls back to its number.
    expect((await bill('HR1')).title).toBe('House Resolution 1')
    expect((await bill('SBX1-1')).textR2Key).toBeTruthy()
  })

  it('stores each vote with how every member voted', async () => {
    await claim()
    await syncAndIngest()
    const id = await seam.billIdOf('HR1')
    const vote = await env.DB.prepare('SELECT roll_call_id, date, yea, nay, nv, passed, chamber FROM roll_calls WHERE bill_id = ?').bind(id).first<any>()
    expect(vote).toMatchObject({ date: '2024-12-02', yea: 58, nay: 19, nv: 2, passed: 1, chamber: 'A' })
    const members = await env.DB.prepare('SELECT vote_text, COUNT(*) AS n, COUNT(p.name) AS named FROM roll_call_votes v LEFT JOIN people p ON p.people_id = v.people_id WHERE roll_call_id = ? GROUP BY vote_text ORDER BY vote_text')
      .bind(vote.roll_call_id).all()
    expect(members.results).toEqual([
      { vote_text: 'Nay', n: 19, named: 19 }, { vote_text: 'Not Voting', n: 2, named: 2 }, { vote_text: 'Yea', n: 58, named: 58 },
    ])
  })

  it('reads nothing but the seven files\' headers on a night with no new file', async () => {
    await claim()
    await sync()
    const run = makeRun()
    await syncAndIngest(run)
    calls = []
    await sync()
    // The daily session refresh reads the bill table. No pass reads anything.
    const afterRefresh = gets()
    vi.mocked((await import('../../src/lib/sync-schedule')).getCurrentEtHour).mockReturnValue(9)
    calls = []
    await sync()
    expect(afterRefresh).toBeGreaterThan(0)
    expect(gets()).toBe(0)
    vi.mocked((await import('../../src/lib/sync-schedule')).getCurrentEtHour).mockReturnValue(5)
  })

  it('ingests only the bill that changed', async () => {
    await claim()
    await syncAndIngest()
    files.Tue = night(exportOf({
      BILL_TBL: t => t.replace(/(`202520260SR8`.*)`In Committee Process`/, '$1`Passed`'),
      BILL_HISTORY_TBL: t => t + row('202520260SR8', 900000001, '2026-12-22 00:00:00', 'Read. Adopted.', 'LEG_ESI', '2026-12-22 10:00:00', 9, '2', 'Applied', 'Senate', 'Desk', null, 'Passed'),
    }), 'Wed, 23 Dec 2026 05:20:12 GMT')
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toEqual([await seam.billIdOf('SR8')])
    expect(await bill('SR8')).toMatchObject({ status: 'Adopted', statusDate: '2026-12-22' })
  })

  it('moves to the new session when the file does', async () => {
    await claim()
    await syncAndIngest()
    const next = (t: string) => t.split('\n').filter(l => l.includes('202520260AB507') || l.includes('20250AB507')).map(l => `${l.replaceAll('202520260AB507', '202720280AB507').replaceAll('20250AB507', '20270AB507').replace('`20252026`', '`20272028`')}\n`).join('')
    files.Tue = night(exportOf({
      BILL_TBL: next, BILL_HISTORY_TBL: next, BILL_VERSION_TBL: next, BILL_VERSION_AUTHORS_TBL: next,
      BILL_SUMMARY_VOTE_TBL: null, BILL_DETAIL_VOTE_TBL: null, BILL_MOTION_TBL: null, COMMITTEE_HEARING_TBL: null, BILL_ANALYSIS_TBL: null,
    }), 'Wed, 23 Dec 2026 05:20:12 GMT')
    expect((await sync()).map(r => [r.sessionName, r.records])).toEqual([['2027-2028 Regular Session', 1]])
    expect(await seam.billIdOf('AB507', '2027_0')).not.toBe(await seam.billIdOf('AB507', '2025_0'))
  })
})

describe('California fails closed', () => {
  const later = 'Wed, 23 Dec 2026 05:20:12 GMT'
  it.each([
    ['is cut off', () => night(exportOf().slice(0, -40), later)],
    ['is a web page', () => night(new TextEncoder().encode('<html>Down for maintenance</html>'), later)],
    ['has no history', () => night(exportOf({ BILL_HISTORY_TBL: null }), later)],
    ['has lost its votes', () => night(exportOf({ BILL_DETAIL_VOTE_TBL: null }), later)],
    ['has a row with a column too many', () => night(exportOf({ BILL_HISTORY_TBL: t => t.replace('\n', '\t`new`\n') }), later)],
    ['has a bill with neither actions nor versions', () => night(exportOf({ BILL_TBL: t => t + t.split('\n')[0].replaceAll('SR8', 'SR9') + '\n' }), later)],
  ] as [string, () => ServedFile][])('changes nothing when the file %s', async (_what, file) => {
    await claim()
    await syncAndIngest()
    const before = await bill('AB507')
    files.Tue = file()
    const run = makeRun()
    await expect(sync(run)).rejects.toThrow(/California|ZIP/)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('AB507')).toEqual(before)
  })

  it('changes nothing when the file is replaced during the read', async () => {
    await claim()
    await syncAndIngest()
    const [first, second] = [night(exportOf(), later), night(exportOf(), later)]
    files.Tue = first
    const serve = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input: any, init: any) => {
      const res = await serve(input, init)
      if (init?.method !== 'HEAD' && String(input).endsWith('Tue.zip')) files.Tue = second
      return res
    })
    await expect(sync()).rejects.toThrow(/ZIP changed/)
  })

  it('leaves a bill the file no longer lists as it was', async () => {
    await claim()
    await syncAndIngest()
    const before = await bill('SR8')
    files.Tue = night(exportOf({ BILL_TBL: t => t.split('\n').filter(l => !l.includes('260SR8`')).join('\n') }), later)
    const run = makeRun()
    await sync(run)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('SR8')).toEqual(before)
  })
})
