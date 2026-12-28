import { env } from 'cloudflare:test'
import { describe, it, expect, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { clearDb } from '../helpers/migrations'
import { orderedSessions } from '../../src/lib/sessionOrder'

// One order for each state's sessions (newest start year, then highest
// sequence) and one rule for which are current (the newest regular session and
// everything at or after it in that order, adjourned or not), over central's sessions rows.

const db = () => drizzle(env.DB, { schema })

type Row = { id: number; state?: string; start: number; end?: number; special?: 0 | 1; sequence?: number; sineDie?: 0 | 1; provider?: string; name?: string }
async function insert(rows: Row[]) {
  await db().insert(schema.sessions).values(rows.map(r => ({
    sessionId: r.id, state: r.state ?? 'AZ', stateId: 3, yearStart: r.start, yearEnd: r.end ?? r.start,
    special: r.special ?? 0, sequence: r.sequence ?? 0, sineDie: r.sineDie ?? 0, provider: r.provider ?? 'legiscan',
    sessionTitle: r.name ?? `s${r.id}`, sessionName: r.name ?? `s${r.id}`,
  })))
}
const ids = async (state = 'AZ') => ((await orderedSessions(db(), [state]))[state] ?? []).map(s => s.sessionId)
const current = async (state = 'AZ') => ((await orderedSessions(db(), [state]))[state] ?? []).filter(s => s.current).map(s => s.sessionId)

beforeEach(async () => { await clearDb() })

describe('the session order within a state', () => {
  it('puts two specials from one year highest sequence first', async () => {
    await insert([
      { id: 1, start: 2026, special: 1, sequence: 1, name: '2026 First Special Session' },
      { id: 2, start: 2026, special: 1, sequence: 2, name: '2026 Second Special Session' },
    ])
    expect(await ids()).toEqual([2, 1])
  })

  it('puts a special that starts in a two-year regular session\'s first year above it', async () => {
    await insert([
      { id: 10, start: 2025, end: 2026, name: '2025-2026 Regular Session' },
      { id: 11, start: 2025, special: 1, sequence: 1, name: '2025 First Special Session' },
      { id: 12, start: 2023, end: 2024, name: '2023-2024 Regular Session' },
    ])
    expect(await ids()).toEqual([11, 10, 12])
  })

  it('puts the newest start year first, whatever the sequence', async () => {
    await insert([
      { id: 20, start: 2024, special: 1, sequence: 9 },
      { id: 21, start: 2026 },
      { id: 22, start: 2025, special: 1, sequence: 1 },
    ])
    expect(await ids()).toEqual([21, 22, 20])
  })

  it('keeps each state to its own list', async () => {
    await insert([{ id: 30, start: 2026 }, { id: 31, state: 'VA', start: 2026 }])
    const out = await orderedSessions(db(), ['AZ', 'VA', 'ZZ'])
    expect(Object.keys(out).sort()).toEqual(['AZ', 'VA'])
    expect(out.AZ.map(s => s.sessionId)).toEqual([30])
    expect(out.VA.map(s => s.sessionId)).toEqual([31])
  })

  it('reads "*" as every state with sessions, alone or beside named states', async () => {
    await insert([{ id: 50, start: 2026 }, { id: 51, state: 'VA', start: 2026 }, { id: 52, state: 'NM', start: 2025 }])
    expect(Object.keys(await orderedSessions(db(), ['*'])).sort()).toEqual(['AZ', 'NM', 'VA'])
    expect(Object.keys(await orderedSessions(db(), ['*', 'AZ'])).sort()).toEqual(['AZ', 'NM', 'VA'])
  })

  it('returns no states for "*" when central holds no sessions', async () => {
    expect(await orderedSessions(db(), ['*'])).toEqual({})
  })

  it('carries every field', async () => {
    await insert([{ id: 40, start: 2025, end: 2026, special: 1, sequence: 3, sineDie: 1, name: '2025 Third Special Session' }])
    expect((await orderedSessions(db(), ['AZ'])).AZ).toEqual([{
      sessionId: 40, name: '2025 Third Special Session', yearStart: 2025, yearEnd: 2026,
      special: true, sequence: 3, sineDie: true, current: false,
    }])
  })
})

describe('which sessions are current', () => {
  it('makes next year\'s pre-filed regular session current, and this year\'s not', async () => {
    await insert([
      { id: 50, start: 2026, sineDie: 1, name: '2026 Regular Session' },
      { id: 51, start: 2027, name: '2027 Regular Session' },
    ])
    expect(await current()).toEqual([51])
    expect(await ids()).toEqual([51, 50])
  })

  it('keeps an adjourned regular session current when nothing comes after it', async () => {
    await insert([
      { id: 60, start: 2024, sineDie: 1 },
      { id: 61, start: 2022, sineDie: 1 },
    ])
    expect(await current()).toEqual([60])
  })

  it('makes a special from the regular session\'s year current, adjourned or not', async () => {
    await insert([
      { id: 70, start: 2025, end: 2026, sineDie: 1, name: '2025-2026 Regular Session' },
      { id: 71, start: 2025, special: 1, sequence: 1, sineDie: 1 },
      { id: 72, start: 2025, special: 1, sequence: 2, sineDie: 0 },
    ])
    expect(await current()).toEqual([72, 71, 70])
  })

  it('makes a special after a one-year regular session current, adjourned or not', async () => {
    await insert([
      { id: 73, start: 2026, sineDie: 1 },
      { id: 74, start: 2026, special: 1, sequence: 1, sineDie: 1 },
      { id: 77, start: 2026, special: 1, sequence: 2, sineDie: 0 },
    ])
    expect(await current()).toEqual([77, 74, 73])
  })

  it('makes this cycle\'s specials and regular session past once next session\'s regular session is listed', async () => {
    await insert([
      { id: 75, start: 2027 },
      { id: 76, start: 2026, special: 1, sequence: 1, sineDie: 0 },
      { id: 81, start: 2026, sineDie: 0 },
    ])
    expect(await current()).toEqual([75])
    expect(await ids()).toEqual([75, 76, 81])
  })

  it('makes a special older than the current regular session past even when not adjourned', async () => {
    await insert([
      { id: 82, start: 2024, special: 1, sequence: 1, sineDie: 0 },
      { id: 83, start: 2025, end: 2026 },
    ])
    expect(await current()).toEqual([83])
  })

  it('makes a special in the order after the current regular session past', async () => {
    // A special that started the same year but with a lower sequence sorts below the regular session.
    await insert([
      { id: 84, start: 2026, sequence: 2 },
      { id: 85, start: 2026, special: 1, sequence: 1, sineDie: 0 },
    ])
    expect(await current()).toEqual([84])
    expect(await ids()).toEqual([84, 85])
  })

  it('keeps each state\'s cycle to itself', async () => {
    await insert([
      { id: 86, start: 2027 },
      { id: 87, state: 'VA', start: 2026 },
      { id: 88, state: 'VA', start: 2026, special: 1, sequence: 1 },
    ])
    expect(await current('AZ')).toEqual([86])
    expect(await current('VA')).toEqual([88, 87])
  })

  it('of two providers\' rows for one year after a cutover, makes only the one in progress current', async () => {
    // The old provider's row is marked ended; the new provider's is in progress. Insert order must not matter.
    await insert([
      { id: 1000000026, state: 'DC', start: 2025, end: 2026, provider: 'lims' },
      { id: 2150, state: 'DC', start: 2025, end: 2026, sineDie: 1 },
    ])
    expect(await current('DC')).toEqual([1000000026])
    expect(await ids('DC')).toEqual([1000000026, 2150])
  })

  it('anchors on the newest session when a state lists no regular session', async () => {
    await insert([
      { id: 80, start: 2026, special: 1, sequence: 1, sineDie: 1 },
      { id: 89, start: 2026, special: 1, sequence: 2, sineDie: 0 },
      { id: 90, start: 2025, special: 1, sequence: 1, sineDie: 0 },
    ])
    expect(await current()).toEqual([89])
    expect(await ids()).toEqual([89, 80, 90])
  })
})
