import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'
import s2026Raw from '../fixtures/lis/20261-sample.json?raw'

// Virginia bill text from the LIS API at the main seam (#487): the recorded
// data files plus a hand-written text list and by-id answers, with the network
// stubbed at fetch, and central's bill API and stored texts out. The key is
// optional, so most of this runs both ways.
vi.mock('../../src/lib/rateLimitedFetch', () => import('../helpers/unpacedFetch'))
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { lis } from '../../src/providers/lis'
import { LIS_API_BASE, LIS_EVENT_API_BASE, LIS_FILES, LIS_FILES_BASE, type LisFile, type LisFiles } from '../../src/providers/lis/client'
import { toHandle } from '../../src/lib/billHandle'
import { mainSeam, resetCentral } from '../helpers/mainSeam'

const s2026 = () => JSON.parse(s2026Raw) as LisFiles
const PDF = '%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'
const blob = (n: number) => `https://lis.blob.core.windows.net/files/${n}.PDF`

const NAMES: Record<number, string> = { 1: 'Introduced', 2: 'Engrossed', 3: 'Enrolled', 4: 'Chaptered', 5: 'Substitute', 8: 'Amendment' }
function row(number: string, textId: number, versionId: number, code: string, draftDate = '2025-11-17T00:00:00') {
  return {
    LegislationID: 1, LegislationNumber: number, Description: NAMES[versionId], SessionID: 59, LegislationTextID: textId,
    DraftDate: draftDate, DocumentCode: code, LDNumber: null, LegislationVersionID: versionId, Version: NAMES[versionId],
    IsPublic: true, IsComplete: true, GovernorsRequest: false, PDFFile: [], HTMLFile: [], ImpactFile: [], LinkFile: [],
  }
}

/** The text list the stubbed API serves, and the by-id answers: a PDF for every text but those listed. */
let textList: unknown[]
let listStatus: number
let noPdf: Set<number>
/** Blob links the stub fails to serve. */
let brokenBlobs: Set<string>
let served: Partial<Record<LisFile, { text: string; etag: string } | null>>
let requests: { method: string; url: string; key: string | null }[]
/** The event API's events by LegislationId (#1318); a bill with none gets a 204, so its history is the files'. */
let events: Record<string, unknown[]>
const apiCalls = () => requests.filter(r => r.url.startsWith(LIS_API_BASE))
const blobGets = () => requests.filter(r => r.url.startsWith('https://lis.blob.core.windows.net/files/'))

const KEY = 'test-lis-key'
const keyed = mainSeam(lis, { tenantId: 'vateam', env: { LIS_API_KEY: KEY } })
const unkeyed = mainSeam(lis, { tenantId: 'vateam' })
const claim = (seam: typeof keyed) => seam.claim('VA', 'lis')

