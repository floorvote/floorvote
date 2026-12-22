// The discussion deploy setting (#1172): DISCUSSION_FEATURES = "off" hides comments and member votes and refuses
// new ones, and keeps what is stored. What must not show is checked in leak.test.ts. These check the switch itself,
// the writes it refuses, and the scopes and counts that change meaning with it.
import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { appFetch, clearDb, seedUser, seedSession, seedBill, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { bills, comments, feedEvents, memberVotes } from '../../src/db/schema'
import { discussionOn } from '../../src/discussion'

const OFF = { ...env, DISCUSSION_FEATURES: 'off' }

describe('discussionOn', () => {
  it('is on unless the var says off, in any case or spacing, and always on a demo', () => {
    expect(discussionOn({})).toBe(true)
    expect(discussionOn({ DISCUSSION_FEATURES: '' })).toBe(true)
    expect(discussionOn({ DISCUSSION_FEATURES: 'on' })).toBe(true)
    expect(discussionOn({ DISCUSSION_FEATURES: 'off' })).toBe(false)
    expect(discussionOn({ DISCUSSION_FEATURES: ' OFF ' })).toBe(false)
    expect(discussionOn({ DISCUSSION_FEATURES: 'false' })).toBe(false)
    expect(discussionOn({ DISCUSSION_FEATURES: '0' })).toBe(false)
    expect(discussionOn({ DISCUSSION_FEATURES: 'no' })).toBe(false)
    // An unquoted wrangler.toml value arrives as a boolean or number, not text.
    expect(discussionOn({ DISCUSSION_FEATURES: false as unknown as string })).toBe(false)
    expect(discussionOn({ DISCUSSION_FEATURES: 0 as unknown as string })).toBe(false)
    expect(discussionOn({ DISCUSSION_FEATURES: true as unknown as string })).toBe(true)
    expect(discussionOn({ DISCUSSION_FEATURES: 'off', DEMO_MODE: 'true' })).toBe(true)
  })
})

describe('with discussion off', () => {
  let memberCookie: string
  let memberId: string
  let billId: string
  let commentId: string

  beforeEach(async () => {
    await clearDb()
    memberId = await seedUser({ role: 'member', email: 'member@example.com' })
    memberCookie = `session=${await seedSession(memberId)}`
    billId = await seedBill({ billNumber: 'HB 1', matchType: 'keyword', priority: 'high' })
    commentId = crypto.randomUUID()
    const db = getDb(env.DB)
    await db.insert(comments).values({ id: commentId, billId, userId: memberId, content: '<p>Call the sponsor</p>' })
    await db.insert(memberVotes).values({ id: crypto.randomUUID(), billId, userId: memberId, position: 'support' })
  })

  const send = (method: string, path: string, body?: unknown, bindings: object = OFF) => appFetch(path, {
    method, headers: { Cookie: memberCookie, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  }, bindings)

  it('says so in /api/config, with no attachment limits', async () => {
    const body = await (await send('GET', '/api/config')).json() as Record<string, unknown>
    expect(body.discussion).toBe(false)
    expect(body.attachments).toBeNull()
    expect((await (await send('GET', '/api/config', undefined, env)).json() as Record<string, unknown>).discussion).toBe(true)
  })

  it('refuses every write, and keeps what is stored', async () => {
    stubFetch()
    const refused = [
      await send('POST', `/api/bills/${billId}/votes`, { position: 'oppose' }),
      await send('DELETE', `/api/bills/${billId}/votes`),
      await send('POST', `/api/bills/${billId}/comments`, { content: '<p>New</p>' }),
      await send('PUT', `/api/bills/${billId}/mute`),
      await send('DELETE', `/api/bills/${billId}/mute`),
      await send('PATCH', `/api/comments/${commentId}`, { content: '<p>Edit</p>' }),
      await send('DELETE', `/api/comments/${commentId}`),
      await send('POST', `/api/comments/${commentId}/reactions`, { emoji: '👍' }),
      await send('POST', '/api/attachments?name=a.pdf'),
      await send('POST', '/api/notifications/mark-read'),
      await send('POST', '/api/mute-link', { token: 'x' }),
    ]
    expect(refused.map(r => r.status)).toEqual(refused.map(() => 403))
    const db = getDb(env.DB)
    expect((await db.select().from(comments).all()).map(c => [c.content, c.deletedAt])).toEqual([['<p>Call the sponsor</p>', null]])
    expect((await db.select().from(memberVotes).all()).map(v => v.position)).toEqual(['support'])
  })

  it('lists no notifications, so an open tab polls quietly', async () => {
    const res = await send('GET', '/api/notifications')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ unreadCount: 0, notifications: [], mentions: [] })
  })

  it('makes Not yet voted narrow nothing and count nothing, and My bills ignore votes and comments', async () => {
    const list = async (qs: string) => ((await (await send('GET', `/api/bills${qs}`)).json()) as { bills: unknown[] }).bills
    expect(await list('?unvoted=1')).toHaveLength(1)
    expect(await list('?myBills=1')).toEqual([])
    const facets = await (await send('GET', '/api/bills/facets')).json() as Record<string, unknown>
    expect(facets.unvotedCount).toBe(0)
    const sidebar = await (await send('GET', '/api/stats/sidebar')).json() as Record<string, unknown>
    expect(sidebar.unvotedPriorityCount).toBe(0)
  })

  it('leaves comment events out of the feed', async () => {
    await getDb(env.DB).insert(feedEvents).values({ id: crypto.randomUUID(), type: 'comment_added', billId, userId: memberId, metadata: '{}' })
    const types = async (bindings: object) => ((await (await send('GET', '/api/feed', undefined, bindings)).json()) as { events: { type: string }[] }).events.map(e => e.type)
    expect(await types(env)).toContain('comment_added')
    expect(await types(OFF)).not.toContain('comment_added')
  })
})

