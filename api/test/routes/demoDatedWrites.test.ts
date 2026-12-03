// The writes a demo visitor may make (DEMO_WRITE_ALLOWLIST), on a demo running a seed that
// declares a date (#1132): each is stamped with the demo's now, so a new comment reads as just
// posted on March 6, 2026. The same writes on any other instance, a demo on an undated seed
// included, are stamped with the real clock as they always were.
//
// Nothing in the harness undoes a test's writes, so every test starts from clearDb().
import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, appFetch, stubFetch, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { comments, customFieldDefinitions } from '../../src/db/schema'
import { runDemoReset } from '../../src/lib/demoReset'
import { DEMO_SEEDS } from '../../src/lib/demoSeeds'
import { demoNowMs } from '../../src/lib/demoClock'

const DATED_ENV = { ...env, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' }
const MODES = [
  { name: 'a demo on a dated seed', bindings: DATED_ENV, dated: true },
  { name: 'a demo on an undated seed', bindings: { ...env, DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' }, dated: false },
  { name: 'an instance that is not a demo', bindings: { ...env }, dated: false },
] as const

const MINUTE = 60_000
const parse = (ts: string) => Date.parse(ts.replace(' ', 'T') + 'Z')
const DEMO_FIELD = 'f-demo-text'

type Ctx = {
  bindings: object
  admin: { id: string; cookie: string }
  other: { id: string; cookie: string }
  billId: string
}
type Stamp = [label: string, ts: string | null]

const send = (ctx: Ctx, as: 'admin' | 'other', path: string, method: string, body?: unknown) =>
  appFetch(`http://localhost/api${path}`, {
    method,
    headers: { Cookie: ctx[as].cookie, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, ctx.bindings)

const one = async <T>(sql: string, ...binds: unknown[]) => (await env.DB.prepare(sql).bind(...binds).first<T>())
const col = async (sql: string, ...binds: unknown[]) => (await one<{ v: string | null }>(sql, ...binds))?.v ?? null

async function makeCtx(bindings: object): Promise<Ctx> {
  stubFetch() // mention emails go out through fetch
  await clearDb()
  const adminId = await seedUser({ role: 'admin', name: 'Admin' })
  const otherId = await seedUser({ name: 'Other' })
  const admin = { id: adminId, cookie: `session=${await seedSession(adminId)}` }
  const other = { id: otherId, cookie: `session=${await seedSession(otherId)}` }
  await getDb(env.DB).insert(customFieldDefinitions).values({ id: DEMO_FIELD, name: 'Working group', type: 'text', displayOrder: 0 })
  return { bindings, admin, other, billId: await seedBill() }
}

// Each write a visitor may make, returning every timestamp it stored.
const WRITES: Array<{ name: string; run: (c: Ctx) => Promise<Stamp[]> }> = [
  {
    name: 'a comment, and the feed event it makes',
    run: async (c) => {
      const res = await send(c, 'admin', `/bills/${c.billId}/comments`, 'POST', { content: '<p>hello</p>' })
      expect(res.status).toBe(201)
      const { id, createdAt } = await res.json() as { id: string; createdAt: string }
      return [
        ['response createdAt', createdAt],
        ['comments.created_at', await col('SELECT created_at AS v FROM comments WHERE id = ?', id)],
        ['feed_events.created_at', await col(`SELECT created_at AS v FROM feed_events WHERE type = 'comment_added'`)],
      ]
    },
  },
  {
    name: 'a comment that mentions someone, and the notification it makes',
    run: async (c) => {
      const mention = `<p><span data-type="mention" data-id="user:${c.other.id}" data-label="Other">@Other</span> look</p>`
      expect((await send(c, 'admin', `/bills/${c.billId}/comments`, 'POST', { content: mention })).status).toBe(201)
      return [['notifications.created_at (mention)', await col(`SELECT created_at AS v FROM notifications WHERE kind = 'mention'`)]]
    },
  },
  {
    name: 'a comment on a bill someone else commented on, and the reply notification it makes',
    run: async (c) => {
      await getDb(env.DB).insert(comments).values({ id: 'earlier', billId: c.billId, userId: c.other.id, content: '<p>first</p>', createdAt: '2020-01-01 00:00:00' })
      expect((await send(c, 'admin', `/bills/${c.billId}/comments`, 'POST', { content: '<p>second</p>' })).status).toBe(201)
      return [['notifications.created_at (reply)', await col(`SELECT created_at AS v FROM notifications WHERE kind = 'reply'`)]]
    },
  },
  {
    name: 'an edit that adds a mention, and the notification it makes',
    run: async (c) => {
      const res = await send(c, 'admin', `/bills/${c.billId}/comments`, 'POST', { content: '<p>draft</p>' })
      const { id } = await res.json() as { id: string }
      const mention = `<p><span data-type="mention" data-id="user:${c.other.id}" data-label="Other">@Other</span> look</p>`
      expect((await send(c, 'admin', `/comments/${id}`, 'PATCH', { content: mention })).status).toBe(200)
      return [['notifications.created_at (mention on edit)', await col(`SELECT created_at AS v FROM notifications WHERE kind = 'mention'`)]]
    },
  },
  {
    name: 'a vote',
    run: async (c) => {
      expect((await send(c, 'admin', `/bills/${c.billId}/votes`, 'POST', { position: 'support' })).status).toBe(200)
      return [
        ['member_votes.created_at', await col('SELECT created_at AS v FROM member_votes')],
        ['member_votes.updated_at', await col('SELECT updated_at AS v FROM member_votes')],
      ]
    },
  },
  {
    name: 'a reaction, and the notification it makes',
    run: async (c) => {
      await getDb(env.DB).insert(comments).values({ id: 'theirs', billId: c.billId, userId: c.other.id, content: '<p>mine</p>', createdAt: '2020-01-01 00:00:00' })
      expect((await send(c, 'admin', '/comments/theirs/reactions', 'POST', { emoji: '👍' })).status).toBe(200)
      return [
        ['comment_reactions.created_at', await col('SELECT created_at AS v FROM comment_reactions')],
        ['notifications.created_at (reaction)', await col(`SELECT created_at AS v FROM notifications WHERE kind = 'reaction'`)],
      ]
    },
  },
  {
    name: 'a personal note',
    run: async (c) => {
      expect((await send(c, 'admin', `/bills/${c.billId}/note`, 'PUT', { content: 'remember' })).status).toBe(200)
      return [
        ['notes.created_at', await col('SELECT created_at AS v FROM notes')],
        ['notes.updated_at', await col('SELECT updated_at AS v FROM notes')],
      ]
    },
  },
  {
    name: 'an official position, and the feed and activity events it makes',
    run: async (c) => {
      expect((await send(c, 'admin', `/bills/${c.billId}/position`, 'POST', { position: 'Support' })).status).toBe(200)
      return [
        ['official_positions.created_at', await col('SELECT created_at AS v FROM official_positions')],
        ['official_positions.updated_at', await col('SELECT updated_at AS v FROM official_positions')],
        ['feed_events.created_at (position_set)', await col(`SELECT created_at AS v FROM feed_events WHERE type = 'position_set'`)],
        ['team_events.created_at (position)', await col(`SELECT created_at AS v FROM team_events`)],
      ]
    },
  },
  {
    name: 'clearing the official position, and the activity event it makes',
    run: async (c) => {
      await send(c, 'admin', `/bills/${c.billId}/position`, 'POST', { position: 'Support' })
      await env.DB.prepare('DELETE FROM team_events').run()
      expect((await send(c, 'admin', `/bills/${c.billId}/position`, 'DELETE')).status).toBe(204)
      return [['team_events.created_at (position cleared)', await col(`SELECT created_at AS v FROM team_events`)]]
    },
  },
  {
    name: 'a priority, and the triage, feed, and activity records it makes',
    run: async (c) => {
      expect((await send(c, 'admin', `/bills/${c.billId}/priority`, 'PATCH', { priority: 'high' })).status).toBe(200)
      return [
        ['bills.priority_set_at', await col('SELECT priority_set_at AS v FROM bills')],
        ['bills.updated_at', await col('SELECT updated_at AS v FROM bills')],
        ['bills.triaged_at', await col('SELECT triaged_at AS v FROM bills')],
        ['feed_events.created_at (priority_set)', await col(`SELECT created_at AS v FROM feed_events WHERE type = 'priority_set'`)],
        ['team_events.created_at (priority)', await col(`SELECT created_at AS v FROM team_events`)],
      ]
    },
  },
  {
    name: 'a triage dismissal',
    run: async (c) => {
      expect((await send(c, 'admin', `/bills/${c.billId}/triage-dismiss`, 'PATCH')).status).toBe(200)
      return [['bills.triaged_at', await col('SELECT triaged_at AS v FROM bills')]]
    },
  },
  {
    name: 'a custom field value, and the activity event it makes',
    run: async (c) => {
      expect((await send(c, 'admin', `/bills/${c.billId}/custom-fields`, 'PUT', { [DEMO_FIELD]: 'Contaminants' })).status).toBe(200)
      return [
        ['bill_custom_field_values.updated_at', await col('SELECT updated_at AS v FROM bill_custom_field_values')],
        ['team_events.created_at (custom field)', await col(`SELECT created_at AS v FROM team_events`)],
      ]
    },
  },
  {
    name: 'marking the feed seen',
    run: async (c) => {
      expect((await send(c, 'admin', '/feed/seen', 'POST')).status).toBe(204)
      return [['users.last_seen_feed', await col('SELECT last_seen_feed AS v FROM users WHERE id = ?', c.admin.id)]]
    },
  },
  {
    name: 'marking notifications read',
    run: async (c) => {
      await getDb(env.DB).insert(comments).values({ id: 'mine', billId: c.billId, userId: c.admin.id, content: '<p>mine</p>', createdAt: '2020-01-01 00:00:00' })
      await send(c, 'other', '/comments/mine/reactions', 'POST', { emoji: '👍' })
      expect((await send(c, 'admin', '/notifications/mark-read', 'POST')).status).toBe(200)
      return [['notifications.read_at', await col('SELECT read_at AS v FROM notifications')]]
    },
  },
]

describe('a visitor\'s writes', () => {
  beforeEach(async () => { await clearDb() })

  for (const mode of MODES) {
    describe(mode.name, () => {
      for (const write of WRITES) {
        it(`stamp ${write.name} with ${mode.dated ? 'the demo\'s now' : 'the real clock'}`, async () => {
          const ctx = await makeCtx(mode.bindings)
          const stamps = await write.run(ctx)
          expect(stamps.length).toBeGreaterThan(0)
          const expected = mode.dated ? demoNowMs(DATED_ENV) : Date.now()
          for (const [label, ts] of stamps) {
            expect(ts, `${label} was not written`).not.toBeNull()
            expect(Math.abs(parse(ts!) - expected), `${label} = ${ts}`).toBeLessThan(MINUTE)
          }
        })
      }
    })
  }
})

describe('a comment on a dated demo', () => {
  beforeEach(async () => { await clearDb() })

  it('sorts after every seeded comment, in the thread and in the feed', async () => {
    stubFetch()
    const seed = DEMO_SEEDS['lake-michigan-2026-03']
    await clearDb()
    for (const [i, p] of seed.priorities.entries()) {
      await seedBill({ id: `bill-${p.externalId}`, externalId: p.externalId, billNumber: `B${1000 + i}`, title: `Bill ${i}`, state: 'MI' })
    }
    await runDemoReset(env.DB, seed)
    const busiest = (await one<{ bill_id: string }>('SELECT bill_id FROM comments GROUP BY bill_id ORDER BY count(*) DESC LIMIT 1'))!.bill_id
    const visitor = await seedUser({ role: 'admin', name: 'Visitor' })
    const cookie = `session=${await seedSession(visitor)}`
    const ctx = { bindings: DATED_ENV, admin: { id: visitor, cookie }, other: { id: visitor, cookie }, billId: busiest } as Ctx

    const res = await send(ctx, 'admin', `/bills/${busiest}/comments`, 'POST', { content: '<p>just posted</p>' })
    const { id, createdAt } = await res.json() as { id: string; createdAt: string }
    // March 6 in Chicago runs into March 7 in UTC.
    expect(createdAt >= '2026-03-06' && createdAt < '2026-03-08', createdAt).toBe(true)

    const thread = await (await send(ctx, 'admin', `/bills/${busiest}/comments`, 'GET')).json() as Array<{ id: string }>
    expect(thread.length).toBeGreaterThan(2)
    expect(thread.at(-1)!.id).toBe(id)

    const newest = await one<{ id: string; metadata: string }>(`SELECT id, metadata FROM feed_events ORDER BY datetime(created_at) DESC, rowid DESC LIMIT 1`)
    expect(JSON.parse(newest!.metadata).commentId).toBe(id)
  })
})