beforeEach(async () => {
  await resetCentral()
  requests = []
  events = {}
  textList = []
  listStatus = 200
  noPdf = new Set()
  brokenBlobs = new Set()
  served = Object.fromEntries((Object.keys(LIS_FILES) as LisFile[]).map(file => {
    const text = s2026()[file]
    return [file, text ? { text, etag: `"20261-${file}-v1"` } : null]
  }))
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = init?.method ?? 'GET'
    const key = new Headers(init?.headers).get('WebAPIKey')
    requests.push({ method, url, key })
    if (url.startsWith(`${LIS_API_BASE}/`)) {
      if (key !== KEY) return new Response('unauthorized', { status: 401 })
      if (url.includes('getlegislationtextlistasync')) {
        return listStatus === 200 ? new Response(JSON.stringify({ LegislationTextList: textList, Success: true, FailureMessage: '' })) : new Response('boom', { status: listStatus })
      }
      if (url.includes('getlegislationtextbyidasync')) {
        const id = Number(new URL(url).searchParams.get('legislationTextID'))
        // The shape of a real answer, trimmed: the one text in TextsList, with its file lists.
        const pdf = noPdf.has(id) ? [] : [{ PageCount: 1, LegislationTextID: id, TextFormatID: 1, TextFormat: 'PDF', FileURL: blob(id + 1_000_000), ReferenceNumber: null, SessionID: 59, Description: null }]
        return new Response(JSON.stringify({
          TextsList: [{ LegislationTextID: id, LegislationVersionID: 3, DocumentCode: 'HB1ER', SessionCode: '20261', PDFFile: pdf, HTMLFile: [], ImpactFile: [], LinkFile: null }],
          Success: true, FailureMessage: '', CacheKeyName: null,
        }))
      }
    }
    if (url.startsWith(`${LIS_EVENT_API_BASE}/`)) {
      if (key !== KEY) return new Response('unauthorized', { status: 401 })
      const list = events[new URL(url).searchParams.get('LegislationId') ?? '']
      return list ? new Response(JSON.stringify({ LegislationEvents: list, Success: true, FailureMessage: '' })) : new Response(null, { status: 204 })
    }
    if (brokenBlobs.has(url)) return new Response('boom', { status: 500 })
    if (url.startsWith('https://lis.blob.core.windows.net/files/')) return new Response(PDF, { headers: { 'content-type': 'application/pdf' } })
    if (url.startsWith(`${LIS_FILES_BASE}/`)) {
      const [code, name] = url.slice(LIS_FILES_BASE.length + 1).split('/')
      const file = (Object.keys(LIS_FILES) as LisFile[]).find(f => LIS_FILES[f] === name)
      // Only the 2026 regular session is published.
      const s = file && code === '20261' ? served[file] : null
      if (!s) return new Response('<Error><Code>BlobNotFound</Code></Error>', { status: 404 })
      return new Response(method === 'HEAD' ? null : s.text, { headers: { ETag: s.etag } })
    }
    throw new Error(`no network in this test: ${method} ${url}`)
  })
  await keyed.addTenant('VA', ['minimum wage', 'daylight', 'procurement'])
})

afterEach(() => {
  vi.useRealTimers()
})

const billJson = async (seam: typeof keyed, number: string) => seam.getJson(`/bills/${toHandle(await seam.billIdOf(number, '20261'))}`)
const callTypes = async () => (await drizzle(env.DB, { schema }).select().from(schema.apiCallLog).all()).map(r => r.callType)

