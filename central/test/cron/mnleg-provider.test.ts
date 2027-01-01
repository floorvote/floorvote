import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Minnesota from the Revisor's Bill Status API at the main seam: recorded
// records in, with the network stubbed at fetch, and central's bill API and
// the notifications queued for tenants out.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 9) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { mnleg } from '../../src/providers/mnleg'
import { PASSES_PER_ROUND, READS_PER_PASS } from '../../src/providers/mnleg/mirror'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { searchAnswer, searchForm, statusRecords, textPage } from '../helpers/mnlegSite'
import { mainSeam, resetCentral } from '../helpers/mainSeam'

const FORM = 'https://www.revisor.mn.gov/bills/status_search.php?'
const SEARCH = 'https://www.revisor.mn.gov/bills/status_result.php?'
const RECORD = /^https:\/\/api\.revisor\.mn\.gov\/bills\/v1\/94\/(\d+)\/(\d)\/([A-Z]+)\/(\d+)\/$/
const SMALL = '2026/SF/5211'

/** The regular session's records, by name. */
let site: Record<string, string>
/** What the search finds a chamber did, as "House 2026-12-22". */
let acted: Record<string, string[]>
let form: string
/** Answers in place of the site's, by a part of the address. */
let instead: Record<string, () => Response>
let read: string[]
let searches: URLSearchParams[]

const seam = mainSeam(mnleg, { tenantId: 'mnteam' })
const { makeRun, queuedIds, sentToTenant, getJson, sync, syncAndIngest } = seam
const claim = () => seam.claim('MN')
const bill = async (number: string) => getJson(`/bills/${toLegacyHandle(await seam.billIdOf(number))}`)

function search(q: URLSearchParams): string[] {
  expect(q.get('format')).toBe('xml')
  if (q.get('search') === 'advanced') {
    const [m, d, y] = q.get('fromDate')!.split('/')
    expect(q.get('toDate')).toBe(q.get('fromDate'))
    return acted[`${q.get('body')} ${y}-${m}-${d}`] ?? []
  }
  const [from, to] = q.get('bill')!.split('-').map(Number)
  const type = `${q.get('location')![0]}${{ bill: 'F', resolution: 'R', concurrent: 'C' }[q.get('bill_type')!]}`
  return Object.keys(site).filter(n => n.split('/')[1] === type && Number(n.split('/')[2]) >= from && Number(n.split('/')[2]) <= to)
    .sort((a, b) => Number(b.split('/')[2]) - Number(a.split('/')[2])).slice(0, 500)
}

