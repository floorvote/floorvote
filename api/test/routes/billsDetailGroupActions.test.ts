import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { bills } from '../../src/db/schema'
import { buildBillDetail } from '../../src/routes/billsApi/detail'

type Entry = Record<string, unknown>
type Action = { billId: string; billNumber: string; date: string | null; action: string; chamber?: string }
type Source = { billId: string; billNumber: string; lastAction: string | null; lastActionDate: string | null }

const admin = { id: 'u1', role: 'admin' }

async function seed(id: string, billNumber: string, opts: { history?: Entry[] | string | null; groupKey?: string | null; lastAction?: string | null; lastActionDate?: string | null } = {}) {
  const db = getDb(env.DB)
  await db.insert(bills).values({
    id,
    externalId: `legiscan:${id}`,
    billNumber,
    title: 'Invented title',
    state: 'XX',
    status: '',
    session: '',
    history: typeof opts.history === 'string' ? opts.history : opts.history === null || opts.history === undefined ? null : JSON.stringify(opts.history),
    groupKey: opts.groupKey ?? null,
    lastAction: opts.lastAction ?? null,
    lastActionDate: opts.lastActionDate ?? null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).run()
}

const detailOf = (id: string) => buildBillDetail(getDb(env.DB), id, admin, env)

describe('buildBillDetail — group-wide actions', () => {
  beforeEach(async () => {
    stubFetch(() => new Response('{}', { status: 404 }))
    await clearDb()
  })

  it('returns both bills’ actions, each tagged with its bill, from either page of a pair', async () => {
    await seed('a', 'AB 1', { groupKey: 'a', history: [{ date: '2026-02-01', action: 'Introduced', chamber: 'A' }] })
    await seed('b', 'SB 2', { groupKey: 'a', history: [{ date: '2026-03-01', action: 'Read first time', chamber: 'S' }] })
    for (const page of ['a', 'b']) {
      const d = await detailOf(page)
      const actions = d.groupActions as Action[]
      expect(actions.map(x => [x.billId, x.billNumber, x.action, x.chamber])).toEqual([
        ['b', 'SB 2', 'Read first time', 'S'],
        ['a', 'AB 1', 'Introduced', 'A'],
      ])
    }
  })

  it('returns the other bills’ actions for a group of three where one bill has none', async () => {
    await seed('a', 'AB 1', { groupKey: 'a', history: [{ date: '2026-02-01', action: 'One', chamber: 'A' }] })
    await seed('b', 'SB 2', { groupKey: 'a', history: null })
    await seed('c', 'SB 3', { groupKey: 'a', history: [{ date: '2026-02-02', action: 'Three', chamber: 'S' }] })
    const d = await detailOf('b')
    expect((d.groupActions as Action[]).map(x => x.billNumber)).toEqual(['SB 3', 'AB 1'])
  })

  it('puts the page’s own bill first on a shared date and keeps each bill’s stored order', async () => {
    await seed('a', 'AB 1', { groupKey: 'a', history: [
      { date: '2026-05-01', action: 'a-first' }, { date: '2026-05-01', action: 'a-second' },
    ] })
    await seed('b', 'SB 2', { groupKey: 'a', history: [
      { date: '2026-05-01', action: 'b-first' }, { date: '2026-05-01', action: 'b-second' },
    ] })
    const fromA = (await detailOf('a')).groupActions as Action[]
    expect(fromA.map(x => x.action)).toEqual(['a-first', 'a-second', 'b-first', 'b-second'])
    const fromB = (await detailOf('b')).groupActions as Action[]
    expect(fromB.map(x => x.action)).toEqual(['b-first', 'b-second', 'a-first', 'a-second'])
  })

  it('sorts newest first across bills', async () => {
    await seed('a', 'AB 1', { groupKey: 'a', history: [{ date: '2026-01-01', action: 'old' }, { date: '2026-06-01', action: 'new' }] })
    await seed('b', 'SB 2', { groupKey: 'a', history: [{ date: '2026-03-01', action: 'mid' }] })
    const actions = (await detailOf('a')).groupActions as Action[]
    expect(actions.map(x => x.action)).toEqual(['new', 'mid', 'old'])
  })

  it('leaves an ungrouped bill’s response without group fields', async () => {
    await seed('solo', 'AB 9', { history: [{ date: '2026-02-01', action: 'Introduced' }] })
    const d = await detailOf('solo')
    expect(d).not.toHaveProperty('groupActions')
    expect(d).not.toHaveProperty('groupActionSources')
    expect(d.history).toEqual([{ date: '2026-02-01', action: 'Introduced' }])
  })

  it('keeps `history` as the page bill’s own actions on a grouped page', async () => {
    await seed('a', 'AB 1', { groupKey: 'a', history: [{ date: '2026-02-01', action: 'mine' }] })
    await seed('b', 'SB 2', { groupKey: 'a', history: [{ date: '2026-03-01', action: 'theirs' }] })
    expect(((await detailOf('a')).history as Entry[]).map(h => h.action)).toEqual(['mine'])
  })

  it('carries a summary-level companion’s stored last action and names it in the sources', async () => {
    await seed('a', 'AB 1', { groupKey: 'a', history: [{ date: '2026-02-01', action: 'Introduced' }], lastAction: 'Introduced', lastActionDate: '2026-02-01' })
    await seed('b', 'SB 2', { groupKey: 'a', history: null, lastAction: 'Passed Senate', lastActionDate: '2026-04-01' })
    const d = await detailOf('a')
    expect(d.groupActionSources as Source[]).toEqual([
      { billId: 'a', billNumber: 'AB 1', lastAction: 'Introduced', lastActionDate: '2026-02-01' },
      { billId: 'b', billNumber: 'SB 2', lastAction: 'Passed Senate', lastActionDate: '2026-04-01' },
    ])
  })

  it('survives undated, malformed, and non-array history without breaking the order', async () => {
    await seed('a', 'AB 1', { groupKey: 'a', history: [
      { action: 'no date' }, null as unknown as Entry, { date: 7, action: 'numeric date' }, { date: '2026-02-01', action: 'ok' }, { date: '2026-02-01' },
    ] })
    await seed('b', 'SB 2', { groupKey: 'a', history: '{not json' })
    await seed('c', 'SB 3', { groupKey: 'a', history: '{"date":"2026-09-01"}' })
    const actions = (await detailOf('a')).groupActions as Action[]
    expect(actions[0]).toMatchObject({ billNumber: 'AB 1', action: 'ok', date: '2026-02-01' })
    expect(actions.every(x => x.billId === 'a')).toBe(true)
    expect(actions.map(x => x.action)).toContain('no date')
    expect(actions.at(-1)!.date ?? null).toBeNull()
  })
})
