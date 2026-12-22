import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import s2026Raw from '../../fixtures/lis/20261-sample.json?raw'
import s2027Raw from '../../fixtures/lis/20271-sample.json?raw'
import sb350EventsRaw from '../../fixtures/lis/events-20271-SB350.json?raw'
import hb1532EventsRaw from '../../fixtures/lis/events-20271-HB1532.json?raw'
import sb350VersionRaw from '../../fixtures/lis/version-20261-SB350.json?raw'

// A bill's history from the LIS event API (#1318), behind the optional
// LIS_API_KEY. HISTORY.CSV stopped being regenerated in mid-2026, so with a key
// the ingest reads the bill's events and merges them with the history file's
// lines and BILLS.CSV's latest actions. Tested at the provider seam (`snapshot`
// and `fetchMeasure`) with `fetch` stubbed at the wire. SB350's files and
// events are real public legislature data, trimmed (fixtures/lis/).
vi.mock('../../../src/lib/rateLimitedFetch', () => import('../../helpers/unpacedFetch'))
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { lis, packEtags, unpackEtags } from '../../../src/providers/lis'
import {
  getLisEventHistory, getLisLegislationId, LIS_API_BASE, LIS_EVENT_API_BASE, LIS_FILES, LIS_FILES_BASE, LIS_VERSION_API_BASE,
  type LisFile, type LisFiles,
} from '../../../src/providers/lis/client'
import { lisHistory, type LisRecord } from '../../../src/providers/lis/map'
import { eventInventory, versionInventory } from '../../../src/providers/lis/inventory'
import { inventoryProblems } from '../../helpers/fieldInventory'
import { vocabulary } from '../../../src/providers/lis/vocabulary'

const fixture2026 = JSON.parse(s2026Raw) as LisFiles
const fixture2027 = JSON.parse(s2027Raw) as LisFiles
const sb350Events = JSON.parse(sb350EventsRaw) as { LegislationEvents: Record<string, unknown>[] }
const SB350_ID = 100297