function answer(url: string): Response {
  const broken = Object.keys(instead).find(k => url.includes(k))
  if (broken) return instead[broken]()
  if (url.startsWith(FORM)) return new Response(form)
  if (url.startsWith(SEARCH)) {
    const q = new URLSearchParams(url.slice(SEARCH.length))
    searches.push(q)
    return new Response(searchAnswer(q.get('session') === '0942025' ? search(q) : []))
  }
  const [, year, , type, number] = RECORD.exec(url) ?? []
  if (number) {
    const name = `${year}/${type}/${number}`
    read.push(name)
    return site[name] ? new Response(site[name]) : new Response('Not Found', { status: 404 })
  }
  if (/\/versions\//.test(url)) return new Response(textPage, { headers: { 'content-type': 'text/html; charset=utf-8' } })
  throw new Error(`no network in this test: ${url}`)
}

/** SF 5211's record as another bill's. */
const copy = (number: number) => site[SMALL].replaceAll('5211', String(number))
/** Senate files 1 to `count`, for a session of any size. */
function addBills(count: number) {
  for (let i = 1; i <= count; i++) site[`2026/SF/${i}`] = copy(i)
}
/** SF 5211 with one more action. */
function act(text: string, date: string) {
  const line = `<ACTION>\n <ACTION_NUMBER>9</ACTION_NUMBER>\n <ACTION_TEXT>${text}</ACTION_TEXT>\n <ACTION_DATE>${date} 00:00:00</ACTION_DATE>\n </ACTION>`
  site[SMALL] = site[SMALL].replace(/<\/SENATE>\s*<\/ACTIONS>/, `${line}\n </SENATE>\n </ACTIONS>`)
}
/** One more hour, in the same day. */
const passes = async (n: number) => { for (let i = 0; i < n; i++) await sync() }

beforeEach(async () => {
  await resetCentral('2026-12-22T14:00:00Z')
  site = statusRecords()
  acted = {}
  form = searchForm({ '0952027': '95th Legislature, 2027-2028', '0942025': '94th Legislature, 2025-2026', '0932023': '93rd Legislature, 2023-2024' })
  instead = {}
  read = []
  searches = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => answer(String(input instanceof Request ? input.url : input)))
  await seam.addTenant('MN', ['trafficking'])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Minnesota from the Revisor', () => {
  it('stays on the default provider until Minnesota is claimed', async () => {
    expect(await sync()).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('serves a bill with its text, votes, and law, and tells the instances whose keywords it matches', async () => {
    expect((await claim()).status).toBe(200)
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toHaveLength(Object.keys(site).length)
    const b = await bill('HF129')
    expect(b).toMatchObject({
      number: 'HF129', state: 'MN', status: 'Became Law', statusStage: 'enacted', billType: 'B', lastActionDate: '2025-04-30',
      stateUrl: 'https://www.revisor.mn.gov/bills/94/2025/0/HF/129/',
    })
    expect(b.textR2Key).toMatch(/\.html$/)
    expect(b.extras.fields.map((f: any) => [f.key, f.value])).toEqual([['act', 'Chapter 12 of 2025'], ['effective', '2025-08-01']])
    expect(sentToTenant(run).filter((m: any) => !m.stubOnly).map((m: any) => m.billId)).toContain(toLegacyHandle(await seam.billIdOf('HF129')))
  })

  it('takes the regular session and its special ones, and leaves the next', async () => {
    form = searchForm({ '0952027': '95th Legislature, 2027-2028', '0942025': '94th Legislature, 2025-2026', '1942025': '94th Legislature, 2025 1st Special Session' })
    await claim()
    const reports = await sync()
    expect(new Set(searches.map(q => q.get('session')))).toEqual(new Set(['0942025', '1942025']))
    expect(reports.map(r => r.sessionName).sort()).toEqual(['2025-2026 Regular Session', '94th Legislature, 2025 1st Special Session'])
  })

  it('takes a new bill, and one numbered below the last that comes late', async () => {
    await claim()
    await syncAndIngest()
    site['2026/SF/5212'] = copy(5212)
    site['2026/SF/7'] = copy(7)
    acted['Senate 2026-12-22'] = ['2026/SF/7']
    const { run } = await syncAndIngest()
    expect(queuedIds(run).sort()).toEqual([await seam.billIdOf('SF5212'), await seam.billIdOf('SF7')].sort())
  })

  it('reads a bill again when a chamber acts on it, and tells core only of that one', async () => {
    addBills(PASSES_PER_ROUND)
    await claim()
    await syncAndIngest()
    act('Second reading', '2026-12-21')
    acted['Senate 2026-12-21'] = [SMALL]
    read = []
    const run = makeRun()
    await sync(run)
    expect(read[0]).toBe(SMALL)
    // The rest are its turn of the session, and none has changed.
    expect(read).toHaveLength(1 + 2)
    expect(queuedIds(run)).toEqual([await seam.billIdOf('SF5211')])
  })

  it('finds a change the search doesn\'t, in turn', async () => {
    await claim()
    await syncAndIngest()
    site[SMALL] = site[SMALL].replace(/<DESCRIPTION>[^<]*</, '<DESCRIPTION>A better description.<')
    const queued: number[] = []
    for (let i = 0; i < Object.keys(site).length; i++) queued.push(...queuedIds((await syncAndIngest()).run))
    expect(queued).toEqual([await seam.billIdOf('SF5211')])
  })

  it('looks for the actions of the days since the last pass', async () => {
    await claim()
    await syncAndIngest()
    const days = () => [...new Set(searches.filter(q => q.get('search') === 'advanced').map(q => q.get('fromDate')))]
    searches = []
    await sync()
    expect(days()).toEqual(['12/22/2026', '12/21/2026', '12/20/2026', '12/19/2026'])
    vi.setSystemTime(new Date('2026-12-30T14:00:00Z'))
    searches = []
    await sync()
    expect(days()).toHaveLength(10)
    expect(days().at(-1)).toBe('12/21/2026')
  })

  it('reads a session too long for one pass over several, and hands over its bills once it has them all', async () => {
    addBills(READS_PER_PASS)
    const all = Object.keys(site).length
    await claim()
    expect((await sync())[0].records).toBe(0)
    expect(read).toHaveLength(READS_PER_PASS)
    expect((await sync())[0].records).toBe(all)
    expect(new Set(read).size).toBe(all)
    expect(read).toHaveLength(all)
  })

  it('has nothing until the session\'s first bills', async () => {
    vi.setSystemTime(new Date('2027-01-05T14:00:00Z'))
    await claim()
    expect((await sync()).map(r => [r.sessionName, r.records])).toEqual([['2027-2028 Regular Session', 0]])
  })
})

describe('Minnesota fails closed', () => {
  const NOT_XML = () => new Response('<!DOCTYPE html><html><body>Down for maintenance<br></body></html>')
  it.each([
    ['the search is an error', () => { instead['status_result.php'] = () => new Response('Error', { status: 500 }) }, /HTTP 500/],
    ['the search is another page', () => { instead['status_result.php'] = NOT_XML }, /./],
    ['the search answers another document', () => { instead['status_result.php'] = () => new Response('<ERROR>busy</ERROR>') }, /answered <ERROR>/],
    ['the search names a bill in another form', () => { instead['fromDate'] = () => new Response('<SEARCH_RESULTS><BILL_RESULT><STATUS_XML_URI>api.revisor.mn.gov/bills/v2/HF129</STATUS_XML_URI></BILL_RESULT></SEARCH_RESULTS>') }, /named a bill this can't read/],
    ['a record is an error', () => { instead['v1/94/2025/0/HF/129/'] = () => new Response('Not Found', { status: 404 }) }, /HTTP 404/],
    ['a record is cut short', () => { site['2025/HF/129'] = site['2025/HF/129'].slice(0, 5000) }, /./],
    ['a record is another bill\'s', () => { site['2025/HF/129'] = site['2025/HF/13'] }, /holds 94\/2025\/0\/HF\/13/],
  ] as [string, () => void, RegExp][])('changes nothing when %s', async (_what, breakIt, message) => {
    await claim()
    await syncAndIngest()
    const before = await bill('HF129')
    // An action, so that the pass reads the bill again.
    acted['House 2026-12-22'] = ['2025/HF/129']
    breakIt()
    const run = makeRun()
    await expect(sync(run)).rejects.toThrow(message)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HF129')).toEqual(before)
  })

  it('takes nothing from a search form that lists no sessions', async () => {
    form = '<html>Down for maintenance</html>'
    await claim()
    await expect(sync()).rejects.toThrow(/lists no sessions/)
  })

  it('keeps what it read before a record it can\'t, and hands it over once it can', async () => {
    await claim()
    await syncAndIngest()
    site['2026/SF/5212'] = copy(5212)
    site['2026/SF/5213'] = '<BILL>'
    await expect(sync()).rejects.toThrow()
    site['2026/SF/5213'] = copy(5213)
    const { run } = await syncAndIngest()
    expect(queuedIds(run).sort()).toEqual([await seam.billIdOf('SF5212'), await seam.billIdOf('SF5213')].sort())
  })

  it('leaves a bill the search no longer names as it was', async () => {
    await claim()
    await syncAndIngest()
    const before = await bill('SF5211')
    delete site[SMALL]
    instead['v1/94/2026/0/SF/5211/'] = () => new Response(statusRecords()[SMALL])
    await passes(2)
    expect(await bill('SF5211')).toEqual(before)
  })
})
