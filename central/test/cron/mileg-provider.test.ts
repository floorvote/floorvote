import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Michigan from the Legislature's website at the main seam: recorded files in,
// with the network stubbed at fetch, and central's bill API and the
// notifications queued for tenants out.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 9) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { mileg } from '../../src/providers/mileg'
import { READS_PER_PASS } from '../../src/providers/mileg/mirror'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { analysesAnswer, documentsAnswer, listing, statusFiles, type Listed } from '../helpers/milegSite'
import { mainSeam, resetCentral } from '../helpers/mainSeam'

const SITE = 'https://legislature.mi.gov/'
const FOLDER = /^documents\/2025-2026\/status\/(House|Senate)\/xml\/(.*)$/
const PDF = '%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'
const PAGE = '<html><head><meta http-equiv=Content-Type content=\"text/html; charset=windows-1252\"></head><body><p>In <span class=FormattedStrike>2019</span> <span class=FormattedNew>2030</span></p></body></html>'
const NOTHING = '<?xml version="1.0" encoding="utf-8"?>\n<string xmlns="http://www.legislature.mi.gov/LITWebServices/" />'

/** The site's status files, by name. */
let site: Record<string, Listed>
/** Answers in place of the site's, by the end of the path. */
let instead: Record<string, () => Response>
let calls: { path: string; body: URLSearchParams | null }[]

const seam = mainSeam(mileg, { tenantId: 'miteam' })
const { makeRun, queuedIds, sentToTenant, getJson, sync, syncAndIngest } = seam
const claim = () => seam.claim('MI')
const bill = async (number: string) => getJson(`/bills/${toLegacyHandle(await seam.billIdOf(number))}`)
const filesRead = () => calls.flatMap(c => FOLDER.exec(c.path)?.[2] || []).map(f => f.replace('.xml', ''))

function answer(path: string, body: URLSearchParams | null): Response {
  const end = Object.keys(instead).find(k => path.endsWith(k))
  if (end) return instead[end]()
  const [, chamber, file] = FOLDER.exec(path) ?? []
  if (chamber && !file) return new Response(listing(chamber, Object.fromEntries(Object.entries(site).filter(([n]) => n[5] === chamber[0]))))
  if (file) {
    const found = site[file.replace('.xml', '')]
    return found ? new Response(found.xml) : new Response('Not Found', { status: 404 })
  }
  const of4002 = body?.get('BillType') === 'HB' && body.get('BillNumber') === '4002' && body.get('BillYear') === '2025'
  if (path === 'litwebservices/litwebservices.asmx/GetDocumentsForBill') return new Response(of4002 ? documentsAnswer : NOTHING)
  if (path === 'litwebservices/litwebservices.asmx/ListAnalysesForBillAsXml') return new Response(of4002 ? analysesAnswer : NOTHING)
  if (path.startsWith('documents/') && path.endsWith('.htm')) return new Response(PAGE, { headers: { 'content-type': 'text/html' } })
  if (path.startsWith('documents/') && path.endsWith('.pdf')) return new Response(PDF, { headers: { 'content-type': 'application/pdf' } })
  throw new Error(`no network in this test: ${path}`)
}

/** Copies of HJR C under other names, for a session of any size. */
function addResolutions(count: number) {
  const { xml, written } = site['2025-HJR-C']
  for (let i = 1; i <= count; i++) {
    const name = `2025-HR-${String(i).padStart(4, '0')}`
    site[name] = { xml: xml.replaceAll('2025-HJR-C', name), written }
  }
}

