import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { asc, eq } from 'drizzle-orm'
import { sql } from 'drizzle-orm'
import { clearDb, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { legislativeSessions } from '../../src/db/schema'
import { billsAs } from '../../src/routes/billsApi/query'
import { billSessionCurrent, syncLegislativeSessions } from '../../src/lib/legislativeSessions'

// The instance's copy of central's session order (#1207): the refresh from
// GET /tenants/:tenantId/sessions, and the one SQL lookup that says whether a
// bill's session is current (the sort and the priority warning of #1209 share it).
// Invented fixtures: states RI and NJ, sessions with made-up ids.

const db = () => getDb(env.DB)

type Central = { id: number; name: string; yearStart: number; yearEnd: number; special?: boolean; sequence?: number; sineDie?: boolean; current: boolean }
const session = (o: Central) => ({ sessionId: o.id, name: o.name, yearStart: o.yearStart, yearEnd: o.yearEnd, special: o.special ?? false, sequence: o.sequence ?? 0, sineDie: o.sineDie ?? false, current: o.current })

const RI_NEXT = session({ id: 702, name: '2027 Regular Session', yearStart: 2027, yearEnd: 2027, current: true })
const RI_ENDED = session({ id: 701, name: '2026 Regular Session', yearStart: 2026, yearEnd: 2026, sineDie: true, current: false })
const NJ = session({ id: 801, name: '2026-2027 Regular Session', yearStart: 2026, yearEnd: 2027, current: true })

let answer: { status?: number; body?: unknown; reject?: boolean }
const fetchMock = vi.fn()

beforeEach(async () => {
  await clearDb()
  answer = { body: { states: { RI: [RI_NEXT, RI_ENDED], NJ: [NJ] } } }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string) => {
    expect(String(url)).toBe('https://central.test/api/tenants/bpc-test/sessions')
    if (answer.reject) throw new TypeError('Network connection lost')
    if (answer.status) return new Response('down', { status: answer.status })
    return new Response(JSON.stringify(answer.body), { headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals() })

const sync = () => syncLegislativeSessions(env as never, db())
const rows = () => db().select().from(legislativeSessions).orderBy(asc(legislativeSessions.state), asc(legislativeSessions.position)).all()

describe('the refresh', () => {
  it('writes past ranks: null for a current session, then end years most recent first across states, then each state\'s own order', async () => {
    answer.body = { states: {
      AA: [
        session({ id: 1, name: 'AA 2026', yearStart: 2026, yearEnd: 2026, current: true }),
        session({ id: 2, name: 'AA 2025 Special', yearStart: 2025, yearEnd: 2025, special: true, sequence: 1, current: false }),
        session({ id: 3, name: 'AA 2025', yearStart: 2025, yearEnd: 2025, current: false }),
        session({ id: 4, name: 'AA 2024', yearStart: 2024, yearEnd: 2024, current: false }),
      ],
      BB: [
        session({ id: 5, name: 'BB 2025-26', yearStart: 2025, yearEnd: 2026, current: true }),
        session({ id: 6, name: 'BB 2023-24', yearStart: 2023, yearEnd: 2024, current: false }),
      ],
      CC: [session({ id: 7, name: 'CC 2025', yearStart: 2025, yearEnd: 2025, current: false })],
    } }
    await sync()
    const ranks = Object.fromEntries((await rows()).map(r => [r.name, r.pastRank]))
    expect(ranks).toEqual({
      'AA 2026': null, 'BB 2025-26': null,
      // End year 2025 is the first band: the special sits above the regular session, and the other state's session ties with the first.
      'AA 2025 Special': 0, 'AA 2025': 1, 'CC 2025': 0,
      // End year 2024 is the next band, whichever session count its state is at.
      'AA 2024': 100, 'BB 2023-24': 100,
    })
  })

  it('rewrites the ranks on every refresh, as sessions arrive', async () => {
    await sync()
    expect((await rows()).find(r => r.sessionId === '701')?.pastRank).toBe(0)
    answer.body = { states: { RI: [RI_NEXT, session({ id: 703, name: '2028 Regular Session', yearStart: 2028, yearEnd: 2028, current: true }), RI_ENDED] } }
    await sync()
    expect((await rows()).find(r => r.sessionId === '701')?.pastRank).toBe(0)
  })

  it('copies each state\'s sessions with their position in the state\'s order, ids as text', async () => {
    expect(await sync()).toEqual({ states: 2, sessions: 3 })
    expect(await rows()).toMatchObject([
      { state: 'NJ', sessionId: '801', name: '2026-2027 Regular Session', yearStart: 2026, yearEnd: 2027, special: false, sequence: 0, sineDie: false, current: true, position: 0 },
      { state: 'RI', sessionId: '702', yearStart: 2027, current: true, position: 0 },
      { state: 'RI', sessionId: '701', yearStart: 2026, sineDie: true, current: false, position: 1 },
    ])
  })

  it('keeps a special\'s sequence and flags', async () => {
    answer.body = { states: { RI: [session({ id: 703, name: '2026 2nd Special Session', yearStart: 2026, yearEnd: 2026, special: true, sequence: 2, current: true })] } }
    await sync()
    expect(await rows()).toMatchObject([{ sessionId: '703', special: true, sequence: 2, current: true }])
  })

  it('replaces a state\'s rows with central\'s answer, so a session central dropped is gone and the order is renumbered', async () => {
    await sync()
    answer.body = { states: { RI: [RI_ENDED, session({ id: 700, name: '2025 Regular Session', yearStart: 2025, yearEnd: 2025, current: false })], NJ: [NJ] } }
    await sync()
    expect((await rows()).filter(r => r.state === 'RI').map(r => [r.sessionId, r.position, r.current])).toEqual([['701', 0, false], ['700', 1, false]])
  })

  it('removes a state central no longer sends, such as one the instance stopped covering', async () => {
    await sync()
    answer.body = { states: { RI: [RI_NEXT, RI_ENDED] } }
    await sync()
    expect((await rows()).map(r => r.state)).toEqual(['RI', 'RI'])
  })

  it('stamps refreshed_at in the database\'s format', async () => {
    await sync()
    for (const r of await rows()) expect(r.refreshedAt).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
  })

  it('copes with a state that has many sessions (more rows than one statement binds)', async () => {
    const many = Array.from({ length: 60 }, (_, i) => session({ id: 1000 + i, name: `${2026 - i} Regular Session`, yearStart: 2026 - i, yearEnd: 2026 - i, current: i === 0 }))
    answer.body = { states: { RI: many } }
    expect(await sync()).toEqual({ states: 1, sessions: 60 })
    const got = await rows()
    expect(got).toHaveLength(60)
    expect(got[59]).toMatchObject({ sessionId: '1059', position: 59 })
  })

  it('keeps the last copy when central answers an error', async () => {
    await sync()
    answer = { status: 503 }
    await expect(sync()).rejects.toThrow(/503/)
    expect(await rows()).toHaveLength(3)
  })

  it('keeps the last copy when central cannot be reached', async () => {
    await sync()
    answer = { reject: true }
    await expect(sync()).rejects.toThrow()
    expect(await rows()).toHaveLength(3)
  })

  it('keeps the last copy when the answer is not a session order', async () => {
    await sync()
    for (const body of [{}, { states: null }, { states: [] }, { states: { RI: 'x' } }, { states: { RI: [{ sessionId: 1 }] } }]) {
      answer = { body }
      await expect(sync()).rejects.toThrow(/sessions/)
      expect(await rows()).toHaveLength(3)
    }
  })

  it('writes nothing for a first answer that is bad', async () => {
    answer = { body: { states: { RI: [{ name: 'no id' }] } } }
    await expect(sync()).rejects.toThrow()
    expect(await rows()).toEqual([])
  })

  it('keeps the last copy when central answers no sessions at all, as it does for an error', async () => {
    await sync()
    for (const body of [{ states: {} }, { states: { RI: [], NJ: [] } }]) {
      answer = { body }
      await expect(sync()).rejects.toThrow(/no sessions/)
      expect(await rows()).toHaveLength(3)
    }
  })

  it('leaves the old copy whole when a write in the batch fails', async () => {
    await sync()
    // A second row for one (state, session) breaks the primary key partway through the batch.
    answer.body = { states: { RI: [RI_NEXT, RI_NEXT], NJ: [NJ] } }
    await expect(sync()).rejects.toThrow()
    expect((await rows()).map(r => r.sessionId)).toEqual(['801', '702', '701'])
  })
})

describe('the current-session lookup', () => {
  async function copy() { await sync() }
  const lookup = async (id: string) => {
    const b = billsAs('b')
    const r = await db().all(sql`SELECT ${billSessionCurrent(b)} AS cur FROM bills b WHERE b.id = ${id}`) as { cur: number | null }[]
    return r[0].cur
  }

  it('is 1 for a bill in a current session', async () => {
    await copy()
    expect(await lookup(await seedBill({ state: 'RI', sessionId: '702' }))).toBe(1)
  })

  it('is 0 for a bill in a session that is not current', async () => {
    await copy()
    expect(await lookup(await seedBill({ state: 'RI', sessionId: '701' }))).toBe(0)
  })

  it('is 1 for an adjourned session that is still its state\'s newest', async () => {
    answer.body = { states: { RI: [session({ id: 701, name: '2026 Regular Session', yearStart: 2026, yearEnd: 2026, sineDie: true, current: true })] } }
    await copy()
    expect(await lookup(await seedBill({ state: 'RI', sessionId: '701' }))).toBe(1)
  })

  it('is 1 for a draft, even one filed into a session that is not current', async () => {
    await copy()
    expect(await lookup(await seedBill({ state: 'RI', sessionId: '701', isDraft: true }))).toBe(1)
    expect(await lookup(await seedBill({ state: 'RI', sessionId: undefined, isDraft: true }))).toBe(1)
  })

  it('is null for a session the copy does not list, so nothing treats it as ended', async () => {
    await copy()
    expect(await lookup(await seedBill({ state: 'RI', sessionId: '999' }))).toBeNull()
  })

  it('matches on state as well as session id', async () => {
    await copy()
    expect(await lookup(await seedBill({ state: 'NJ', sessionId: '701' }))).toBeNull()
  })

  it('is null for every bill before the first copy arrives', async () => {
    expect(await lookup(await seedBill({ state: 'RI', sessionId: '701' }))).toBeNull()
    expect(await lookup(await seedBill({ state: 'RI', sessionId: '702' }))).toBeNull()
  })

  it('is null for a filed bill with no session id', async () => {
    await copy()
    const id = await seedBill({ state: 'RI' })
    await db().run(sql`UPDATE bills SET session_id = NULL WHERE id = ${id}`)
    expect(await lookup(id)).toBeNull()
  })

  it('follows a later refresh: a session that stops being current reads 0', async () => {
    await copy()
    const id = await seedBill({ state: 'RI', sessionId: '702' })
    expect(await lookup(id)).toBe(1)
    answer.body = { states: { RI: [session({ id: 703, name: '2028 Regular Session', yearStart: 2028, yearEnd: 2028, current: true }), { ...RI_NEXT, current: false }] } }
    await sync()
    expect(await lookup(id)).toBe(0)
    expect((await db().select().from(legislativeSessions).where(eq(legislativeSessions.sessionId, '703')).get())?.position).toBe(0)
  })
})
