// A seed that declares a date (the Demo date, #1132): the reset computes every seeded timestamp
// from it, so seeded dates are the same on every reset, whatever the real day. The undated seed
// keeps the real clock, as it always has.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, seedBill } from '../helpers'
import { runDemoReset, dateFromNow } from '../../src/lib/demoReset'
import { DEMO_SEEDS } from '../../src/lib/demoSeeds'
import { seedAnchorMs } from '../../src/lib/demoClock'

const DAY = 86400_000
const DATED = DEMO_SEEDS['lake-michigan-2026-03']
const UNDATED = DEMO_SEEDS['lake-michigan']
const toDb = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')

// Tables that carry timestamps the reset derives from a seed offset.
const TABLES = [
  'users', 'user_sessions', 'magic_links', 'official_positions', 'member_votes', 'comments',
  'notifications', 'comment_reactions', 'feed_events', 'bill_custom_field_values', 'notes',
  'calendar_events', 'team_events',
]

// Columns that are the real clock on purpose: expiry of a session or link, a column default
// (no JS clock reaches it), and the reset's own bookkeeping.
const REAL_CLOCK = new Set([
  'user_sessions.expires_at', 'magic_links.expires_at', 'users.last_active', 'users.last_seen_feed',
  'calendar_events.created_at', 'calendar_events.updated_at',
])

async function freshWithBills(seed: typeof DATED) {
  await clearDb()
  for (const [i, p] of seed.priorities.entries()) {
    await seedBill({ id: `bill-${p.externalId}`, externalId: p.externalId, billNumber: `B${1000 + i}`, title: `Bill ${i}`, state: 'MI' })
  }
}

async function dump(): Promise<string> {
  const out: string[] = []
  for (const t of TABLES) {
    const { results } = await env.DB.prepare(`SELECT * FROM ${t}`).all()
    const rows = (results as Record<string, unknown>[])
      .map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !REAL_CLOCK.has(`${t}.${k}`)))))
      .sort()
    out.push(`### ${t} (${rows.length})`, ...rows)
  }
  return out.join('\n')
}

