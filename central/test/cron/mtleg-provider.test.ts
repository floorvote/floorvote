import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Montana from the Legislature's APIs at the main seam: recorded rows in, with
// the network stubbed at fetch, and central's bill API and the notifications
// queued for tenants out.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 9) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { mtleg } from '../../src/providers/mtleg'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { billRow, lists, type Row, type Sample } from '../helpers/mtlegApi'
import { mainSeam, resetCentral } from '../helpers/mainSeam'

const API = 'https://api-public.legmt.gov/'
const PDF = '%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'

/** What the APIs have for the 2025 session. The 2027 session has no numbered bills. */
let api: Sample
/** Answers in place of the APIs', by the end of the path before its query. */
let instead: Record<string, () => Response>
let calls: { path: string; body: any }[]

const seam = mainSeam(mtleg, { tenantId: 'mtteam' })
const { makeRun, queuedIds, sentToTenant, getJson, sync, syncAndIngest } = seam
const claim = () => seam.claim('MT')
const bill = async (number: string) => getJson(`/bills/${toLegacyHandle(await seam.billIdOf(number))}`)
const asked = (end: string) => calls.filter(c => c.path.split('?')[0].endsWith(end))

function answer(path: string, body: any): Response {
  const [name, query = ''] = path.split('?')
  const q = new URLSearchParams(query)
  const end = Object.keys(instead).find(k => name.endsWith(k))
  if (end) return instead[end]()
  const page = (rows: Row[]) => {
    const [limit, offset] = [Number(q.get('limit')), Number(q.get('offset'))]
    return Response.json({ content: rows.slice(limit * offset, limit * (offset + 1)), totalElements: rows.length })
  }
  const inSession = (rows: Row[]) => Response.json(q.get('sessionId') === '2' ? rows : [])
  const ofBill = (rows: Row[]) => Response.json(q.get('billId') === '1' ? rows : [])
  switch (name) {
    case 'legislators/v1/sessions': return Response.json(api.sessions)
    case 'bills/v1/bills/search': return page(body.sessionIds[0] === 2 ? api.bills : [])
    case 'bills/v1/billCosponsors/search': return page(api.cosponsors.filter(c => body.billIds.includes(c.bill.id)))
    case 'legislators/v1/legislators/findBySessionId': return inSession(api.legislators)
    case 'committees/v1/standingCommittees/findBySessionId': return inSession(api.committees)
    case 'committees/v1/standingCommitteeMeetingBillHearings/findBySessionIdAndMeetingTimeGreaterThanEqual':
      return inSession(api.hearings.filter(h => h.committeeMeeting.meetingTime >= q.get('effectiveDateTime')!))
    case 'committees/v1/standingCommitteeMeetingBillHearings/findByBillId': return Response.json(api.hearings.filter(h => String(h.billId) === q.get('billId')))
    case 'bills/v1/votes/findByBillId': return ofBill(api.votes)
    case 'committees/v1/executiveActions/findByBillId': return ofBill(api.committeeVotes)
    case 'docs/v1/documents/getBillVersions': return Response.json(q.get('billType') === 'HB' && q.get('billNumber') === '135' ? api.versions : [])
    case 'docs/v1/documents/getContent': return new Response(PDF, { headers: { 'content-type': 'application/octet-stream' } })
  }
  throw new Error(`no network in this test: ${path}`)
}

