import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Pennsylvania from the General Assembly's bill history export at the main
// seam: the recorded export in, with the network stubbed at fetch, and
// central's bill API and the notifications queued for tenants out.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { palegis } from '../../src/providers/palegis'
import { toLegacyHandle } from '../../src/lib/billHandle'
import { paDocument } from '../helpers/palegisDocument'
import { mainSeam, resetCentral } from '../helpers/mainSeam'
import { buildZip, serveZip } from '../helpers/govinfoZip'
import { exportOf, sample, zipOf } from '../helpers/palegisExport'

const FILE = 'https://www.palegis.us/data/file?documentType=BillHistoryData&session='
const PDF = '%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'

/** What the General Assembly serves, by session. One missing from it answers 404 with a web page, as the site does. */
let files: Record<string, () => Response>
/** What the address of a printed version's word processor file answers. */
let documents: () => Response
let calls: { method: string; url: string }[]

const serve = (xml: string) => () => serveZip(zipOf(xml), { headers: { 'content-type': 'application/xml;charset=UTF-8' }, contentLength: null }).response

const seam = mainSeam(palegis, { tenantId: 'pateam' })
const { makeRun, queuedIds, sentToTenant, getJson, sync, syncAndIngest } = seam
const claim = () => seam.claim('PA')
const bill = async (number: string) => getJson(`/bills/${toLegacyHandle(await seam.billIdOf(number))}`)

beforeEach(async () => {
  await resetCentral()
  files = { '2025_0': serve(sample) }
  documents = () => new Response(paDocument('<text:p>The fee is <text:span text:style-name="T1">ten</text:span> dollars.</text:p>'), { headers: { 'content-type': 'application/msword;charset=UTF-8' } })
  calls = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = init?.method ?? 'GET'
    calls.push({ method, url })
    if (url.startsWith(FILE)) {
      const file = files[url.slice(FILE.length)]
      if (!file) return new Response('<html>Page Not Found</html>', { status: 404, headers: { 'content-type': 'text/html' } })
      return method === 'HEAD' ? new Response(null) : file()
    }
    if (url.startsWith('https://www.palegis.us/legislation/bills/text/DOC/')) return documents()
    if (url.startsWith('https://www.palegis.us/legislation/bills/text/PDF/')) return new Response(PDF, { headers: { 'content-type': 'application/pdf;charset=UTF-8' } })
    throw new Error(`no network in this test: ${method} ${url}`)
  })
  await seam.addTenant('PA', ['capital budget', 'insurance'])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Pennsylvania from the General Assembly', () => {
  it('stays on the default provider until Pennsylvania is claimed', async () => {
    expect(await sync()).toEqual([])
    expect(calls).toEqual([])
  })

  it.each([
    ['answers with a page', () => new Response('<html>Not available</html>', { headers: { 'content-type': 'text/html;charset=UTF-8' } })],
    ['is an error', () => new Response('Error', { status: 500 })],
    ['is cut short', () => new Response(paDocument('<text:p>Text</text:p>').slice(0, 200), { headers: { 'content-type': 'application/msword' } })],
  ])('stores the PDF when the word processor file %s', async (_what, answer) => {
    documents = answer
    await claim()
    await syncAndIngest()
    expect((await bill('HB2401')).textR2Key).toMatch(/\.pdf$/)
  })

  it('syncs every bill from one file once claimed, with no key', async () => {
    expect((await claim()).status).toBe(200)
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toHaveLength(9)
    expect(calls.every(c => c.url.startsWith('https://www.palegis.us/'))).toBe(true)
    expect(calls.filter(c => c.method === 'GET' && c.url.startsWith(FILE))).toHaveLength(1)

    const act = await bill('HB2401')
    expect(act).toMatchObject({
      number: 'HB2401', state: 'PA', status: 'Approved by the Governor', statusStage: 'enacted', statusRank: 702, billType: 'B',
      lastAction: 'Act No. 22 of 2026', lastActionDate: '2026-07-12',
      stateUrl: 'https://www.palegis.us/legislation/bills/2025/hb2401',
    })
    expect(act.extras).toEqual({ providerName: 'Pennsylvania General Assembly', fields: [expect.objectContaining({ key: 'act', label: 'Act', value: 'Act 22 of 2026' })] })
    expect(act.sponsors.map((s: any) => [s.name, s.primary])).toEqual([['J. Harris', true], ['Green', false]])
    // Instances run AI only for a bill that arrives with a text hash.
    expect(act.textHash).toMatch(/^[0-9a-f]{64}$/)
    expect(act.textR2Key).toMatch(/\.html$/)
    expect(await (await env.BILLS_BUCKET.get(act.textR2Key))!.text()).toContain('<strike>ten</strike>')
    expect(act.supplements).toHaveLength(2)

    // One member and one committee, whichever bill names them.
    const other = await bill('HB2405')
    expect(other.sponsors[0].personId).toBe(act.sponsors[0].personId)
    expect(other.referrals[0].committeeId).toBe(act.referrals[0].committeeId)
    expect(other.texts.map((t: any) => t.note)).toEqual(['Printer\'s No. 3081', 'Printer\'s No. 3489'])

    const full = sentToTenant(run).filter((m: any) => !m.stubOnly).map((m: any) => m.billId)
    expect(full).toEqual(expect.arrayContaining([toLegacyHandle(await seam.billIdOf('HB2401')), toLegacyHandle(await seam.billIdOf('SB1439'))]))
  })

  it('stores each vote with its tally', async () => {
    await claim()
    await syncAndIngest()
    const rows = await env.DB.prepare('SELECT date, yea, nay, passed FROM roll_calls WHERE bill_id = ? ORDER BY date').bind(await seam.billIdOf('HB2405')).all()
    expect(rows.results).toEqual([
      { date: '2026-04-27', yea: 182, nay: 18, passed: 1 },
      { date: '2026-06-09', yea: 49, nay: 0, passed: 1 },
      { date: '2026-06-10', yea: 188, nay: 14, passed: 1 },
    ])
  })

  it('ingests only a bill that changed, and not one that only gained a journal note', async () => {
    await claim()
    await syncAndIngest()
    const action = (n: string, body: string) => `<action sequence="${n}" actionChamber="S">${body}</action>\n\t\t\t</actionHistory>`
    files['2025_0'] = serve(exportOf({
      SB1439: b => b.replace('</actionHistory>', action('07', '<verb>Third consideration and final passage,</verb><committee></committee><date>10/20/26</date><printersNumber>2015</printersNumber><rollCallVote>(49-1)</rollCallVote><fullAction>Third consideration and final passage, Oct. 20, 2026 (49-1)</fullAction>')),
      SR0002: b => b.replace('</actionHistory>', action('02', '<verb>(Remarks see Senate Journal Page</verb><committee></committee><date>10/20/26</date><printersNumber>0002</printersNumber><rollCallVote></rollCallVote><fullAction>(Remarks see Senate Journal Page 12), Jan. 7, 2025</fullAction>')),
    }))
    const { run } = await syncAndIngest()
    expect(queuedIds(run)).toEqual([await seam.billIdOf('SB1439')])
    expect(await bill('SB1439')).toMatchObject({ status: 'Passed the Senate', statusDate: '2026-10-20' })
  })

  it('keeps last session syncing through January, beside the new one', async () => {
    await claim()
    await syncAndIngest()
    vi.setSystemTime(new Date('2027-01-20T10:00:00Z'))
    const next = exportOf({ HB1866: null, HB1957: null, HB2089: null, HB2401: null, HB2405: null, HR0025: null, HR0453: null, SR0002: null })
      .replace('year="2025"', 'year="2027"').replace('id="20250', 'id="20270')
    files['2027_0'] = serve(next)
    expect((await sync()).map(r => [r.sessionName, r.records])).toEqual(expect.arrayContaining([['2025-2026 Regular Session', 9], ['2027-2028 Regular Session', 1]]))

    vi.setSystemTime(new Date('2027-02-01T10:00:00Z'))
    expect((await sync()).map(r => r.sessionName)).toEqual(['2027-2028 Regular Session'])
  })
})

