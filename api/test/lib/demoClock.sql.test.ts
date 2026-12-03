// The owner's concern is production: off a dated demo, a visitor-writable insert must leave
// created_at to the column default. A column quietly becoming an explicit bind would change what
// every instance sends to D1, with no test noticing, since the stamp would still be "now".
import { describe, it, expect } from 'vitest'
import { env } from 'cloudflare:test'
import { getDb } from '../../src/db/client'
import { feedEvents, notifications } from '../../src/db/schema'
import { demoCreatedAt } from '../../src/lib/demoClock'

const DEFAULT = "(datetime('now'))"
const ENVS = [
  ['an instance that is not a demo', {}],
  ['a demo on an undated seed', { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' }],
] as const
const DATED = { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' }

const feedInsert = (e: object) => getDb(env.DB).insert(feedEvents)
  .values({ id: 'x', type: 'priority_set', billId: 'b', userId: 'u', metadata: '{}', ...demoCreatedAt(e) }).toSQL()
const notificationInsert = (e: object) => getDb(env.DB).insert(notifications)
  .values({ id: 'x', recipientId: 'u', kind: 'mention', billId: 'b', commentId: 'c', actorId: 'a', data: '{}', ...demoCreatedAt(e) }).toSQL()

describe('inserts that a visitor write makes', () => {
  for (const [name, e] of ENVS) {
    it(`leave feed_events.created_at to its default on ${name}`, () => {
      expect(feedInsert(e).sql).toContain(DEFAULT)
    })
    it(`leave notifications.created_at to its default on ${name}`, () => {
      expect(notificationInsert(e).sql).toContain(DEFAULT)
    })
  }

  it('bind created_at on a dated demo, the one place it differs', () => {
    expect(feedInsert(DATED).sql).not.toContain(DEFAULT)
    expect(notificationInsert(DATED).sql).not.toContain(DEFAULT)
  })
})