describe('a seed that declares a date', () => {
  afterEach(() => { vi.useRealTimers() })

  it('declares March 6, 2026', () => {
    expect(DATED.date).toBe('2026-03-06')
    expect(UNDATED.date).toBeUndefined()
  })

  it('seeds every timestamp from that date, identically on resets run on different real days', async () => {
    const dumps: string[] = []
    for (const real of ['2026-12-03T15:00:00Z', '2027-05-20T04:30:00Z']) {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(real))
      await freshWithBills(DATED)
      await runDemoReset(env.DB, DATED)
      dumps.push(await dump())
    }
    expect(dumps[1]).toBe(dumps[0])
  })

  it('counts each seeded day offset back from the start of the date', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T15:00:00Z'))
    await freshWithBills(DATED)
    await runDemoReset(env.DB, DATED)
    const anchor = seedAnchorMs(DATED)!

    const { results } = await env.DB.prepare('SELECT id, created_at FROM comments').all()
    const stored = new Map((results as Array<{ id: string; created_at: string }>).map((r) => [r.id, r.created_at]))
    // Only comments on a bill the test holds land.
    expect(stored.size).toBeGreaterThan(50)
    for (const c of DATED.comments.filter((x) => stored.has(x.id))) {
      expect(stored.get(c.id), c.id).toBe(toDb(anchor - c.daysAgo * DAY + (c.minutesLater ?? 0) * 60_000))
    }

    const { results: voteRows } = await env.DB.prepare('SELECT id, created_at, updated_at FROM member_votes').all()
    for (const r of voteRows as Array<{ id: string; created_at: string; updated_at: string }>) {
      const v = DATED.votes.find((x) => x.id === r.id)!
      expect(r.created_at, r.id).toBe(toDb(anchor - v.daysAgo * DAY))
      expect(r.updated_at, r.id).toBe(toDb(anchor - v.daysAgo * DAY))
    }
  })

  it('never seeds anything later than the demo date', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T15:00:00Z'))
    await freshWithBills(DATED)
    await runDemoReset(env.DB, DATED)
    const latest = toDb(seedAnchorMs(DATED)! + DAY)
    for (const [t, col] of [['comments', 'created_at'], ['feed_events', 'created_at'], ['member_votes', 'created_at'],
      ['official_positions', 'updated_at'], ['team_events', 'created_at'], ['notes', 'created_at'],
      ['comment_reactions', 'created_at'], ['notifications', 'created_at']]) {
      const row = await env.DB.prepare(`SELECT max(${col}) AS m FROM ${t}`).first<{ m: string | null }>()
      expect((row?.m ?? '') < latest, `${t}.${col} = ${row?.m}`).toBe(true)
    }
  })

  it('dates calendar events from the seed date', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-05-20T04:30:00Z'))
    await freshWithBills(DATED)
    await runDemoReset(env.DB, DATED)
    const { results } = await env.DB.prepare('SELECT id, date FROM calendar_events').all()
    expect((results as unknown[]).length).toBe(DATED.calendarEvents.length)
    for (const r of results as Array<{ id: string; date: string }>) {
      const e = DATED.calendarEvents.find((x) => x.id === r.id)!
      expect(r.date, r.id).toBe(dateFromNow(e.offsetDays, Date.parse('2026-03-06T12:00:00Z')))
    }
  })

  it('marks the feed seen as of the demo clock', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T18:00:00Z'))
    await freshWithBills(DATED)
    await runDemoReset(env.DB, DATED)
    const row = await env.DB.prepare(`SELECT last_seen_feed AS t FROM users WHERE id = 'demo-user'`).first<{ t: string }>()
    expect(row?.t).toBe('2026-03-06 18:00:00')
  })

  it('marks the feed seen no earlier than the newest row seeded on the demo date, for a reset early in the day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T13:00:00Z')) // 07:00 in Chicago; the seed's newest row is 9:20
    await freshWithBills(DATED)
    await runDemoReset(env.DB, DATED)
    const row = await env.DB.prepare(`SELECT last_seen_feed AS t FROM users WHERE id = 'demo-user'`).first<{ t: string }>()
    const newest = await env.DB.prepare(`SELECT max(created_at) AS t FROM feed_events`).first<{ t: string }>()
    expect(newest?.t).toBe('2026-03-06 15:20:00')
    expect(row!.t > newest!.t).toBe(true)
  })
})

describe('a dated demo and "most recent wins" stamps', () => {
  afterEach(() => { vi.useRealTimers() })

  // A dated demo replays the same day, so a stamp left by a visitor at 8 p.m. would beat a priority
  // set at 10 a.m. the next day on a companion bill, and the change would look unsaved.
  it('starts each reset with no priority stamp left on any bill', async () => {
    await freshWithBills(DATED)
    await env.DB.prepare(`UPDATE bills SET priority_set_at = '2026-03-06 23:00:00'`).run()
    await runDemoReset(env.DB, DATED)
    const row = await env.DB.prepare('SELECT count(*) AS n FROM bills WHERE priority_set_at IS NOT NULL').first<{ n: number }>()
    expect(row?.n).toBe(0)
  })

  it('leaves the stamp alone on an undated seed, as before', async () => {
    await freshWithBills(UNDATED)
    await env.DB.prepare(`UPDATE bills SET priority_set_at = '2026-03-06 23:00:00'`).run()
    await runDemoReset(env.DB, UNDATED)
    const row = await env.DB.prepare('SELECT count(*) AS n FROM bills WHERE priority_set_at IS NULL').first<{ n: number }>()
    expect(row?.n).toBe(0)
  })
})

describe('a seed with no date', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps counting back from the real clock', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T15:00:00Z'))
    await freshWithBills(UNDATED)
    await runDemoReset(env.DB, UNDATED)
    const { results } = await env.DB.prepare('SELECT id, created_at FROM comments').all()
    const stored = new Map((results as Array<{ id: string; created_at: string }>).map((r) => [r.id, r.created_at]))
    expect(stored.size).toBeGreaterThan(50)
    for (const c of UNDATED.comments.filter((x) => stored.has(x.id))) {
      expect(stored.get(c.id), c.id).toBe(toDb(Date.parse('2026-12-03T15:00:00Z') - c.daysAgo * DAY + (c.minutesLater ?? 0) * 60_000))
    }
  })
})
