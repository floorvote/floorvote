import { describe, it, expect, beforeEach } from 'vitest'
import { centralFetch } from '../../src/lib/centralFetch'
import { demoCutoffDate } from '../../src/lib/demoCutoff'
import { DEMO_SEEDS } from '../../src/lib/demoSeeds'
import { CENTRAL_READS, DEMO_HEARING_WINDOW_DAYS, UNCUT_DATE_FIELDS, centralReadFor } from '../../src/lib/centralAsOf'
import { centralAnswer, centralBill, DEMO_DATE, LAST_HEARING_DAY } from '../fixtures/centralBothSides'
import type { Env } from '../../src/types'

// What a dated demo reads from central is cut to its date where the answer
// comes in, in centralFetch (#1137). Every other instance gets central's answer
// itself, the object central returned.

/** What kind of instance asks: a normal one unless a test says otherwise. */
let instance: { DEMO_MODE?: string; DEMO_SEED?: string } = {}
const DATED = { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' }

const sources = import.meta.glob<string>('../../src/**/*.ts', { query: '?raw', import: 'default', eager: true })

/** A central bound as a service, answering from the both-sides fixture, and every request it got. */
/** What central answers instead of the fixture, for the next reads. */
let override: ((url: string) => Response | undefined) | undefined

function boundCentral() {
  const requests: string[] = []
  const answers: Promise<Response>[] = []
  const env = {
    ...instance,
    CENTRAL: {
      fetch: (req: Request) => {
        requests.push(`${req.method} ${new URL(req.url).pathname.replace(/^\/api/, '')}`)
        const answer = Promise.resolve(override?.(req.url) ?? centralAnswer(req.url, { method: req.method }))
        answers.push(answer)
        return answer
      },
    },
  } as unknown as Env
  return { env, requests, answers }
}

const read = async (path: string, init?: RequestInit) => {
  const { env } = boundCentral()
  const res = await centralFetch(env, path, init)
  return { res, body: res.headers.get('content-type')?.includes('json') ? await res.json() as any : await res.text() }
}

const datedDemo = () => { instance = DATED }

beforeEach(() => {
  instance = {}
  override = undefined
})

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
/** Central answers the bill route with this bill. */
const centralHolds = (bill: object) => { override = url => (/\/bills\/[^/]+$/.test(new URL(url).pathname) ? json(bill) : undefined) }

describe('the demo date an instance cuts by', () => {
  it('is the seed\'s date on a demo whose seed declares one', () => {
    expect(DEMO_SEEDS[DATED.DEMO_SEED].date).toBe(DEMO_DATE)
    expect(demoCutoffDate(DATED)).toBe(DEMO_DATE)
  })

  it('is null on every other instance', () => {
    expect(demoCutoffDate({})).toBeNull()
    expect(demoCutoffDate({ DEMO_SEED: DATED.DEMO_SEED })).toBeNull()
    expect(demoCutoffDate({ DEMO_MODE: 'false', DEMO_SEED: DATED.DEMO_SEED })).toBeNull()
    expect(demoCutoffDate({ DEMO_MODE: 'true' })).toBeNull()
    expect(demoCutoffDate({ DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' })).toBeNull()
    expect(demoCutoffDate({ DEMO_MODE: 'true', DEMO_SEED: 'no-such-seed' })).toBeNull()
  })
})

describe('an instance with no demo date', () => {
  const reads: [string, RequestInit?][] = [
    ['/bills/legiscan:9001'], ['/bills/legiscan:9001/changes'], ['/bills/legiscan:9001/text'], ['/bills/legiscan:9001/text/103'],
    ['/bills/rich-batch', { method: 'POST', body: '{"ids":["legiscan:9001"]}' }],
    ['/tenants/t/upcoming-hearings?days=30'], ['/tenants/t/body-events?from=2026-01-01&to=2026-12-31'], ['/some/path/added/later'],
  ]
  // A normal instance, even one that names the dated seed, and a demo on the seed with no date.
  for (const [name, bindings] of [['a normal instance', { DEMO_SEED: DATED.DEMO_SEED }], ['a demo on the lake-michigan seed', { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' }]] as const) {
    it(`gets the very promise central returned, for every path it reads: ${name}`, () => {
      instance = bindings
      for (const [path, init] of reads) {
        const { env, answers, requests } = boundCentral()
        const returned = centralFetch(env, path, init)
        expect(returned, path).toBe(answers[0])
        expect(requests, path).toHaveLength(1)
      }
    })
  }

  it('reads a bill with everything central sent', async () => {
    const { body } = await read('/bills/legiscan:9001')
    expect(body).toEqual(centralBill())
  })
})

describe('a dated demo', () => {
  beforeEach(datedDemo)

  it('reads only the actions on or before its date, in their order with their dates', async () => {
    const { body } = await read('/bills/legiscan:9001')
    expect(body.actions.map((a: any) => [a.order, a.date, a.description])).toEqual([
      [1, '2026-01-10', 'Introduced'],
      [2, '2026-02-19', 'Read a third time and passed, Ayes 93, Noes 0'],
      [3, '2026-03-06', 'Received from Assembly'],
    ])
  })

  it('reads the last action as the last one on or before its date', async () => {
    const { body } = await read('/bills/legiscan:9001')
    expect([body.lastAction, body.lastActionDate]).toEqual(['Received from Assembly', '2026-03-06'])
  })

  it('reads only the text versions on or before its date, and the hash of the newest of them', async () => {
    const { body } = await read('/bills/legiscan:9001')
    expect(body.texts.map((t: any) => [t.docId, t.date])).toEqual([['101', '2026-01-10'], ['102', '2026-03-06']])
    expect(body.textHash).toBe('hash-102')
  })

  it('reads only the roll calls, amendments, supplements, and referrals on or before its date', async () => {
    const { body } = await read('/bills/legiscan:9001')
    expect(body.votes.map((v: any) => v.date)).toEqual(['2026-02-19'])
    // An amendment with no date at all stays: there is nothing to cut it by.
    expect(body.amendments.map((a: any) => a.title)).toEqual(['Amendment before', 'Amendment with no date'])
    expect(body.supplements.map((s: any) => s.title)).toEqual(['Fiscal note before'])
    expect(body.referrals.map((r: any) => r.date)).toEqual(['2026-01-15'])
  })

  it('drops a provider date field that is after its date', async () => {
    const { body } = await read('/bills/legiscan:9001')
    expect(body.extras.fields.map((f: any) => f.key)).not.toContain('effective')
  })

  it('shows no undated provider field on a bill with an action after its date: the act number of a cut enactment', async () => {
    const { body } = await read('/bills/legiscan:9001')
    expect(body.extras.fields.map((f: any) => f.key)).toEqual(['introduced'])
  })

  it('keeps the undated provider fields of a bill with no action after its date', async () => {
    const bill = centralBill()
    centralHolds({ ...bill, actions: bill.actions.slice(0, 3), lastAction: 'Received from Assembly', lastActionDate: '2026-03-06' })
    const { body } = await read('/bills/legiscan:9001')
    expect(body.extras.fields.map((f: any) => f.key)).toEqual(['introduced', 'act'])
  })

  it('names the committee of the last referral kept as pending, when a later referral was cut', async () => {
    const { body } = await read('/bills/legiscan:9001')
    expect(body.committee).toEqual({ committeeId: '30', name: 'Environment', chamber: 'A' })
  })

  it('names no pending committee when every referral was cut', async () => {
    const bill = centralBill()
    centralHolds({ ...bill, referrals: bill.referrals.slice(1) })
    const { body } = await read('/bills/legiscan:9001')
    expect(body.committee).toBeNull()
  })

  it('leaves the pending committee as central named it when no referral was cut', async () => {
    const bill = centralBill()
    centralHolds({ ...bill, referrals: bill.referrals.slice(0, 1) })
    const { body } = await read('/bills/legiscan:9001')
    expect(body.committee).toEqual(bill.committee)
  })

  it('gives the model a PDF as base64, when the newest text on or before its date is one', async () => {
    const bytes = new Uint8Array(70_000).map((_, i) => i % 251)
    override = url => (/\/text\/102$/.test(new URL(url).pathname) ? new Response(bytes, { headers: { 'content-type': 'application/pdf' } }) : undefined)
    const { body } = await read('/bills/legiscan:9001/text')
    expect(body).toMatchObject({ type: 'pdf', docId: '102', textHash: 'hash-102' })
    expect(Uint8Array.from(atob(body.content), c => c.charCodeAt(0))).toEqual(bytes)
  })

  it(`keeps hearings up to ${DEMO_HEARING_WINDOW_DAYS} days ahead of its date, and none later`, async () => {
    expect(DEMO_HEARING_WINDOW_DAYS).toBe(30)
    const bill = (await read('/bills/legiscan:9001')).body
    expect(bill.calendar.map((e: any) => e.date)).toEqual(['2026-02-18', '2026-03-11', LAST_HEARING_DAY])
    const upcoming = (await read('/tenants/t/upcoming-hearings?days=60&billIds=9001')).body
    expect(upcoming.map((e: any) => e.date)).toEqual(['2026-03-11', LAST_HEARING_DAY])
    const events = (await read('/tenants/t/body-events?from=2026-01-01&to=2026-12-31')).body
    expect(events.events.map((e: any) => e.uid)).toEqual(['ev-before', 'ev-ahead', 'ev-edge'])
    expect(events.capabilities).toEqual({ WI: { bodyEvents: true, deadlines: false } })
  })

  it('reads only the changes central detected on or before its date', async () => {
    const { body } = await read('/bills/legiscan:9001/changes')
    expect(body.changes.map((c: any) => c.id)).toEqual(['c2', 'c1'])
  })

  it('reads only the export rows on or before its date', async () => {
    const { body } = await read('/bills/rich-batch', { method: 'POST', body: JSON.stringify({ ids: ['legiscan:9001'] }) })
    const rich = body.byId['9001']
    expect(rich.votes.map((v: any) => v.date)).toEqual(['2026-02-19'])
    expect(rich.amendments.map((a: any) => a.title)).toEqual(['Amendment before', 'Amendment with no date'])
    expect(rich.supplements.map((s: any) => s.title)).toEqual(['Fiscal note before'])
  })

  it('serves a document dated on or before its date, and refuses a later one', async () => {
    const kept = await read('/bills/legiscan:9001/text/102')
    expect([kept.res.status, kept.body]).toEqual([200, '<p>Text of document 102</p>'])
    const later = await read('/bills/legiscan:9001/text/103')
    expect(later.res.status).toBe(404)
  })

  it('gives the model the newest text on or before its date, named as that document', async () => {
    const { res, body } = await read('/bills/legiscan:9001/text')
    expect(res.status).toBe(200)
    expect(body).toEqual({ type: 'html', content: '<p>Text of document 102</p>', docId: '102', textHash: 'hash-102' })
  })

  it('leaves an answer that is not a success as central sent it', async () => {
    const { res } = await read('/bills/legiscan:9001/text/999')
    expect(res.status).toBe(404)
  })

  it('refuses a path no one has decided how to cut', async () => {
    const { env } = boundCentral()
    await expect(centralFetch(env, '/some/path/added/later')).rejects.toThrow(/no dated-demo decision/)
  })
})

describe('the instance\'s source', () => {
  it('imports no node: module, so a Worker loads without nodejs_compat', () => {
    const importers = Object.entries(sources)
      .filter(([file, text]) => !file.endsWith('.test.ts') && /(from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]node:/.test(text))
      .map(([file]) => file.replace(/^.*\/src\//, ''))
    expect(importers).toEqual([])
  })
})

describe('every central read', () => {
  /** Each `centralFetch(env, <path>)` in the instance's source, as `METHOD /path` with `x` for each interpolation. */
  function callSites(): { file: string; method: string; path: string }[] {
    const found: { file: string; method: string; path: string }[] = []
    for (const [file, text] of Object.entries(sources)) {
      if (file.endsWith('.test.ts') || file.endsWith('lib/centralFetch.ts') || file.endsWith('lib/centralAsOf.ts')) continue
      for (const call of text.matchAll(/centralFetch\(\s*[\w.]+,\s*([^\n]*)/g)) {
        const literal = /^[`'"]([^`'"]*)[`'"]/.exec(call[1])
        // A path that is not written at the call cannot be checked here: write it there.
        expect(literal, `${file}: centralFetch's path must be a literal at the call`).not.toBeNull()
        // The method is written within the call's first lines, or it is a GET.
        const method = /method:\s*'POST'/.test(text.slice(call.index).split('\n').slice(0, 3).join('\n')) ? 'POST' : 'GET'
        found.push({ file, method, path: literal![1].replace(/\$\{[^}]*\}/g, 'x').split('?')[0] })
      }
    }
    return found
  }

  it('has a decision for a dated demo, so a call added later fails here until it has one', () => {
    const sites = callSites()
    // The scan found the calls: the bill page's, the export's, and the calendar's among them.
    expect(sites.length).toBeGreaterThanOrEqual(25)
    expect(sites.map(s => s.path)).toEqual(expect.arrayContaining(['/bills/x', '/bills/rich-batch', '/tenants/x/body-events', '/bills/x/text/x']))
    const undecided = sites.filter(s => !centralReadFor(s.method, s.path)).map(s => `${s.method} ${s.path} (${s.file})`)
    expect(undecided).toEqual([])
  })

  it('says why, for each', () => {
    expect(CENTRAL_READS.length).toBeGreaterThan(0)
    for (const r of CENTRAL_READS as readonly { path: string; why: string }[]) expect(r.why.length, r.path).toBeGreaterThan(20)
  })

  /** Every `YYYY-MM-DD` in a value, with the path of keys to it. */
  function dates(value: unknown, at: string[] = []): { at: string[]; day: string }[] {
    if (typeof value === 'string') return /^\d{4}-\d{2}-\d{2}/.test(value) ? [{ at, day: value.slice(0, 10) }] : []
    if (Array.isArray(value)) return value.flatMap(v => dates(v, at))
    if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => dates(v, [...at, k]))
    return []
  }

  it('returns nothing dated after the demo date on a dated demo, hearings in the window aside', async () => {
    datedDemo()
    const samples: Record<string, [string, RequestInit?]> = {
      'GET /bills/:id': ['/bills/legiscan:9001'],
      'GET /bills/:id/text': ['/bills/legiscan:9001/text'],
      'GET /bills/:id/text/:docId': ['/bills/legiscan:9001/text/103'],
      'GET /bills/:id/changes': ['/bills/legiscan:9001/changes'],
      'POST /bills/rich-batch': ['/bills/rich-batch', { method: 'POST', body: '{"ids":["legiscan:9001"]}' }],
      'GET /tenants/:id/upcoming-hearings': ['/tenants/t/upcoming-hearings?days=60'],
      'GET /tenants/:id/body-events': ['/tenants/t/body-events?from=2026-01-01&to=2026-12-31'],
    }
    const cutting = (CENTRAL_READS as readonly { method: string; path: string; cut: string }[]).filter(r => r.cut !== 'none')
    // Every read that cuts has a sample below, so a new one is checked or fails here.
    expect(cutting.map(r => `${r.method} ${r.path}`).sort()).toEqual(Object.keys(samples).sort())
    const hearingKeys = new Set(['calendar', 'events'])
    for (const [name, [path, init]] of Object.entries(samples)) {
      const { body } = await read(path, init)
      const found = dates(body).filter(d => !(d.at.length === 1 && UNCUT_DATE_FIELDS.includes(d.at[0])))
      expect(found.length > 0 || name.includes('text'), `${name}: the sample has dates`).toBe(true)
      for (const d of found) {
        const hearing = name.includes('upcoming-hearings') || d.at.some(k => hearingKeys.has(k))
        expect(d.day <= (hearing ? LAST_HEARING_DAY : DEMO_DATE), `${name}: ${d.at.join('.')} = ${d.day}`).toBe(true)
      }
    }
  })

  it('returns the later entries too on a normal instance', async () => {
    const { body } = await read('/bills/legiscan:9001')
    expect(dates(body).some(d => d.day > LAST_HEARING_DAY)).toBe(true)
  })
})
