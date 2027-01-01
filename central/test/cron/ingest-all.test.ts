import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'
import { clearDb } from '../helpers/migrations'

// A provider whose full ingest is cheap (Provider.ingestAll, #835) has every
// changed bill of its states fully ingested, tracked or not, and never-ingested
// bills drain at most `perPass` a pass. Driven through runSnapshotSync with the
// test-only example provider declaring it, against a migrated D1, with the
// ingest run for real between passes. The instance has no keywords, so no bill
// is tracked and every queued ingest is one ingestAll made.
vi.mock('../../src/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/providers')>()
  const { example } = await import('../providers/example')
  const PROVIDERS = [...actual.PROVIDERS, example]
  const findProvider = (id: string | null | undefined) => PROVIDERS.find(p => p.id === id)
  return {
    ...actual,
    PROVIDERS,
    findProvider,
    getProvider: (id: string) => {
      const p = findProvider(id)
      if (!p) throw new Error(`unknown provider: ${id}`)
      return p
    },
  }
})
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in this test') }))
/** Set to make the next ingest fail partway, after its bills upsert and before its calendar write. */
const failNextIngest = { on: false }
/** Bills whose every ingest fails at the same point (a provider that keeps failing them). */
const failingBills = new Set<number>()
vi.mock('../../src/lib/committees', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/committees')>('../../src/lib/committees')
  return {
    ...actual,
    upsertCommittees: vi.fn(async (...args: Parameters<typeof actual.upsertCommittees>) => {
      if (failNextIngest.on) {
        failNextIngest.on = false
        throw new Error('ingest killed partway')
      }
      if (failingBills.has(args[1].bill_id)) throw new Error(`ingest of ${args[1].bill_id} keeps failing`)
      return actual.upsertCommittees(...args)
    }),
  }
})

import { runSnapshotSync } from '../../src/cron/sync-snapshots'
import { processIngestorQueue } from '../../src/queue/processor'
import { tenantQueueBindingName } from '../../src/lib/tenantQueue'
import { example, exampleFeed, type ExampleRecord } from '../providers/example'
import { PROVIDERS } from '../../src/providers'
import type { Provider } from '../../src/providers'
import migration0049 from '../../migrations/0049_bill_first_ingest_queued_at.sql?raw'

const rec = (n: number, Title = `Measure ${n} Act of 2026`): ExampleRecord => ({
  Number: `B26-${String(n).padStart(4, '0')}`, Title, Status: 'Introduced', Introduced: '2026-01-13',
  Page: `https://legislature.example/bills/${n}`,
  LawNumber: null, EffectiveDate: null, Packet: null, WithdrawnBy: null, InternalId: 0, Attachments: [],
})

/** The example provider declaring ingestAll, with its ingests on a queue of its own. */
const cheap = (perPass: number): Provider => ({ ...example, ingestAll: { perPass }, ingestQueue: 'LIMS_INGESTOR_QUEUE' })

/**
 * `cheap`, with two sessions in the state, as Virginia has. The feed's records
 * numbered B26- are the first session's, and S26- the second's.
 */
const cheapTwoSessions = (perPass: number): Provider => ({
  ...cheap(perPass),
  async listSessions(_state, ctx) {
    const ids = await ctx.ids('session', ['2026', '2026S'])
    return [
      { session_id: ids.get('2026')!, session_name: '2026 Session', session_tag: '2026', year_start: 2026, year_end: 2026, prior: 0, sine_die: 0 },
      { session_id: ids.get('2026S')!, session_name: '2026 Special Session', session_tag: '2026S', year_start: 2026, year_end: 2026, prior: 0, sine_die: 0 },
    ]
  },
  async snapshot(session, ctx) {
    const prefix = session.sessionTag === '2026S' ? 'S26-' : 'B26-'
    const records = exampleFeed.records.filter(r => r.Number.startsWith(prefix))
    const ids = await ctx.ids('bill', records.map(r => r.Number))
    return {
      records: records.map(r => ({ billId: ids.get(r.Number)!, nativeKey: r.Number, raw: r, hash: `${r.Number}:${r.Title}:${r.Status}` })),
    }
  },
})

const mockQueue = () => ({ sendBatch: vi.fn().mockResolvedValue(undefined), send: vi.fn().mockResolvedValue(undefined) })
type MockQueue = ReturnType<typeof mockQueue>
const bodies = (q: MockQueue): any[] => [
  ...q.send.mock.calls.map((c: any) => c[0]),
  ...q.sendBatch.mock.calls.flatMap((c: any) => c[0].map((m: any) => m.body)),
]

/**
 * One hourly pass of `provider`, then the ingest of every bill it queued on
 * the provider's own queue (unless `ingest` is false). Returns the bill ids
 * queued there, what the shared queue got, the bill ids the instance was sent
 * as stubs, and the full messages it was sent. `fail` names bills whose
 * ingest runs and fails (a provider that keeps failing them).
 */
