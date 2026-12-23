import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Washington from the Legislature's web services at the main seam: recorded
// rows in, with the network stubbed at fetch, and central's bill API, its
// calendar, and the notifications queued for tenants out.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 9) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import * as schema from '../../src/db/schema'
import { runBodyEventSync } from '../../src/cron/body-events'
import { waleg } from '../../src/providers/waleg'
import { MOST_READ_ONE_BY_ONE } from '../../src/providers/waleg/pass'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { answerFrom, field, siteRows, textPage, type SiteRows } from '../helpers/walegSite'
import { mainSeam, resetCentral } from '../helpers/mainSeam'

let rows: SiteRows
/** Answers in place of the services', by a part of the address. */
let instead: Record<string, () => Response>
let asked: string[]

const seam = mainSeam(waleg, { tenantId: 'wateam' })
const { makeRun, queuedIds, sentToTenant, getJson, sync, syncAndIngest } = seam
const claim = () => seam.claim('WA')
const bill = async (number: string) => getJson(`/bills/${toLegacyHandle(await seam.billIdOf(number))}`)
const askedFor = (operation: string) => asked.filter(u => u.includes(`/${operation}?`))

function answer(address: string): Response {
  asked.push(address)
  const broken = Object.keys(instead).find(k => address.includes(k))
  if (broken) return instead[broken]()
  const url = new URL(address)
  if (url.host === 'lawfilesext.leg.wa.gov') return new Response(textPage, { headers: { 'content-type': 'text/html' } })
  const xml = url.host === 'wslwebservices.leg.wa.gov' ? answerFrom(rows, url) : null
  if (xml === null) throw new Error(`no network in this test: ${address}`)
  return new Response(xml, { headers: { 'content-type': 'text/xml; charset=utf-8' } })
}

/** HB 1000's rows of one kind, as another prefiled bill's. */
function addPrefiled(number: number) {
  const as = (r: string) => r.replaceAll('HB 1000', `HB ${number}`).replace('<BillNumber>1000<', `<BillNumber>${number}<`)
  rows.Legislation.push(as(rows.Legislation.find(r => field(r, 'BillId') === 'HB 1000')!))
  rows.LegislativeStatus.push(as(rows.LegislativeStatus.find(r => field(r, 'BillId') === 'HB 1000')!).replace(/<ActionDate>[^<]*/, '<ActionDate>2026-12-22T00:00:00'))
}
/** The bill's status changes, as the listing and the history give it. */
function act(billId: string, status: string, line: string, date: string) {
  const at = rows.Legislation.findIndex(r => field(r, 'BillId') === billId)
  rows.Legislation[at] = rows.Legislation[at].replace(/<HistoryLine>[^<]*/, `<HistoryLine>${line}`).replace(/<ActionDate>[^<]*/, `<ActionDate>${date}T00:00:00`).replace(/<Status>[^<]*/, `<Status>${status}`)
  const like = rows.LegislativeStatus.find(r => field(r, 'BillId') === billId)!
  rows.LegislativeStatus.push(like.replace(/<HistoryLine>[^<]*/, `<HistoryLine>${line}`).replace(/<ActionDate>[^<]*/, `<ActionDate>${date}T00:00:00`))
}
/** An agenda item for a bill at one of the recorded meetings. */
function schedule(agendaId: string, billId: string, biennium = '2027-28') {
  rows.CommitteeMeetingItem.push(`  <CommitteeMeetingItem>
    <AgendaId>${agendaId}</AgendaId>
    <HearingType>Public</HearingType>
    <HearingTypeDescription>Public Hearing</HearingTypeDescription>
    <BillId>${billId}</BillId>
    <ItemDescription>A bill.</ItemDescription>
    <Order>9</Order>
    <Biennium>${biennium}</Biennium>
    <SortOrderString>9</SortOrderString>
  </CommitteeMeetingItem>`)
}