describe('Virginia bill text with a key', () => {
  beforeEach(() => {
    textList = [
      row('HB1', 100, 1, 'HB1', '2025-11-17T00:00:00'),
      row('HB1', 101, 3, 'HB1ER ', '2026-03-14T00:00:00'),
      row('HB1', 102, 4, 'CHAP0350', '2026-04-11T00:00:00'),
      row('HB1', 103, 8, 'HB1AB'),
      row('HB9', 110, 1, 'HB9'),
      row('HB9999', 120, 1, 'HB9999'),
    ]
  })

  it('serves a bill\'s full-text versions as texts, and stores each PDF', async () => {
    await claim(keyed)
    await keyed.syncAndIngest()
    const bill = await billJson(keyed, 'HB1')
    expect(bill.texts.map((t: any) => [t.note, t.date, t.links[0].url, t.links[0].mediaType])).toEqual([
      ['Introduced', '2025-11-17', blob(1_000_100), 'application/pdf'],
      ['Enrolled', '2026-03-14', blob(1_000_101), 'application/pdf'],
      ['Chaptered', '2026-04-11', blob(1_000_102), 'application/pdf'],
    ])
    expect((await billJson(keyed, 'HB9')).texts.map((t: any) => t.note)).toEqual(['Introduced'])
    expect((await billJson(keyed, 'HB61')).texts).toEqual([])

    // Core downloaded each PDF from the blob link, with no key, and kept it.
    const stored = await drizzle(env.DB, { schema }).select().from(schema.billTexts).where(eq(schema.billTexts.billId, await keyed.billIdOf('HB1', '20261'))).all()
    expect(stored).toHaveLength(3)
    expect(stored.every(t => t.r2Key && t.textHash && t.mime === 'application/pdf')).toBe(true)
    expect(blobGets().map(r => r.url)).toEqual(expect.arrayContaining([blob(1_000_100), blob(1_000_101), blob(1_000_102), blob(1_000_110)]))
    expect(blobGets().every(r => r.key === null)).toBe(true)
  })

  it('makes one list call and one by-id call per version, each logged as a LIS call, and none for a bill the CSVs lack', async () => {
    await claim(keyed)
    await keyed.syncAndIngest()
    const types = (await callTypes()).filter(t => t.startsWith('lis:'))
    expect(types.filter(t => t === 'lis:getlegislationtextlistasync')).toHaveLength(1)
    expect(types.filter(t => t === 'lis:getlegislationtextbyidasync')).toHaveLength(4)
    expect(apiCalls().filter(r => r.url.includes('legislationTextID=120'))).toEqual([])
    expect(apiCalls().filter(r => r.url.includes('legislationTextID=103'))).toEqual([])
    expect((await callTypes()).filter(t => !t.includes(':'))).toEqual([])
  })

  it('leaves a version with no PDF out, and keeps the rest', async () => {
    noPdf.add(101)
    await claim(keyed)
    await keyed.syncAndIngest()
    expect((await billJson(keyed, 'HB1')).texts.map((t: any) => t.note)).toEqual(['Introduced', 'Chaptered'])
  })

  it('re-ingests only the bill that got a new version', async () => {
    await claim(keyed)
    await keyed.syncAndIngest()
    textList = [...textList, row('HB1', 104, 5, 'HB1S1', '2026-04-20T00:00:00')]
    served = Object.fromEntries(Object.entries(served).map(([f, s]) => [f, s && { ...s, etag: `${s.etag}+` }]))
    const { run } = await keyed.syncAndIngest()
    expect(keyed.queuedIds(run)).toEqual([await keyed.billIdOf('HB1', '20261')])
    expect((await billJson(keyed, 'HB1')).texts.map((t: any) => t.note)).toEqual(['Introduced', 'Enrolled', 'Chaptered', 'Substitute'])
  })

  it('asks the API only for a new version\'s link, and serves every earlier text as before', async () => {
    await claim(keyed)
    await keyed.syncAndIngest()
    const before = (await billJson(keyed, 'HB1')).texts
    const hb1 = await keyed.billIdOf('HB1', '20261')
    const rowsBefore = await drizzle(env.DB, { schema }).select().from(schema.billTexts).where(eq(schema.billTexts.billId, hb1)).all()
    textList = [...textList, row('HB1', 104, 5, 'HB1S1', '2026-04-20T00:00:00')]
    served = Object.fromEntries(Object.entries(served).map(([f, s]) => [f, s && { ...s, etag: `${s.etag}+` }]))
    requests = []
    await keyed.syncAndIngest()
    expect(apiCalls().filter(r => r.url.includes('getlegislationtextbyidasync')).map(r => r.url)).toEqual([`${LIS_API_BASE}/getlegislationtextbyidasync?legislationTextID=104`])
    expect((await billJson(keyed, 'HB1')).texts.slice(0, 3)).toEqual(before)
    const rowsAfter = await drizzle(env.DB, { schema }).select().from(schema.billTexts).where(eq(schema.billTexts.billId, hb1)).all()
    expect(rowsAfter).toHaveLength(4)
    for (const r of rowsBefore) expect(rowsAfter.find(a => a.docId === r.docId)).toMatchObject({ stateLink: r.stateLink, textHash: r.textHash })
  })

  it('reuses the link of a stored text whose download failed, and tries the download again', async () => {
    brokenBlobs.add(blob(1_000_101))
    await claim(keyed)
    await keyed.syncAndIngest().catch(() => undefined)
    const hb1 = await keyed.billIdOf('HB1', '20261')
    const failed = (await drizzle(env.DB, { schema }).select().from(schema.billTexts).where(eq(schema.billTexts.billId, hb1)).all()).find(t => t.stateLink === blob(1_000_101))
    expect(failed).toMatchObject({ r2Key: null })

    brokenBlobs.clear()
    textList = [...textList, row('HB1', 104, 5, 'HB1S1', '2026-04-20T00:00:00')]
    served = Object.fromEntries(Object.entries(served).map(([f, s]) => [f, s && { ...s, etag: `${s.etag}+` }]))
    requests = []
    await keyed.syncAndIngest()
    expect(apiCalls().filter(r => r.url.includes('getlegislationtextbyidasync')).map(r => r.url)).toEqual([`${LIS_API_BASE}/getlegislationtextbyidasync?legislationTextID=104`])
    expect(blobGets().map(r => r.url)).toContain(blob(1_000_101))
    const after = (await drizzle(env.DB, { schema }).select().from(schema.billTexts).where(eq(schema.billTexts.docId, failed!.docId)).all())[0]
    expect(after).toMatchObject({ stateLink: blob(1_000_101) })
    expect(after.r2Key).toBeTruthy()
  })

  it('reads again, and queues the bills, when the key is added after a pass without it', async () => {
    await claim(unkeyed)
    await unkeyed.syncAndIngest()
    expect((await billJson(unkeyed, 'HB1')).texts).toEqual([])
    expect(apiCalls()).toEqual([])

    // The files haven't changed, but the pass was read without texts.
    requests = []
    const { run } = await keyed.syncAndIngest()
    expect(requests.filter(r => r.method === 'GET' && r.url.startsWith(LIS_FILES_BASE))).toHaveLength(Object.keys(LIS_FILES).length)
    expect(keyed.queuedIds(run).sort()).toEqual([await keyed.billIdOf('HB1', '20261'), await keyed.billIdOf('HB9', '20261')].sort())
    expect((await billJson(keyed, 'HB1')).texts).toHaveLength(3)
  })

  it('makes no call at all on a pass where nothing changed', async () => {
    await claim(keyed)
    await keyed.syncAndIngest()
    requests = []
    await keyed.sync(keyed.makeRun())
    expect(apiCalls()).toEqual([])
    expect(requests.filter(r => r.method === 'GET' && r.url.startsWith(LIS_FILES_BASE))).toEqual([])
  })

  it('fails the pass when the text list answers with an error, and keeps what it had', async () => {
    await claim(keyed)
    await keyed.syncAndIngest()
    const before = await billJson(keyed, 'HB1')
    listStatus = 500
    served = Object.fromEntries(Object.entries(served).map(([f, s]) => [f, s && { ...s, etag: `${s.etag}+` }]))
    await expect(keyed.sync(keyed.makeRun())).rejects.toThrow(/LIS HTTP 500/)
    expect(await billJson(keyed, 'HB1')).toEqual(before)
  })
})