async function pass(provider: Provider, opts: { ingest?: boolean; fail?: number[]; bound?: boolean } = {}) {
  const db = drizzle(env.DB, { schema })
  const own = mockQueue()
  const shared = mockQueue()
  const team = mockQueue()
  const e = {
    ...(env as any), ADMIN_SECRET: 'test-secret',
    INGESTOR_QUEUE: shared, [tenantQueueBindingName('team')]: team,
    ...(opts.bound === false ? {} : { LIMS_INGESTOR_QUEUE: own }),
  }
  await runSnapshotSync(provider, e, db)
  const ingests = bodies(opts.bound === false ? shared : own).filter(b => b.calendarRecheck === undefined)
  if (opts.ingest !== false) {
    const messages = ingests.map(body => ({ body, ack: vi.fn(), retry: vi.fn() }))
    for (const id of opts.fail ?? []) failingBills.add(id)
    try {
      await processIngestorQueue({ messages } as any, e, db)
    } finally {
      failingBills.clear()
    }
    // A failing bill's message runs out of retries here: it is not run again.
    for (const m of messages) expect(m.retry).toHaveBeenCalledTimes(opts.fail?.includes(m.body.billId) ? 1 : 0)
  }
  // What the ingests just sent the instance is full messages; stubs are what the pass sent before them.
  return {
    queued: ingests.map(b => b.billId as number).sort((a, b) => a - b),
    shared: bodies(shared).filter(b => b.calendarRecheck === undefined),
    stubbed: bodies(team).filter(b => b.stubOnly).map(b => Number(String(b.billId).split(':')[1])).sort((a, b) => a - b),
    ingestOrder: ingests.map(b => b.billId as number),
    bodies: ingests,
    full: bodies(team).filter(b => !b.stubOnly),
  }
}

function feed(records: ExampleRecord[]) {
  exampleFeed.records = structuredClone(records)
  exampleFeed.etag = undefined
  exampleFeed.partial = undefined
  exampleFeed.unchanged = undefined
  exampleFeed.hold = undefined
}

async function allBillIds(): Promise<number[]> {
  const rows = await env.DB.prepare(`SELECT bill_id FROM bills WHERE provider = 'example' ORDER BY bill_id`).all<{ bill_id: number }>()
  return rows.results.map(r => r.bill_id)
}

async function ingested(): Promise<number[]> {
  const rows = await env.DB.prepare(`SELECT bill_id FROM bills WHERE provider = 'example' AND texts_fetched_at IS NOT NULL ORDER BY bill_id`)
    .all<{ bill_id: number }>()
  return rows.results.map(r => r.bill_id)
}

beforeEach(async () => {
  await clearDb()
  vi.clearAllMocks()
  feed([])
  exampleFeed.asked = []
  const db = drizzle(env.DB, { schema })
  // No keywords: nothing this instance holds is tracked.
  await db.insert(schema.tenants).values({ tenantId: 'team', name: 'Team', stateCoverage: '["ZZ"]', active: true })
  const { app } = await import('../../src/index')
  const claim = await app.fetch(new Request('http://central/api/admin/state-providers/ZZ', {
    method: 'POST', headers: { 'x-admin-secret': 'test-secret', 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'example' }),
  }), { ...(env as any), ADMIN_SECRET: 'test-secret' })
  expect(claim.status).toBe(200)
})

