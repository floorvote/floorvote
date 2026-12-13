// The discussion deploy setting (#1172): DISCUSSION_FEATURES = "off" hides comments and member votes and refuses
// new ones, and keeps what is stored. What must not show is checked in leak.test.ts. These check the switch itself,
// the writes it refuses, and the scopes and counts that change meaning with it.
import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { appFetch, clearDb, seedUser, seedSession, seedBill, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { comments, feedEvents, memberVotes } from '../../src/db/schema'
import { discussionOn } from '../../src/discussion'

const OFF = { ...env, DISCUSSION_FEATURES: 'off' }

describe('discussionOn', () => {
  it('is on unless the var says off, in any case or spacing, and always on a demo', () => {
    expect(discussionOn({})).toBe(true)
    expect(discussionOn({ DISCUSSION_FEATURES: '' })).toBe(true)
    expect(discussionOn({ DISCUSSION_FEATURES: 'on' })).toBe(true)
    expect(discussionOn({ DISCUSSION_FEATURES: 'off' })).toBe(false)
    expect(discussionOn({ DISCUSSION_FEATURES: ' OFF ' })).toBe(false)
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

describe('the draft delete preview with discussion off', () => {
  it('counts no comments or votes, says some are stored, and still protects the draft', async () => {
    await clearDb()
    const adminId = await seedUser({ role: 'admin', email: 'admin@example.com' })
    const cookie = `session=${await seedSession(adminId)}`
    const draftId = await seedBill({ billNumber: 'DRAFT 1', isDraft: true })
    await getDb(env.DB).insert(memberVotes).values({ id: crypto.randomUUID(), billId: draftId, userId: adminId, position: 'support' })
    const preview = async (bindings: object) => (await (await appFetch('/api/bills/bulk-delete', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [draftId], preview: true }),
    }, bindings)).json()) as Record<string, unknown>
    const off = await preview(OFF)
    expect(off.engagedDrafts).toBe(1)
    expect(off.engagement).toEqual({ votes: 0, comments: 0, notes: 0, positions: 0 })
    expect(off.hiddenDiscussion).toBe(true)
    const on = await preview(env)
    expect(on.engagement).toEqual({ votes: 1, comments: 0, notes: 0, positions: 0 })
    expect(on).not.toHaveProperty('hiddenDiscussion')
  })
})