beforeEach(async () => {
  await resetCentral('2025-03-19T14:00:00Z')
  api = lists()
  // Only HB 135's votes were recorded.
  for (const b of api.bills) if (b.id !== 1) for (const s of b.draft.billStatuses) s.vote = s.executiveActionId = null
  instead = {}
  calls = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith(API)) throw new Error(`no network in this test: ${url}`)
    const path = url.slice(API.length)
    const body = init?.body ? JSON.parse(String(init.body)) : null
    calls.push({ path, body })
    return answer(path, body)
  })
  await seam.addTenant('MT', ['real estate'])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Montana from the Legislature', () => {
  it('stays on the default provider until Montana is claimed', async () => {
    expect(await sync()).toEqual([])
    expect(calls).toEqual([])
  })

  it('syncs this year\'s session', async () => {
    expect((await claim()).status).toBe(200)
    expect((await sync()).map(r => [r.sessionName, r.records])).toEqual([['2025 Regular Session', 6]])
  })

  it('takes next year\'s session, and asks for nothing more when it has no bills', async () => {
    vi.setSystemTime(new Date('2026-12-22T14:00:00Z'))
    await claim()
    expect((await sync()).map(r => [r.sessionName, r.records])).toEqual([['2027 Regular Session', 0]])
    expect(asked('bills/search')).toHaveLength(1)
    expect(asked('billCosponsors/search')).toEqual([])
  })

  it('serves a bill with its text, votes, and hearings, and tells the instances whose keywords it matches', async () => {
    await claim()
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toHaveLength(6)
    const b = await bill('HB135')
    expect(b).toMatchObject({
      number: 'HB135', state: 'MT', status: 'Became Law', statusStage: 'enacted', billType: 'B', lastAction: 'Chapter Number Assigned', lastActionDate: '2025-04-18',
      stateUrl: 'https://bills.legmt.gov/#/laws/bill/2/LC0196?open_tab=sum',
    })
    expect(b.textR2Key).toMatch(/\.pdf$/)
    expect(b.extras.fields.map((f: any) => [f.key, f.value])).toEqual([['chapter', '193'], ['draft', 'LC0196']])
    expect(sentToTenant(run).filter((m: any) => !m.stubOnly).map((m: any) => m.billId)).toContain(toLegacyHandle(await seam.billIdOf('HB135')))
  })

  it('asks for a bill\'s votes and hearings only when its statuses have some', async () => {
    await claim()
    await syncAndIngest()
    expect(asked('votes/findByBillId').map(c => c.path)).toEqual(['bills/v1/votes/findByBillId?billId=1'])
    expect(asked('executiveActions/findByBillId')).toHaveLength(1)
  })

  it('ingests only the bill whose hearing moved', async () => {
    await claim()
    await syncAndIngest()
    api.hearings.find(h => h.billId === 1 && h.committeeMeeting.meetingTime.startsWith('2025-03-20'))!.committeeMeeting.location = 'Room 405'
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toEqual([await seam.billIdOf('HB135')])
  })

  it('reads every page', async () => {
    const filler = Array.from({ length: 300 }, (_, i) => ({ ...billRow(api, 'HR1'), id: 90000 + i, billNumber: 1000 + i }))
    api.bills = [...filler, ...api.bills]
    await claim()
    expect((await sync())[0].records).toBe(306)
    expect(asked('bills/search').map(c => c.path)).toEqual(['bills/v1/bills/search?limit=250&offset=0&sort=id', 'bills/v1/bills/search?limit=250&offset=1&sort=id'])
  })
})

describe('Montana fails closed', () => {
  it.each([
    ['a list is an error', () => { instead['standingCommittees/findBySessionId'] = () => new Response('Down', { status: 404 }) }, /HTTP 404/],
    ['a page is a web page', () => { instead['bills/search'] = () => new Response('<html>Down for maintenance</html>') }, /not JSON/],
    ['a page is an error in JSON', () => { instead['bills/search'] = () => Response.json({ message: 'Too many requests' }) }, /not a page of rows/],
    ['a search gives fewer rows than it has', () => { instead['bills/search'] = () => Response.json({ content: api.bills.slice(1), totalElements: api.bills.length }) }, /gave 5 rows of 6/],
    ['a list is an object', () => { instead['legislators/findBySessionId'] = () => Response.json({}) }, /not a list/],
    ['a bill has no statuses', () => { billRow(api, 'HB3').draft.billStatuses = [] }, /without an id, type, number, title, or status/],
    ['the session is gone', () => { api.sessions = api.sessions.slice(1) }, /no longer lists session 20251/],
  ] as [string, () => void, RegExp][])('changes nothing when %s', async (_what, breakIt, message) => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB135')
    breakIt()
    const run = makeRun()
    await expect(sync(run)).rejects.toThrow(message)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HB135')).toEqual(before)
  })

  it('leaves a bill the API no longer lists as it was', async () => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB3')
    api.bills = api.bills.filter(b => b.billNumber !== 3 || b.billType.code !== 'HB')
    const run = makeRun()
    await sync(run)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HB3')).toEqual(before)
  })
})
