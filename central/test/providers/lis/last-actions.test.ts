import { describe, it, expect, vi, beforeEach } from 'vitest'
import s2026Raw from '../../fixtures/lis/20261-sample.json?raw'

// A bill's latest action per chamber comes in BILLS.CSV, which the LIS
// refreshes daily. HISTORY.CSV is regenerated on a slower schedule, so a
// session's history can sit months behind its bills. The provider adds a
// BILLS.CSV latest action the history lacks, so the bill's last action and
// status are current. Tested at the provider seam: `snapshot`, `toEntry`, and
// `fetchMeasure`, with `fetch` stubbed at the wire. Bills and committees are
// invented.
vi.mock('../../../src/lib/rateLimitedFetch', () => import('../../helpers/unpacedFetch'))
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { lis, packEtags, unpackEtags } from '../../../src/providers/lis'
import { LIS_FILES, LIS_FILES_BASE, type LisFile, type LisFiles } from '../../../src/providers/lis/client'
import { LIS_STATUS, lisHistory, type LisRecord } from '../../../src/providers/lis/map'

const fixture = JSON.parse(s2026Raw) as LisFiles

const q = (v: string) => `"${v.replace(/"/g, '""')}"`
const BILL_COLUMNS = fixture.bills.split('\n')[0].split(',').map(c => c.replace(/"/g, ''))

/** A BILLS.CSV row for an invented bill: the columns a test names, the rest empty ("N" for the flags). */
function billRow(number: string, cols: Record<string, string> = {}): string {
  const flags: Record<string, string> = {
    Emergency: 'N', Passed_house: 'N', Passed_senate: 'N', Passed: 'N', Failed: 'N', Carried_over: 'N', Approved: 'N', Vetoed: 'N',
  }
  const row: Record<string, string> = { Bill_id: number, Bill_description: `${number} test bill.`, ...flags, ...cols }
  return BILL_COLUMNS.map(c => q(row[c] ?? '')).join(',')
}

/** A bill and its history lines (date as the file writes it, description with its chamber prefix). */
type Invented = { number: string; cols?: Record<string, string>; history?: [string, string][] }

/** The recorded session's files with invented bills added to BILLS.CSV and HISTORY.CSV. */
function files(bills: Invented[]): LisFiles {
  return {
    ...fixture,
    bills: fixture.bills + bills.map(b => billRow(b.number, b.cols) + '\n').join(''),
    history: fixture.history + bills.flatMap(b => (b.history ?? []).map(([date, desc]) => `${q(b.number)},${q(date)},${q(desc)},""\n`)).join(''),
  }
}

let served: Partial<Record<LisFile, { text: string; etag: string }>>
function serve(f: LisFiles, version = 'v1') {
  served = Object.fromEntries((Object.keys(LIS_FILES) as LisFile[]).map(file =>
    [file, f[file] ? { text: f[file], etag: `"20261-${file}-${version}"` } : null])) as typeof served
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = init?.method ?? 'GET'
    if (!url.startsWith(`${LIS_FILES_BASE}/`)) throw new Error(`no network in this test: ${method} ${url}`)
    const name = url.split('/').pop()!
    const file = (Object.keys(LIS_FILES) as LisFile[]).find(f => LIS_FILES[f] === name)
    const s = file ? served[file] : null
    if (!s) return new Response('<Error><Code>BlobNotFound</Code></Error>', { status: 404 })
    return new Response(method === 'HEAD' ? null : s.text, { headers: { ETag: s.etag } })
  })
})

const minted = new Map<string, number>()
const ctx = {
  env: {}, today: '2026-10-13', logCall: () => {},
  ids: async (kind: string, keys: readonly string[]) => new Map(keys.map(k => {
    const full = `${kind}/${k}`
    if (!minted.has(full)) minted.set(full, 7_000_000_000 + minted.size)
    return [k, minted.get(full)!] as const
  })),
  knownIds: async () => new Map(),
  people: async () => [],
} as any
const session = { sessionId: 3000000001, state: 'VA', sessionTag: '20261', yearStart: 2026, yearEnd: 2026, etag: null }

