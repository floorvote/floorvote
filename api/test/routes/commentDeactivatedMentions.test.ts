import { describe, it, expect, vi, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { clearDb, seedUser, seedSession, seedBill, seedRole, seedUserRole, mentionRecords } from '../helpers'

// A deactivated member is not reached by any mention: not @everyone, not a role
// they still hold, not a hand-crafted user mention. They keep a session row and
// their role here on purpose, so only the deactivation can be what skips them.
// A mention of an unknown id is ignored too, and neither fails the comment.
describe('mentions and deactivated members', () => {
  let billId: string
  let send: ReturnType<typeof vi.fn>
  let pending: Promise<unknown>[]
  let teamId: string
  const ids: Record<string, string> = {}
  const cookies: Record<string, string> = {}

  async function seed(name: string, role: 'member' | 'admin' | 'owner', opts: { deactivated?: boolean } = {}) {
    const id = await seedUser({
      name, role, email: `${name.toLowerCase()}@example.com`,
      deactivatedAt: opts.deactivated ? '2026-01-01 00:00:00' : null,
    })
    cookies[name.toLowerCase()] = `session=${await seedSession(id)}`
    ids[name.toLowerCase()] = id
    await seedUserRole(id, teamId)
    return id
  }

  async function request(path: string, method: 'POST' | 'PATCH', content: string, cookie: string) {
    const ctx = {
      waitUntil: (p: Promise<unknown>) => { pending.push(p) },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext
    const res = await app.request(path, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    }, { ...env, EMAIL_PROVIDER: 'cloudflare', EMAIL: { send } }, ctx)
    await Promise.all(pending.splice(0))
    return res
  }

  const mention = (kind: string, id: string) =>
    `<span data-type="mention" data-id="${kind}:${id}" data-label="x">@x</span>`
  const emailedTo = () => send.mock.calls.map(call => (call[0] as { to: string[] }).to[0]).sort()

  beforeEach(async () => {
    await clearDb()
    send = vi.fn(async () => ({ messageId: 'm-1' }))
    pending = []
    billId = await seedBill()
    teamId = await seedRole('Team')
    await seed('Dana', 'admin')
    await seed('Sam', 'member')
    await seed('Rex', 'member', { deactivated: true })
  })

  const cases: Array<[string, () => string]> = [
    ['@everyone', () => mention('everyone', 'all')],
    ['a role they hold', () => mention('role', teamId)],
    ['a direct mention', () => mention('user', ids.rex)],
  ]

  for (const [label, token] of cases) {
    it(`reaches no deactivated member by ${label}, on create`, async () => {
      const res = await request(`/api/bills/${billId}/comments`, 'POST', `<p>${token()} ${mention('user', ids.sam)}</p>`, cookies.dana)
      expect(res.status).toBe(201)
      const commentId = (await res.json() as { id: string }).id
      expect((await mentionRecords(commentId)).map(r => r.userId)).not.toContain(ids.rex)
      expect(emailedTo()).toContain('sam@example.com')
      expect(emailedTo()).not.toContain('rex@example.com')
    })

    it(`reaches no deactivated member by ${label}, on edit`, async () => {
      const res = await request(`/api/bills/${billId}/comments`, 'POST', '<p>plain</p>', cookies.dana)
      const commentId = (await res.json() as { id: string }).id
      const edited = await request(`/api/comments/${commentId}`, 'PATCH', `<p>${token()} ${mention('user', ids.sam)}</p>`, cookies.dana)
      expect(edited.status).toBe(200)
      expect((await mentionRecords(commentId)).map(r => r.userId)).not.toContain(ids.rex)
      expect(emailedTo()).toContain('sam@example.com')
      expect(emailedTo()).not.toContain('rex@example.com')
    })
  }

  it('ignores a mention of an id that is no member, and the comment still posts', async () => {
    const res = await request(`/api/bills/${billId}/comments`, 'POST', `<p>${mention('user', 'no-such-id')} ${mention('user', ids.sam)}</p>`, cookies.dana)
    expect(res.status).toBe(201)
    const commentId = (await res.json() as { id: string }).id
    expect((await mentionRecords(commentId)).map(r => r.userId)).toEqual([ids.sam])
    expect(emailedTo()).toEqual(['sam@example.com'])
  })
})