const q = (v: string) => `"${v.replace(/"/g, '""')}"`
const BILL_COLUMNS = fixture2027.bills.split('\n')[0].split(',').map(c => c.replace(/"/g, ''))

// SB350 as the 2027 files carry it (BILLS.CSV row and HISTORY.CSV lines, real).
const SB350_BILL_2027 = '"SB350","Absentee voting; counting ballots prior to the close of polls.","S0126","Roem","H18","Left in Committee Privileges and Elections","11/17/2026","S08","Fiscal Impact Statement from Department of Planning and Budget (SB350)","2/4/2026","","","","","N","N","Y","N","Y","Y","N","N","SB350","1/13/2026","SB350S1","2/3/2026","","","","","","","","","H1894","S8500","","","","1/13/2026","H1894"\n'
const SB350_HISTORY = `"SB350","1/13/2026","S Prefiled and ordered printed; Offered 01-14-2026 26102138D","26102138D"
"SB350","1/13/2026","S Referred to Committee on Privileges and Elections","S08"
"SB350","1/27/2026","S Reported from Privileges and Elections (9-Y 5-N)","S8V668"
"SB350","1/29/2026","S Fiscal Impact Statement from Department of Planning and Budget (SB350)","SB350F122"
"SB350","1/29/2026","S Rules suspended",""
"SB350","1/29/2026","S Constitutional reading dispensed (on 1st reading) (40-Y 0-N 0-A)","SV140"
"SB350","1/29/2026","S Passed by for the day (Voice Vote)",""
"SB350","1/29/2026","S Passed by for the day",""
"SB350","1/30/2026","S Read second time",""
"SB350","1/30/2026","S Read second time",""
"SB350","1/30/2026","S Passed by for the day",""
"SB350","2/2/2026","S Read second time",""
"SB350","2/2/2026","S Passed by for the day",""
"SB350","2/3/2026","S Read second time",""
"SB350","2/3/2026","S Reading of substitute waived (Voice Vote)",""
"SB350","2/3/2026","S Senator Roem Substitute agreed to ",""
"SB350","2/3/2026","S Engrossed by Senate (Voice Vote)",""
"SB350","2/4/2026","S Read third time and passed Senate (23-Y 17-N 0-A)","SV207"
"SB350","2/4/2026","S Fiscal Impact Statement from Department of Planning and Budget (SB350)","SB350S1F122"
"SB350","2/9/2026","H Placed on Calendar",""
"SB350","2/9/2026","H Read first time",""
"SB350","2/9/2026","H Referred to Committee on Privileges and Elections","H18"
"SB350","2/25/2026","H Placed on Privileges and Elections Agenda","5635"
"SB350","2/26/2026","H House committee offered","26108748A_H8122"
"SB350","2/27/2026","H Continued to next session in Privileges and Elections (Voice Vote)",""
`
/** SB350's 2026 BILLS.CSV row: continued, its latest House action the continuation. Built from the 2027 row. */
function sb350Bill2026(): string {
  const cols = parseRow(SB350_BILL_2027)
  const row = Object.fromEntries(BILL_COLUMNS.map((c, i) => [c, cols[i]]))
  Object.assign(row, { Last_house_action: 'Continued to next session in Privileges and Elections (Voice Vote)', Last_house_action_date: '2/27/2026', Failed: 'N', Last_house_actid: 'H1850', Last_actid: 'H1850' })
  return BILL_COLUMNS.map(c => q(row[c] ?? '')).join(',') + '\n'
}
function parseRow(line: string): string[] {
  return [...line.trim().matchAll(/"((?:[^"]|"")*)"/g)].map(m => m[1].replace(/""/g, '"'))
}
/** The 2027 BILLS.CSV row with some columns changed. */
function sb350Bill2027(cols: Record<string, string> = {}): string {
  const row = Object.fromEntries(BILL_COLUMNS.map((c, i) => [c, parseRow(SB350_BILL_2027)[i]]))
  return BILL_COLUMNS.map(c => q({ ...row, ...cols }[c] ?? '')).join(',') + '\n'
}

/** VOTE.CSV for the session: its count line, then a counted vote for each reference id given. */
const votesFile = (...refids: string[]) => `"2X"\n${refids.map(r => `"${r}","S0126","Y","S0001","N","S0002","Y"\n`).join('')}`

function files2027(opts: { bill?: string; votes?: string; history?: string } = {}): LisFiles {
  return {
    ...fixture2027,
    bills: fixture2027.bills + (opts.bill ?? SB350_BILL_2027),
    history: fixture2027.history + SB350_HISTORY + (opts.history ?? ''),
    votes: opts.votes ?? fixture2027.votes,
  }
}
function files2026(): LisFiles {
  return { ...fixture2026, bills: fixture2026.bills + sb350Bill2026(), history: fixture2026.history + SB350_HISTORY }
}

const reply = (body: unknown, init?: ResponseInit) => new Response(typeof body === 'string' ? body : JSON.stringify(body), init)

let served: Partial<Record<LisFile, { text: string; etag: string }>>
let requests: { url: string; key: string | null }[]
/** The event API's answer: SB350's recorded events unless a test says otherwise. */
let eventsAnswer: (url: URL) => Response
let versionAnswer: (url: URL) => Response
let textRows: Record<string, unknown>[]

function serve(f: LisFiles, code: string) {
  served = Object.fromEntries((Object.keys(LIS_FILES) as LisFile[]).map(file =>
    [file, f[file] ? { text: f[file], etag: `"${code}-${file}"` } : null])) as typeof served
}

const eventCalls = () => requests.filter(r => r.url.startsWith(`${LIS_EVENT_API_BASE}/`))
const versionCalls = () => requests.filter(r => r.url.startsWith(`${LIS_VERSION_API_BASE}/`))
const lisApiCalls = () => requests.filter(r => r.url.startsWith('https://lis.virginia.gov/'))

/** A text-list row for a bill, as the API writes one, with its LegislationID. */
const textRow = (number: string, legislationId: number) => ({
  LegislationID: legislationId, LegislationNumber: number, Description: 'Introduced', SessionID: 61, LegislationTextID: 270001,
  DraftDate: '2026-01-13T12:45:00', DocumentCode: number, LDNumber: '26102138D', LegislationVersionID: 1, Version: 'Introduced',
  IsPublic: true, PDFFile: [], HTMLFile: [], ImpactFile: [], LinkFile: [],
})

beforeEach(() => {
  fetchMock.mockReset()
  requests = []
  textRows = [textRow('SB350', SB350_ID)]
  eventsAnswer = () => reply(sb350EventsRaw)
  versionAnswer = () => reply(sb350VersionRaw)
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = init?.method ?? 'GET'
    const key = new Headers(init?.headers).get('WebAPIKey')
    requests.push({ url, key })
    if (url.startsWith('https://lis.virginia.gov/')) {
      if (key === null) return reply('unauthorized', { status: 401 })
      if (url.startsWith(`${LIS_API_BASE}/getlegislationtextlistasync`)) return reply({ LegislationTextList: textRows, Success: true, FailureMessage: '' })
      if (url.startsWith(`${LIS_API_BASE}/getlegislationtextbyidasync`)) return new Response(null, { status: 204 })
      if (url.startsWith(`${LIS_EVENT_API_BASE}/`)) return eventsAnswer(new URL(url))
      if (url.startsWith(`${LIS_VERSION_API_BASE}/`)) return versionAnswer(new URL(url))
      throw new Error(`unexpected API call: ${url}`)
    }
    if (!url.startsWith(`${LIS_FILES_BASE}/`)) throw new Error(`no network in this test: ${method} ${url}`)
    const name = url.split('/').pop()!
    const file = (Object.keys(LIS_FILES) as LisFile[]).find(f => LIS_FILES[f] === name)
    const s = file ? served[file] : null
    if (!s) return new Response('<Error><Code>BlobNotFound</Code></Error>', { status: 404 })
    return new Response(method === 'HEAD' ? null : s.text, { headers: { ETag: s.etag } })
  })
})