/** What a pass makes of the given bills: the stored record, the list row, and the built bill. */
async function pass(bills: Invented[], number: string) {
  serve(files(bills))
  const snapshot = await lis.snapshot!(session, ctx)
  const r = snapshot.records.find(x => x.nativeKey === `20261/${number}`)!
  const rec = r.raw as LisRecord
  const entry = await lis.toEntry!(r as any, ctx)
  const bill = (await lis.fetchMeasure!({
    billId: r.billId, sessionId: 3000000001, nativeKey: r.nativeKey, record: { raw: r.raw, hash: r.hash },
    session: { sessionId: 3000000001, sessionName: '2026 Regular Session', yearStart: 2026, yearEnd: 2026 } as any,
  }, ctx)) as any
  return { rec, entry, bill, hash: r.hash }
}
const lines = (rec: LisRecord) => lisHistory(rec).map(([d, desc]) => `${d} ${desc}`)

describe('a history behind the bills file', () => {
  it('gets the newer last action, and the bill shows it as its last action and in its history', async () => {
    const { rec, entry, bill } = await pass([{
      number: 'HB901',
      cols: { Last_house_action: 'Reported from Wildlife and Parks (12-Y 3-N)', Last_house_action_date: '2/20/2026' },
      history: [['1/10/2026', 'H Prefiled and ordered printed'], ['2/10/2026', 'H Referred to Committee on Wildlife and Parks']],
    }], 'HB901')
    expect(lines(rec).at(-1)).toBe('2026-02-20 H Reported from Wildlife and Parks (12-Y 3-N)')
    expect(entry).toMatchObject({ last_action: 'Reported from Wildlife and Parks (12-Y 3-N)', last_action_date: '2026-02-20', status_date: '2026-02-20' })
    expect(bill.history.at(-1)).toMatchObject({ date: '2026-02-20', chamber: 'H', action: 'Reported from Wildlife and Parks (12-Y 3-N)' })
    // The appended line goes through the same reading as a history row: it reported the bill out, so no committee holds it.
    expect(bill.committee).toBeNull()
    expect(bill.pending_committee_id).toBe(0)
  })

  it('replaces the stale "continued" last action of a carried-over bill with the newer one', async () => {
    const { entry, bill } = await pass([{
      number: 'HB902',
      cols: { Carried_over: 'Y', Last_house_action: 'Left in Rules', Last_house_action_date: '11/17/2026' },
      history: [['1/12/2026', 'H Prefiled and ordered printed'], ['2/27/2026', 'H Continued to next session in Rules (Voice Vote)']],
    }], 'HB902')
    expect(entry).toMatchObject({ last_action: 'Left in Rules', last_action_date: '2026-11-17', status: LIS_STATUS.continuedToNextSession })
    expect(bill.history.map((h: any) => h.action)).toEqual(['Prefiled and ordered printed', 'Continued to next session in Rules (Voice Vote)', 'Left in Rules'])
  })

  it('gives a bill with no history at all its last actions, which move its status too', async () => {
    const { rec, entry, bill } = await pass([{
      number: 'HB903',
      cols: { Last_house_action: 'Referred to Committee on Wildlife and Parks', Last_house_action_date: '1/5/2026' },
    }], 'HB903')
    expect(rec.history).toBe('2026-01-05\tH Referred to Committee on Wildlife and Parks\t')
    expect(entry).toMatchObject({ last_action: 'Referred to Committee on Wildlife and Parks', last_action_date: '2026-01-05', status: LIS_STATUS.inCommittee })
    expect(bill.referrals).toHaveLength(1)
    expect(bill.referrals[0]).toMatchObject({ chamber: 'H', name: 'Wildlife and Parks', date: '2026-01-05' })
    expect(bill.committee).toMatchObject({ name: 'Wildlife and Parks' })
  })

  it('adds nothing for a bill whose history already has the action, however the spacing differs', async () => {
    const b: Invented = {
      number: 'HB904',
      cols: { Last_house_action: 'Referred to Committee on  Wildlife and Parks ', Last_house_action_date: '02/03/2026' },
      history: [['1/10/2026', 'H Prefiled and ordered printed'], ['2/3/2026', 'H Referred to Committee on Wildlife and Parks']],
    }
    const { rec, entry } = await pass([b], 'HB904')
    expect(lines(rec)).toEqual(['2026-01-10 H Prefiled and ordered printed', '2026-02-03 H Referred to Committee on Wildlife and Parks'])
    expect(entry.last_action_date).toBe('2026-02-03')
  })

  it('adds nothing when the history has the text on another day', async () => {
    const { rec } = await pass([{
      number: 'HB904',
      cols: { Last_house_action: 'Referred to Committee on Wildlife and Parks', Last_house_action_date: '3/3/2026' },
      history: [['2/3/2026', 'H Referred to Committee on Wildlife and Parks']],
    }], 'HB904')
    expect(lines(rec)).toEqual(['2026-02-03 H Referred to Committee on Wildlife and Parks', '2026-03-03 H Referred to Committee on Wildlife and Parks'])
  })
})

