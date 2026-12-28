import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { and, eq, inArray } from 'drizzle-orm'
import { clearDb, appFetch, stubFetch, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { bills, legislativeSessions } from '../../src/db/schema'
import { withPastRanks } from '../../src/lib/legislativeSessions'

// One Session sort (#1329): descending lists current sessions, then past sessions by end year
// (most recent first, across states), then each state's own order. Ascending is its exact
// reverse, with the secondary keys (priority first) keeping their own direction.
//
// Invented fixtures: three states with current sessions, and past sessions ending 2025 and 2024.

type S = { id: string; start: number; end?: number; special?: boolean; sequence?: number; current: boolean }

async function copyOf(state: string, sessions: S[]) {
  const db = getDb(env.DB)
  await db.insert(legislativeSessions).values(sessions.map((s, position) => ({
    state, sessionId: s.id, name: `${s.id} Session`, yearStart: s.start, yearEnd: s.end ?? s.start,
    special: s.special ?? false, sequence: s.sequence ?? 0, sineDie: s.sineDie ?? false, current: s.current, position,
  })))
  // The refresh ranks past sessions across every state, so rank all the rows seeded so far.
  for (const r of withPastRanks(await db.select().from(legislativeSessions).all())) {
    await db.update(legislativeSessions).set({ pastRank: r.pastRank }).where(and(eq(legislativeSessions.state, r.state), eq(legislativeSessions.sessionId, r.sessionId)))
  }
}

let cookie: string
beforeEach(async () => {
  await clearDb()
  stubFetch()
  cookie = `session=${await seedUser().then(seedSession)}`
})

async function list(qs = '') {
  const res = await appFetch(`http://localhost/api/bills${qs}`, { headers: { Cookie: cookie } })
  expect(res.status).toBe(200)
  return (await res.json() as { bills: { billNumber: string }[] }).bills.map(b => b.billNumber)
}

type Seed = { n: string; state: string; sid: string | null; start: number; end?: number; priority?: 'high' | 'medium' | 'low'; draft?: boolean }
const bill = (s: Seed) => seedBill({
  billNumber: s.n, state: s.state, sessionId: s.sid as string, yearStart: s.start, yearEnd: s.end ?? s.start,
  priority: s.priority ?? null, isDraft: s.draft ?? false,
})

/** Three states, each with a current session, and past sessions ending 2025 and 2024 spread across them. */
async function threeStates() {
  await copyOf('AA', [
    { id: 'aa26', start: 2026, current: true },
    { id: 'aa25', start: 2025, current: false },
    { id: 'aa24', start: 2024, current: false },
  ])
  // Two-year sessions: the current 2025-26, a past 2023-24 that is "one back" here, and no 2025 session.
  await copyOf('BB', [
    { id: 'bb2526', start: 2025, end: 2026, current: true },
    { id: 'bb2324', start: 2023, end: 2024, current: false },
  ])
  await copyOf('CC', [
    { id: 'cc26', start: 2026, current: true },
    { id: 'cc25', start: 2025, current: false },
  ])
  await bill({ n: 'AA-CUR', state: 'AA', sid: 'aa26', start: 2026, priority: 'low' })
  await bill({ n: 'BB-CUR', state: 'BB', sid: 'bb2526', start: 2025, end: 2026, priority: 'medium' })
  await bill({ n: 'CC-CUR', state: 'CC', sid: 'cc26', start: 2026, priority: 'high' })
  await bill({ n: 'AA-25', state: 'AA', sid: 'aa25', start: 2025, priority: 'low' })
  await bill({ n: 'CC-25', state: 'CC', sid: 'cc25', start: 2025, priority: 'high' })
  await bill({ n: 'AA-24', state: 'AA', sid: 'aa24', start: 2024, priority: 'high' })
  await bill({ n: 'BB-24', state: 'BB', sid: 'bb2324', start: 2023, end: 2024, priority: 'medium' })
}

describe('descending: current, then past by end year across states', () => {
  it('lists every current bill, then every session ending 2025, then 2024', async () => {
    await threeStates()
    const order = await list('?sort=year&dir=desc')
    expect(order).toEqual(['CC-CUR', 'BB-CUR', 'AA-CUR', 'CC-25', 'AA-25', 'AA-24', 'BB-24'])
    expect(await list()).toEqual(order) // the default order is the same
  })

  it('sorts a past one-year session ending 2025 above a past two-year session ending 2024 that is one session back', async () => {
    await copyOf('AA', [{ id: 'aa26', start: 2026, current: true }, { id: 'aa25', start: 2025, current: false }, { id: 'aa24', start: 2024, current: false }])
    await copyOf('BB', [{ id: 'bb26', start: 2026, current: true }, { id: 'bb2324', start: 2023, end: 2024, current: false }])
    await bill({ n: 'BB-2324-HIGH', state: 'BB', sid: 'bb2324', start: 2023, end: 2024, priority: 'high' })
    await bill({ n: 'AA-25-LOW', state: 'AA', sid: 'aa25', start: 2025, priority: 'low' })
    expect(await list()).toEqual(['AA-25-LOW', 'BB-2324-HIGH'])
  })

  it('sorts a special session above the regular session it followed in the same state and end year', async () => {
    await copyOf('AA', [
      { id: 'aa26', start: 2026, current: true },
      { id: 'aa25s', start: 2025, special: true, sequence: 1, current: false },
      { id: 'aa25', start: 2025, current: false },
    ])
    await bill({ n: 'REGULAR-HIGH', state: 'AA', sid: 'aa25', start: 2025, priority: 'high' })
    await bill({ n: 'SPECIAL-LOW', state: 'AA', sid: 'aa25s', start: 2025, priority: 'low' })
    expect(await list()).toEqual(['SPECIAL-LOW', 'REGULAR-HIGH'])
  })

  it('ties past sessions of different states that ended the same year and sit at the same place, so priority orders them', async () => {
    await copyOf('AA', [{ id: 'aa26', start: 2026, current: true }, { id: 'aa25', start: 2025, current: false }])
    await copyOf('CC', [{ id: 'cc26', start: 2026, current: true }, { id: 'cc25', start: 2025, current: false }])
    await bill({ n: 'AA-25-LOW', state: 'AA', sid: 'aa25', start: 2025, priority: 'low' })
    await bill({ n: 'CC-25-HIGH', state: 'CC', sid: 'cc25', start: 2025, priority: 'high' })
    expect(await list()).toEqual(['CC-25-HIGH', 'AA-25-LOW'])
  })
})

describe('ascending: the exact reverse of the sessions', () => {
  it('lists past sessions oldest first, then the current ones, with priority still highest first within each session', async () => {
    await threeStates()
    expect(await list('?sort=year&dir=asc')).toEqual(['AA-24', 'BB-24', 'CC-25', 'AA-25', 'CC-CUR', 'BB-CUR', 'AA-CUR'])
  })

  it('does not tie a past session with the current ones, as end year alone did', async () => {
    // A past session that ended this year or later by end year (a two-year session the copy marks past)
    // must still sit below a current session when ascending reverses.
    await copyOf('AA', [{ id: 'aa27', start: 2027, current: true }, { id: 'aa2526', start: 2025, end: 2027, current: false }])
    await bill({ n: 'PAST-LOW', state: 'AA', sid: 'aa2526', start: 2025, end: 2027, priority: 'low' })
    await bill({ n: 'CUR-HIGH', state: 'AA', sid: 'aa27', start: 2027, priority: 'high' })
    expect(await list('?sort=year&dir=asc')).toEqual(['PAST-LOW', 'CUR-HIGH'])
    expect(await list('?sort=year&dir=desc')).toEqual(['CUR-HIGH', 'PAST-LOW'])
  })

  it('treats the session column the same as the year column', async () => {
    await threeStates()
    expect(await list('?sort=session&dir=asc')).toEqual(await list('?sort=year&dir=asc'))
  })
})

describe('drafts and companion groups', () => {
  it('sorts a draft as current in both directions', async () => {
    await copyOf('AA', [{ id: 'aa26', start: 2026, current: true }, { id: 'aa25', start: 2025, current: false }])
    await bill({ n: 'PAST-HIGH', state: 'AA', sid: 'aa25', start: 2025, priority: 'high' })
    await bill({ n: 'DRAFT-LOW', state: 'AA', sid: null, start: 2027, draft: true, priority: 'low' })
    await bill({ n: 'CUR-MED', state: 'AA', sid: 'aa26', start: 2026, priority: 'medium' })
    expect(await list('?sort=year&dir=desc')).toEqual(['CUR-MED', 'DRAFT-LOW', 'PAST-HIGH'])
    expect(await list('?sort=year&dir=asc')).toEqual(['PAST-HIGH', 'CUR-MED', 'DRAFT-LOW'])
  })

  it('sorts a group by its best bill in both directions', async () => {
    await copyOf('AA', [{ id: 'aa26', start: 2026, current: true }, { id: 'aa25', start: 2025, current: false }, { id: 'aa24', start: 2024, current: false }])
    const a = await bill({ n: 'GRP-24', state: 'AA', sid: 'aa24', start: 2024 })
    const b = await bill({ n: 'GRP-25', state: 'AA', sid: 'aa25', start: 2025 })
    await getDb(env.DB).update(bills).set({ groupKey: [a, b].sort()[0] }).where(inArray(bills.id, [a, b]))
    await bill({ n: 'LONE-24-HIGH', state: 'AA', sid: 'aa24', start: 2024, priority: 'high' })
    await bill({ n: 'LONE-25-LOW', state: 'AA', sid: 'aa25', start: 2025, priority: 'low' })
    // The group is one row at 2025, tied with the lone 2025 bill, so priority does not lift the 2024 bill above them.
    const desc = await list('?sort=year&dir=desc')
    expect(desc).toHaveLength(3)
    expect(desc[2]).toBe('LONE-24-HIGH')
    const asc = await list('?sort=year&dir=asc')
    expect(asc[0]).toBe('LONE-24-HIGH')
  })
})

describe('before the first session copy', () => {
  it('sorts both directions as the fallback does', async () => {
    const cy = new Date().getUTCFullYear()
    await bill({ n: 'PAST', state: 'AA', sid: 'p', start: cy - 2, priority: 'high' })
    await bill({ n: 'CUR', state: 'AA', sid: 'c', start: cy, priority: 'low' })
    expect(await list('?sort=year&dir=desc')).toEqual(['CUR', 'PAST'])
    expect(await list('?sort=year&dir=asc')).toEqual(['PAST', 'CUR'])
  })
})

describe('pagination across the session key', () => {
  it('pages through both directions without losing or repeating a bill', async () => {
    await threeStates()
    for (const dir of ['asc', 'desc']) {
      const full = await list(`?sort=year&dir=${dir}`)
      const paged: string[] = []
      for (let page = 1; page <= full.length; page++) paged.push(...await list(`?sort=year&dir=${dir}&pageSize=1&page=${page}`))
      expect(paged).toEqual(full)
    }
  })

  it('keeps the default order\'s shortcut right: a prioritized past bill never outranks a current untracked one on a later page', async () => {
    await threeStates()
    const full = await list()
    const paged: string[] = []
    for (let page = 1; page <= full.length; page++) paged.push(...await list(`?pageSize=1&page=${page}`))
    expect(paged).toEqual(full)
  })

  it('keeps the priority sort\'s shortcut right: current untracked bills follow the prioritized ones, past ones last, on every page', async () => {
    await threeStates()
    const full = await list('?sort=priority&dir=desc')
    const paged: string[] = []
    for (let page = 1; page <= full.length; page++) paged.push(...await list(`?sort=priority&dir=desc&pageSize=1&page=${page}`))
    expect(paged).toEqual(full)
  })
})