describe('a provider that declares ingestAll', () => {
  it('queues every changed bill already fully ingested, past perPass, and stubs none of them', async () => {
    const records = [1, 2, 3].map(n => rec(n))
    feed(records)
    await pass(cheap(10))
    const ids = await allBillIds()
    expect(await ingested()).toEqual(ids)

    feed(records.map(r => ({ ...r, Title: `${r.Title}, as amended` })))
    const { queued, stubbed, shared, full } = await pass(cheap(1))
    expect(queued).toEqual(ids)
    expect(stubbed).toEqual([])
    expect(shared).toEqual([])
    // Each arrives as the ingest's full message, untracked.
    for (const id of ids) {
      expect(full).toContainEqual(expect.objectContaining({ tenantId: 'team', billId: `legiscan:${id}`, matchType: null }))
    }
  })

  it('queues exactly perPass never-ingested bills a pass, and the rest on later passes, until none remain', async () => {
    feed([1, 2, 3, 4, 5].map(n => rec(n)))
    const counts: number[] = []
    const seen = new Set<number>()
    for (let i = 0; i < 4; i++) {
      const { queued } = await pass(cheap(2))
      counts.push(queued.length)
      for (const id of queued) {
        expect(seen.has(id)).toBe(false)
        seen.add(id)
      }
    }
    expect(counts).toEqual([2, 2, 1, 0])
    expect([...seen].sort((a, b) => a - b)).toEqual(await allBillIds())
    expect(await ingested()).toEqual(await allBillIds())
  })

  it('queues at most perPass on a new session\'s first pass, and stubs the rest', async () => {
    feed([1, 2, 3, 4, 5].map(n => rec(n)))
    const { queued, stubbed } = await pass(cheap(2), { ingest: false })
    const ids = await allBillIds()
    expect(ids).toHaveLength(5)
    expect(queued).toHaveLength(2)
    // A bill queued for its ingest gets the full message from it, not a stub.
    expect(stubbed).toEqual(ids.filter(id => !queued.includes(id)))
  })

  it('sends its ingests to the provider\'s own queue, none to the shared one', async () => {
    feed([1, 2, 3].map(n => rec(n)))
    const { queued, shared } = await pass(cheap(10), { ingest: false })
    expect(queued).toEqual(await allBillIds())
    expect(shared).toEqual([])
  })

  it('queues a tracked bill\'s ingest ahead of the backfill', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.keywordRegistry).values({ tenantId: 'team', keyword: 'library' })
    feed([rec(1), rec(2), rec(3, 'Library Hours Act of 2026')])
    const { ingestOrder } = await pass(cheap(10), { ingest: false })
    const tracked = (await db.select().from(schema.bills).where(eq(schema.bills.billNumber, 'B26-0003')).get())!.billId
    expect(ingestOrder).toHaveLength(3)
    expect(ingestOrder[0]).toBe(tracked)
  })
})

describe('a never-ingested bill', () => {
  it('gets a quiet first ingest: its backlog of actions and past hearings reaches instances as data, not as changes', async () => {
    const meeting = { Id: 'm1', Date: '2026-01-20', Title: 'Committee hearing', Removed: false }
    const records = [{ ...rec(1), Meetings: [meeting] }]
    feed(records)
    // perPass 0: the first pass only stubs it.
    await pass(cheap(0))
    expect(await ingested()).toEqual([])

    const { queued, full, bodies: sent } = await pass(cheap(10))
    const [id] = await allBillIds()
    expect(queued).toEqual([id])
    const msg = full.find(m => m.billId === `legiscan:${id}`)
    expect(msg).toMatchObject({ matchType: null })
    expect(msg.changes).toBeUndefined()
    expect(msg.calendar?.changes ?? []).toEqual([])
    expect(msg.calendar?.events).toHaveLength(1)
    const logged = await env.DB.prepare('SELECT COUNT(*) AS n FROM bill_change_log WHERE bill_id = ?').bind(id).first<{ n: number }>()
    expect(logged!.n).toBe(0)
    // Queued by the provider, as a first full ingest.
    expect(sent[0]).toMatchObject({ billId: id, queuedBy: 'example', firstFullIngest: true })
  })

  it('stays quiet when its first ingest fails partway and is retried', async () => {
    const meeting = { Id: 'm1', Date: '2026-01-20', Title: 'Committee hearing', Removed: false }
    feed([{ ...rec(1), Meetings: [meeting] }])
    await pass(cheap(0))
    const { bodies: sent } = await pass(cheap(10), { ingest: false })
    const [id] = await allBillIds()

    const team = mockQueue()
    const e = { ...(env as any), [tenantQueueBindingName('team')]: team }
    const db = drizzle(env.DB, { schema })
    failNextIngest.on = true
    const first = sent.map(body => ({ body, ack: vi.fn(), retry: vi.fn() }))
    await processIngestorQueue({ messages: first } as any, e, db)
    expect(first[0].retry).toHaveBeenCalled()
    // The failed attempt leaves the bill not yet fully ingested.
    expect(await ingested()).toEqual([])

    const retry = sent.map(body => ({ body, ack: vi.fn(), retry: vi.fn() }))
    await processIngestorQueue({ messages: retry } as any, e, db)
    expect(retry[0].retry).not.toHaveBeenCalled()
    const msg = bodies(team).find(m => m.billId === `legiscan:${id}` && !m.stubOnly)
    expect(msg.changes).toBeUndefined()
    expect(msg.calendar?.changes ?? []).toEqual([])
    const logged = await env.DB.prepare('SELECT COUNT(*) AS n FROM bill_change_log WHERE bill_id = ?').bind(id).first<{ n: number }>()
    expect(logged!.n).toBe(0)
    expect(await ingested()).toEqual([id])
  })

  it('leaves a tracked bill\'s first ingest to its match, loud, even while it waits', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.keywordRegistry).values({ tenantId: 'team', keyword: 'library' })
    feed([rec(1, 'Library Hours Act of 2026')])
    // The match's ingest is queued and hasn't landed by the next pass.
    const matched = await pass(cheap(10), { ingest: false })
    expect(matched.bodies).toHaveLength(1)
    expect(matched.bodies[0].firstFullIngest).toBeUndefined()
    const next = await pass(cheap(10), { ingest: false })
    expect(next.queued).toEqual([])
  })

  it('reports changes as usual once it has had its first ingest', async () => {
    feed([rec(1)])
    await pass(cheap(10))
    const meeting = { Id: 'm1', Date: '2026-01-20', Title: 'Committee hearing', Removed: false }
    feed([{ ...rec(1), Status: 'Enacted', Meetings: [meeting] }])
    const { full, bodies: sent } = await pass(cheap(10))
    expect(sent[0].firstFullIngest).toBeUndefined()
    expect(full[0].changes?.map((c: any) => c.changeType)).toContain('status_change')
  })

  it('whose ingest keeps failing goes behind untried bills, then back to stubs after three passes', async () => {
    feed([1, 2, 3, 4].map(n => rec(n)))
    const ids = (await pass(cheap(0))).stubbed
    expect(ids).toHaveLength(4)
    const [a, b, c, d] = ids
    const passes = []
    for (let i = 0; i < 6; i++) passes.push(await pass(cheap(2), { fail: [a] }))
    expect(passes.map(p => p.queued)).toEqual([[a, b], [c, d], [a], [a], [], []])
    // Given up on, it gets a stub again, so instances hold its current status.
    expect(passes[4].stubbed).toEqual([a])
    expect(passes[5].stubbed).toEqual([])
    expect(await ingested()).toEqual([b, c, d])

    // A later change reaches instances as a stub, not as an ingest.
    feed([{ ...rec(1), Status: 'Enacted' }, rec(2), rec(3), rec(4)])
    const changed = await pass(cheap(2), { fail: [a] })
    expect(changed.queued).toEqual([])
    expect(changed.stubbed).toEqual([a])
  })
})

