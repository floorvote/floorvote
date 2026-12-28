import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { and, eq, inArray } from 'drizzle-orm'
import { clearDb, appFetch, stubFetch, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { bills, legislativeSessions } from '../../src/db/schema'
import { withPastRanks } from '../../src/lib/legislativeSessions'

// The default order's first tier (#1207): current sessions first, tied across
// states, then every other session by its position in its state's order, from
// the instance's copy of central's session order (legislative_sessions). With
// no copy the list sorts as it did, by the session's year_end capped at this year.
//
// Invented fixtures. RI: an ended 2026 session and a pre-filed 2027 one. NJ: a
// two-year 2026-2027 session running now. Nothing here reads the clock, since the
// copy says which sessions are current.

type S = { id: string; name?: string; start: number; end?: number; special?: boolean; sequence?: number; sineDie?: boolean; current: boolean }

/** A state's sessions in its order, as central sends them: the array index is the position. */
async function copyOf(state: string, sessions: S[]) {
  const db = getDb(env.DB)
  await db.insert(legislativeSessions).values(sessions.map((s, position) => ({
    state, sessionId: s.id, name: s.name ?? `${s.start} Session`, yearStart: s.start, yearEnd: s.end ?? s.start,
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
  cookie = `session=${await seedSession(await seedUser())}`
})

async function list(qs = '') {
  const res = await appFetch(`http://localhost/api/bills${qs}`, { headers: { Cookie: cookie } })
  expect(res.status).toBe(200)
  return (await res.json() as { bills: { billNumber: string }[] }).bills.map(b => b.billNumber)
}

type Seed = { n: string; state?: string; sid: string | null; start: number; end?: number; priority?: 'high' | 'medium' | 'low'; draft?: boolean; relevance?: number }
async function bill(s: Seed) {
  return seedBill({
    billNumber: s.n, state: s.state ?? 'RI', sessionId: s.sid as string, yearStart: s.start, yearEnd: s.end ?? s.start,
    priority: s.priority ?? null, isDraft: s.draft ?? false, relevanceScore: s.relevance,
  })
}

const RI = [
  { id: 'ri27', start: 2027, current: true },
  { id: 'ri26', start: 2026, current: false },
]
const NJ = [{ id: 'nj2627', start: 2026, end: 2027, current: true }]

describe('the default order with a copy of central\'s session order', () => {
  it('keeps a current untracked bill ahead of a scored prior session across pages', async () => {
    await copyOf('RI', RI)
    await bill({ n: 'OLD', sid: 'ri26', start: 2026, priority: 'high', relevance: 10 })
    await seedBill({ billNumber: 'NEW', state: 'RI', sessionId: 'ri27', matchType: null })
    expect(await list('?pageSize=1')).toEqual(['NEW'])
    expect(await list('?pageSize=1&page=2')).toEqual(['OLD'])
  })

  it('lists every bill of the pre-filed next session before any bill of the ended one, whatever the priorities', async () => {
    await copyOf('RI', RI)
    await bill({ n: 'OLD-HIGH-1', sid: 'ri26', start: 2026, priority: 'high' })
    await bill({ n: 'OLD-HIGH-2', sid: 'ri26', start: 2026, priority: 'high' })
    await bill({ n: 'NEW-LOW', sid: 'ri27', start: 2027, priority: 'low' })
    await bill({ n: 'NEW-NONE', sid: 'ri27', start: 2027 })
    const order = await list()
    // Priority orders the 2027 bills, then the 2026 bills, and no 2026 bill comes before a 2027 one.
    expect(order.slice(0, 2)).toEqual(['NEW-LOW', 'NEW-NONE'])
    expect(order.slice(2).sort()).toEqual(['OLD-HIGH-1', 'OLD-HIGH-2'])
  })

  it('ties a two-year session running now in another state with the pre-filed session, and puts both above the ended one', async () => {
    await copyOf('RI', RI)
    await copyOf('NJ', NJ)
    await bill({ n: 'RI-ENDED-HIGH', sid: 'ri26', start: 2026, priority: 'high' })
    await bill({ n: 'RI-NEXT-LOW', sid: 'ri27', start: 2027, priority: 'low' })
    await bill({ n: 'RI-NEXT-HIGH', sid: 'ri27', start: 2027, priority: 'high' })
    await bill({ n: 'NJ-MED', state: 'NJ', sid: 'nj2627', start: 2026, end: 2027, priority: 'medium' })
    // Priority orders the tied sessions together, and the ended session comes after all of them.
    expect(await list()).toEqual(['RI-NEXT-HIGH', 'NJ-MED', 'RI-NEXT-LOW', 'RI-ENDED-HIGH'])
  })

  it('keeps a session with no later session in its state current, however long ago it adjourned', async () => {
    await copyOf('VT', [{ id: 'vt22', start: 2022, sineDie: true, current: true }])
    await copyOf('NJ', NJ)
    await bill({ n: 'VT-OLD-HIGH', state: 'VT', sid: 'vt22', start: 2022, priority: 'high' })
    await bill({ n: 'NJ-LOW', state: 'NJ', sid: 'nj2627', start: 2026, end: 2027, priority: 'low' })
    expect(await list()).toEqual(['VT-OLD-HIGH', 'NJ-LOW'])
  })

  it('makes the previous session not current when central lists a next session that has no bills here', async () => {
    await copyOf('RI', RI) // ri27 is listed and current, and no bill is in it
    await copyOf('NJ', NJ)
    await bill({ n: 'RI-ENDED-HIGH', sid: 'ri26', start: 2026, priority: 'high' })
    await bill({ n: 'NJ-LOW', state: 'NJ', sid: 'nj2627', start: 2026, end: 2027, priority: 'low' })
    expect(await list()).toEqual(['NJ-LOW', 'RI-ENDED-HIGH'])
  })

  it('sorts an adjourned special below a special still meeting from the same year, and below the regular session it met after', async () => {
    await copyOf('RI', [
      { id: 'ri26s2', start: 2026, special: true, sequence: 2, current: true },
      { id: 'ri26s1', start: 2026, special: true, sequence: 1, sineDie: true, current: false },
      { id: 'ri26', start: 2026, current: true },
    ])
    await bill({ n: 'SPECIAL-1-HIGH', sid: 'ri26s1', start: 2026, priority: 'high' })
    await bill({ n: 'SPECIAL-2-LOW', sid: 'ri26s2', start: 2026, priority: 'low' })
    // The regular session is current and ties with the special that is still meeting.
    await bill({ n: 'REGULAR-MED', sid: 'ri26', start: 2026, priority: 'medium' })
    expect(await list()).toEqual(['REGULAR-MED', 'SPECIAL-2-LOW', 'SPECIAL-1-HIGH'])
  })

  it('sorts two non-current specials from one year by sequence, highest first', async () => {
    await copyOf('RI', [
      { id: 'ri27', start: 2027, current: true },
      { id: 'ri26s3', start: 2026, special: true, sequence: 3, sineDie: true, current: false },
      { id: 'ri26s1', start: 2026, special: true, sequence: 1, sineDie: true, current: false },
      { id: 'ri26', start: 2026, current: false },
    ])
    await bill({ n: 'REGULAR-HIGH', sid: 'ri26', start: 2026, priority: 'high' })
    await bill({ n: 'S1-HIGH', sid: 'ri26s1', start: 2026, priority: 'high' })
    await bill({ n: 'S3-LOW', sid: 'ri26s3', start: 2026, priority: 'low' })
    expect(await list()).toEqual(['S3-LOW', 'S1-HIGH', 'REGULAR-HIGH'])
  })

  it('sorts two non-current sessions in their state\'s order, most recent first, whatever their priorities', async () => {
    await copyOf('RI', [
      { id: 'ri27', start: 2027, current: true },
      { id: 'ri26', start: 2026, current: false },
      { id: 'ri25', start: 2025, current: false },
    ])
    await bill({ n: 'Y25-HIGH', sid: 'ri25', start: 2025, priority: 'high' })
    await bill({ n: 'Y26-LOW', sid: 'ri26', start: 2026, priority: 'low' })
    await bill({ n: 'Y27-NONE', sid: 'ri27', start: 2027 })
    expect(await list()).toEqual(['Y27-NONE', 'Y26-LOW', 'Y25-HIGH'])
  })

  it('sorts drafts as current: they tie with current sessions and sit above an ended session', async () => {
    await copyOf('RI', RI)
    await copyOf('NJ', NJ)
    await bill({ n: 'ENDED-HIGH', sid: 'ri26', start: 2026, priority: 'high' })
    await bill({ n: 'NJ-MED', state: 'NJ', sid: 'nj2627', start: 2026, end: 2027, priority: 'medium' })
    // A draft has no session, and its year is the one it was filed into.
    await bill({ n: 'DRAFT-LOW', sid: null, start: 2027, draft: true, priority: 'low' })
    await bill({ n: 'DRAFT-HIGH', sid: null, start: 2026, draft: true, priority: 'high' })
    expect(await list()).toEqual(['DRAFT-HIGH', 'NJ-MED', 'DRAFT-LOW', 'ENDED-HIGH'])
  })

  it('keeps a bill whose session the copy does not list on the year rule, below current sessions and above an ended one', async () => {
    await copyOf('RI', RI)
    await bill({ n: 'ENDED-HIGH', sid: 'ri26', start: 2026, priority: 'high' })
    await bill({ n: 'CURRENT', sid: 'ri27', start: 2027 })
    // Central has not listed this session (a state the copy lacks): a year_end far in the future still reads as active.
    await bill({ n: 'UNLISTED-FUTURE', state: 'ZZ', sid: 'zz-new', start: 2099, priority: 'low' })
    // And one long past reads as ended, below sessions the copy placed.
    await bill({ n: 'UNLISTED-PAST', state: 'ZZ', sid: 'zz-old', start: 2001, priority: 'high' })
    expect(await list()).toEqual(['UNLISTED-FUTURE', 'CURRENT', 'ENDED-HIGH', 'UNLISTED-PAST'])
  })

  it('matches a bill to a session by state as well as session id', async () => {
    // Two states whose providers happen to use one session id.
    await copyOf('RI', [{ id: '100', start: 2026, current: false }, { id: '200', start: 2027, current: true }])
    await copyOf('NJ', [{ id: '100', start: 2026, current: true }])
    await bill({ n: 'RI-ENDED-HIGH', sid: '100', start: 2026, priority: 'high' })
    await bill({ n: 'NJ-CURRENT-LOW', state: 'NJ', sid: '100', start: 2026, priority: 'low' })
    expect(await list()).toEqual(['NJ-CURRENT-LOW', 'RI-ENDED-HIGH'])
  })
})

describe('the default order with no copy yet', () => {
  it('sorts as before: a pre-filed session ties with an ended session\'s year_end only below the current year', async () => {
    const cy = new Date().getUTCFullYear()
    await bill({ n: 'PAST-HIGH', sid: 'p', start: cy - 2, priority: 'high' })
    await bill({ n: 'CURRENT-LOW', sid: 'c', start: cy, priority: 'low' })
    await bill({ n: 'NEXT-MED', sid: 'n', start: cy + 1, priority: 'medium' })
    // The year cap ties the current and next sessions, so priority orders them, and the older session is last.
    expect(await list()).toEqual(['NEXT-MED', 'CURRENT-LOW', 'PAST-HIGH'])
  })

  it('keeps a future-year draft above a current-year bill', async () => {
    const cy = new Date().getUTCFullYear()
    await bill({ n: 'PRIORITIZED', sid: 'c', start: cy, priority: 'high' })
    await bill({ n: 'DRAFT', sid: null, start: cy + 1, draft: true })
    expect(await list()).toEqual(['DRAFT', 'PRIORITIZED'])
  })
})

describe('explicit year sorts with a copy', () => {
  const seed = async () => {
    await copyOf('RI', RI)
    await bill({ n: 'OLD-A', sid: 'ri26', start: 2026, priority: 'high' })
    await bill({ n: 'NEW-A', sid: 'ri27', start: 2027, priority: 'low' })
    await bill({ n: 'OLD-B', sid: 'ri26', start: 2026, priority: 'low' })
    await bill({ n: 'NEW-B', sid: 'ri27', start: 2027, priority: 'high' })
  }

  it('descending keeps each session\'s bills together, the pre-filed session first', async () => {
    await seed()
    expect(await list('?sort=year&dir=desc')).toEqual(['NEW-B', 'NEW-A', 'OLD-A', 'OLD-B'])
  })

  it('ascending keeps each session\'s bills together, the oldest year first', async () => {
    await seed()
    expect(await list('?sort=year&dir=asc')).toEqual(['OLD-A', 'OLD-B', 'NEW-B', 'NEW-A'])
  })
})

describe('a grouped bill\'s year key', () => {
  it('follows the group\'s best bill: a group with a bill in a current session sorts as current', async () => {
    await copyOf('RI', RI)
    await copyOf('NJ', NJ)
    const ended = await bill({ n: 'GRP-ENDED', sid: 'ri26', start: 2026 })
    const current = await bill({ n: 'GRP-CURRENT', state: 'NJ', sid: 'nj2627', start: 2026, end: 2027 })
    await getDb(env.DB).update(bills).set({ groupKey: [ended, current].sort()[0] }).where(inArray(bills.id, [ended, current]))
    await bill({ n: 'LONE-ENDED-HIGH', sid: 'ri26', start: 2026, priority: 'high' })
    await bill({ n: 'LONE-CURRENT-LOW', state: 'NJ', sid: 'nj2627', start: 2026, end: 2027, priority: 'low' })
    const rows = await list()
    // The group (no priority) is one row and ties with the lone current bill, whose priority puts it first, and the ended bill is last.
    expect(rows).toHaveLength(3)
    expect(rows.indexOf('LONE-ENDED-HIGH')).toBe(2)
    expect(rows[0]).toBe('LONE-CURRENT-LOW')
  })

  it('sorts a group of ended bills in its state\'s order', async () => {
    await copyOf('RI', [{ id: 'ri27', start: 2027, current: true }, { id: 'ri26', start: 2026, current: false }, { id: 'ri25', start: 2025, current: false }])
    const a = await bill({ n: 'G-26', sid: 'ri26', start: 2026 })
    const b = await bill({ n: 'G-25', sid: 'ri25', start: 2025 })
    await getDb(env.DB).update(bills).set({ groupKey: [a, b].sort()[0] }).where(inArray(bills.id, [a, b]))
    await bill({ n: 'LONE-25-HIGH', sid: 'ri25', start: 2025, priority: 'high' })
    await bill({ n: 'LONE-26-LOW', sid: 'ri26', start: 2026, priority: 'low' })
    const rows = await list()
    // The group's best session is 2026, so it ties with the lone 2026 bill and priority does not lift the 2025 bill above it.
    expect(rows.indexOf('LONE-25-HIGH')).toBe(rows.length - 1)
  })
})
