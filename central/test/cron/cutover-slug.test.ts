import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { clearDb } from '../helpers/migrations'
import sessionRaw from '../fixtures/example/session-2026.json?raw'

// Which session slug a cutover gives the new provider's session (#1084). The
// state is the test-only example provider's ZZ (test/providers/example/), added
// to the registry. LegiScan's session there asks for the same slug as the new
// provider's, as LegiScan's 119th Congress does beside GovInfo's. The checks are
// on the dry run's report and on the slugs central stores and sends.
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

import { assignSessionSlugs } from '../../src/lib/sessionSlugs'
import { applyCutover, planCutover } from '../../src/lib/cutover'
import { tenantQueueBindingName } from '../../src/lib/tenantQueue'
import { exampleFeed, type ExampleRecord } from '../providers/example'

const records = JSON.parse(sessionRaw) as ExampleRecord[]

// LegiScan's ZZ: the session that asks for the plain slug "2026", with the
// bills the example feed also lists.
const LS_SESSION = 3150
const LS_OTHER = 3151
const STATE_ID = 99
const B0001 = 2900001
const B0002 = 2900002
const B0003 = 2900003   // the feed has no such bill

function makeEnv() {
  const ingestor = { sendBatch: vi.fn().mockResolvedValue(undefined), send: vi.fn() }
  const tenantQueue = { sendBatch: vi.fn().mockResolvedValue(undefined), send: vi.fn().mockResolvedValue(undefined) }
  return { env: { ...(env as any), INGESTOR_QUEUE: ingestor, [tenantQueueBindingName('team')]: tenantQueue } }
}