let warn: ReturnType<typeof vi.spyOn>
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { warn.mockRestore() })

const minted = new Map<string, number>()
/** What the provider keeps between runs (`ctx.cache`), shared by every ingest in a test. */
let cache: Map<string, string>
beforeEach(() => { cache = new Map() })
function makeCtx(key?: string) {
  const logged: { type: string; params: Record<string, unknown> }[] = []
  const ctx = {
    env: { LIS_API_KEY: key }, today: '2026-12-20',
    cache: {
      list: async (prefix: string) => new Map([...cache].filter(([k]) => k.startsWith(prefix))),
      put: async (entries: Record<string, string>) => { for (const [k, v] of Object.entries(entries)) cache.set(k, v) },
      drop: async (keys: readonly string[]) => { for (const k of keys) cache.delete(k) },
    },
    logCall: (type: string, params: Record<string, unknown>) => { logged.push({ type, params }) },
    ids: async (kind: string, keys: readonly string[]) => new Map(keys.map(k => {
      const full = `${kind}/${k}`
      if (!minted.has(full)) minted.set(full, 7_000_000_000 + minted.size)
      return [k, minted.get(full)!] as const
    })),
    knownIds: async () => new Map(),
    people: async () => [],
  }
  return { ctx: ctx as any, logged }
}

const SESSIONS: Record<string, { name: string; year: number }> = {
  20261: { name: '2026 Regular Session', year: 2026 },
  20271: { name: '2027 Regular Session', year: 2027 },
}

/** The stored record a pass makes of a bill: the snapshot, as core stores it. */
async function stored(code: string, files: LisFiles, number: string, key?: string) {
  serve(files, code)
  const s = SESSIONS[code]
  const snapshot = await lis.snapshot!({ sessionId: 3000000001, state: 'VA', sessionTag: code, yearStart: s.year, yearEnd: s.year, etag: null }, makeCtx(key).ctx)
  const r = snapshot.records.find(x => x.nativeKey === `${code}/${number}`)!
  return {
    billId: r.billId, sessionId: 3000000001, nativeKey: r.nativeKey, record: { raw: r.raw, hash: r.hash },
    session: { sessionId: 3000000001, sessionName: s.name, yearStart: s.year, yearEnd: s.year } as any,
  }
}

/** The bill an ingest builds from a stored record, and the requests it made. */
async function ingest(measure: Awaited<ReturnType<typeof stored>>, key: string | null = 'test-api-key') {
  requests = []
  const { ctx, logged } = makeCtx(key ?? undefined)
  const bill = (await lis.fetchMeasure(measure, ctx)) as any
  return { bill, logged, requests: [...requests] }
}
const actions = (bill: any) => bill.history.map((h: any) => `${h.date} ${h.chamber} ${h.action}`.replace('  ', ' '))
const label = (bill: any) => vocabulary.statuses[bill.status].label

/** SB350's merged 2027 history, as the LIS bill page lists it: the events, and the one file line they lack. */
const SB350_MERGED = [
  '2026-01-13 S Prefiled and ordered printed; Offered 01-14-2026 26102138D',
  '2026-01-13 S Referred to Committee on Privileges and Elections',
  '2026-01-27 S Reported from Privileges and Elections (9-Y 5-N)',
  '2026-01-29 S Fiscal Impact Statement from Department of Planning and Budget (SB350)',
  '2026-01-29 S Rules suspended',
  '2026-01-29 S Constitutional reading dispensed Block Vote (on 1st reading) (40-Y 0-N 0-A)',
  '2026-01-29 S Passed by for the day Block Vote (Voice Vote)',
  '2026-01-29 S Passed by for the day',
  '2026-01-30 S Read second time',
  '2026-01-30 S Read second time',
  '2026-01-30 S Passed by for the day',
  '2026-02-02 S Read second time',
  '2026-02-02 S Passed by for the day',
  '2026-02-03 S Read second time',
  '2026-02-03 S Floor Offered',
  '2026-02-03 S Reading of substitute waived (Voice Vote)',
  '2026-02-03 S Senator Roem Substitute agreed to',
  '2026-02-03 S Engrossed by Senate (Voice Vote)',
  '2026-02-04 S Read third time and passed Senate (23-Y 17-N 0-A)',
  '2026-02-04 S Fiscal Impact Statement from Department of Planning and Budget (SB350)',
  '2026-02-09 H Placed on Calendar',
  '2026-02-09 H Read first time',
  '2026-02-09 H Referred to Committee on Privileges and Elections',
  '2026-02-25 H Placed on Privileges and Elections Agenda',
  '2026-02-26 H House committee offered',
  '2026-02-27 H Continued to 2027 in Privileges and Elections (Voice Vote)',
  '2026-07-21 H Continued from last session',
  '2026-11-17 H Left in Committee Privileges and Elections',
]

