// The dated Lake Michigan seed through a real reset (#1138): what a visitor's instance holds.
//
// GOLDEN SNAPSHOT: __snapshots__/demoReset.lakeMichigan2026.test.ts.snap is every row the
// reset writes for this seed, with its real dates. The seed declares its date, so the reset
// writes the same rows whatever day this runs, and no clock is faked here.
// Regenerate (`vitest -u`) only when you changed the seed on purpose, and read the diff:
// a legislative row that moved is a claim about the public record.
import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, seedBill } from '../helpers'
import { parseHandle } from '../../../shared/billHandle'
import { LAKE_MICHIGAN_2026_03_SEED as seed, LAKE_MICHIGAN_2026_03_DATE as SEED_DATE } from '../../src/lib/demoSeeds/lakeMichigan2026'
import { LM26_BILLS, LM26_COMPANION_BILLS } from '../../src/lib/demoSeeds/lakeMichigan2026/bills'
import { RECORD_BILLS, RECORD_HEARINGS } from '../fixtures/lakeMichigan2026Record'
import { resetToLakeMichigan2026, SEED_DATE_START } from '../fixtures/lakeMichigan2026Reset'

const BILLS = [...LM26_BILLS, ...LM26_COMPANION_BILLS]

/** The instance's bills, stored the way a current instance stores them (`bill:<n>`), under
 *  ids that name the bill so a row's bill_id reads as `bill-<n>` in the snapshot. */
async function seedTheBills() {
  await clearDb()
  for (const b of BILLS) {
    const n = parseHandle(b.externalId)!
    await seedBill({ id: `bill-${n}`, externalId: `bill:${n}`, billNumber: b.billNumber, title: `${b.jurisdiction} ${b.billNumber}`, state: b.jurisdiction, priority: null })
  }
}

const all = async <T>(sql: string) => (await env.DB.prepare(sql).all<T>()).results

