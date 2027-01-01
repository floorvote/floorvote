import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Connecticut from the General Assembly's files at the main seam: recorded
// rows in, with the network stubbed at fetch, and central's bill API and the
// notifications queued for tenants out.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { cga } from '../../src/providers/cga'
import type { CtFile } from '../../src/providers/cga/client'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { ctFiles, toCsv, type CtFiles } from '../helpers/cgaFiles'
import { mainSeam, resetCentral } from '../helpers/mainSeam'

const SITE = 'https://www.cga.ct.gov/'
const DATA = `${SITE}ftp/pub/data/`
const PDF = '%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'

let files: CtFiles
/** Answers in place of a file. */
let instead: Partial<Record<CtFile, () => Response>>
let calls: string[]

const seam = mainSeam(cga, { tenantId: 'ctteam' })
const { makeRun, queuedIds, sentToTenant, getJson, sync, syncAndIngest } = seam
const claim = () => seam.claim('CT')
const bill = async (number: string) => getJson(`/bills/${toLegacyHandle(await seam.billIdOf(number))}`)
const act = (number: string, act_desc: string, date: string, qual1 = '') =>
  files.bill_history.push({ sess_year: '2026', bill_num: number, act_desc, act_date: `${date} 00:00:00`, qual1, qual2: '', sort_order: '9000' })

beforeEach(async () => {
  await resetCentral()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-06-10T14:00:00Z'))
  files = ctFiles()
  instead = {}
  calls = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    calls.push(url)
    if (url.startsWith(`${SITE}2026/`)) return new Response(PDF, { headers: { 'content-type': 'application/pdf' } })
    const file = new RegExp(`^${DATA}(\\w+)\\.csv$`).exec(url)?.[1] as CtFile | undefined
    if (!file) throw new Error(`no network in this test: ${url}`)
    return instead[file]?.() ?? new Response(toCsv(files[file]))
  })
  await seam.addTenant('CT', ['funeral', 'water safety'])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Connecticut from the General Assembly', () => {
  it('stays on the default provider until Connecticut is claimed', async () => {
    expect(await sync()).toEqual([])
    expect(calls).toEqual([])
  })

  it('syncs the year\'s session with one request a file', async () => {
    expect((await claim()).status).toBe(200)
    calls = []
    expect((await sync()).map(r => [r.sessionName, r.records])).toEqual([['2026 Regular Session', 9]])
    expect(calls).toHaveLength(8)
  })

  it('serves a bill with what the files have, and tells the instances whose keywords it matches', async () => {
    await claim()
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toHaveLength(9)
    const b = await bill('HB05381')
    expect(b).toMatchObject({
      number: 'HB05381', state: 'CT', title: 'An Act Concerning Unlawful Funeral Service Practices.', status: 'Signed by the Governor', statusStage: 'enacted',
      billType: 'B', lastAction: 'Signed by Governor', lastActionDate: '2026-05-19',
    })
    expect(b.textR2Key).toMatch(/\.pdf$/)
    expect(b.extras.fields.map((f: any) => f.key)).toEqual(['act', 'lco'])
    const told = sentToTenant(run).filter((m: any) => !m.stubOnly).map((m: any) => m.billId)
    expect(told).toEqual(expect.arrayContaining([toLegacyHandle(await seam.billIdOf('HB05381')), toLegacyHandle(await seam.billIdOf('SB00263'))]))
  })

  it('ingests only the bill that changed', async () => {
    await claim()
    await syncAndIngest()
    act('HB05125', 'SENATE PASSED', '2026-06-09')
    act('HB05125', 'IN CONCURRENCE', '2026-06-09')
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toEqual([await seam.billIdOf('HB05125')])
    expect(await bill('HB05125')).toMatchObject({ status: 'Passed both chambers', lastActionDate: '2026-06-09' })
  })

  it('keeps a seat\'s earlier bills with the member who filed them', async () => {
    await claim()
    await syncAndIngest()
    vi.setSystemTime(new Date('2026-06-12T14:00:00Z'))
    const seat = files.introducer.find(r => r.bill_num === 'HB05381' && r.intro_code === '039')!.intro_code
    Object.assign(files.LegislatorDatabase.find(r => r.dist === seat && r['office code'] === 'H')!, { 'first name': 'New', 'last name': 'Member' })
    expect(queuedIds((await syncAndIngest()).run)).toEqual([])
  })

  it('leaves last year\'s bills alone once the files change over', async () => {
    await claim()
    await syncAndIngest()
    const page = `/bills/${toLegacyHandle(await seam.billIdOf('HB05381'))}`
    const before = await getJson(page)
    vi.setSystemTime(new Date('2027-01-08T14:00:00Z'))
    for (const file of ['bill_info', 'bill_history', 'comm_ref', 'introducer', 'subject'] as const) for (const r of files[file]) r.sess_year = '2027'
    expect((await sync()).map(r => [r.sessionName, r.records]).sort()).toEqual([['2026 Regular Session', 0], ['2027 Regular Session', 9]])
    expect(await getJson(page)).toEqual(before)
  })
})

describe('Connecticut fails closed', () => {
  it.each([
    ['a file is an error', () => { instead.bill_history = () => new Response('Down', { status: 404 }) }, /HTTP 404/],
    ['a file is a web page', () => { instead.subject = () => new Response('<html>Down for maintenance</html>\n') }, /subject has no sess_year/],
    ['a file is cut off', () => { instead.bill_history = () => new Response(toCsv(files.bill_history).slice(0, -20)) }, /bill_history is cut off/],
    ['a file lacks a column', () => { for (const r of files.introducer) delete r.intro_type }, /introducer has no intro_type/],
    ['a row is short', () => { instead.comm_ref = () => new Response(`${toCsv(files.comm_ref)}"HB05125","2026"\r\n`) }, /a row of 2 values/],
    ['the history is empty', () => { for (const r of files.bill_history) r.sess_year = '2025' }, /bills and no history/],
    ['a bill comes twice', () => { files.bill_info.push(files.bill_info[0]) }, /twice/],
    ['a bill has no title', () => { files.bill_info[0].bill_title = '' }, /without a number or title/],
  ] as [string, () => void, RegExp][])('changes nothing when %s', async (_what, breakIt, message) => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB05381')
    breakIt()
    const run = makeRun()
    await expect(sync(run)).rejects.toThrow(message)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HB05381')).toEqual(before)
  })

  it('leaves a bill the files no longer list as it was', async () => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB05381')
    files.bill_info = files.bill_info.filter(r => r.bill_num !== 'HB05381')
    const run = makeRun()
    await sync(run)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HB05381')).toEqual(before)
  })
})