describe('several chambers\' last actions', () => {
  const bill: Invented = {
    number: 'HB905',
    cols: {
      Last_house_action: 'Read third time and passed House (90-Y 5-N 0-A)', Last_house_action_date: '2/10/2026',
      Last_senate_action: 'Reported from Courts of Justice', Last_senate_action_date: '2/20/2026',
      Last_conference_action: '', Last_conference_action_date: '',
      Last_governor_action: 'Approved by Governor-Chapter 12 (effective 7/1/26)', Last_governor_action_date: '3/20/2026',
    },
    history: [['1/10/2026', 'H Prefiled and ordered printed']],
  }

  it('are added in date order, each as an action of its own chamber, and the latest is the last action', async () => {
    const { rec, entry } = await pass([{ ...bill, cols: { ...bill.cols, Last_governor_action_date: '3/20/2026' } }], 'HB905')
    expect(lines(rec)).toEqual([
      '2026-01-10 H Prefiled and ordered printed',
      '2026-02-10 H Read third time and passed House (90-Y 5-N 0-A)',
      '2026-02-20 S Reported from Courts of Justice',
      '2026-03-20 Approved by Governor-Chapter 12 (effective 7/1/26)',
    ])
    expect(entry).toMatchObject({ last_action: 'Approved by Governor-Chapter 12 (effective 7/1/26)', last_action_date: '2026-03-20' })
  })

  it('are put in date order whichever chamber is named first', async () => {
    const { rec } = await pass([{ ...bill, cols: { ...bill.cols, Last_house_action_date: '4/1/2026' } }], 'HB905')
    expect(lines(rec).slice(1).map(l => l.slice(0, 10))).toEqual(['2026-02-20', '2026-03-20', '2026-04-01'])
  })

  it('on one day end with the action Last_actid names', async () => {
    const same = (lastActid: string): Invented => ({
      number: 'HB906',
      cols: {
        Last_house_action: 'Passed House', Last_house_action_date: '2/10/2026', Last_house_actid: 'H100',
        Last_senate_action: 'Passed Senate', Last_senate_action_date: '2/10/2026', Last_senate_actid: 'S200', Last_actid: lastActid,
      },
      history: [['1/10/2026', 'H Prefiled and ordered printed']],
    })
    expect(lines((await pass([same('S200')], 'HB906')).rec).slice(1)).toEqual(['2026-02-10 H Passed House', '2026-02-10 S Passed Senate'])
    expect(lines((await pass([same('H100')], 'HB906')).rec).slice(1)).toEqual(['2026-02-10 S Passed Senate', '2026-02-10 H Passed House'])
  })
})