/** Each bill's first-ingest bookkeeping, by bill id. */
async function firstIngestRows(): Promise<Map<number, { tries: number | null; queuedAt: string | null }>> {
  const rows = await env.DB.prepare(`SELECT bill_id, first_ingest_tries, first_ingest_queued_at FROM bills WHERE provider = 'example'`)
    .all<{ bill_id: number; first_ingest_tries: number | null; first_ingest_queued_at: string | null }>()
  return new Map(rows.results.map(r => [r.bill_id, { tries: r.first_ingest_tries, queuedAt: r.first_ingest_queued_at }]))
}

describe('a first full ingest still waiting in the queue (#835 follow-up)', () => {
  it('is neither queued again nor counted as a try, nor given up on, however many passes it waits', async () => {
    feed([rec(1)])
    const first = await pass(cheap(10), { ingest: false })
    const [id] = await allBillIds()
    expect(first.queued).toEqual([id])
    for (let i = 0; i < 5; i++) {
      const later = await pass(cheap(10), { ingest: false })
      expect(later.queued).toEqual([])
      // Its ingest will send the full bill, so it gets no stub while it waits.
      expect(later.stubbed).toEqual([])
    }
    expect((await firstIngestRows()).get(id)!.tries ?? 0).toBe(0)

    // The message the first pass queued lands its ingest.
    const db = drizzle(env.DB, { schema })
    const e = { ...(env as any), [tenantQueueBindingName('team')]: mockQueue() }
    const messages = first.bodies.map(body => ({ body, ack: vi.fn(), retry: vi.fn() }))
    await processIngestorQueue({ messages } as any, e, db)
    expect(await ingested()).toEqual([id])
  })

  it('counts against perPass, so the queue never holds more than perPass first ingests of the provider', async () => {
    feed([1, 2, 3, 4, 5].map(n => rec(n)))
    const counts: number[] = []
    for (let i = 0; i < 3; i++) counts.push((await pass(cheap(2), { ingest: false })).queued.length)
    expect(counts).toEqual([2, 0, 0])
  })

  it('is queued again once its message has waited a day, as one lost from the queue', async () => {
    feed([rec(1)])
    await pass(cheap(10), { ingest: false })
    const [id] = await allBillIds()
    await env.DB.prepare(`UPDATE bills SET first_ingest_queued_at = datetime('now', '-25 hours') WHERE bill_id = ?`).bind(id).run()
    const { queued } = await pass(cheap(10), { ingest: false })
    expect(queued).toEqual([id])
    // It never ran, so it has used no try.
    expect((await firstIngestRows()).get(id)!.tries ?? 0).toBe(0)
  })

  it('that runs after an earlier copy landed is skipped without a provider call', async () => {
    feed([rec(1)])
    const first = await pass(cheap(10), { ingest: false })
    const [id] = await allBillIds()
    const db = drizzle(env.DB, { schema })
    const team = mockQueue()
    const e = { ...(env as any), [tenantQueueBindingName('team')]: team }
    await processIngestorQueue({ messages: first.bodies.map(body => ({ body, ack: vi.fn(), retry: vi.fn() })) } as any, e, db)
    expect(await ingested()).toEqual([id])
    const sentBefore = bodies(team).length

    // A duplicate, as a pass before this fix queued while the first one waited,
    // of a bill a pass has stamped as waiting again since (a match's ingest landed it).
    await env.DB.prepare(`UPDATE bills SET first_ingest_queued_at = datetime('now') WHERE bill_id = ?`).bind(id).run()
    const fetchMeasure = vi.spyOn(example, 'fetchMeasure')
    const dup = first.bodies.map(body => ({ body, ack: vi.fn(), retry: vi.fn() }))
    await processIngestorQueue({ messages: dup } as any, e, db)
    expect(dup[0].ack).toHaveBeenCalled()
    expect(fetchMeasure).not.toHaveBeenCalled()
    expect(bodies(team)).toHaveLength(sentBefore)
    fetchMeasure.mockRestore()
    // It holds no slot in the provider's budget.
    expect((await firstIngestRows()).get(id)!.queuedAt).toBeNull()
  })
})