/** SB350's recorded events with some changed: `keep` filters them, `add` appends. */
function withEvents(keep: (e: Record<string, unknown>) => boolean, ...add: Record<string, unknown>[]) {
  const body = { ...sb350Events, LegislationEvents: [...sb350Events.LegislationEvents.filter(keep), ...add] }
  eventsAnswer = () => reply(body)
}
const event = (date: string, chamber: string, description: string, session = '20271', sequence = 1) => ({
  LegislationEventID: 1_700_000 + Math.floor(Math.random() * 1000), EventDate: `${date}T00:00:00`, ChamberCode: chamber, Description: description,
  SessionCode: session, Sequence: sequence, DeletionDate: null, IsPublic: true, LegislationID: SB350_ID, LegislationNumber: 'SB350',
})

describe('the event fixtures', () => {
  it('lists every field of the recorded event and version answers in their inventories', () => {
    expect(inventoryProblems(eventInventory, [JSON.parse(sb350EventsRaw), JSON.parse(hb1532EventsRaw)])).toEqual([])
    expect(inventoryProblems(versionInventory, [JSON.parse(sb350VersionRaw)])).toEqual([])
  })
})

describe('a carried-over bill whose history file stops in February', () => {
  it('gains its July and November events, in order, once each', async () => {
    const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
    expect(actions(bill).slice(-3)).toEqual([
      '2026-02-27 H Continued to 2027 in Privileges and Elections (Voice Vote)',
      '2026-07-21 H Continued from last session',
      '2026-11-17 H Left in Committee Privileges and Elections',
    ])
    expect(actions(bill).filter((a: string) => a.includes('Left in Committee'))).toHaveLength(1)
    expect(actions(bill).filter((a: string) => a.includes('Continued from last session'))).toHaveLength(1)
    expect(bill.status_date).toBe('2026-11-17')
  })

  it('lists the whole history as the LIS does: events in their order within a day, the file\'s extra lines kept in place, withdrawn events left out', async () => {
    const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
    expect(actions(bill)).toEqual(SB350_MERGED)
    // Two events the LIS withdrew (each has a DeletionDate) are not shown.
    expect(actions(bill).filter((a: string) => a.includes('Reading of amendment waived'))).toEqual([])
    expect(actions(bill).filter((a: string) => a.includes('Senator Roem Substitute agreed to'))).toHaveLength(1)
  })

  it('keeps an event the LIS marks as not public out', async () => {
    withEvents(() => true, { ...event('2026-12-01', 'H', 'Hidden event'), IsPublic: false })
    const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
    expect(actions(bill).some((a: string) => a.includes('Hidden event'))).toBe(false)
  })

  it('reads as failed: left in committee after the carry-over', async () => {
    const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
    expect(label(bill)).toBe('Failed')
    expect(bill.committee).toBeNull()
  })

  it('reads as continued from last session when its only later event is the continuation, whatever its copied Failed flag says', async () => {
    const bills = sb350Bill2027({ Last_house_action: 'Continued from last session', Last_house_action_date: '7/21/2026' })
    withEvents(e => !String(e.Description).startsWith('Left in'))
    const { bill } = await ingest(await stored('20271', files2027({ bill: bills }), 'SB350'))
    expect(actions(bill).at(-1)).toBe('2026-07-21 H Continued from last session')
    expect(label(bill)).toBe('Continued from last session')
  })

  it('keeps a carried bill continued when its later events record no action (an agenda placement, an impact statement)', async () => {
    const bills = sb350Bill2027({ Last_house_action: 'Continued from last session', Last_house_action_date: '7/21/2026' })
    withEvents(e => !String(e.Description).startsWith('Left in'),
      event('2026-12-01', 'H', 'Placed on Privileges and Elections Agenda'),
      event('2026-12-02', 'S', 'Impact statement from DPB (SB350)'))
    const { bill } = await ingest(await stored('20271', files2027({ bill: bills }), 'SB350'))
    expect(actions(bill).slice(-2)).toEqual(['2026-12-01 H Placed on Privileges and Elections Agenda', '2026-12-02 S Impact statement from DPB (SB350)'])
    expect(label(bill)).toBe('Continued from last session')
  })

  it('reads a later real action from the events: a new referral is the bill\'s latest referral', async () => {
    const bills = sb350Bill2027({ Last_house_action: 'Continued from last session', Last_house_action_date: '7/21/2026', Failed: 'N', Passed_senate: 'N' })
    withEvents(e => !String(e.Description).startsWith('Left in'), event('2027-01-15', 'H', 'Referred to Committee on Appropriations'))
    const { bill } = await ingest(await stored('20271', files2027({ bill: bills }), 'SB350'))
    expect(actions(bill).at(-1)).toBe('2027-01-15 H Referred to Committee on Appropriations')
    expect(bill.referrals.at(-1)).toMatchObject({ chamber: 'H', name: 'Appropriations', date: '2027-01-15' })
  })
})

