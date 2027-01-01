import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Alabama from the Legislature's API at the main seam: recorded rows in, with
// the network stubbed at fetch, and central's bill API and the notifications
// queued for tenants out.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { alison } from '../../src/providers/alison'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { instrument, lists, sample, type List, type Row } from '../helpers/alisonApi'
import { mainSeam, resetCentral } from '../helpers/mainSeam'

const API = 'https://alaleg.gov/api/'
const PDF = '%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'

/** What the API has, by session. A session missing from it has no rows. */
let api: Record<string, Record<List, Row[]>>
/** Answers in place of the API's, by path. */
let instead: Record<string, () => Response>
let calls: string[]

const seam = mainSeam(alison, { tenantId: 'alteam' })
const { makeRun, queuedIds, sentToTenant, getJson, sync, syncAndIngest } = seam
const claim = () => seam.claim('AL')
const bill = async (number: string) => getJson(`/bills/${toLegacyHandle(await seam.billIdOf(number))}`)

beforeEach(async () => {
  await resetCentral()
  api = { '2026RS': lists() }
  instead = {}
  calls = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    calls.push(url)
    if (url.startsWith(`${API.slice(0, -4)}files/pdf/`)) return new Response(PDF, { headers: { 'content-type': 'application/pdf' } })
    if (!url.startsWith(API)) throw new Error(`no network in this test: ${url}`)
    const path = url.slice(API.length)
    if (instead[path]) return instead[path]()
    if (path === 'sessions') return Response.json(sample.sessions)
    const m = /^(instruments|histories|fiscal-notes)\/(\w+)\?page=(\d+)$/.exec(path)!
    const rows = api[m[2]]?.[m[1] as List] ?? []
    return Response.json(rows.slice((Number(m[3]) - 1) * 500, Number(m[3]) * 500))
  })
  await seam.addTenant('AL', ['ignition interlock', 'state government'])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Alabama from the Legislature', () => {
  it('stays on the default provider until Alabama is claimed', async () => {
    expect(await sync()).toEqual([])
    expect(calls).toEqual([])
  })

  it('syncs this year\'s sessions and next year\'s, and not the Legislature\'s test sessions', async () => {
    expect((await claim()).status).toBe(200)
    expect((await sync()).map(r => [r.sessionName, r.records]).sort()).toEqual([
      ['2026 First Special Session', 0], ['2026 Regular Session', 13], ['2027 Organizational Session', 0], ['2027 Regular Session', 0],
    ])
    // A session with no instruments is one request.
    expect(calls.filter(c => c.includes('2027RS'))).toHaveLength(1)
  })

  it('serves a bill with what the Legislature has, and tells the instances whose keywords it matches', async () => {
    await claim()
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toHaveLength(13)
    const b = await bill('HB2')
    expect(b).toMatchObject({
      number: 'HB2', state: 'AL', status: 'Enacted', statusStage: 'enacted', billType: 'B', lastAction: 'Enacted', lastActionDate: '2026-04-07',
      stateUrl: 'https://alaleg.gov/legislation/HB2-2026RS',
    })
    expect(b.textR2Key).toMatch(/\.pdf$/)
    expect(b.extras.fields.map((f: any) => f.key)).toEqual(['act', 'effective', 'actSummary', 'actLink'])
    const told = sentToTenant(run).filter((m: any) => !m.stubOnly).map((m: any) => m.billId)
    expect(told).toContain(toLegacyHandle(await seam.billIdOf('HB1')))
  })

  it('groups a bill with its companion', async () => {
    await claim()
    await syncAndIngest()
    const related = (await bill('HB227')).relatedBills
    expect(related).toEqual([expect.objectContaining({ identifier: 'SB181', sastBillId: await seam.billIdOf('SB181'), kind: 'identical' })])
  })

  it('ingests only the bill that changed', async () => {
    await claim()
    await syncAndIngest()
    const l = api['2026RS']
    instrument(l, 'HB1').currentStatus = 'Read Second Time in Second House'
    l.histories.push({ ...l.histories.find(h => h.instrumentNbr === 'HB1')!, id: 7, sortOrder: 13, calendarDate: '2026-04-02', body: 'Senate', matter: 'Read for the Second Time and placed on the Calendar' })
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toEqual([await seam.billIdOf('HB1')])
    expect(await bill('HB1')).toMatchObject({ status: 'Read Second Time in Second House', lastActionDate: '2026-04-02' })
  })

  it('reads every page', async () => {
    const l = api['2026RS']
    const filler = Array.from({ length: 600 }, (_, i) => ({ ...l.histories[0], id: 1000 + i, instrumentNbr: 'HB1', sortOrder: 100 + i, matter: `Action ${i}` }))
    l.histories = [...filler, ...l.histories]
    await claim()
    await syncAndIngest()
    expect((await bill('HB2')).status).toBe('Enacted')
    expect(calls.filter(c => c.includes('histories/2026RS'))).toEqual([`${API}histories/2026RS?page=1`, `${API}histories/2026RS?page=2`])
  })
})

describe('Alabama fails closed', () => {
  it.each([
    ['a page is an error', () => { instead['histories/2026RS?page=1'] = () => new Response('Down', { status: 404 }) }, /HTTP 404/],
    ['a page is a web page', () => { instead['instruments/2026RS?page=1'] = () => new Response('<html>Down for maintenance</html>') }, /not JSON/],
    ['a page is an error in JSON', () => { instead['fiscal-notes/2026RS?page=1'] = () => Response.json({ message: 'Too many requests' }) }, /not a list/],
    ['the history is empty', () => { api['2026RS'].histories = [] }, /no history/],
    ['a row is for another session', () => { api['2026RS'].histories[3].sessionAbbreviation = '2025RS' }, /a row for 2025RS/],
    ['a row comes twice', () => { api['2026RS'].histories.push(api['2026RS'].histories[0]) }, /changed while they were read/],
    ['an instrument has no status', () => { instrument(api['2026RS'], 'HB2').currentStatus = '' }, /without a number, house, type, or status/],
  ] as [string, () => void, RegExp][])('changes nothing when %s', async (_what, breakIt, message) => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB2')
    breakIt()
    const run = makeRun()
    await expect(sync(run)).rejects.toThrow(message)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HB2')).toEqual(before)
  })

  it('leaves a bill the API no longer lists as it was', async () => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB2')
    api['2026RS'].instruments = api['2026RS'].instruments.filter(r => r.instrumentNbr !== 'HB2')
    const run = makeRun()
    await sync(run)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HB2')).toEqual(before)
  })
})