describe('migration 0049', () => {
  it('holds back the bills an earlier pass already queued, so the first pass after it queues none of them again', async () => {
    feed([1, 2, 3].map(n => rec(n)))
    await pass(cheap(0))
    const [a, b, c] = await allBillIds()
    // As the old code left them: a and b queued and counted at queue time, their messages still waiting.
    await env.DB.prepare(`UPDATE bills SET first_ingest_queued_at = NULL, first_ingest_tries = 2 WHERE bill_id IN (?, ?)`).bind(a, b).run()
    // The migration's data statements (the column and index exist already here).
    const statements = migration0049.split(';').map(q => q.trim()).filter(q => /^\s*(--[^\n]*\n\s*)*UPDATE/i.test(q))
    expect(statements).toHaveLength(1)
    await env.DB.prepare(statements[0]).run()

    // Two still wait, so a perPass of 3 leaves one slot: c.
    const { queued } = await pass(cheap(3), { ingest: false })
    expect(queued).toEqual([c])
    const rows = await firstIngestRows()
    expect(rows.get(a)!.tries).toBeNull()
    expect(rows.get(a)!.queuedAt).not.toBeNull()
  })
})

describe('untracked bills a cutover moved here (#836)', () => {
  /** As a cutover leaves the provider's bills: carried from LegiScan, each holding LegiScan's detail. */
  const carryAll = () => env.DB.prepare(`UPDATE bills SET carried_from = 'legiscan' WHERE provider = 'example'`).run()

  it('take their first ingests from perPass, the ones LegiScan fully ingested too', async () => {
    feed([1, 2, 3].map(n => rec(n)))
    await pass(cheap(10))
    await carryAll()
    const { queued, bodies: sent } = await pass(cheap(2), { ingest: false })
    expect(queued).toHaveLength(2)
    for (const body of sent) expect(body).toEqual({ billId: body.billId, queuedBy: 'example', firstFullIngest: true })
  })

  it('leave a bill filed while they wait for their turn a routine match', async () => {
    const db = drizzle(env.DB, { schema })
    feed([1, 2, 3].map(n => rec(n)))
    await pass(cheap(10))
    await carryAll()
    await db.insert(schema.keywordRegistry).values({ tenantId: 'team', keyword: 'library' })
    feed([...[1, 2, 3].map(n => rec(n)), rec(4, 'Library Hours Act of 2026')])
    const { bodies: sent } = await pass(cheap(10), { ingest: false })
    const filed = (await db.select().from(schema.bills).where(eq(schema.bills.billNumber, 'B26-0004')).get())!.billId
    expect(sent.filter(b => b.firstFullIngest)).toHaveLength(3)
    expect(sent.find(b => b.billId === filed)?.matchProvenance).toEqual({ team: 'routine' })
  })
})

describe('a provider whose own ingest queue is unbound', () => {
  const many = Array.from({ length: 250 }, (_, i) => rec(i + 1))

  it('queues at most 200 first ingests a pass on the shared queue, whatever its perPass', async () => {
    feed(many)
    const { queued } = await pass(cheap(500), { ingest: false, bound: false })
    expect(queued).toHaveLength(200)
  })

  it('still queues every changed bill it has already fully ingested', async () => {
    feed(many)
    await pass(cheap(500))
    expect(await ingested()).toHaveLength(250)
    feed(many.map(r => ({ ...r, Title: `${r.Title}, as amended` })))
    const { queued } = await pass(cheap(500), { ingest: false, bound: false })
    expect(queued).toHaveLength(250)
  })
})

