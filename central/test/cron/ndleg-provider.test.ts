import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// North Dakota from its Legislative Assembly's API at the main seam: recorded
// files in, with the network stubbed at fetch, and central's bill API and the
// notifications queued for tenants out.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { ndleg } from '../../src/providers/ndleg'
import type { NdFiles } from '../../src/providers/ndleg/client'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { ndFeed, type NdFeed } from '../helpers/ndFiles'
import { mainSeam, resetCentral } from '../helpers/mainSeam'

const API = 'https://ndlegis.gov/api/'
const PDF = '%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'
const FILE = /assembly\/69-2025\/data\/(\w+)\.json$/

let feed: NdFeed
/** Answers in place of a file. */
let instead: Partial<Record<keyof NdFiles, () => Response>>
/** When the files last changed. */
let modified: string | null
let calls: string[]

const seam = mainSeam(ndleg, { tenantId: 'ndteam' })
const { makeRun, queuedIds, sentToTenant, getJson, sync, syncAndIngest } = seam
const claim = () => seam.claim('ND')
const bill = async (number: string) => getJson(`/bills/${toLegacyHandle(await seam.billIdOf(number))}`)
const change = (day: number) => { modified = `Mon, 0${day} Jun 2026 12:00:00 GMT` }

beforeEach(async () => {
  await resetCentral()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-06-10T14:00:00Z'))
  feed = ndFeed()
  // The prefiled bills of the 70th and the bills of the September 2026 session aren't recorded.
  delete feed.assemblies['70']
  feed.assemblies['69'].sessions = feed.assemblies['69'].sessions.filter(s => s.id !== '202503')
  instead = {}
  change(1)
  calls = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url}`)
    if (url.endsWith('.pdf')) return new Response(PDF, { headers: { 'content-type': 'application/pdf' } })
    if (url === `${API}data/assemblies.json`) return Response.json(feed.assemblies)
    const file = url.startsWith(API) ? FILE.exec(url)?.[1] as keyof NdFiles | undefined : undefined
    if (!file) throw new Error(`no network in this test: ${url}`)
    const headers: Record<string, string> = modified === null ? {} : { 'last-modified': modified }
    if (method === 'HEAD') return new Response(null, { headers })
    return instead[file]?.() ?? Response.json(feed[file], { headers })
  })
  await seam.addTenant('ND', ['insurance', 'physical fitness'])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('North Dakota from the Legislative Assembly', () => {
  it('stays on the default provider until North Dakota is claimed', async () => {
    expect(await sync()).toEqual([])
    expect(calls).toEqual([])
  })

  it('syncs the regular session and each special one', async () => {
    expect((await claim()).status).toBe(200)
    expect((await sync()).map(r => [r.sessionName, r.records]).sort()).toEqual([
      ['69th Legislative Assembly, 2025 Regular Session', 6], ['69th Legislative Assembly, Special Session - Jan 2026', 1],
    ])
  })

  it('serves a bill with what the API has, and tells the instances whose keywords it matches', async () => {
    await claim()
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toHaveLength(7)
    const b = await bill('HB1123')
    expect(b).toMatchObject({
      number: 'HB1123', state: 'ND', title: 'Fees charged by the insurance commissioner.', status: 'Signed by Governor', statusStage: 'enacted', billType: 'B', lastActionDate: '2025-03-19',
    })
    expect(b.textR2Key).toMatch(/\.pdf$/)
    expect(b.extras.fields.map((f: any) => f.key)).toEqual(['agency', 'testimony', 'video'])
    const told = sentToTenant(run).filter((m: any) => !m.stubOnly).map((m: any) => m.billId)
    expect(told).toEqual(expect.arrayContaining([toLegacyHandle(await seam.billIdOf('HB1123')), toLegacyHandle(await seam.billIdOf('HB1621'))]))
  })

  it('reads the files again only when one has changed', async () => {
    await claim()
    await syncAndIngest()
    calls = []
    await sync()
    expect(calls.filter(c => c.startsWith('GET')).every(c => c.endsWith('assemblies.json'))).toBe(true)
    calls = []
    change(2)
    await sync()
    expect(calls.some(c => c.startsWith('GET') && c.endsWith('bills.json'))).toBe(true)
  })

  it('reads them every time when the answer has no date', async () => {
    modified = null
    await claim()
    await syncAndIngest()
    calls = []
    await sync()
    expect(calls.some(c => c.startsWith('GET') && c.endsWith('bills.json'))).toBe(true)
  })

  it('ingests only the bill that changed', async () => {
    await claim()
    await syncAndIngest()
    change(2)
    const { actions } = feed.bills.bills['2313']
    actions.push({ ...actions[0], id: 999999, date: '2025-02-20T23:59:59', category: 'Reconsider', description: 'Reconsidered', bill_version: null, roll_call: {} })
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toEqual([await seam.billIdOf('SB2313')])
    expect(await bill('SB2313')).toMatchObject({ status: 'On First Chamber Calendar', lastActionDate: '2025-02-20' })
  })

  it('keeps the last assembly until the next convenes', async () => {
    feed.assemblies = ndFeed().assemblies
    const ctx = (today: string) => ({ today, ids: async (_: string, keys: string[]) => new Map(keys.map((k, i) => [k, i + 1])) }) as any
    const synced = async (today: string) => ndleg.selectSessions!(await ndleg.listSessions('ND', ctx(today)), {} as any).map((s: any) => s.session_tag)
    expect(await synced('2026-12-23')).toEqual(['70-2027/202701', '69-2025/202501', '69-2025/202502', '69-2025/202503'])
    expect(await synced('2027-01-05')).toEqual(['70-2027/202701'])
  })
})

describe('North Dakota fails closed', () => {
  it.each([
    ['a file is an error', () => { instead.bills = () => new Response('Down', { status: 404 }) }, /HTTP 404/],
    ['a file is a web page', () => { instead.roll_call = () => new Response('<html>Down</html>') }, /something other than JSON/],
    ['a file is another assembly\'s', () => { feed.bills.assembly = 68 }, /another file/],
    ['a file is another kind', () => { instead.bills = () => Response.json(feed.members) }, /another file/],
    ['a row lacks a field', () => { delete (feed.bills.bills['1123'] as any).actions }, /no actions/],
    ['a roll call is missing', () => { feed.roll_call.roll_call = [] }, /names a roll call/],
    ['a bill has no title', () => { feed.bills.bills['1123'].title = '' }, /without a number or title/],
  ] as [string, () => void, RegExp][])('changes nothing when %s', async (_what, breakIt, message) => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB1123')
    breakIt()
    change(2)
    const run = makeRun()
    await expect(sync(run)).rejects.toThrow(message)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HB1123')).toEqual(before)
  })
})