describe('nothing to add', () => {
  const history: [string, string][] = [['1/10/2026', 'H Prefiled and ordered printed']]
  const onlyHistory = ['2026-01-10 H Prefiled and ordered printed']

  it('for blank last-action fields', async () => {
    const { rec } = await pass([{ number: 'HB907', cols: { Last_house_action: '', Last_house_action_date: '', Last_senate_action: '   ', Last_senate_action_date: ' ' }, history }], 'HB907')
    expect(lines(rec)).toEqual(onlyHistory)
  })

  it('for a date with no action text, or an action text with no date', async () => {
    const { rec } = await pass([{ number: 'HB907', cols: { Last_house_action: '', Last_house_action_date: '2/10/2026', Last_senate_action: 'Passed Senate', Last_senate_action_date: '' }, history }], 'HB907')
    expect(lines(rec)).toEqual(onlyHistory)
  })

  it('for a bill with neither history nor last actions', async () => {
    const { rec, entry } = await pass([{ number: 'HB908' }], 'HB908')
    expect(rec.history).toBe('')
    expect(entry.last_action).toBeUndefined()
  })

  it('for a malformed date, as a malformed history date adds no dated action, and the pass still succeeds', async () => {
    const { rec, entry } = await pass([{ number: 'HB907', cols: { Last_house_action: 'Passed House', Last_house_action_date: 'February 10', Last_senate_action: 'Passed Senate', Last_senate_action_date: '2026-02-10' }, history }], 'HB907')
    expect(lines(rec)).toEqual(onlyHistory)
    expect(entry.last_action_date).toBe('2026-01-10')
  })

  it('for an action older than the newest history line, which cannot be the last action', async () => {
    const { rec, entry } = await pass([{
      number: 'HB909',
      cols: { Last_house_action: 'Some older wording', Last_house_action_date: '2/5/2026' },
      history: [['1/10/2026', 'H Prefiled and ordered printed'], ['2/20/2026', 'H Referred to Committee on Wildlife and Parks']],
    }], 'HB909')
    expect(lines(rec)).toEqual(['2026-01-10 H Prefiled and ordered printed', '2026-02-20 H Referred to Committee on Wildlife and Parks'])
    expect(entry.last_action_date).toBe('2026-02-20')
  })
})

describe('when the history catches up', () => {
  const cols = { Last_house_action: 'Reported from Wildlife and Parks (12-Y 3-N)', Last_house_action_date: '2/20/2026', Last_senate_action: 'Passed Senate', Last_senate_action_date: '2/25/2026' }
  const stale: Invented = { number: 'HB910', cols, history: [['2/10/2026', 'H Referred to Committee on Wildlife and Parks']] }

  it('keeps each action once, on the day the file is regenerated', async () => {
    const before = await pass([stale], 'HB910')
    expect(lines(before.rec)).toHaveLength(3)
    const caughtUp = await pass([{
      ...stale,
      history: [...stale.history!, ['2/20/2026', 'H Reported from Wildlife and Parks (12-Y 3-N)'], ['2/25/2026', 'S Passed Senate']],
    }], 'HB910')
    expect(lines(caughtUp.rec)).toEqual([
      '2026-02-10 H Referred to Committee on Wildlife and Parks',
      '2026-02-20 H Reported from Wildlife and Parks (12-Y 3-N)',
      '2026-02-25 S Passed Senate',
    ])
    expect(caughtUp.entry.last_action).toBe('Passed Senate')
  })

  it('keeps the one the history has, and adds only the other', async () => {
    const half = await pass([{ ...stale, history: [...stale.history!, ['2/20/2026', 'H Reported from Wildlife and Parks (12-Y 3-N)']] }], 'HB910')
    expect(lines(half.rec).filter(l => l.includes('Reported from'))).toHaveLength(1)
    expect(lines(half.rec).at(-1)).toBe('2026-02-25 S Passed Senate')
  })

  it('stores the same record for the same files', async () => {
    expect((await pass([stale], 'HB910')).hash).toBe((await pass([stale], 'HB910')).hash)
  })
})

describe('what stays as it was', () => {
  it('leaves a bill whose history is current with the history file rows, and its votes alone', async () => {
    serve(fixture)
    const snapshot = await lis.snapshot!(session, ctx)
    const hb1 = snapshot.records.find(r => r.nativeKey === '20261/HB1')!.raw as LisRecord
    // HB1's last actions are all in its history, so it has the file's rows and no more.
    expect(hb1.history.split('\n')).toHaveLength(fixture.history.split('\n').filter(l => l.startsWith('"HB1",')).length)
    expect(Object.keys(hb1.votes).length).toBeGreaterThan(3)
  })

  it('reads the packed ETag of the version before this one as none, so the next pass reads every file', () => {
    const old = JSON.stringify({ v: 3, files: { bills: '"x"' }, docketed: false, texts: false })
    expect(unpackEtags(old)).toBeNull()
    expect(unpackEtags(packEtags({ bills: '"x"' }, false, false))).toMatchObject({ files: { bills: '"x"' } })
  })
})