describe('Virginia bill text without a key', () => {
  it('makes no API call, and serves no texts, as before', async () => {
    textList = [row('HB1', 100, 1, 'HB1')]
    await claim(unkeyed)
    await unkeyed.syncAndIngest()
    expect(apiCalls()).toEqual([])
    expect((await billJson(unkeyed, 'HB1')).texts).toEqual([])
    expect((await callTypes()).filter(t => t.startsWith('lis:'))).toEqual([])
  })

  it('syncs the same bills with and without a key', async () => {
    textList = [row('HB1', 100, 1, 'HB1')]
    await claim(keyed)
    const { run } = await keyed.syncAndIngest()
    const withKey = keyed.queuedIds(run).length
    await resetCentral()
    await keyed.addTenant('VA', ['minimum wage', 'daylight', 'procurement'])
    await claim(unkeyed)
    const { run: plain } = await unkeyed.syncAndIngest()
    expect(unkeyed.queuedIds(plain).length).toBe(withKey)
  })
})

describe('Virginia bill history from the event API (#1318)', () => {
  const event = (date: string, chamber: string, description: string) =>
    ({ EventDate: `${date}T00:00:00`, ChamberCode: chamber, Description: description, SessionCode: '20261', Sequence: 1, DeletionDate: null, IsPublic: true })

  beforeEach(() => {
    textList = [row('HB1', 100, 1, 'HB1'), { ...row('HB61', 130, 1, 'HB61'), LegislationID: 61 }]
    // HB1's events: one the history file lacks.
    events = { 1: [event('2026-04-21', 'H', 'Test event the files lack')] }
  })

  it('serves a bill\'s events the files lack, with a key, and logs the call', async () => {
    await claim(keyed)
    await keyed.syncAndIngest()
    const actions = (await billJson(keyed, 'HB1')).actions.map((a: any) => a.description)
    expect(actions).toContain('Test event the files lack')
    expect(actions.filter((a: string) => a === 'Test event the files lack')).toHaveLength(1)
    expect((await callTypes()).filter(t => t === 'lis:getpubliclegislationeventhistorylistasync').length).toBeGreaterThan(0)
  })

  it('still syncs a bill whose events the API won\'t give, with the files\' history', async () => {
    await claim(keyed)
    await keyed.syncAndIngest()
    const keyedActions = (await billJson(keyed, 'HB61')).actions.map((a: any) => a.description)
    expect(keyedActions.length).toBeGreaterThan(5)
  })

  const actionsAdded = async (number: string) => (await drizzle(env.DB, { schema }).select().from(schema.billChangeLog)
    .where(eq(schema.billChangeLog.billId, await keyed.billIdOf(number, '20261'))).all())
    .filter(c => c.changeType === 'action_added').map(c => [c.detail, c.newValue])
  /** Every file served with a new ETag, so the next pass reads them all. */
  const touchFiles = () => { served = Object.fromEntries(Object.entries(served).map(([f, s]) => [f, s && { ...s, etag: `${s.etag}+` }])) }

  describe('the one-time re-ingest that first merges a bill\'s events', () => {
    // HB9's files, its latest action the continuation; its events word that
    // line "Continued to 2027" and add one line the files lack.
    const hb9Lines: [string, string][] = [
      ['2025-12-19', 'Prefiled and ordered printed; Offered 01-14-2026 26101668D'], ['2025-12-19', 'Referred to Committee on Rules'],
      ['2026-01-30', 'Assigned HRUL sub: Studies Subcommittee'], ['2026-01-31', 'Placed on Rules Agenda'],
      ['2026-02-02', 'Subcommittee recommends continuing to (Voice Vote)'], ['2026-02-03', 'House subcommittee offered'],
      ['2026-02-05', 'Placed on Rules Agenda'], ['2026-02-06', 'Continued to 2027 in Rules (Voice Vote)'],
    ]
    beforeEach(() => {
      textList = [...textList, { ...row('HB9', 110, 1, 'HB9'), LegislationID: 9 }]
      events = { 9: hb9Lines.map(([date, desc]) => event(date, 'H', desc)) }
      served.bills = { ...served.bills!, text: served.bills!.text.replace('"Continued from last session","7/21/2026"', '"Continued to next session in Rules (Voice Vote)","2/6/2026"') }
    })
    /** The instance's messages about HB9 in a run (a message names the bill as `<provider>:<id>`). */
    const hb9Messages = async (run: any) => {
      const id = String(await keyed.billIdOf('HB9', '20261'))
      return keyed.sentToTenant(run).filter((m: any) => String(m.billId).split(':').pop() === id)
    }
    const hb9Changes = async (run: any) => (await hb9Messages(run)).flatMap((m: any) => m.changes ?? [])

    it('reports nothing, though the newest line\'s wording and the line count changed', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      const before = await actionsAdded('HB9')
      const { run } = await keyed.syncAndIngest()
      const actions = (await billJson(keyed, 'HB9')).actions.map((a: any) => a.description)
      expect(actions).toContain('House subcommittee offered')
      expect(actions.at(-1)).toBe('Continued to 2027 in Rules (Voice Vote)')
      expect(await actionsAdded('HB9')).toEqual(before)
      // Only the texts the key brings are reported: they are new to instances.
      expect((await hb9Changes(run)).map((c: any) => c.changeType)).toEqual(['text_added'])
      // The bill was still sent, so instances store the new history.
      expect(await hb9Messages(run)).not.toEqual([])
    })

    it('reports a real new action on the next ingest, which asks for quiet too', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      await keyed.syncAndIngest()
      const before = await actionsAdded('HB9')
      events = { 9: [...events[9], event('2026-11-17', 'H', 'Left in Rules')] }
      served.bills = { ...served.bills!, text: served.bills!.text.replace('"Continued to next session in Rules (Voice Vote)","2/6/2026"', '"Left in Rules","11/17/2026"') }
      touchFiles()
      const { run } = await keyed.syncAndIngest()
      expect(await actionsAdded('HB9')).toEqual([...before, ['2026-11-17', 'Left in Rules']])
      expect((await hb9Changes(run)).map((c: any) => [c.changeType, c.newValue])).toContainEqual(['action_added', 'Left in Rules'])
    })

    /** HB9 gains "Left in Rules" on 11/17/2026, a later day than its newest line, in its files and its events. */
    const leftInRules = () => {
      events = { 9: [...(events[9] ?? []), event('2026-11-17', 'H', 'Left in Rules')] }
      served.bills = { ...served.bills!, text: served.bills!.text.replace('"Continued to next session in Rules (Voice Vote)","2/6/2026"', '"Left in Rules","11/17/2026"') }
      touchFiles()
    }

    it('is as quiet on a retry after the first merge failed partway', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      const before = await actionsAdded('HB9')
      // The first merge fails while it rewrites HB9's history, after the provider kept the events.
      const id = await keyed.billIdOf('HB9', '20261')
      await env.DB.exec(`CREATE TRIGGER fail_hb9_history BEFORE INSERT ON bill_history WHEN NEW.bill_id = ${id} BEGIN SELECT RAISE(ABORT, 'test failure'); END`)
      const first = await keyed.syncAndIngest(undefined, { allowRetries: true })
      const failed = first.messages.filter(m => m.retry.mock.calls.length > 0).map(m => m.body)
      expect(failed.map((b: any) => b.billId)).toContain(id)
      await env.DB.exec('DROP TRIGGER fail_hb9_history')
      // The queue's retry of the same message.
      const retry = keyed.makeRun()
      const messages = await keyed.consume(failed, retry)
      for (const m of messages) expect(m.retry).not.toHaveBeenCalled()
      expect((await billJson(keyed, 'HB9')).actions.at(-1).description).toBe('Continued to 2027 in Rules (Voice Vote)')
      expect(await actionsAdded('HB9')).toEqual(before)
      expect((await hb9Changes(retry)).map((c: any) => c.changeType)).not.toContain('action_added')
    })

    it('reports a real action dated later than the stored history, though it lands in the first merge', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      const before = await actionsAdded('HB9')
      leftInRules()
      const { run } = await keyed.syncAndIngest()
      expect(await actionsAdded('HB9')).toEqual([...before, ['2026-11-17', 'Left in Rules']])
      expect((await hb9Changes(run)).map((c: any) => [c.changeType, c.newValue])).toContainEqual(['action_added', 'Left in Rules'])
    })

    it('reports every other change in the first merge: a status change and a new text', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      // With the key, HB9 also gains a text, and its files mark it approved, with no new action line.
      textList = [...textList, { ...row('HB9', 111, 5, 'HB9H1'), LegislationID: 9 }]
      served.bills = { ...served.bills!, text: served.bills!.text.replace('"N","N","N","N","N","Y","N","N","HB9"', '"N","N","N","N","N","Y","Y","N","HB9"') }
      touchFiles()
      const { run } = await keyed.syncAndIngest()
      const types = (await hb9Changes(run)).map((c: any) => c.changeType)
      expect(types).toContain('status_change')
      expect(types).toContain('text_added')
      expect(types).not.toContain('action_added')
    })

    it('reports a later action on a bill whose first event call failed', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      const kept = events
      events = {}
      await keyed.syncAndIngest()
      events = kept
      const before = await actionsAdded('HB9')
      leftInRules()
      const { run } = await keyed.syncAndIngest()
      expect(await actionsAdded('HB9')).toEqual([...before, ['2026-11-17', 'Left in Rules']])
      expect((await hb9Changes(run)).map((c: any) => [c.changeType, c.newValue])).toContainEqual(['action_added', 'Left in Rules'])
    })

    const historyForm = async () => (await drizzle(env.DB, { schema }).select({ form: schema.bills.historyForm }).from(schema.bills)
      .where(eq(schema.bills.billId, await keyed.billIdOf('HB9', '20261'))).get())?.form

    it('stores the history\'s form with the history: none from the files, lis-events once merged', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      expect(await historyForm()).toBeNull()
      await keyed.syncAndIngest()
      expect(await historyForm()).toBe('lis-events')
    })

    it('reports an action dated the stored newest day on the second keyed ingest', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      await keyed.syncAndIngest()
      const before = await actionsAdded('HB9')
      // Later the same day, a second action.
      events = { 9: [...events[9], event('2026-02-06', 'H', 'Test same-day House action')] }
      served.bills = { ...served.bills!, text: served.bills!.text.replace('"Continued to next session in Rules (Voice Vote)","2/6/2026"', '"Test same-day House action","2/6/2026"') }
      touchFiles()
      const { run } = await keyed.syncAndIngest()
      expect(await actionsAdded('HB9')).toEqual([...before, ['2026-02-06', 'Test same-day House action']])
      expect((await hb9Changes(run)).map((c: any) => [c.changeType, c.newValue])).toContainEqual(['action_added', 'Test same-day House action'])
    })

    it('falls back to the files\' history when the events fail with none kept, then merges again, with no action added either time', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      await keyed.syncAndIngest()
      const before = await actionsAdded('HB9')
      // The kept events are lost and the event call fails: the history is the files' again.
      await env.DB.exec("DELETE FROM provider_cache")
      const kept = events
      events = {}
      // A change to the bill's title queues its ingest, as any record change would.
      const retitle = (title: string) => {
        served.bills = { ...served.bills!, text: served.bills!.text.replace(/"HB9","[^"]*"/, `"HB9","${title}"`) }
        touchFiles()
      }
      retitle('Test title one')
      const fallback = await keyed.syncAndIngest()
      expect(await historyForm()).toBeNull()
      expect(await actionsAdded('HB9')).toEqual(before)
      expect((await hb9Changes(fallback.run)).map((c: any) => c.changeType)).not.toContain('action_added')
      expect((await billJson(keyed, 'HB9')).actions.at(-1).description).toBe('Continued to next session in Rules (Voice Vote)')
      // The events come back: the merge is quiet once more.
      events = kept
      retitle('Test title two')
      const { run } = await keyed.syncAndIngest()
      expect(await historyForm()).toBe('lis-events')
      expect((await billJson(keyed, 'HB9')).actions.at(-1).description).toBe('Continued to 2027 in Rules (Voice Vote)')
      expect(await actionsAdded('HB9')).toEqual(before)
      expect((await hb9Changes(run)).map((c: any) => c.changeType)).not.toContain('action_added')
    })

    it('reports a later action that arrives in a fallback to the files, though the history got shorter', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      await keyed.syncAndIngest()
      const before = await actionsAdded('HB9')
      // The kept events are lost and the event call fails, in the ingest that brings a new action.
      await env.DB.exec('DELETE FROM provider_cache')
      events = {}
      served.bills = { ...served.bills!, text: served.bills!.text.replace('"Continued to next session in Rules (Voice Vote)","2/6/2026"', '"Left in Rules","11/17/2026"') }
      touchFiles()
      const { run } = await keyed.syncAndIngest()
      expect(await historyForm()).toBeNull()
      expect(await actionsAdded('HB9')).toEqual([...before, ['2026-11-17', 'Left in Rules']])
      expect((await hb9Changes(run)).map((c: any) => [c.changeType, c.newValue])).toContainEqual(['action_added', 'Left in Rules'])
    })

    it('stays as it was without a key: a later sync of the same files reports nothing', async () => {
      await claim(unkeyed)
      await unkeyed.syncAndIngest()
      const before = await actionsAdded('HB9')
      touchFiles()
      await unkeyed.syncAndIngest()
      expect(await actionsAdded('HB9')).toEqual(before)
      expect((await billJson(unkeyed, 'HB9')).actions.at(-1).description).toBe('Continued to next session in Rules (Voice Vote)')
    })
  })

  it('reports no action added when the events only fill in older lines', async () => {
    events = { 1: [event('2026-01-05', 'H', 'Test event the files lack')] }
    await claim(unkeyed)
    await unkeyed.syncAndIngest()
    // The bill's first ingests log its newest action once, as for any bill.
    const before = await actionsAdded('HB1')
    // The key arrives: HB1 is ingested again, its history longer, its newest line the same.
    await keyed.syncAndIngest()
    expect((await billJson(keyed, 'HB1')).actions.map((a: any) => a.description)).toContain('Test event the files lack')
    expect(await actionsAdded('HB1')).toEqual(before)
  })

  it('reports a new action the files gain while the event API is down, keeping the events it had', async () => {
    await claim(keyed)
    await keyed.syncAndIngest()
    const before = await actionsAdded('HB1')
    served.bills = { ...served.bills!, text: served.bills!.text.replace('"Enrolled Bill communicated to Governor on March 14, 2026","3/14/2026"', '"Test new House action","5/1/2026"') }
    touchFiles()
    delete events[1]
    await keyed.syncAndIngest()
    expect(await actionsAdded('HB1')).toEqual([...before, ['2026-05-01', 'Test new House action']])
    expect((await billJson(keyed, 'HB1')).actions.map((a: any) => a.description)).toContain('Test event the files lack')
  })

  it('makes no event call without a key', async () => {
    await claim(unkeyed)
    await unkeyed.syncAndIngest()
    expect(requests.filter(r => r.url.startsWith('https://lis.virginia.gov/'))).toEqual([])
    expect((await billJson(unkeyed, 'HB1')).actions.map((a: any) => a.description)).not.toContain('Test event the files lack')
  })
})