beforeEach(async () => {
  await resetCentral('2026-12-23T14:00:00Z')
  rows = siteRows()
  instead = {}
  asked = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => answer(String(input instanceof Request ? input.url : input)))
  await seam.addTenant('WA', ['tenants'])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Washington from its web services', () => {
  it('stays on the default provider until Washington is claimed', async () => {
    expect(await sync()).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('serves a bill with its text, votes, and law, and tells the instances whose keywords it matches', async () => {
    expect((await claim()).status).toBe(200)
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toHaveLength(8)
    const b = await bill('HB1217')
    expect(b).toMatchObject({
      number: 'HB1217', state: 'WA', status: 'Became Law', statusStage: 'enacted', billType: 'B', lastActionDate: '2025-05-07',
      stateUrl: 'https://app.leg.wa.gov/billsummary?BillNumber=1217&Year=2025&Initiative=false',
    })
    expect(b.textR2Key).toMatch(/\.html$/)
    expect(b.extras.fields.map((f: any) => [f.key, f.value])).toEqual([['act', 'Chapter 209, Laws of 2025'], ['effective', '2025-05-07'], ['fiscalNote', 'State and local']])
    expect(sentToTenant(run).filter((m: any) => !m.stubOnly).map((m: any) => m.billId)).toContain(toLegacyHandle(await seam.billIdOf('HB1217')))
  })

  it('takes the next biennium from the December before it, and leaves the last once the next begins', async () => {
    await claim()
    expect((await sync()).map(r => [r.sessionName, r.records])).toEqual([['2025-2026 Regular Session', 7], ['2027-2028 Regular Session', 1]])
    vi.setSystemTime(new Date('2027-01-04T14:00:00Z'))
    expect((await sync()).map(r => r.sessionName)).toEqual(['2027-2028 Regular Session'])
  })

  it('has nothing of a biennium until its first bill is filed', async () => {
    rows.Legislation = rows.Legislation.filter(r => field(r, 'Biennium') === '2025-26')
    rows.LegislativeStatus = rows.LegislativeStatus.filter(r => field(r, 'BillId') !== 'HB 1000')
    await claim()
    expect((await sync()).map(r => r.records)).toEqual([7, 0])
  })

  it('asks for the whole biennium once a day', async () => {
    await claim()
    await syncAndIngest()
    asked = []
    expect(queuedIds((await syncAndIngest()).run)).toEqual([])
    expect(askedFor('GetLegislationIntroducedSince')).toEqual([])
    expect(askedFor('GetLegislation')).toEqual([])
    vi.setSystemTime(new Date('2026-12-24T14:00:00Z'))
    await syncAndIngest()
    expect(askedFor('GetLegislationIntroducedSince')).toHaveLength(2)
  })

  it('reads again only a bill with a new history line, and takes a new bill', async () => {
    await claim()
    await syncAndIngest()
    addPrefiled(1001)
    act('HB 1000', 'H Housing', 'First reading, referred to Housing.', '2026-12-23')
    asked = []
    const { run } = await syncAndIngest()
    expect(askedFor('GetLegislation').map(u => new URL(u).searchParams.get('billNumber')).sort()).toEqual(['1000', '1001'])
    expect(queuedIds(run).sort()).toEqual([await seam.billIdOf('HB1000'), await seam.billIdOf('HB1001')].sort())
    expect(await bill('HB1000')).toMatchObject({ status: 'In First Chamber Committee', lastActionDate: '2026-12-23' })
  })

  it('reads a bill again when its text is posted after it was filed', async () => {
    const texts = rows.LegislativeDocument
    rows.LegislativeDocument = texts.filter(r => field(r, 'BillId') !== 'HB 1000')
    await claim()
    await syncAndIngest()
    expect((await bill('HB1000')).textR2Key).toBeNull()
    rows.LegislativeDocument = texts
    expect(queuedIds((await syncAndIngest()).run)).toEqual([await seam.billIdOf('HB1000')])
    expect((await bill('HB1000')).textR2Key).toMatch(/\.html$/)
  })

  it('reads a bill again when it is put on an agenda, and when it is taken off', async () => {
    await claim()
    await syncAndIngest()
    schedule('34329', 'HB 1000')
    const revise = (when: string) => { rows.CommitteeMeeting = rows.CommitteeMeeting.map(r => (field(r, 'AgendaId') === '34329' ? r.replace(/<RevisedDate>[^<]*/, `<RevisedDate>${when}`) : r)) }
    revise('2026-12-23T09:00:00')
    expect(queuedIds((await syncAndIngest()).run)).toEqual([await seam.billIdOf('HB1000')])
    rows.CommitteeMeetingItem.pop()
    revise('2026-12-23T10:00:00')
    expect(queuedIds((await syncAndIngest()).run)).toEqual([await seam.billIdOf('HB1000')])
    // With nothing revised, no agenda is asked for twice in a day.
    asked = []
    await sync()
    expect(askedFor('GetCommitteeMeetingItems')).toEqual([])
  })

  it('reads the whole biennium when too many bills changed to ask for each', async () => {
    await claim()
    await syncAndIngest()
    for (let i = 0; i <= MOST_READ_ONE_BY_ONE; i++) addPrefiled(1001 + i)
    asked = []
    const run = makeRun()
    await sync(run)
    expect(askedFor('GetLegislation')).toEqual([])
    expect(queuedIds(run)).toHaveLength(MOST_READ_ONE_BY_ONE + 1)
  })

  it('gives the Legislature\'s calendar its meetings, with their bills', async () => {
    schedule('34329', 'HB 1000')
    await claim()
    await syncAndIngest()
    const db = drizzle(env.DB, { schema })
    await runBodyEventSync(waleg, makeRun().env as any, db)
    const events = await db.select().from(schema.bodyEvents).all()
    expect(events.map(e => [e.eventId, e.date, e.time, e.kind]).sort()).toEqual([['34329', '2027-01-07', '10:00', 'hearing'], ['34348', '2027-01-11', '09:00', 'markup']])
  })
})

describe('Washington fails closed', () => {
  const page = () => new Response('<!DOCTYPE html><html><body>Down for maintenance<br></body></html>')
  const error = () => new Response('Error', { status: 500 })
  it.each([
    ['the history lines are an error', () => { instead['StatusChangesByDateRange'] = error }, /HTTP 500/],
    ['the history lines are another page', () => { instead['StatusChangesByDateRange'] = page }, /something other than a list of LegislativeStatus/],
    ['the texts are another page', () => { instead['GetAllDocumentsByClass'] = page }, /something other than a list of LegislativeDocument/],
    ['the meetings are an error', () => { instead['GetCommitteeMeetings'] = error }, /HTTP 500/],
    ['a bill\'s listing is cut short', () => { instead['GetLegislation?'] = () => new Response('<ArrayOfLegislation>\n  <Legislation>\n    <Biennium>2027-28</Biennium>') }, /something other than a list of Legislation/],
    ['a listing leaves out a field', () => { rows.Legislation = rows.Legislation.map(r => r.replace(/<Active>.*<\/Active>/, '')) }, /Legislation with no Active/],
    ['a listing has a bill this can\'t read', () => { instead['GetLegislation?'] = () => new Response(`<ArrayOfLegislation>${rows.Legislation.find(r => field(r, 'BillId') === 'HB 1000')!.replace('<BillId>HB 1000<', '<BillId>H.B. No. 1000<')}</ArrayOfLegislation>`) }, /a measure this can't read/],
    ['a date is in another form', () => { rows.LegislativeStatus = rows.LegislativeStatus.map(r => r.replace(/<ActionDate>[^<]*/, '<ActionDate>12/23/2026')); instead['StatusChangesByDateRange'] = () => new Response(answerFrom(rows, new URL('https://x/LegislationService.asmx/GetLegislativeStatusChangesByBillNumber?biennium=2027-28&billNumber=1000'))!) }, /a date this can't read/],
  ] as [string, () => void, RegExp][])('changes nothing when %s', async (_what, breakIt, message) => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB1000')
    act('HB 1000', 'H Housing', 'First reading, referred to Housing.', '2026-12-23')
    breakIt()
    const run = makeRun()
    await expect(sync(run)).rejects.toThrow(message)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HB1000')).toEqual(before)
  })

  it('finds a change again after a pass that failed on it', async () => {
    await claim()
    await syncAndIngest()
    act('HB 1000', 'H Housing', 'First reading, referred to Housing.', '2026-12-23')
    instead['GetLegislation?'] = error
    await expect(sync()).rejects.toThrow(/HTTP 500/)
    instead = {}
    expect(queuedIds((await syncAndIngest()).run)).toEqual([await seam.billIdOf('HB1000')])
  })

  it('leaves a bill the services no longer list as it was', async () => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB1000')
    rows.Legislation = rows.Legislation.filter(r => field(r, 'BillId') !== 'HB 1000')
    vi.setSystemTime(new Date('2026-12-24T14:00:00Z'))
    await sync()
    expect(await bill('HB1000')).toEqual(before)
  })
})
