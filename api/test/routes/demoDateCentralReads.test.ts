import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { env } from 'cloudflare:test'
import { appFetch, clearDb, seedBill, seedSession, seedUser, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig } from '../../src/db/schema'
import { processCentralNotification } from '../../src/queue/processor'
import { syncBodyEvents } from '../../src/lib/bodyEvents'
import { AMENDMENTS, centralAnswer, centralBill, DEMO_DATE, LAST_HEARING_DAY, SUPPLEMENTS } from '../fixtures/centralBothSides'

// What an instance's routes serve of central's data, on a dated demo and on
// every other instance (#1137). Central is the both-sides fixture: each kind of
// entry on both sides of the demo date, 2026-03-06. Only the dated demo cuts.

// The seed that declares the demo date 2026-03-06 (lib/demoSeeds).
const DATED_SEED = 'lake-michigan-2026-03'

const HANDLE = 'bill:9001'
const datedDemo = { ...env, DEMO_MODE: 'true', DEMO_SEED: DATED_SEED }
const undatedDemo = { ...env, DEMO_MODE: 'true' }
// A normal instance never has a demo date, whatever seed it names.
const normal = { ...env, DEMO_SEED: DATED_SEED }
const YEAR = 'from=2026-01-01&to=2026-12-31'

let cookie: string
let billId: string