describe('events from another session', () => {
  it('are left out of the earlier session\'s copy, which stays continued to the next session', async () => {
    const { bill } = await ingest(await stored('20261', files2026(), 'SB350'))
    expect(actions(bill).some((a: string) => a.includes('Continued from last session') || a.includes('Left in'))).toBe(false)
    expect(actions(bill).at(-1)).toBe('2026-02-27 H Continued to 2027 in Privileges and Elections (Voice Vote)')
    expect(actions(bill)).toEqual(SB350_MERGED.slice(0, -2))
    expect(label(bill)).toBe('Continued to next session')
  })

  it('asks the event API for the record\'s own session', async () => {
    const { requests: sent } = await ingest(await stored('20261', files2026(), 'SB350'))
    const calls = sent.filter(r => r.url.startsWith(`${LIS_EVENT_API_BASE}/`))
    expect(calls.map(r => r.url)).toEqual([`${LIS_EVENT_API_BASE}/GetPublicLegislationEventHistoryListAsync?LegislationId=${SB350_ID}&sessionCode=20261`])
  })
})

describe('duplicates', () => {
  it('shows an event that matches a history file line once, however the two word it', async () => {
    const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
    const a = actions(bill)
    // "Continued to next session in ..." in the file is "Continued to 2027 in ..." in the events.
    expect(a.filter((x: string) => x.startsWith('2026-02-27'))).toEqual(['2026-02-27 H Continued to 2027 in Privileges and Elections (Voice Vote)'])
    // The file drops "Block Vote"; the events have it.
    expect(a.filter((x: string) => x.includes('Constitutional reading dispensed'))).toHaveLength(1)
    // Two lines alike on one day stay two.
    expect(a.filter((x: string) => x === '2026-01-30 S Read second time')).toHaveLength(2)
    expect(a.filter((x: string) => x.startsWith('2026-01-29 S Passed by for the day'))).toEqual([
      '2026-01-29 S Passed by for the day Block Vote (Voice Vote)', '2026-01-29 S Passed by for the day',
    ])
  })

  it('shows an event that matches a BILLS.CSV latest action once', async () => {
    const measure = await stored('20271', files2027(), 'SB350')
    // The stored record has the November action from BILLS.CSV already.
    expect(lisHistory(measure.record.raw as LisRecord).at(-1)).toEqual(['2026-11-17', 'H Left in Committee Privileges and Elections', ''])
    const { bill } = await ingest(measure)
    expect(actions(bill).filter((a: string) => a.includes('Left in Committee Privileges and Elections'))).toEqual(['2026-11-17 H Left in Committee Privileges and Elections'])
  })

  it('keeps a history file line the events lack', async () => {
    const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
    expect(actions(bill)).toContain('2026-02-25 H Placed on Privileges and Elections Agenda')
  })
})

describe('votes', () => {
  it('come from VOTE.CSV only, once each, still joined to their history lines', async () => {
    const measure = await stored('20271', files2027({ votes: votesFile('S8V668', 'SV207') }), 'SB350')
    const { bill } = await ingest(measure)
    expect(bill.votes.map((v: any) => [v.date, v.desc])).toEqual([
      ['2026-01-27', 'Reported from Privileges and Elections (9-Y 5-N)'],
      ['2026-02-04', 'Read third time and passed Senate (23-Y 17-N 0-A)'],
    ])
    expect(new Set(bill.votes.map((v: any) => v.roll_call_id)).size).toBe(2)
    // The same roll calls without the key.
    const { bill: without } = await ingest(measure, null)
    expect(without.votes.map((v: any) => v.roll_call_id)).toEqual(bill.votes.map((v: any) => v.roll_call_id))
  })

  it('makes no roll call of an event with a tally the vote file doesn\'t have', async () => {
    const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
    expect(bill.votes).toEqual([])
  })

  it('keeps each fiscal impact statement dated by its history line', async () => {
    const measure = await stored('20271', files2027(), 'SB350')
    const { bill: withKey } = await ingest(measure)
    const { bill: without } = await ingest(measure, null)
    expect(withKey.supplements).toEqual(without.supplements)
  })
})

describe('without a key', () => {
  it('makes no API call, and builds the bill from the files as before', async () => {
    const measure = await stored('20271', files2027(), 'SB350')
    const { bill, requests: sent, logged } = await ingest(measure, null)
    expect(sent.filter(r => r.url.startsWith('https://lis.virginia.gov/'))).toEqual([])
    expect(logged).toEqual([])
    expect(actions(bill)).toEqual([
      ...SB350_HISTORY.trim().split('\n').map(l => {
        const [, date, desc] = parseRow(l)
        const [m, d, y] = date.split('/')
        return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')} ${desc.trim()}`
      }),
      '2026-11-17 H Left in Committee Privileges and Elections',
    ])
    expect(label(bill)).toBe('Failed')
  })

  it('stores the same record as before: no LegislationID', async () => {
    const measure = await stored('20271', files2027(), 'SB350', undefined)
    expect('legislationId' in (measure.record.raw as LisRecord)).toBe(false)
  })
})