describe('Pennsylvania fails closed', () => {
  const zip = zipOf(sample)
  it.each([
    ['an HTTP error', () => new Response('busy', { status: 503 })],
    ['a web page', () => new Response('<html>Down for maintenance</html>')],
    ['a zip cut off', () => new Response(zip.slice(0, zip.length - 40))],
    ['a zip with no XML', () => new Response(buildZip([{ name: 'readme.txt', data: 'hello' }]))],
    ['XML cut off', serve(sample.slice(0, 5000))],
    ['a file short of the bills it announces', serve(exportOf().replace('totalDocuments="9"', 'totalDocuments="10"'))],
    ['another session\'s file', serve(sample.replace('year="2025"', 'year="2023"'))],
    ['a bill listed twice', serve(exportOf({ SR0002: b => b + b }).replace('totalDocuments="9"', 'totalDocuments="10"'))],
    ['a bill without its sponsors', serve(exportOf({ SR0002: b => b.replace(/<sponsors>[\s\S]*<\/sponsors>/, '') }))],
    ['an action without its vote field', serve(exportOf({ SR0002: b => b.replace(/<rollCallVote>.*<\/rollCallVote>/, '') }))],
    ['a version without its link', serve(exportOf({ SR0002: b => b.replace(/ billTextPdfUrl="[^"]*"/, '') }))],
    ['a list under another name', serve(exportOf({ SR0002: b => b.replaceAll('actionHistory', 'actions') }))],
  ] as [string, () => Response][])('changes nothing when the file answers with %s', async (_what, answer) => {
    await claim()
    await syncAndIngest()
    const before = await bill('SR2')
    files['2025_0'] = answer
    const run = makeRun()
    await expect(sync(run)).rejects.toThrow(/^PA |PA session/)
    expect(queuedIds(run)).toEqual([])
    expect(sentToTenant(run)).toEqual([])
    expect(await bill('SR2')).toEqual(before)
  })

  it('reads a missing file, or one with fewer bills, as nothing new', async () => {
    await claim()
    await syncAndIngest()
    const before = await bill('SR2')
    for (const file of [undefined, serve(exportOf({ SR0002: null }))]) {
      if (file) files['2025_0'] = file
      else delete files['2025_0']
      const run = makeRun()
      // With no session file at all there is nothing to refresh from, and the stored session still stands.
      await sync(run)
      expect(queuedIds(run)).toEqual([])
      expect(await bill('SR2')).toEqual(before)
    }
  })
})