describe('a reset to the lake-michigan-2026-03 seed', () => {
  beforeEach(async () => {
    await seedTheBills()
    await resetToLakeMichigan2026(env.DB)
  })

  it('shows the two real hearings on March 11 as the next ones, and no hearing the record lacks', async () => {
    const rows = await all<{ date: string; time: string; location: string; description: string; billNumber: string; state: string }>(
      `SELECT c.date, c.time, c.location, c.description, b.bill_number AS billNumber, b.state
       FROM calendar_events c JOIN bills b ON b.id = c.bill_id
       WHERE c.source = 'hearing' ORDER BY c.date, c.time`)
    const upcoming = rows.filter(r => r.date > SEED_DATE)
    expect(upcoming.slice(0, 2).map(r => `${r.date} ${r.time} ${r.state} ${r.billNumber} | ${r.location} | ${r.description}`)).toEqual([
      '2026-03-11 12:00:00 MI HB5308 | Room 519, House Office Building | House Natural Resources and Tourism',
      '2026-03-11 15:00:00 IL SB4025 | Room 409 | Senate Local Government Committee Hearing',
    ])
    expect(upcoming.map(r => r.date)).toEqual(['2026-03-11', '2026-03-11', '2026-03-18', '2026-03-24', '2026-03-26'])
    expect(rows.length).toBe(seed.calendarEvents.filter(e => e.source === 'hearing').length)
    for (const r of rows) {
      const real = RECORD_HEARINGS.some(h => h.state === r.state && h.billNumber === r.billNumber && h.date === r.date
        && `${h.time}:00` === r.time && h.location.split('\n')[0].trim() === r.location && h.description === r.description)
      expect(real, `${r.state} ${r.billNumber} on ${r.date} at ${r.time} in ${r.location}`).toBe(true)
    }
  })

  it('stores each legislative action on the day it happened', async () => {
    const rows = await all<{ id: string; metadata: string; created_at: string }>(
      `SELECT id, metadata, created_at FROM feed_events WHERE type = 'bill_updated'`)
    expect(rows.length).toBeGreaterThanOrEqual(40)
    for (const r of rows) {
      const actions = (JSON.parse(r.metadata).changes as Array<{ changeType: string; detail: string | null }>).filter(c => c.changeType === 'action_added')
      for (const a of actions) expect(r.created_at.slice(0, 10), r.id).toBe(a.detail)
    }
    expect(await all(`SELECT id FROM feed_events WHERE type IN ('hearing_added', 'hearing_changed', 'hearing_cancelled')`)).toEqual([])
  })

  it('lands every row the seed writes, and stores nothing after the date except the hearings ahead', async () => {
    const stamped: Array<[table: string, column: string]> = [
      ['comments', 'created_at'], ['member_votes', 'created_at'], ['member_votes', 'updated_at'],
      ['official_positions', 'created_at'], ['official_positions', 'updated_at'], ['comment_reactions', 'created_at'],
      ['notifications', 'created_at'], ['feed_events', 'created_at'], ['team_events', 'created_at'],
      ['bill_custom_field_values', 'updated_at'], ['notes', 'created_at'], ['users', 'created_at'], ['sessions', 'last_active'],
    ]
    // Team rows on the date itself carry working-hour minutes, so "after the date" is after its end (06:00 UTC to 06:00 UTC, Chicago standard time).
    const dateEnd = new Date(Date.parse(`${SEED_DATE_START.replace(' ', 'T')}Z`) + 86400_000).toISOString().slice(0, 19).replace('T', ' ')
    for (const [table, column] of stamped) {
      const late = await all(`SELECT * FROM ${table} WHERE ${column} >= '${dateEnd}'`)
      expect(late, `${table}.${column}`).toEqual([])
      const some = await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>()
      expect(some!.n, `${table} has rows`).toBeGreaterThan(0)
    }
    expect(await all(`SELECT id, date FROM calendar_events WHERE source != 'hearing' AND date > '${SEED_DATE}'`)).toEqual([])
    // And every row the seed writes landed, on bills stored under the neutral handle.
    const count = async (t: string) => (await env.DB.prepare(`SELECT count(*) AS n FROM ${t}`).first<{ n: number }>())!.n
    expect(await count('comments')).toBe(seed.comments.length)
    expect(await count('comment_reactions')).toBe(seed.reactions.length)
    expect(await count('notifications')).toBe(seed.mentions.length)
    expect(await count('member_votes')).toBe(seed.votes.length)
    expect(await count('official_positions')).toBe(seed.positions.length)
    expect(await count('notes')).toBe(seed.notes.length)
    expect(await count('feed_events')).toBe(seed.feedEvents.length)
    expect(await count('team_events')).toBe(seed.teamFieldChanges.length)
    expect(await count('bill_custom_field_values')).toBe(seed.customFieldValues.length)
    expect(await count('calendar_events')).toBe(seed.calendarEvents.length)
    const priorities = await all<{ external_id: string; priority: string | null }>('SELECT external_id, priority FROM bills')
    for (const p of seed.priorities) {
      expect(priorities.find(b => b.external_id === `bill:${parseHandle(p.externalId)}`)?.priority, p.externalId).toBe(p.priority)
    }
    // The tracked federal bills came from LegiScan and now come from GovInfo, under the same central ids.
    expect(RECORD_BILLS.filter(b => b.provider === 'govinfo' && seed.priorities.some(p => parseHandle(p.externalId) === b.billId)).length).toBeGreaterThanOrEqual(3)
  })

  it('matches the recorded snapshot', async () => {
    // The real clock on purpose: session and link expiry, column defaults, and the demo's now (the feed's seen mark).
    const SQL_CLOCK = new Set([
      'users.last_active', 'users.last_seen_feed', 'roles.created_at', 'custom_field_definitions.created_at',
      'custom_field_definitions.updated_at', 'sessions.expires_at', 'magic_links.expires_at', 'calendar_events.created_at', 'calendar_events.updated_at', 'saved_views.created_at', 'saved_views.updated_at',
    ])
    const tables = [
      'users', 'roles', 'user_roles', 'custom_field_definitions', 'sessions', 'magic_links', 'official_positions',
      'member_votes', 'comments', 'notifications', 'comment_reactions', 'feed_events', 'bill_custom_field_values', 'notes',
      'calendar_events', 'team_events', 'saved_views',
    ]
    const out: string[] = []
    for (const t of tables) {
      const rows = (await all<Record<string, unknown>>(`SELECT * FROM ${t}`))
        .map(r => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, SQL_CLOCK.has(`${t}.${k}`) && v !== null ? '<sql-now>' : v]))))
        .sort()
      out.push(`### ${t} (${rows.length})`, ...rows)
    }
    // Each bill's priority and when it was set. A dated demo clears the stamp, so a visitor's change always wins.
    const bills = (await all<Record<string, unknown>>('SELECT id, priority, priority_set_at FROM bills')).map(r => JSON.stringify(r)).sort()
    out.push(`### bills (${bills.length})`, ...bills)
    const config = await all<{ key: string; value: string }>(
      `SELECT key, value FROM association_config WHERE key IN ('association_name', 'demo_banner', 'state_coverage', 'modules', 'position_vocabulary') ORDER BY key`)
    out.push(`### association_config (${config.length})`, ...config.map(r => JSON.stringify(r)))
    expect(out.join('\n')).toMatchSnapshot()
  })
})