describe('when the event API fails', () => {
  /** The bill built from the files alone, for comparison. */
  async function filesOnly() {
    return (await ingest(await stored('20271', files2027(), 'SB350'), null)).bill
  }
  const failures: [string, () => void][] = [
    ['an HTTP 500', () => { eventsAnswer = () => reply('boom', { status: 500 }) }],
    ['an empty 204', () => { eventsAnswer = () => new Response(null, { status: 204 }) }],
    ['a body that isn\'t JSON', () => { eventsAnswer = () => reply('<html>oops</html>') }],
    ['an answer with no LegislationEvents', () => { eventsAnswer = () => reply({ Success: true, FailureMessage: '' }) }],
    ['an API-reported failure', () => { eventsAnswer = () => reply({ LegislationEvents: [], Success: false, FailureMessage: 'nope' }) }],
    ['an event with no date', () => { withEvents(() => true, { ...event('2026-12-01', 'H', 'x'), EventDate: null }) }],
    ['an event with no session', () => { withEvents(() => true, { ...event('2026-12-01', 'H', 'x'), SessionCode: undefined }) }],
  ]
  for (const [what, set] of failures) {
    it(`builds the bill from the files after ${what}, and logs it`, async () => {
      const expected = await filesOnly()
      set()
      const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
      expect(bill).toEqual(expected)
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\[lis\] 20271\/SB350.*event/i))
    })
  }
})

describe('when the LegislationID lookup fails', () => {
  const failures: [string, () => void][] = [
    ['an HTTP 500', () => { versionAnswer = () => reply('boom', { status: 500 }) }],
    ['an empty 204', () => { versionAnswer = () => new Response(null, { status: 204 }) }],
    ['a body that isn\'t JSON', () => { versionAnswer = () => reply('nope') }],
    ['an answer with no LegislationsVersion', () => { versionAnswer = () => reply({ Success: true }) }],
    ['an answer for another bill', () => { versionAnswer = () => reply(sb350VersionRaw.replace(/"SB350"/g, '"SB351"')) }],
    ['an answer with no LegislationID', () => { versionAnswer = () => reply(sb350VersionRaw.replace(/"LegislationID":100297,/g, '')) }],
  ]
  for (const [what, set] of failures) {
    it(`builds the bill from the files after ${what}, asks for no events, and logs it`, async () => {
      textRows = []
      const expected = (await ingest(await stored('20271', files2027(), 'SB350'), null)).bill
      set()
      const { bill, requests: sent } = await ingest(await stored('20271', files2027(), 'SB350', 'test-api-key'))
      expect(bill).toEqual(expected)
      expect(sent.filter(r => r.url.startsWith(`${LIS_EVENT_API_BASE}/`))).toEqual([])
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\[lis\] 20271\/SB350/))
    })
  }
})

describe('API calls', () => {
  it('makes one call per ingest when the record carries the LegislationID from the text list', async () => {
    const measure = await stored('20271', files2027(), 'SB350', 'test-api-key')
    expect((measure.record.raw as LisRecord).legislationId).toBe(SB350_ID)
    const { requests: sent, logged } = await ingest(measure)
    // The bill's text version is asked for its PDF as before; the history takes one call.
    const api = sent.filter(r => r.url.startsWith(`${LIS_EVENT_API_BASE}/`) || r.url.startsWith(`${LIS_VERSION_API_BASE}/`))
    expect(api.map(r => r.url)).toEqual([`${LIS_EVENT_API_BASE}/GetPublicLegislationEventHistoryListAsync?LegislationId=${SB350_ID}&sessionCode=20271`])
    expect(api.every(r => r.key === 'test-api-key')).toBe(true)
    expect(logged.map(l => l.type).filter(t => t !== 'lis:getlegislationtextbyidasync')).toEqual(['lis:getpubliclegislationeventhistorylistasync'])
    expect(JSON.stringify(logged)).not.toContain('test-api-key')
  })

  it('looks the LegislationID up first, two calls, for a record without one', async () => {
    textRows = []
    const measure = await stored('20271', files2027(), 'SB350', 'test-api-key')
    expect((measure.record.raw as LisRecord).legislationId).toBeUndefined()
    const { bill, requests: sent, logged } = await ingest(measure)
    expect(sent.filter(r => r.url.startsWith('https://lis.virginia.gov/')).map(r => r.url)).toEqual([
      `${LIS_VERSION_API_BASE}/GetLegislationVersionbyBillNumberAsync?billNumber=SB350&sessionCode=20271`,
      `${LIS_EVENT_API_BASE}/GetPublicLegislationEventHistoryListAsync?LegislationId=${SB350_ID}&sessionCode=20271`,
    ])
    expect(logged.map(l => l.type)).toEqual(['lis:getlegislationversionbybillnumberasync', 'lis:getpubliclegislationeventhistorylistasync'])
    expect(actions(bill)).toEqual(SB350_MERGED)
  })

  it('makes no event or lookup call in the snapshot pass, with a key', async () => {
    await stored('20271', files2027(), 'SB350', 'test-api-key')
    expect(lisApiCalls().map(r => r.url)).toEqual([`${LIS_API_BASE}/getlegislationtextlistasync?sessionCode=20271`])
    expect(eventCalls()).toEqual([])
    expect(versionCalls()).toEqual([])
  })

  it('takes the LegislationID from any text row of the bill, amendments included', async () => {
    textRows = [{ ...textRow('SB350', SB350_ID), LegislationVersionID: 8, Version: 'Amendment' }, textRow('HB9', 99001)]
    const measure = await stored('20271', files2027(), 'SB350', 'test-api-key')
    expect((measure.record.raw as LisRecord).legislationId).toBe(SB350_ID)
    expect((measure.record.raw as LisRecord).texts).toBeUndefined()
  })
})