describe('deleting drafts with discussion off', () => {
  let cookie: string
  let voted: string
  let clean: string

  beforeEach(async () => {
    await clearDb()
    const adminId = await seedUser({ role: 'admin', email: 'admin@example.com' })
    cookie = `session=${await seedSession(adminId)}`
    voted = await seedBill({ billNumber: 'DRAFT 1', isDraft: true })
    clean = await seedBill({ billNumber: 'DRAFT 2', isDraft: true })
    await getDb(env.DB).insert(memberVotes).values({ id: crypto.randomUUID(), billId: voted, userId: adminId, position: 'support' })
  })

  const post = (path: string, body: unknown, bindings: object) => appFetch(path, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, bindings)
  const preview = async (ids: string[], bindings: object) =>
    (await (await post('/api/bills/bulk-delete', { ids, preview: true }, bindings)).json()) as Record<string, unknown>
  const del = (id: string, query: string, bindings: object) => appFetch(`/api/bills/${id}${query}`, { method: 'DELETE', headers: { Cookie: cookie } }, bindings)

  it('previews a draft with stored votes exactly as one without', async () => {
    const strip = ({ draftIds: _ids, ...rest }: Record<string, unknown>) => rest
    expect(strip(await preview([voted], OFF))).toEqual(strip(await preview([clean], OFF)))
    expect(await preview([voted], OFF)).toMatchObject({ engagedDrafts: 0, engagement: { votes: 0, comments: 0, notes: 0, positions: 0 }, hiddenDiscussion: true })
    const on = await preview([voted], env)
    expect(on).toMatchObject({ engagedDrafts: 1, engagement: { votes: 1, comments: 0, notes: 0, positions: 0 } })
    expect(on).not.toHaveProperty('hiddenDiscussion')
  })

  it('refuses every draft the same way without includeEngaged, and deletes with it', async () => {
    const a = await del(voted, '', OFF)
    const b = await del(clean, '', OFF)
    expect([a.status, b.status]).toEqual([409, 409])
    expect(await a.json()).toEqual(await b.json())
    expect((await del(voted, '?includeEngaged=1', OFF)).status).toBe(204)
    expect((await del(clean, '?includeEngaged=1', OFF)).status).toBe(204)
  })

  it('skips every draft in a bulk delete without includeEngaged', async () => {
    const body = await (await post('/api/bills/bulk-delete', { ids: [voted, clean] }, OFF)).json() as { deleted: string[]; skipped: { reason: string }[] }
    expect(body.deleted).toEqual([])
    expect(body.skipped.map(s => s.reason)).toEqual(['engaged', 'engaged'])
  })
})

describe('scopes and probes with discussion off', () => {
  let cookie: string
  let adminId: string
  let votedBill: string
  let otherBill: string

  beforeEach(async () => {
    await clearDb()
    adminId = await seedUser({ role: 'admin', email: 'admin@example.com' })
    cookie = `session=${await seedSession(adminId)}`
    votedBill = await seedBill({ billNumber: 'HB 1', matchType: 'keyword' })
    otherBill = await seedBill({ billNumber: 'HB 2', matchType: 'keyword' })
    await getDb(env.DB).insert(memberVotes).values({ id: crypto.randomUUID(), billId: votedBill, userId: adminId, position: 'support' })
  })

  const post = (path: string, body: unknown, bindings: object) => appFetch(path, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, bindings)

  it('refuses a bulk edit by a filter with Not yet voted, rather than widen it to bills the member voted on', async () => {
    const res = await post('/api/bills/bulk', { filter: 'unvoted=1', priority: 'high' }, OFF)
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(/Not yet voted/)
    const rows = await getDb(env.DB).select({ id: bills.id, priority: bills.priority }).from(bills).all()
    expect(rows.every(r => r.priority === null)).toBe(true)
    // On, the same filter selects only the bill not voted on.
    const on = await post('/api/bills/bulk', { filter: 'unvoted=1', priority: 'high' }, env)
    expect(((await on.json()) as { updated: number }).updated).toBe(1)
    const after = new Map((await getDb(env.DB).select({ id: bills.id, priority: bills.priority }).from(bills).all()).map(r => [r.id, r.priority]))
    expect(after.get(otherBill)).toBe('high')
    expect(after.get(votedBill)).toBeNull()
  })

  it('refuses a bulk dismiss or a draft preview by a filter with Not yet voted', async () => {
    expect((await post('/api/bills/bulk-dismiss', { filter: 'unvoted=1' }, OFF)).status).toBe(400)
    expect((await post('/api/bills/bulk-delete', { filter: 'unvoted=1&drafts=1', preview: true }, OFF)).status).toBe(400)
  })

  it('answers a hidden feed event as it answers a missing one', async () => {
    const id = crypto.randomUUID()
    await getDb(env.DB).insert(feedEvents).values({ id, type: 'comment_added', billId: votedBill, userId: adminId, metadata: '{}' })
    const get = (eventId: string, bindings: object) => appFetch(`/api/feed/events/${eventId}/bills`, { headers: { Cookie: cookie } }, bindings)
    expect((await get(id, env)).status).toBe(200)
    const hidden = await get(id, OFF)
    const missing = await get(crypto.randomUUID(), OFF)
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual(await missing.json())
  })
})