describe('perPass', () => {
  it('is one budget across all of a provider\'s sessions in a pass', async () => {
    feed([
      ...[1, 2, 3].map(n => rec(n)),
      ...[1, 2, 3].map(n => ({ ...rec(n), Number: `S26-${String(n).padStart(4, '0')}` })),
    ])
    const { queued } = await pass(cheapTwoSessions(4), { ingest: false })
    expect(await allBillIds()).toHaveLength(6)
    expect(queued).toHaveLength(4)
  })
})

describe('the providers that declare ingestAll', () => {
  it('are Maryland, Virginia, and Pennsylvania at 500 a pass, DC at 200, and Congress at 2,000, and LegiScan declares nothing', () => {
    const declared = Object.fromEntries(PROVIDERS.filter(p => p.ingestAll).map(p => [p.id, p.ingestAll!.perPass]))
    expect(declared).toEqual({ mga: 500, lis: 500, palegis: 500, leginfo: 500, alison: 500, mtleg: 200, mileg: 200, mnleg: 500, waleg: 400, cga: 500, ndleg: 500, lims: 200, govinfo: 2000 })
  })
})

describe('a changed bill queued again before its ingest lands', () => {
  /** Runs these message bodies through the ingestor, each as a first delivery unless `attempts` says otherwise. */
  async function run(sent: any[], opts: { attempts?: number } = {}) {
    const db = drizzle(env.DB, { schema })
    const team = mockQueue()
    const e = { ...(env as any), [tenantQueueBindingName('team')]: team }
    const messages = sent.map(body => ({ body, ack: vi.fn(), retry: vi.fn(), attempts: opts.attempts ?? 1 }))
    await processIngestorQueue({ messages } as any, e, db)
    return { messages, full: bodies(team).filter(b => !b.stubOnly) }
  }
  const storedHash = async (id: number) =>
    (await env.DB.prepare('SELECT change_hash AS h FROM bills WHERE bill_id = ?').bind(id).first<{ h: string }>())!.h
  const storedTitle = async (id: number) =>
    (await env.DB.prepare('SELECT title AS t FROM bills WHERE bill_id = ?').bind(id).first<{ t: string }>())!.t

  /** One bill, ingested once, then changed in the feed. */
  async function ingestedThenChanged(Title = 'Measure 1 Act of 2026, as amended') {
    feed([rec(1)])
    await pass(cheap(10))
    const [id] = await allBillIds()
    expect(await ingested()).toEqual([id])
    feed([{ ...rec(1), Title }])
    return id
  }

  it('gets one full ingest from two passes that each queued it, not two', async () => {
    const id = await ingestedThenChanged()
    const first = await pass(cheap(10), { ingest: false })
    const second = await pass(cheap(10), { ingest: false })
    expect(first.queued).toEqual([id])
    expect(second.queued).toEqual([id])

    const fetchMeasure = vi.spyOn(example, 'fetchMeasure')
    try {
      const { messages, full } = await run([...first.bodies, ...second.bodies])
      for (const m of messages) expect(m.ack).toHaveBeenCalled()
      expect(fetchMeasure).toHaveBeenCalledTimes(1)
      expect(full.filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
    } finally {
      fetchMeasure.mockRestore()
    }
    expect(await storedTitle(id)).toBe('Measure 1 Act of 2026, as amended')
  })

  it('marks the re-queue with the change hash the pass listed, which the bill row does not hold yet', async () => {
    const id = await ingestedThenChanged()
    const before = await storedHash(id)
    const { bodies: sent } = await pass(cheap(10), { ingest: false })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ billId: id, queuedBy: 'example' })
    expect(typeof sent[0].forChangeHash).toBe('string')
    expect(sent[0].forChangeHash).not.toBe(before)
    expect(await storedHash(id)).toBe(before)
  })

  it('still runs a full ingest for an operator\'s reingest of a bill already current', async () => {
    const id = await ingestedThenChanged()
    await pass(cheap(10))
    const sentToQueue: any[] = []
    const capture = { send: vi.fn(async (b: any) => { sentToQueue.push(b) }), sendBatch: vi.fn() }
    const { app } = await import('../../src/index')
    const res = await app.fetch(new Request(`http://central/api/admin/reingest-bill/${id}`, {
      method: 'POST', headers: { 'x-admin-secret': 'test-secret' },
    }), { ...(env as any), ADMIN_SECRET: 'test-secret', INGESTOR_QUEUE: capture, LIMS_INGESTOR_QUEUE: capture })
    expect(res.status).toBe(200)
    expect(sentToQueue).toHaveLength(1)

    const fetchMeasure = vi.spyOn(example, 'fetchMeasure')
    try {
      const { full } = await run(sentToQueue)
      expect(fetchMeasure).toHaveBeenCalledTimes(1)
      expect(full.filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
    } finally {
      fetchMeasure.mockRestore()
    }
  })

  it('still runs a re-queue queued before the mark existed, for a bill already current', async () => {
    const id = await ingestedThenChanged()
    await pass(cheap(10))
    const fetchMeasure = vi.spyOn(example, 'fetchMeasure')
    try {
      const { full } = await run([{ billId: id, queuedBy: 'example' }])
      expect(fetchMeasure).toHaveBeenCalledTimes(1)
      expect(full.filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
    } finally {
      fetchMeasure.mockRestore()
    }
  })

  it('is queued again by a later pass when its first message was lost, and that one ingests it', async () => {
    const id = await ingestedThenChanged()
    const before = await storedHash(id)
    // The first pass's message never reaches the ingestor.
    await pass(cheap(10), { ingest: false })
    const later = await pass(cheap(10), { ingest: false })
    expect(later.queued).toEqual([id])
    const { full } = await run(later.bodies)
    expect(full.filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
    expect(await storedHash(id)).not.toBe(before)
    expect(await storedTitle(id)).toBe('Measure 1 Act of 2026, as amended')
  })

  it('gets the newer data when it changes again between two queued copies', async () => {
    const id = await ingestedThenChanged('Measure 1 Act of 2026, first amendment')
    const first = await pass(cheap(10), { ingest: false })
    // The first copy lands before the second change.
    await run(first.bodies)
    expect(await storedTitle(id)).toBe('Measure 1 Act of 2026, first amendment')
    feed([{ ...rec(1), Title: 'Measure 1 Act of 2026, second amendment' }])
    const second = await pass(cheap(10), { ingest: false })
    expect(second.queued).toEqual([id])
    // A third copy from before the second change, still waiting, is behind the bill now and skipped; the second runs.
    const { full } = await run([...first.bodies, ...second.bodies])
    expect(full.filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
    expect(await storedTitle(id)).toBe('Measure 1 Act of 2026, second amendment')
  })

  it('gets the newer data when it changes again while both copies wait', async () => {
    const id = await ingestedThenChanged('Measure 1 Act of 2026, first amendment')
    const first = await pass(cheap(10), { ingest: false })
    feed([{ ...rec(1), Title: 'Measure 1 Act of 2026, second amendment' }])
    const second = await pass(cheap(10), { ingest: false })
    expect(second.bodies[0].forChangeHash).not.toBe(first.bodies[0].forChangeHash)
    const fetchMeasure = vi.spyOn(example, 'fetchMeasure')
    try {
      await run([...first.bodies, ...second.bodies])
      // The first copy ingests the record stored now, the newer one, so the second has nothing left to do.
      expect(fetchMeasure).toHaveBeenCalledTimes(1)
    } finally {
      fetchMeasure.mockRestore()
    }
    expect(await storedTitle(id)).toBe('Measure 1 Act of 2026, second amendment')
  })

  it('still runs a retry of its own message after an ingest that failed partway', async () => {
    const id = await ingestedThenChanged()
    const { bodies: sent } = await pass(cheap(10), { ingest: false })
    failNextIngest.on = true
    const failed = await run(sent)
    expect(failed.messages[0].retry).toHaveBeenCalled()
    // The failed attempt got past the bill row, but the row keeps its old hash until the ingest finishes.
    expect(await storedHash(id)).not.toBe(sent[0].forChangeHash)

    const fetchMeasure = vi.spyOn(example, 'fetchMeasure')
    try {
      const retried = await run(sent, { attempts: 2 })
      expect(retried.messages[0].ack).toHaveBeenCalled()
      expect(fetchMeasure).toHaveBeenCalledTimes(1)
      expect(retried.full.filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
    } finally {
      fetchMeasure.mockRestore()
    }
  })

  it('is queued again by a later pass, and ingested, when its ingest failed after the bill row on every attempt', async () => {
    const id = await ingestedThenChanged()
    const before = await storedHash(id)
    const { bodies: sent } = await pass(cheap(10), { ingest: false })
    failingBills.add(id)
    try {
      // The first delivery and the queue's three retries, then the message is gone (no dead-letter queue).
      for (let attempts = 1; attempts <= 4; attempts++) {
        const { messages } = await run(sent, { attempts })
        expect(messages[0].retry).toHaveBeenCalled()
      }
    } finally {
      failingBills.clear()
    }
    expect(await storedHash(id)).toBe(before)

    const later = await pass(cheap(10), { ingest: false })
    expect(later.queued).toEqual([id])
    const { messages, full } = await run(later.bodies)
    expect(messages[0].ack).toHaveBeenCalled()
    expect(full.filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
    expect(await storedHash(id)).toBe(later.bodies[0].forChangeHash)
  })

  it('runs a waiting copy after an earlier copy failed after the bill row and ran out of retries', async () => {
    const id = await ingestedThenChanged()
    const first = await pass(cheap(10), { ingest: false })
    const second = await pass(cheap(10), { ingest: false })
    failingBills.add(id)
    try {
      for (let attempts = 1; attempts <= 4; attempts++) await run(first.bodies, { attempts })
    } finally {
      failingBills.clear()
    }
    const fetchMeasure = vi.spyOn(example, 'fetchMeasure')
    try {
      const { full } = await run(second.bodies)
      expect(fetchMeasure).toHaveBeenCalledTimes(1)
      expect(full.filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
    } finally {
      fetchMeasure.mockRestore()
    }
  })

  it('tells an instance newly linked by a pass that held back its stub, even when an earlier copy brought the bill current', async () => {
    const id = await ingestedThenChanged()
    const before = await storedHash(id)
    const first = await pass(cheap(10), { ingest: false })
    // Copy A lands, but as a pass that read the bill before A wrote its hash
    // would see it: still behind. That pass links a newly covering instance,
    // after A told the instances it had linked, and holds back its stub.
    await run(first.bodies)
    const landed = await storedHash(id)
    await env.DB.prepare('UPDATE bills SET change_hash = ? WHERE bill_id = ?').bind(before, id).run()
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.tenants).values({ tenantId: 'team2', name: 'Team 2', stateCoverage: '["ZZ"]', active: true })
    const second = await pass(cheap(10), { ingest: false })
    expect(second.queued).toEqual([id])
    await env.DB.prepare('UPDATE bills SET change_hash = ? WHERE bill_id = ?').bind(landed, id).run()

    const team2 = mockQueue()
    const e = { ...(env as any), [tenantQueueBindingName('team')]: mockQueue(), [tenantQueueBindingName('team2')]: team2 }
    const messages = second.bodies.map(body => ({ body, ack: vi.fn(), retry: vi.fn(), attempts: 1 }))
    await processIngestorQueue({ messages } as any, e, db)
    expect(bodies(team2).filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
  })

  it('of a tracked bill gets one full ingest from two passes, and its instance one message', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.keywordRegistry).values({ tenantId: 'team', keyword: 'library' })
    feed([rec(1, 'Library Hours Act of 2026')])
    await pass(cheap(10))
    const [id] = await allBillIds()
    expect(await ingested()).toEqual([id])
    feed([{ ...rec(1, 'Library Hours Act of 2026'), Status: 'Enacted' }])
    const first = await pass(cheap(10), { ingest: false })
    const second = await pass(cheap(10), { ingest: false })
    expect(first.queued).toEqual([id])
    expect(second.queued).toEqual([id])

    const fetchMeasure = vi.spyOn(example, 'fetchMeasure')
    try {
      const { full } = await run([...first.bodies, ...second.bodies])
      expect(fetchMeasure).toHaveBeenCalledTimes(1)
      const sent = full.filter(m => m.billId === `legiscan:${id}`)
      expect(sent).toHaveLength(1)
      expect(sent[0].changes?.map((c: any) => c.changeType)).toContain('status_change')
    } finally {
      fetchMeasure.mockRestore()
    }
  })

  it('leaves a new keyword match of an unchanged bill unmarked, so its ingest runs and tells the instance', async () => {
    feed([rec(1, 'Library Hours Act of 2026')])
    await pass(cheap(10))
    const [id] = await allBillIds()
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.keywordRegistry).values({ tenantId: 'team', keyword: 'library' })
    const { bodies: sent } = await pass(cheap(10), { ingest: false })
    expect(sent).toHaveLength(1)
    expect(sent[0].forChangeHash).toBeUndefined()
    expect(sent[0].matchProvenance).toEqual({ team: 'bulk' })
    const { full } = await run(sent)
    expect(full.filter(m => m.billId === `legiscan:${id}`)).toHaveLength(1)
  })

  it('still tells the instance of a keyword match a later copy brings, after an earlier copy brought the bill current', async () => {
    const id = await ingestedThenChanged('Measure 1 Library Act of 2026')
    const first = await pass(cheap(10), { ingest: false })
    expect(first.bodies[0].matchProvenance).toBeUndefined()
    // A keyword added while the first copy waits: the next pass's copy brings the new match.
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.keywordRegistry).values({ tenantId: 'team', keyword: 'library' })
    const second = await pass(cheap(10), { ingest: false })
    expect(second.bodies[0].matchProvenance).toEqual({ team: 'bulk' })
    const { full } = await run([...first.bodies, ...second.bodies])
    expect(full.filter(m => m.billId === `legiscan:${id}` && m.matchProvenance === 'bulk')).toHaveLength(1)
  })

  it('leaves a never-ingested bill\'s first full ingest unmarked', async () => {
    feed([rec(1)])
    const { bodies: sent } = await pass(cheap(10), { ingest: false })
    expect(sent).toHaveLength(1)
    expect(sent[0].firstFullIngest).toBe(true)
    expect(sent[0].forChangeHash).toBeUndefined()
  })
})