beforeEach(async () => {
  await resetCentral('2026-12-22T14:00:00Z')
  site = Object.fromEntries(Object.entries(statusFiles()).map(([name, xml]) => [name, { xml, written: '9/18/2025  8:31 AM' }]))
  instead = {}
  calls = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith(SITE)) throw new Error(`no network in this test: ${url}`)
    const path = url.slice(SITE.length)
    const body = init?.body ? new URLSearchParams(String(init.body)) : null
    calls.push({ path, body })
    return answer(path, body)
  })
  await seam.addTenant('MI', ['sick time'])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Michigan from the Legislature', () => {
  it('stays on the default provider until Michigan is claimed', async () => {
    expect(await sync()).toEqual([])
    expect(calls).toEqual([])
  })

  it('stores the PDF of a version that has no web page', async () => {
    instead['.htm'] = () => new Response('Not Found', { status: 404 })
    await claim()
    await syncAndIngest()
    expect((await bill('HB4002')).textR2Key).toMatch(/\.pdf$/)
  })

  it('serves a bill with its text, votes, and act, and tells the instances whose keywords it matches', async () => {
    expect((await claim()).status).toBe(200)
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toHaveLength(6)
    const b = await bill('HB4002')
    expect(b).toMatchObject({
      number: 'HB4002', state: 'MI', status: 'Became Law', statusStage: 'enacted', billType: 'B', lastActionDate: '2025-02-25',
      stateUrl: 'https://legislature.mi.gov/Bills/Bill?ObjectName=2025-HB-4002',
    })
    expect(b.textR2Key).toMatch(/\.html$/)
    expect(await (await env.BILLS_BUCKET.get(b.textR2Key))!.text()).toContain('<strike class=FormattedStrike>2019</strike>')
    expect(b.extras.fields.map((f: any) => [f.key, f.value])).toEqual([['act', 'PA 2 of 2025'], ['effective', '2025-02-21']])
    expect(sentToTenant(run).filter((m: any) => !m.stubOnly).map((m: any) => m.billId)).toContain(toLegacyHandle(await seam.billIdOf('HB4002')))
  })

  it('reads each file once, and again only when its folder lists it as rewritten', async () => {
    await claim()
    await syncAndIngest()
    expect(filesRead().sort()).toEqual(Object.keys(site).sort())
    calls = []
    expect(queuedIds((await syncAndIngest()).run)).toEqual([])
    expect(filesRead()).toEqual([])

    site['2025-HJR-C'] = { xml: site['2025-HJR-C'].xml.replace('hunting; right to hunt', 'hunting; the right to hunt'), written: '12/22/2026  9:15 AM' }
    const { run } = await syncAndIngest()
    expect(filesRead()).toEqual(['2025-HJR-C'])
    expect(queuedIds(run)).toEqual([await seam.billIdOf('HJRC')])
    expect((await bill('HJRC')).title).toContain('the right to hunt')
  })

  it('queues nothing for a file rewritten as it was', async () => {
    await claim()
    await syncAndIngest()
    calls = []
    site['2025-HJR-C'].written = '12/22/2026  9:15 AM'
    expect(queuedIds((await syncAndIngest()).run)).toEqual([])
    expect(filesRead()).toEqual(['2025-HJR-C'])
  })

  it('takes a new bill', async () => {
    await claim()
    await syncAndIngest()
    addResolutions(1)
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toEqual([await seam.billIdOf('HR1')])
  })

  it('reads a session too long for one pass over several, and hands over its bills once it has them all', async () => {
    addResolutions(READS_PER_PASS)
    await claim()
    expect((await sync())[0].records).toBe(0)
    expect(filesRead()).toHaveLength(READS_PER_PASS)
    expect((await sync())[0].records).toBe(READS_PER_PASS + 6)
    expect(new Set(filesRead()).size).toBe(READS_PER_PASS + 6)
    expect(filesRead()).toHaveLength(READS_PER_PASS + 6)
  })

  it('has nothing until the session\'s folders are there', async () => {
    vi.setSystemTime(new Date('2027-01-05T14:00:00Z'))
    instead = { 'status/House/xml/': () => new Response('Not Found', { status: 404 }), 'status/Senate/xml/': () => new Response('Not Found', { status: 404 }) }
    await claim()
    expect((await sync()).map(r => [r.sessionName, r.records])).toEqual([['2027-2028 Regular Session', 0]])
  })
})

describe('Michigan fails closed', () => {
  it.each([
    ['a folder is an error', () => { instead['House/xml/'] = () => new Response('Forbidden', { status: 403 }) }, /HTTP 403/],
    ['a folder is another page', () => { instead['House/xml/'] = () => new Response('<html>Down for maintenance</html>') }, /not a folder listing/],
    ['a folder lists a file in another form', () => { instead['House/xml/'] = () => new Response(listing('House', site).replace('9/18/2025  8:31 AM', 'yesterday')) }, /only \d+ with a date and size/],
    ['the folders are gone', () => { instead['House/xml/'] = instead['Senate/xml/'] = () => new Response('Not Found', { status: 404 }) }, /no longer lists any status files/],
    ['a rewritten file is cut short', () => { site['2025-HB-4002'] = { xml: site['2025-HB-4002'].xml.slice(0, 5000), written: '12/22/2026  9:15 AM' } }, /./],
    ['a rewritten file is another bill\'s', () => { site['2025-HB-4002'] = { xml: site['2025-SB-0166'].xml, written: '12/22/2026  9:15 AM' } }, /holds 2025-SB-0166/],
  ] as [string, () => void, RegExp][])('changes nothing when %s', async (_what, breakIt, message) => {
    await claim()
    await syncAndIngest()
    const before = await bill('HB4002')
    breakIt()
    const run = makeRun()
    await expect(sync(run)).rejects.toThrow(message)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HB4002')).toEqual(before)
  })

  it('keeps what it read before a file it can\'t, and hands it over once it can', async () => {
    await claim()
    await syncAndIngest()
    addResolutions(1)
    const good = site['2025-SB-0166'].xml
    site['2025-SB-0166'] = { xml: '<Bill>', written: '12/22/2026  9:15 AM' }
    await expect(sync()).rejects.toThrow()
    site['2025-SB-0166'].xml = good
    calls = []
    const { run } = await syncAndIngest()
    expect(filesRead()).toEqual(['2025-SB-0166'])
    expect(queuedIds(run)).toEqual([await seam.billIdOf('HR1')])
  })

  it('leaves a bill the folder no longer lists as it was', async () => {
    await claim()
    await syncAndIngest()
    const before = await bill('HJRC')
    delete site['2025-HJR-C']
    const run = makeRun()
    await sync(run)
    expect(queuedIds(run)).toEqual([])
    expect(await bill('HJRC')).toEqual(before)
  })
})