async function central(method: string, path: string, body?: unknown) {
  const { app } = await import('../../src/index')
  return app.fetch(new Request(`http://central/api${path}`, {
    method,
    headers: { 'x-admin-secret': 'test-secret', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), makeEnv().env)
}

const cutover = (query = '') => central('POST', `/admin/state-providers/ZZ/cutover${query}`, { provider: 'example' })
const undo = (query = '') => central('POST', `/admin/state-providers/ZZ/undo-cutover${query}`)

async function dryRun() {
  const res = await cutover()
  const body = await res.json() as any
  expect(res.status, JSON.stringify(body)).toBe(200)
  return body
}

async function confirm() {
  const res = await cutover('?confirm=true')
  const body = await res.json() as any
  expect(res.status, JSON.stringify(body)).toBe(200)
  return body
}

async function confirmUndo() {
  const res = await undo('?confirm=true')
  const body = await res.json() as any
  expect(res.status, JSON.stringify(body)).toBe(200)
  return body
}

/** Every session of ZZ, by provider, with the slug it holds. */
async function slugs() {
  const rows = (await env.DB.prepare(`SELECT session_id, provider, session_name, slug FROM sessions WHERE state = 'ZZ' ORDER BY session_id`).all<any>()).results
  return rows.map(r => ({ id: r.session_id as number, provider: r.provider as string, name: r.session_name as string, slug: r.slug as string | null }))
}
const slugOf = async (provider: string, id?: number) =>
  (await slugs()).find(s => s.provider === provider && (id === undefined || s.id === id))?.slug
const billSlug = async (billId: number) =>
  (await env.DB.prepare(`SELECT s.slug FROM bills b JOIN sessions s ON s.session_id = b.session_id WHERE b.bill_id = ?`).bind(billId).first<any>())?.slug

async function seedLegiscan(opts: { bills?: [number, string, number][]; extraSession?: boolean } = {}) {
  const db = drizzle(env.DB, { schema })
  const session = { state: 'ZZ', stateId: STATE_ID, special: 0, yearStart: 2026, yearEnd: 2026 }
  await db.insert(schema.sessions).values({
    ...session, sessionId: LS_SESSION, sessionTitle: '2026 Regular Session', sessionName: '2026 Regular Session', slug: '2026',
  })
  if (opts.extraSession) {
    await db.insert(schema.sessions).values({
      ...session, sessionId: LS_OTHER, sessionTitle: '2026 Extra', sessionName: '2026-2027 Regular Session', slug: '2026-2027',
    })
  }
  const bill = (billId: number, billNumber: string, sessionId: number) =>
    ({ billId, billNumber, title: `Bill ${billNumber}`, sessionId, state: 'ZZ', stateId: STATE_ID, changeHash: 'ls-v1', status: 1 })
  const list = opts.bills ?? [[B0001, 'B26-0001', LS_SESSION], [B0002, 'B26-0002', LS_SESSION]]
  await db.insert(schema.bills).values(list.map(([id, n, s]) => bill(id, n, s)))
  await db.insert(schema.billTenants).values({ billId: list[0][0], tenantId: 'team', matchType: 'manual' })
}

beforeEach(async () => {
  await clearDb()
  vi.clearAllMocks()
  exampleFeed.records = structuredClone(records)
  exampleFeed.people = undefined
  const db = drizzle(env.DB, { schema })
  await db.insert(schema.tenants).values({ tenantId: 'team', name: 'Team', stateCoverage: '["ZZ"]', active: true })
})

describe('the session slug a cutover gives the new session', () => {
  describe('when every bill of the old session moves', () => {
    beforeEach(() => seedLegiscan())

    it('gives the new session the plain slug and the old one a suffixed slug, together', async () => {
      await confirm()
      const all = await slugs()
      expect(all.map(s => [s.provider, s.slug])).toEqual([['legiscan', '2026-legiscan'], ['example', '2026']])
    })

    it('puts every moved bill on the plain slug, as it was before the cutover', async () => {
      expect(await billSlug(B0001)).toBe('2026')
      await confirm()
      expect(await billSlug(B0001)).toBe('2026')
      expect(await billSlug(B0002)).toBe('2026')
      const res = await (await import('../../src/index')).app.fetch(
        new Request(`http://central/api/bills/${B0001}`, { headers: { 'x-admin-secret': 'test-secret' } }), makeEnv().env)
      expect(res.status).toBe(200)
    })

    it('reports the slug each session will get in the dry run, and writes nothing', async () => {
      const before = await slugs()
      const body = await dryRun()
      expect(await slugs()).toEqual(before)
      expect(body.slugs).toEqual({
        new: [{ session: '2026 Session', slug: '2026' }],
        renamed: [{ session: '2026 Regular Session', from: '2026', to: '2026-legiscan' }],
      })
    })

    it('does what the dry run reported', async () => {
      const reported = await dryRun()
      await confirm()
      const all = await slugs()
      expect(all.find(s => s.provider === 'example')!.slug).toBe(reported.slugs.new[0].slug)
      expect(all.find(s => s.provider === 'legiscan')!.slug).toBe(reported.slugs.renamed[0].to)
    })

    it('takes the first free suffixed slug for the old session when "-legiscan" is held', async () => {
      await env.DB.prepare(`INSERT INTO sessions (session_id, state_id, state, year_start, year_end, session_tag, session_title, session_name, provider, slug)
        VALUES (3199, ?, 'ZZ', 2020, 2020, '', 'x', '2020 Regular Session', 'legiscan', '2026-legiscan')`).bind(STATE_ID).run()
      const body = await dryRun()
      expect(body.slugs.renamed).toEqual([{ session: '2026 Regular Session', from: '2026', to: '2026-legiscan-2' }])
      await confirm()
      expect(await slugOf('legiscan', LS_SESSION)).toBe('2026-legiscan-2')
      expect(await slugOf('example')).toBe('2026')
    })

    it('undoes both slugs: the old session has the plain one again, and the new session a suffixed one', async () => {
      await confirm()
      await confirmUndo()
      const all = await slugs()
      expect(all.map(s => [s.provider, s.slug])).toEqual([['legiscan', '2026'], ['example', '2026-2']])
      expect(await billSlug(B0001)).toBe('2026')
    })

    it('swaps again on a second cutover after an undo, and an undo of that restores the same slugs', async () => {
      await confirm()
      await confirmUndo()
      const body = await dryRun()
      expect(body.slugs).toEqual({
        new: [{ session: '2026 Session', slug: '2026' }],
        renamed: [{ session: '2026 Regular Session', from: '2026', to: '2026-legiscan' }],
      })
      await confirm()
      expect((await slugs()).map(s => [s.provider, s.slug])).toEqual([['legiscan', '2026-legiscan'], ['example', '2026']])
      await confirmUndo()
      expect((await slugs()).map(s => [s.provider, s.slug])).toEqual([['legiscan', '2026'], ['example', '2026-2']])
    })

    it('undoes a cutover whose new session\'s prior slug another session has taken since, leaving it to the next assignment', async () => {
      await confirm()
      await confirmUndo()
      await confirm()
      await env.DB.prepare(`INSERT INTO sessions (session_id, state_id, state, year_start, year_end, session_tag, session_title, session_name, provider, slug)
        VALUES (3199, ?, 'ZZ', 2020, 2020, '', 'x', '2020 Regular Session', 'legiscan', '2026-2')`).bind(STATE_ID).run()
      await confirmUndo()
      const all = await slugs()
      expect(all.find(s => s.provider === 'legiscan' && s.id === LS_SESSION)!.slug).toBe('2026')
      expect(all.find(s => s.provider === 'example')!.slug).toBe('2026-3')
    })

    it('reports the slugs the confirm wrote', async () => {
      const body = await confirm()
      expect(body.slugs).toEqual({
        new: [{ session: '2026 Session', slug: '2026' }],
        renamed: [{ session: '2026 Regular Session', from: '2026', to: '2026-legiscan' }],
      })
    })

    it('renames nothing and reports it when the old session\'s new name is taken after the plan was made', async () => {
      const db = drizzle(env.DB, { schema })
      const plan = await planCutover(makeEnv().env, db, 'ZZ', 'example', { dryRun: false })
      expect(plan.slugs.swaps).toHaveLength(1)
      await env.DB.prepare(`INSERT INTO sessions (session_id, state_id, state, year_start, year_end, session_tag, session_title, session_name, provider, slug)
        VALUES (3199, ?, 'ZZ', 2020, 2020, '', 'x', '2020 Regular Session', 'legiscan', '2026-legiscan')`).bind(STATE_ID).run()
      const done = await applyCutover(makeEnv().env, db, plan)
      expect(done.slugs).toEqual({ new: [{ session: '2026 Session', slug: '2026-2' }], renamed: [] })
      expect(await slugOf('legiscan', LS_SESSION)).toBe('2026')
      expect(await slugOf('example')).toBe('2026-2')
    })

    it('never leaves the plain slug held by no session: the rename waits on the new session\'s slug landing too', async () => {
      await confirm()
      await confirmUndo()   // the new session now holds 2026-2
      const db = drizzle(env.DB, { schema })
      const plan = await planCutover(makeEnv().env, db, 'ZZ', 'example', { dryRun: false })
      expect(plan.slugs.swaps[0].newPriorSlug).toBe('2026-2')
      await env.DB.prepare(`UPDATE sessions SET slug = 'changed' WHERE provider = 'example'`).run()
      const done = await applyCutover(makeEnv().env, db, plan)
      expect(done.slugs.renamed).toEqual([])
      expect(await slugOf('legiscan', LS_SESSION)).toBe('2026')
      expect(await slugOf('example')).toBe('changed')
    })

    it('leaves the slugs alone when a cutover is refused', async () => {
      await env.DB.prepare(`DELETE FROM bills`).run()
      const before = await slugs()
      const res = await cutover('?confirm=true')
      expect(res.status).toBe(409)
      expect(await slugs()).toEqual(before)
    })

    it('keeps the new slug through the cron tick that assigns pending slugs', async () => {
      await confirm()
      await assignSessionSlugs(drizzle(env.DB, { schema }))
      expect((await slugs()).map(s => [s.provider, s.slug])).toEqual([['legiscan', '2026-legiscan'], ['example', '2026']])
    })
  })

  describe('when some old bills stay behind', () => {
    beforeEach(() => seedLegiscan({ bills: [[B0001, 'B26-0001', LS_SESSION], [B0002, 'B26-0002', LS_SESSION], [B0003, 'B26-0003', LS_SESSION]] }))

    it('gives the new session the suffixed slug, as before, and reports it', async () => {
      const body = await dryRun()
      expect(body.bills.unmatched.old).toHaveLength(1)
      expect(body.slugs).toEqual({ new: [{ session: '2026 Session', slug: '2026-2' }], renamed: [] })
      await confirm()
      expect((await slugs()).map(s => [s.provider, s.slug])).toEqual([['legiscan', '2026'], ['example', '2026-2']])
      expect(await billSlug(B0001)).toBe('2026-2')
      expect(await billSlug(B0003)).toBe('2026')
    })

    it('restores nothing extra on undo', async () => {
      await confirm()
      await confirmUndo()
      expect((await slugs()).map(s => [s.provider, s.slug])).toEqual([['legiscan', '2026'], ['example', '2026-2']])
    })
  })

  describe('when the old session holding the plain slug has no bills at all', () => {
    // LegiScan created the session, but its bills are in another one.
    beforeEach(() => seedLegiscan({ extraSession: true, bills: [[B0001, 'B26-0001', LS_OTHER], [B0002, 'B26-0002', LS_OTHER]] }))

    it('still gives the new session the plain slug', async () => {
      const body = await dryRun()
      expect(body.slugs).toEqual({
        new: [{ session: '2026 Session', slug: '2026' }],
        renamed: [{ session: '2026 Regular Session', from: '2026', to: '2026-legiscan' }],
      })
      await confirm()
      expect(await slugOf('legiscan', LS_SESSION)).toBe('2026-legiscan')
      expect(await slugOf('legiscan', LS_OTHER)).toBe('2026-2027')
      expect(await slugOf('example')).toBe('2026')
    })
  })

  describe('when the old provider holds no session with the plain slug', () => {
    beforeEach(async () => {
      await seedLegiscan()
      await env.DB.prepare(`UPDATE sessions SET slug = '2026-2027' WHERE session_id = ?`).bind(LS_SESSION).run()
    })

    it('leaves the old session\'s slug alone, and the new session takes the plain one', async () => {
      const body = await dryRun()
      expect(body.slugs).toEqual({ new: [{ session: '2026 Session', slug: '2026' }], renamed: [] })
      await confirm()
      expect((await slugs()).map(s => [s.provider, s.slug])).toEqual([['legiscan', '2026-2027'], ['example', '2026']])
    })
  })

  describe('when the old session only shares bills with another provider\'s session', () => {
    beforeEach(async () => {
      await seedLegiscan()
      // A bill of the same session that a different provider holds: it doesn't move, so the session isn't empty.
      await env.DB.prepare(`INSERT INTO bills (bill_id, change_hash, session_id, state, state_id, bill_number, title, provider)
        VALUES (2900099, 'h', ?, 'ZZ', ?, 'B26-0099', 'Held elsewhere', 'mga')`).bind(LS_SESSION, STATE_ID).run()
    })

    it('keeps today\'s slugs', async () => {
      await confirm()
      expect((await slugs()).map(s => [s.provider, s.slug])).toEqual([['legiscan', '2026'], ['example', '2026-2']])
    })
  })
})