beforeEach(async () => {
  await clearDb()
  cookie = `session=${await seedSession(await seedUser({ email: 'owner@x.com', role: 'owner' }))}`
  await getDb(env.DB).insert(associationConfig).values({ key: 'state_coverage', value: '["WI"]' })
  billId = await seedBill({ externalId: HANDLE, billNumber: 'AB131', state: 'WI', priority: 'high' })
  stubFetch(centralAnswer)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const get = async (path: string, bindings: object) => {
  const res = await appFetch(path, { headers: { Cookie: cookie } }, bindings)
  return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() as any : await res.text() }
}

/** Central delivers the bill, as a demo's fill and a metadata refresh do. */
const deliver = (bindings: object, flags: object) =>
  processCentralNotification({ tenantId: 'bpc-test', billId: HANDLE, matchType: 'keyword', ...flags }, bindings as any, getDb(env.DB))

const ALL_ACTIONS = centralBill().actions.map(a => [a.date, a.description])

describe('the bill page on a dated demo', () => {
  it('shows only the actions on or before the demo date, in their order with their dates', async () => {
    await deliver(datedDemo, { metadataOnly: true })
    const { body } = await get(`/api/bills/${billId}`, datedDemo)
    expect(body.history.map((h: any) => [h.date, h.action])).toEqual(ALL_ACTIONS.slice(0, 3))
    expect([body.lastAction, body.lastActionDate]).toEqual(['Received from Assembly', '2026-03-06'])
  })

  it('shows only the text versions on or before the demo date', async () => {
    await deliver(datedDemo, { forceMetadata: true })
    const { body } = await get(`/api/bills/${billId}`, datedDemo)
    expect(body.texts.map((t: any) => [t.docId, t.date])).toEqual([['102', '2026-03-06'], ['101', '2026-01-10']])
  })

  it('opens a text version from before the demo date, and has none from after it', async () => {
    expect(await get(`/api/bills/${billId}/text/102`, datedDemo)).toEqual({ status: 200, body: '<p>Text of document 102</p>' })
    expect((await get(`/api/bills/${billId}/text/103`, datedDemo)).status).toBe(404)
  })

  it('shows only the roll calls, amendments, supplements, and referrals on or before the demo date', async () => {
    const { body } = await get(`/api/bills/${billId}`, datedDemo)
    expect(body.voteSummary.map((v: any) => v.date)).toEqual(['2026-02-19'])
    expect(body.amendments.map((a: any) => a.title)).toEqual(['Amendment before', 'Amendment with no date'])
    expect(body.supplements.map((s: any) => s.title)).toEqual(['Fiscal note before'])
    expect(body.referrals.map((r: any) => r.date)).toEqual(['2026-01-15'])
    // The act number belongs to an enactment after the date, and the pending committee to a referral after it.
    expect(body.extras.fields.map((f: any) => f.key)).toEqual(['introduced'])
    expect(body.committee).toEqual({ committeeId: '30', name: 'Environment', chamber: 'A' })
  })

  it('shows only the changes central detected on or before the demo date', async () => {
    const { body } = await get(`/api/bills/${billId}/changes`, datedDemo)
    expect(body.changes.map((c: any) => c.id)).toEqual(['c2', 'c1'])
  })
})

describe('the calendar on a dated demo', () => {
  it('shows committee events up to 30 days ahead of the demo date, and none later', async () => {
    await syncBodyEvents(datedDemo as any, getDb(env.DB))
    const { body } = await get(`/api/calendar/events?${YEAR}`, datedDemo)
    expect(body.map((e: any) => [e.uid, e.date])).toEqual([['ev-before', '2026-03-02'], ['ev-ahead', '2026-03-11'], ['ev-edge', LAST_HEARING_DAY]])
  })
})

describe('the export on a dated demo', () => {
  it('lists only the roll calls, amendments, and supplements on or before the demo date', async () => {
    const { body } = await get('/api/admin/export/rich', datedDemo)
    expect(body.votes.map((v: any) => v.date)).toEqual(['2026-02-19'])
    expect(body.amendments.map((a: any) => a.title)).toEqual(['Amendment before', 'Amendment with no date'])
    expect(body.supplements.map((s: any) => s.title)).toEqual(['Fiscal note before'])
  })
})

// The twins: the same central, and everything it sent.
for (const [name, bindings] of [['a normal instance', normal], ['a demo whose seed has no date', undatedDemo]] as const) {
  describe(`the same reads on ${name}`, () => {
    it('show every action, and the last action central named', async () => {
      await deliver(bindings, { metadataOnly: true })
      const { body } = await get(`/api/bills/${billId}`, bindings)
      expect(body.history.map((h: any) => [h.date, h.action])).toEqual(ALL_ACTIONS)
      expect([body.lastAction, body.lastActionDate]).toEqual(['Published as Act 99', '2026-05-01'])
    })

    it('open every text version', async () => {
      for (const doc of ['101', '102', '103']) {
        expect(await get(`/api/bills/${billId}/text/${doc}`, bindings)).toEqual({ status: 200, body: `<p>Text of document ${doc}</p>` })
      }
    })

    it('show every roll call, amendment, supplement, and referral', async () => {
      const { body } = await get(`/api/bills/${billId}`, bindings)
      expect(body.voteSummary.map((v: any) => v.date)).toEqual(['2026-02-19', '2026-03-10'])
      expect(body.amendments).toEqual(AMENDMENTS)
      expect(body.supplements).toEqual(SUPPLEMENTS)
      expect(body.referrals.map((r: any) => r.date)).toEqual(['2026-01-15', '2026-03-07'])
      expect(body.extras.fields.map((f: any) => f.key)).toEqual(['introduced', 'effective', 'act'])
      expect(body.committee).toEqual({ committeeId: '31', name: 'Joint Committee on Finance', chamber: 'J' })
    })

    it('show every change', async () => {
      const { body } = await get(`/api/bills/${billId}/changes`, bindings)
      expect(body.changes.map((c: any) => c.id)).toEqual(['c3', 'c2', 'c1'])
    })

    it('show every committee event', async () => {
      await syncBodyEvents(bindings as any, getDb(env.DB))
      const { body } = await get(`/api/calendar/events?${YEAR}`, bindings)
      expect(body.map((e: any) => e.uid)).toEqual(['ev-before', 'ev-ahead', 'ev-edge', 'ev-late'])
    })

    it('export every roll call, amendment, and supplement', async () => {
      const { body } = await get('/api/admin/export/rich', bindings)
      expect(body.votes.map((v: any) => v.date)).toEqual(['2026-02-19', '2026-03-10'])
      expect(body.amendments).toHaveLength(4)
      expect(body.supplements).toHaveLength(2)
    })
  })
}

describe('the same delivery on a demo whose seed has no date', () => {
  it('stores every text version', async () => {
    await deliver(undatedDemo, { forceMetadata: true })
    const { body } = await get(`/api/bills/${billId}`, undatedDemo)
    expect(body.texts.map((t: any) => t.docId)).toEqual(['103', '102', '101'])
  })
})

describe('every route that serves central data', () => {
  const sources = import.meta.glob<string>('../../src/**/*.ts', { query: '?raw', import: 'default', eager: true })

  /**
   * Each source file that reads central, and the routes below that serve what
   * it read (or why no route serves it). A file that starts reading central
   * fails the first test here until it is listed, with its routes added below.
   */
  const READERS: Record<string, string[] | string> = {
    'routes/billsApi/detail.ts': ['/api/bills/:id'],
    'routes/billsApi/lookupRoutes.ts': ['/api/bills/:id/changes'],
    'routes/billsApi/textRoutes.ts': ['/api/bills/:id/text/:docId'],
    'routes/billsApi/labelRoutes.ts': ['/api/bills/labels'],
    'routes/exportApi.ts': ['/api/admin/export/rich'],
    'routes/stats.ts': ['/api/stats'],
    'routes/configApi.ts': ['/api/config'],
    'queue/processor.ts': ['/api/bills/:id', '/api/admin/export/bills'],
    'lib/bodyEvents.ts': ['/api/calendar/events'],
    'lib/groupSupplements.ts': ['/api/bills/:id'],
    'lib/analysisInputs.ts': 'The text the model reads. A dated demo is given the newest text on or before its date (centralAsOf.test.ts).',
    'lib/demoFreeze.ts': 'The bill freeze asking where each bill stood on the demo date. Central answers as of that date, and no route serves the answer.',
    'lib/verifyAi.ts': 'An operator check that analyzes one bill and stores nothing. Off on a demo.',
    'lib/deliveryProbe.ts': 'Reads a bill to prove delivery works, and serves none of it.',
    'lib/eventRules.ts': 'The names of states, committees, and event types for the event rules. No dated entry.',
    'lib/legislativeSessions.ts': 'The instance\'s copy of each state\'s session order. No dated entry, and the hourly job that fills it never runs on a demo.',
    'lib/staleKeywordMatch.ts': 'A write: tells central a match type.',
    'lib/superadminProfile.ts': 'A write: a superadmin\'s profile.',
    'lib/superadminCentral.ts': 'The operator\'s superadmin emails. No legislative data.',
    'lib/demoResetAndSeed.ts': 'A write: asks central to deliver the demo\'s bills.',
    'lib/calendarBackfill.ts': 'A write: asks central to deliver a bill\'s hearings.',
    'lib/companionAnalysis.ts': 'Writes: ask central to deliver companions.',
    'routes/adminApi.ts': 'Writes: keyword sync and promoting a bill.',
    'routes/billsApi/bulkRoutes.ts': 'A write: promoting bills.',
    'routes/billsApi/draftRoutes.ts': 'A write (promoting a bill), and the current session\'s years for a draft. No dated entry.',
    'cron/sync.ts': 'A write: registers the instance.',
    'index.ts': 'A write: registers the instance.',
  }

  it('is listed here, with the reads behind it', () => {
    const readers = Object.entries(sources)
      .filter(([file, text]) => !file.endsWith('.test.ts') && !/lib\/central(Fetch|AsOf)\.ts$/.test(file) && /centralFetch\(/.test(text))
      .map(([file]) => file.replace(/^.*\/src\//, ''))
    expect(readers.sort()).toEqual(Object.keys(READERS).sort())
  })

  /** Every `YYYY-MM-DD` in a value, with the path of keys to it. */
  function dates(value: unknown, at: string[] = []): { at: string[]; day: string }[] {
    if (typeof value === 'string') return /^\d{4}-\d{2}-\d{2}/.test(value) ? [{ at, day: value.slice(0, 10) }] : []
    if (Array.isArray(value)) return value.flatMap(v => dates(v, at))
    if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => dates(v, [...at, k]))
    return []
  }

  // When the instance itself wrote or read a row, on the real clock. Not central's data.
  const INSTANCE_STAMPS = new Set(['createdAt', 'updatedAt', 'centralSyncedAt', 'aiProcessedAt', 'analysisAiProcessedAt', 'newMatchAt', 'triagedAt', 'votedAt', 'cachedAt', 'lastSeenFeed', 'acceptedAt', 'fullyIngestedAt'])
  // Central's version stamp for the bill, stored as it came (UNCUT_DATE_FIELDS in lib/centralAsOf.ts): the instance
  // tells a newer copy from an older one by it. Only the admin export of the bills table serves it.
  const STORED_UNCUT = new Set(['providerUpdatedAt'])

  async function served(bindings: object) {
    await deliver(bindings, { forceMetadata: true })
    await syncBodyEvents(bindings as any, getDb(env.DB))
    const paths: Record<string, string> = {
      '/api/bills/:id': `/api/bills/${billId}`,
      '/api/bills/:id/changes': `/api/bills/${billId}/changes`,
      '/api/bills/:id/text/:docId': `/api/bills/${billId}/text/103`,
      '/api/bills/labels': '/api/bills/labels?state=WI',
      '/api/admin/export/rich': '/api/admin/export/rich',
      '/api/admin/export/bills': '/api/admin/export/bills',
      '/api/stats': '/api/stats',
      '/api/config': '/api/config',
      '/api/calendar/events': `/api/calendar/events?${YEAR}`,
    }
    // Every route a reader names is one this test calls.
    expect([...new Set(Object.values(READERS).flatMap(r => (Array.isArray(r) ? r : [])))].sort()).toEqual(Object.keys(paths).sort())
    const found: { route: string; at: string; day: string }[] = []
    for (const [route, path] of Object.entries(paths)) {
      const { status, body } = await get(path, bindings)
      expect([200, 404], `${route} answered ${status}`).toContain(status)
      for (const d of dates(body)) {
        if (!INSTANCE_STAMPS.has(d.at[d.at.length - 1]) && !STORED_UNCUT.has(d.at[d.at.length - 1])) found.push({ route, at: d.at.join('.'), day: d.day })
      }
    }
    return found
  }

  it('returns nothing dated after the demo date on a dated demo, hearings in the window aside', async () => {
    const found = await served(datedDemo)
    expect(found.length).toBeGreaterThan(10)
    const late = found.filter(d => d.day > (d.route === '/api/calendar/events' ? LAST_HEARING_DAY : DEMO_DATE))
    expect(late).toEqual([])
  })

  it('returns the later entries too on a demo whose seed has no date', async () => {
    const found = await served(undatedDemo)
    const late = found.filter(d => d.day > (d.route === '/api/calendar/events' ? LAST_HEARING_DAY : DEMO_DATE))
    expect(new Set(late.map(d => d.route))).toEqual(new Set(['/api/bills/:id', '/api/bills/:id/changes', '/api/admin/export/rich', '/api/admin/export/bills', '/api/calendar/events']))
  })
})
