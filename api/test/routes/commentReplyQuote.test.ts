import { describe, it, expect, vi, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { clearDb, seedUser, seedSession, seedBill, mentionRecords } from '../helpers'
import { getDb } from '../../src/db/client'
import { comments } from '../../src/db/schema'

// Reply quotes (#1344): a blockquote carrying data-comment-id whose first line
// is the quoted author's mention pill. The server stores nothing new. The quote
// notifies through the mention inside it, so these tests pin that the existing
// mention fan-out handles a quote, and that the quote's attribute survives the
// write-time sanitizer.
describe('reply quotes', () => {
  let billId: string
  let send: ReturnType<typeof vi.fn>
  let pending: Promise<unknown>[]
  const ids: Record<string, string> = {}
  const cookies: Record<string, string> = {}
  const COMMENT = '0b6f2f0e-6c1d-4c53-9a53-0d3f4f6f9a11'

  function testEnv() {
    return { ...env, EMAIL_PROVIDER: 'cloudflare', EMAIL: { send } }
  }

  async function request(path: string, method: 'POST' | 'PATCH', content: string, who: string) {
    const ctx = {
      waitUntil: (p: Promise<unknown>) => { pending.push(p) },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext
    const res = await app.request(path, {
      method,
      headers: { Cookie: cookies[who], 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    }, testEnv(), ctx)
    await Promise.all(pending.splice(0))
    return res
  }

  async function post(content: string, who = 'riley') {
    const res = await request(`/api/bills/${billId}/comments`, 'POST', content, who)
    expect(res.status).toBe(201)
    const { id } = await res.json() as { id: string }
    return id
  }

  async function edit(commentId: string, content: string, who = 'riley') {
    const res = await request(`/api/comments/${commentId}`, 'PATCH', content, who)
    expect(res.status).toBe(200)
  }

  const pill = (who: string) =>
    `<span data-type="mention" data-id="user:${ids[who]}" data-label="${who}">@${who}</span>`
  const quote = (who: string, text = 'An earlier point.', commentId = COMMENT) =>
    `<blockquote data-comment-id="${commentId}"><p>${pill(who)}</p><p>${text}</p></blockquote>`

  const emailedTo = () => send.mock.calls.map(call => (call[0] as { to: string[] }).to[0]).sort()
  const notified = async (commentId: string) => (await mentionRecords(commentId)).map(r => r.userId).sort()

  async function makeMember(name: string) {
    ids[name] = await seedUser({ name, email: `${name.toLowerCase()}@example.com` })
    cookies[name] = `session=${await seedSession(ids[name])}`
  }

  beforeEach(async () => {
    await clearDb()
    send = vi.fn(async () => ({ messageId: 'm-1' }))
    pending = []
    await makeMember('riley')
    await makeMember('aaron')
    await makeMember('sofia')
    billId = await seedBill()
  })

  it('stores a quote with its data-comment-id and nothing else on the blockquote', async () => {
    const html = `<blockquote data-comment-id="${COMMENT}" onclick="alert(1)" style="x:y" class="q" data-foo="b"><p>${pill('aaron')}</p><p>Quoted.</p></blockquote><p>My answer.</p>`
    const id = await post(html)
    const [row] = await getDb(env.DB).select().from(comments).where(eq(comments.id, id)).all()
    expect(row.content).toContain(`<blockquote data-comment-id="${COMMENT}">`)
    expect(row.content).not.toMatch(/onclick|style=|class=|data-foo/)
  })

  it('does not store a data-comment-id value carrying markup', async () => {
    const id = await post(`<blockquote data-comment-id='"><script>alert(1)</script>'><p>Quoted.</p></blockquote><p>Hi</p>`)
    const [row] = await getDb(env.DB).select().from(comments).where(eq(comments.id, id)).all()
    expect(row.content).not.toMatch(/data-comment-id|<script/)
  })

  it('posting a quote notifies and emails the quoted author', async () => {
    const id = await post(`${quote('aaron')}<p>Agreed.</p>`)
    expect(await notified(id)).toEqual([ids.aaron])
    expect(emailedTo()).toEqual(['aaron@example.com'])
  })

  it('notifies the quoted author once when they are also @mentioned in the text', async () => {
    const id = await post(`${quote('aaron')}<p>Thanks ${pill('aaron')}</p>`)
    expect(await notified(id)).toEqual([ids.aaron])
    expect(emailedTo()).toEqual(['aaron@example.com'])
  })

  it('notifies the quoted author once when they are quoted twice in one comment', async () => {
    const id = await post(`${quote('aaron', 'First point.')}${quote('aaron', 'Second point.', 'c-2')}<p>Both fair.</p>`)
    expect(await notified(id)).toEqual([ids.aaron])
    expect(emailedTo()).toEqual(['aaron@example.com'])
  })

  it('quoting two different people notifies each of them', async () => {
    const id = await post(`${quote('aaron')}${quote('sofia', 'Another.', 'c-2')}<p>Both.</p>`)
    expect(await notified(id)).toEqual([ids.aaron, ids.sofia].sort())
  })

  it('quoting your own comment notifies no one', async () => {
    const id = await post(`${quote('riley')}<p>To add to my own point.</p>`)
    expect(await notified(id)).toEqual([])
    expect(send).not.toHaveBeenCalled()
  })

  it('a quote whose mention pill was deleted notifies no one', async () => {
    const id = await post(`<blockquote data-comment-id="${COMMENT}"><p>An earlier point.</p></blockquote><p>Agreed.</p>`)
    expect(await notified(id)).toEqual([])
    expect(send).not.toHaveBeenCalled()
  })

  it('editing a comment to add a quote notifies the newly quoted author', async () => {
    const id = await post('<p>Plain comment.</p>')
    send.mockClear()
    await edit(id, `${quote('aaron')}<p>Plain comment.</p>`)
    expect(await notified(id)).toEqual([ids.aaron])
    expect(emailedTo()).toEqual(['aaron@example.com'])
  })

  it('editing a comment that already had the quote does not notify again', async () => {
    const id = await post(`${quote('aaron')}<p>Plain comment.</p>`)
    send.mockClear()
    const before = await mentionRecords(id)
    await edit(id, `${quote('aaron')}<p>Plain comment, fixed typo.</p>`)
    expect(send).not.toHaveBeenCalled()
    expect((await mentionRecords(id)).map(r => r.id)).toEqual(before.map(r => r.id))
  })

  it('an edit that adds a second quote of someone new notifies only them', async () => {
    const id = await post(`${quote('aaron')}<p>Plain comment.</p>`)
    send.mockClear()
    await edit(id, `${quote('aaron')}${quote('sofia', 'Other.', 'c-2')}<p>Plain comment.</p>`)
    expect(emailedTo()).toEqual(['sofia@example.com'])
  })

  it('the mention email keeps the quote styled', async () => {
    await post(`${quote('aaron')}<p>Agreed.</p>`)
    const email = send.mock.calls[0][0] as { html: string }
    expect(email.html).toContain('<blockquote style="border-left:3px solid')
    expect(email.html).not.toContain('data-comment-id')
  })
})