describe('a prefiled bill', () => {
  it('reads its events with nothing else to merge', async () => {
    eventsAnswer = () => reply(hb1532EventsRaw)
    textRows = [textRow('HB1532', 102469)]
    const { bill } = await ingest(await stored('20271', files2027(), 'HB1532', 'test-api-key'))
    expect(actions(bill)).toEqual([
      '2026-09-23 H Prefiled and ordered printed; Offered 01-13-2027 27100087D',
      '2026-09-23 H Committee Referral Pending',
    ])
  })
})

describe('the client', () => {
  it('reads the events and the LegislationID from the recorded answers', async () => {
    const events = await getLisEventHistory(SB350_ID, '20271', 'test-api-key')
    expect(events).toHaveLength(29)
    expect(events.at(-1)).toMatchObject({ EventDate: '2026-11-17T00:00:00', ChamberCode: 'H', SessionCode: '20271', Description: 'Left in Committee Privileges and Elections' })
    expect(await getLisLegislationId('SB350', '20261', 'test-api-key')).toBe(SB350_ID)
  })

  it('sends the key in a header', async () => {
    await getLisEventHistory(SB350_ID, '20271', 'test-api-key')
    expect(requests.map(r => r.key)).toEqual(['test-api-key'])
  })
})

describe('stored records', () => {
  it('read the packed ETag of the version before the LegislationID as none, so the next pass rewrites every record', () => {
    const old = JSON.stringify({ v: 4, files: { bills: '"x"' }, docketed: false, texts: true })
    expect(unpackEtags(old)).toBeNull()
    expect(unpackEtags(packEtags({ bills: '"x"' }, false, true))).toMatchObject({ files: { bills: '"x"' }, texts: true })
  })
})

describe('the last good events, kept between ingests', () => {
  it('are merged when a later event call fails, so the bill keeps its history and gains the files\' new action', async () => {
    await ingest(await stored('20271', files2027(), 'SB350'))
    // BILLS.CSV gains a newer action; the event API is down.
    const bills = sb350Bill2027({ Last_house_action: 'Referred to Committee on Appropriations', Last_house_action_date: '1/15/2027' })
    eventsAnswer = () => reply('boom', { status: 500 })
    warn.mockClear()
    const { bill } = await ingest(await stored('20271', files2027({ bill: bills }), 'SB350'))
    expect(actions(bill)).toEqual([...SB350_MERGED.slice(0, -1), '2026-11-17 H Left in Committee Privileges and Elections', '2027-01-15 H Referred to Committee on Appropriations'])
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\[lis\] 20271\/SB350.*cached events/))
  })

  it('are the newest good answer: a later success replaces them', async () => {
    await ingest(await stored('20271', files2027(), 'SB350'))
    withEvents(() => true, event('2026-12-01', 'H', 'Placed on Privileges and Elections Agenda'))
    await ingest(await stored('20271', files2027(), 'SB350'))
    eventsAnswer = () => new Response(null, { status: 204 })
    const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
    expect(actions(bill).at(-1)).toBe('2026-12-01 H Placed on Privileges and Elections Agenda')
  })

  it('are only the bill\'s own: with none kept, a failure falls back to the files, and says so', async () => {
    await ingest(await stored('20261', files2026(), 'SB350'))
    const expected = (await ingest(await stored('20271', files2027(), 'SB350'), null)).bill
    eventsAnswer = () => reply('boom', { status: 500 })
    warn.mockClear()
    const { bill } = await ingest(await stored('20271', files2027(), 'SB350'))
    expect(bill).toEqual(expected)
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\[lis\] 20271\/SB350: no event history/))
  })

  it('keep a looked-up LegislationID, so a bill with no text row makes one call from its second ingest', async () => {
    textRows = []
    const measure = await stored('20271', files2027(), 'SB350', 'test-api-key')
    const first = await ingest(measure)
    expect(first.logged.map(l => l.type)).toEqual(['lis:getlegislationversionbybillnumberasync', 'lis:getpubliclegislationeventhistorylistasync'])
    const second = await ingest(measure)
    expect(second.logged.map(l => l.type)).toEqual(['lis:getpubliclegislationeventhistorylistasync'])
    expect(actions(second.bill)).toEqual(SB350_MERGED)
  })

  it('keep a looked-up LegislationID even when the event call then fails', async () => {
    textRows = []
    const measure = await stored('20271', files2027(), 'SB350', 'test-api-key')
    eventsAnswer = () => reply('boom', { status: 500 })
    await ingest(measure)
    eventsAnswer = () => reply(sb350EventsRaw)
    const { logged } = await ingest(measure)
    expect(logged.map(l => l.type)).toEqual(['lis:getpubliclegislationeventhistorylistasync'])
  })
})

describe('more lines that record no action', () => {
  it('keeps a carried bill continued when its only later events are the continuation and a pending referral', async () => {
    const bills = sb350Bill2027({ Last_house_action: 'Continued from last session', Last_house_action_date: '7/21/2026' })
    withEvents(e => !String(e.Description).startsWith('Left in'), event('2026-12-01', 'H', 'Committee Referral Pending'))
    const { bill } = await ingest(await stored('20271', files2027({ bill: bills }), 'SB350'))
    expect(actions(bill).at(-1)).toBe('2026-12-01 H Committee Referral Pending')
    expect(label(bill)).toBe('Continued from last session')
  })
})

describe('chambers in the merge', () => {
  it('pairs each chamber\'s line with its own chamber\'s event when the text alike on one day differs only by a tally', async () => {
    // The House line has a tally the House event lacks, and the Senate event has one the Senate line lacks.
    const history = '"SB350","1/20/2027","H Passed by for the day (Voice Vote)","HV1"\n"SB350","1/20/2027","S Passed by for the day",""\n'
    withEvents(() => true, event('2027-01-20', 'S', 'Passed by for the day (Voice Vote)', '20271', 1), event('2027-01-20', 'H', 'Passed by for the day', '20271', 2))
    const { bill } = await ingest(await stored('20271', files2027({ history, votes: votesFile('HV1') }), 'SB350'))
    expect(actions(bill).filter((a: string) => a.startsWith('2027-01-20'))).toEqual(['2027-01-20 S Passed by for the day (Voice Vote)', '2027-01-20 H Passed by for the day'])
    expect(bill.votes.map((v: any) => [v.chamber, v.desc])).toEqual([['H', 'Passed by for the day']])
  })

  it('keeps a Governor\'s line, which the file writes with no chamber, without one', async () => {
    const history = '"SB350","3/20/2027"," Approved by Governor-Chapter 5 (effective 7/1/27)",""\n'
    withEvents(() => true, event('2027-03-20', 'S', 'Approved by Governor-Chapter 5 (effective 7/1/27)'))
    const { bill } = await ingest(await stored('20271', files2027({ history }), 'SB350'))
    const governor = bill.history.filter((h: any) => h.action.startsWith('Approved by Governor'))
    expect(governor).toEqual([expect.objectContaining({ date: '2027-03-20', chamber: '' })])
  })
})

describe('the flag that asks core to report no reworded history line (quietReingest)', () => {
  it('is set on every ingest that merges events, the first and the next, so a retry asks as the attempt did', async () => {
    const measure = await stored('20271', files2027(), 'SB350')
    expect((await ingest(measure)).bill.quietReingest).toBe(true)
    expect((await ingest(measure)).bill.quietReingest).toBe(true)
  })

  it('is set when a failed call falls back to the kept events', async () => {
    const measure = await stored('20271', files2027(), 'SB350')
    await ingest(measure)
    eventsAnswer = () => reply('boom', { status: 500 })
    expect((await ingest(measure)).bill.quietReingest).toBe(true)
  })

  it('is not set without a key, or when no events are merged', async () => {
    const measure = await stored('20271', files2027(), 'SB350')
    expect((await ingest(measure, null)).bill.quietReingest).toBeUndefined()
    eventsAnswer = () => reply('boom', { status: 500 })
    expect((await ingest(measure)).bill.quietReingest).toBeUndefined()
  })

  it('is set after an earlier ingest only looked the LegislationID up', async () => {
    textRows = []
    const measure = await stored('20271', files2027(), 'SB350', 'test-api-key')
    eventsAnswer = () => reply('boom', { status: 500 })
    await ingest(measure)
    eventsAnswer = () => reply(sb350EventsRaw)
    expect((await ingest(measure)).bill.quietReingest).toBe(true)
  })
})

describe('what is kept', () => {
  it('writes a looked-up LegislationID once with the events when the event call succeeds', async () => {
    textRows = []
    const puts: string[] = []
    const measure = await stored('20271', files2027(), 'SB350', 'test-api-key')
    const { ctx } = makeCtx('test-api-key')
    const put = ctx.cache.put
    ctx.cache.put = async (entries: Record<string, string>) => { puts.push(...Object.keys(entries)); return put(entries) }
    await lis.fetchMeasure(measure, ctx)
    expect(puts).toEqual(['events/20271/SB350/'])
    expect(JSON.parse(cache.get('events/20271/SB350/')!)).toMatchObject({ id: SB350_ID })
  })
})
