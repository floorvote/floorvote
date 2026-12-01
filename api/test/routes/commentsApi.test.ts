import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { env } from 'cloudflare:test'
import { clearDb, appFetch, stubFetch, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { comments, commentReactions, feedEvents } from '../../src/db/schema'
import { REACTION_EMOJIS } from '../../../shared/reactionEmojis'
import { COMMENT_PREVIEW_MAX, truncateWithEllipsis } from '../../../shared/feedUtils'

async function postComment(billId: string, token: string, content = 'Test comment') {
  return appFetch(`http://localhost/api/bills/${billId}/comments`, {
    method: 'POST',
    headers: { Cookie: `session=${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  })
}

describe('GET /bills/:id/comments', () => {
  let memberId: string
  let memberToken: string
  let billId: string
  let commentId: string

  beforeEach(async () => {
    stubFetch() // mention emails go out through fetch
    await clearDb()
    memberId = await seedUser({ name: 'Alice', title: 'Clerk' })
    memberToken = await seedSession(memberId)
    billId = await seedBill()
    const db = getDb(env.DB)
    commentId = crypto.randomUUID()
    await db.insert(comments).values({
      id: commentId,
      billId,
      userId: memberId,
      content: 'Great bill.',
      createdAt: '2026-01-01T10:00:00Z',
    })
    await db.insert(commentReactions).values({
      id: crypto.randomUUID(),
      commentId,
      userId: memberId,
      emoji: '👍',
      createdAt: '2026-01-01T10:01:00Z',
    })
  })

  it('returns comments with author info and reactions', async () => {
    const res = await appFetch(`http://localhost/api/bills/${billId}/comments`, {
      headers: { Cookie: `session=${memberToken}` },
    })
    expect(res.status).toBe(200)
    const body = await res.json() as unknown[]
    expect(body).toHaveLength(1)
    const c = body[0] as Record<string, unknown>
    expect(c.content).toBe('Great bill.')
    expect(c.userName).toBe('Alice')
    expect(c.userTitle).toBe('Clerk')
    expect((c.reactions as unknown[])).toHaveLength(1)
    expect((c.reactions as Record<string, unknown>[])[0].emoji).toBe('👍')
    expect((c.reactions as Record<string, unknown>[])[0].userReacted).toBe(true)
  })
})

describe('POST /bills/:id/comments', () => {
  let memberId: string
  let memberToken: string
  let billId: string

  beforeEach(async () => {
    stubFetch() // mention emails go out through fetch
    await clearDb()
    memberId = await seedUser()
    memberToken = await seedSession(memberId)
    billId = await seedBill()
  })

  it('creates a comment and writes feed event', async () => {
    const res = await postComment(billId, memberToken)
    expect(res.status).toBe(201)
    const body = await res.json() as Record<string, unknown>
    expect(body.content).toBe('Test comment')
    expect(typeof body.id).toBe('string')
    expect(typeof body.createdAt).toBe('string')
    const db = getDb(env.DB)
    const events = await db.select().from(feedEvents).all()
    expect(events.some((e) => e.type === 'comment_added' && e.billId === billId)).toBe(true)
  })

  it('rejects empty content', async () => {
    const res = await postComment(billId, memberToken, '')
    expect(res.status).toBe(400)
  })

  it('sanitizes stored comment HTML, stripping dangerous tags/attrs (H5)', async () => {
    const hostile = '<p>Hello <strong>there</strong></p><img src=x onerror="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)">x</a><p onclick="x()">tail</p>'
    const res = await postComment(billId, memberToken, hostile)
    expect(res.status).toBe(201)
    const db = getDb(env.DB)
    const rows = await db.select().from(comments).all()
    const stored = rows[0].content
    // dangerous content gone
    expect(stored).not.toMatch(/<img/i)
    expect(stored).not.toMatch(/onerror/i)
    expect(stored).not.toMatch(/<script/i)
    expect(stored).not.toMatch(/onclick/i)
    expect(stored).not.toMatch(/javascript:/i)
    expect(stored).not.toContain('alert(1)')
    expect(stored).not.toContain('alert(2)')
    // legitimate markup survives
    expect(stored).toContain('<strong>there</strong>')
    expect(stored).toContain('<p>Hello')
  })

  it('preserves mention spans through sanitization (H5)', async () => {
    const memberId2 = await seedUser({ name: 'Jane', email: 'jane2@example.com' })
    await seedSession(memberId2)
    const content = `<p>Hi <span data-type="mention" data-id="user:${memberId2}" data-label="Jane">@Jane</span></p>`
    const res = await postComment(billId, memberToken, content)
    expect(res.status).toBe(201)
    const db = getDb(env.DB)
    const rows = await db.select().from(comments).all()
    const stored = rows[0].content
    expect(stored).toContain('data-type="mention"')
    expect(stored).toContain(`data-id="user:${memberId2}"`)
    expect(stored).toContain('data-label="Jane"')
  })
})

describe('PATCH /comments/:id (sanitization, H5)', () => {
  let memberId: string
  let memberToken: string
  let billId: string
  let commentId: string

  beforeEach(async () => {
    stubFetch() // mention emails go out through fetch
    await clearDb()
    memberId = await seedUser()
    memberToken = await seedSession(memberId)
    billId = await seedBill()
    const res = await postComment(billId, memberToken, '<p>original</p>')
    const body = await res.json() as { id: string }
    commentId = body.id
  })

  it('sanitizes edited comment HTML on update', async () => {
    const hostile = '<p>edited <strong>bold</strong></p><img src=x onerror="alert(1)"><script>alert(2)</script>'
    const res = await appFetch(`http://localhost/api/comments/${commentId}`, {
      method: 'PATCH',
      headers: { Cookie: `session=${memberToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: hostile }),
    })
    expect(res.status).toBe(200)
    const db = getDb(env.DB)
    const rows = await db.select().from(comments).all()
    const stored = rows[0].content
    expect(stored).not.toMatch(/<img/i)
    expect(stored).not.toMatch(/onerror/i)
    expect(stored).not.toMatch(/<script/i)
    expect(stored).not.toContain('alert(1)')
    expect(stored).toContain('<strong>bold</strong>')
  })
})

describe('PATCH /comments/:id (feed preview)', () => {
  let memberId: string
  let memberToken: string
  let billId: string
  let commentId: string

  beforeEach(async () => {
    stubFetch() // mention emails go out through fetch
    await clearDb()
    memberId = await seedUser()
    memberToken = await seedSession(memberId)
    billId = await seedBill()
    const res = await postComment(billId, memberToken, '<p>Ferry funding looks thin.</p>')
    const body = await res.json() as { id: string }
    commentId = body.id
  })

  async function patch(content: string) {
    return appFetch(`http://localhost/api/comments/${commentId}`, {
      method: 'PATCH',
      headers: { Cookie: `session=${memberToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    })
  }

  async function previewOf(id: string) {
    const db = getDb(env.DB)
    const events = await db.select().from(feedEvents).where(eq(feedEvents.type, 'comment_added')).all()
    const ev = events.find((e) => (JSON.parse(e.metadata) as { commentId?: string }).commentId === id)
    return ev ? (JSON.parse(ev.metadata) as { preview?: string }).preview : undefined
  }

  // The feed renders a denormalized snapshot of the comment, so an edit that
  // doesn't refresh it leaves the original text on the feed permanently.
  it('refreshes the feed event preview when the comment is edited', async () => {
    expect(await previewOf(commentId)).toBe('Ferry funding looks thin.')
    const res = await patch('<p>Ferry funding looks thin for the third year running.</p>')
    expect(res.status).toBe(200)
    expect(await previewOf(commentId)).toBe('Ferry funding looks thin for the third year running.')
  })

  it('truncates a long edit the same way the create path does', async () => {
    const long = 'x'.repeat(COMMENT_PREVIEW_MAX + 40)
    const res = await patch(`<p>${long}</p>`)
    expect(res.status).toBe(200)
    const preview = await previewOf(commentId)
    expect(preview).toBe(truncateWithEllipsis(long, COMMENT_PREVIEW_MAX))
  })

  it('leaves other comments\' feed events untouched', async () => {
    const otherRes = await postComment(billId, memberToken, '<p>Second thought on the same bill.</p>')
    const other = await otherRes.json() as { id: string }
    await patch('<p>Edited first comment.</p>')
    expect(await previewOf(other.id)).toBe('Second thought on the same bill.')
  })
})

describe('comment preview text (create and edit agree)', () => {
  let token: string
  let billId: string

  beforeEach(async () => {
    stubFetch() // mention emails go out through fetch
    await clearDb()
    token = await seedSession(await seedUser())
    billId = await seedBill()
  })

  async function previewOf(id: string) {
    const events = await getDb(env.DB).select().from(feedEvents).where(eq(feedEvents.type, 'comment_added')).all()
    const ev = events.find((e) => (JSON.parse(e.metadata) as { commentId?: string }).commentId === id)
    return (JSON.parse(ev!.metadata) as { preview: string }).preview
  }
  async function create(content: string) {
    const res = await postComment(billId, token, content)
    expect(res.status).toBe(201)
    return (await res.json() as { id: string }).id
  }
  async function edit(id: string, content: string) {
    const res = await appFetch(`http://localhost/api/comments/${id}`, {
      method: 'PATCH',
      headers: { Cookie: `session=${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    })
    expect(res.status).toBe(200)
  }

  it('keeps a space between two paragraphs on create', async () => {
    const id = await create('<p>First point.</p><p>Second point.</p>')
    expect(await previewOf(id)).toBe('First point. Second point.')
  })

  it('keeps a space at a line break and an empty paragraph on create', async () => {
    const id = await create('<p>One<br>Two</p><p></p><p>Three</p>')
    expect(await previewOf(id)).toBe('One Two Three')
  })

  it('stores decoded text, not entities', async () => {
    const id = await create('<p>R&D\u00a0budget 5 < 6</p>')
    expect(await previewOf(id)).toBe('R&D budget 5 < 6')
  })

  it('stores the same preview when the same HTML is created and then edited in', async () => {
    const html = '<p>First point.</p><p>Second\u00a0point & more.</p><ul><li>A</li><li>B</li></ul>'
    const created = await create(html)
    const other = await create('<p>placeholder</p>')
    await edit(other, html)
    expect(await previewOf(other)).toBe(await previewOf(created))
    expect(await previewOf(created)).toBe('First point. Second point & more. A B')
  })

  // What the tiptap editor actually sends: getHTML() is built from innerHTML, so
  // a typed "R&D" arrives as R&amp;D and a typed "<b>" as &lt;b&gt;.
  async function contentOf(id: string) {
    const row = await getDb(env.DB).select().from(comments).where(eq(comments.id, id)).get()
    return row!.content
  }
  const EDITOR_HTML = '<p>R&amp;D&nbsp;5 &lt; 6</p><p>Line two</p>'

  it('stores editor HTML with each entity escaped once on create', async () => {
    const id = await create(EDITOR_HTML)
    const stored = await contentOf(id)
    expect(stored).toBe('<p>R&amp;D&nbsp;5 &lt; 6</p><p>Line two</p>')
    expect(stored).not.toContain('&amp;amp;')
    expect(stored).not.toContain('&amp;lt;')
  })

  it('builds the feed preview from editor HTML as plain text on create', async () => {
    const id = await create('<p>R&amp;D</p><p>Line two</p>')
    expect(await previewOf(id)).toBe('R&D Line two')
  })

  it('stores editor HTML with each entity escaped once on edit', async () => {
    const id = await create('<p>placeholder</p>')
    await edit(id, EDITOR_HTML)
    const stored = await contentOf(id)
    expect(stored).toBe('<p>R&amp;D&nbsp;5 &lt; 6</p><p>Line two</p>')
    expect(stored).not.toContain('&amp;amp;')
  })

  it('builds the feed preview from editor HTML as plain text on edit', async () => {
    const id = await create('<p>placeholder</p>')
    await edit(id, '<p>R&amp;D</p><p>Line two</p>')
    expect(await previewOf(id)).toBe('R&D Line two')
  })

  it('keeps a typed script tag inert: stored escaped once, previewed as text', async () => {
    const id = await create('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')
    expect(await contentOf(id)).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')
    expect(await previewOf(id)).toBe('<script>alert(1)</script>')
  })

  it('keeps a link with two query parameters pointing at the same URL', async () => {
    const id = await create('<p><a href="https://example.org/report?a=1&amp;b=2" target="_blank" rel="noopener noreferrer nofollow">report</a></p>')
    expect(await contentOf(id)).toContain('href="https://example.org/report?a=1&amp;b=2"')
  })
})

describe('POST /comments/:id/reactions', () => {
  let memberId: string
  let memberToken: string
  let commentId: string

  beforeEach(async () => {
    stubFetch() // mention emails go out through fetch
    await clearDb()
    memberId = await seedUser()
    memberToken = await seedSession(memberId)
    const billId = await seedBill()
    const db = getDb(env.DB)
    commentId = crypto.randomUUID()
    await db.insert(comments).values({
      id: commentId,
      billId,
      userId: memberId,
      content: 'Hello.',
      createdAt: new Date().toISOString(),
    })
  })

  // A reaction row from SOMEONE ELSE, i.e. the chip a member joins by clicking
  // it. Inserted straight into D1 so the seeding path can't be constrained by
  // the very validation under test.
  async function seedReaction(emoji: string) {
    const db = getDb(env.DB)
    const otherId = await seedUser()
    await db.insert(commentReactions).values({
      id: crypto.randomUUID(), commentId, userId: otherId, emoji, createdAt: new Date().toISOString(),
    })
  }

  it('adds a reaction', async () => {
    const res = await appFetch(`http://localhost/api/comments/${commentId}/reactions`, {
      method: 'POST',
      headers: { Cookie: `session=${memberToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji: '👍' }),
    })
    expect(res.status).toBe(200)
  })

  it('is idempotent (duplicate reaction is ignored)', async () => {
    await appFetch(`http://localhost/api/comments/${commentId}/reactions`, {
      method: 'POST',
      headers: { Cookie: `session=${memberToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji: '👍' }),
    })
    const res = await appFetch(`http://localhost/api/comments/${commentId}/reactions`, {
      method: 'POST',
      headers: { Cookie: `session=${memberToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji: '👍' }),
    })
    expect(res.status).toBe(200)
    const db = getDb(env.DB)
    const rows = await db.select().from(commentReactions).all()
    expect(rows).toHaveLength(1)
  })

  it('returns 404 for a non-existent comment ID (SEC-C2)', async () => {
    const res = await appFetch(`http://localhost/api/comments/${crypto.randomUUID()}/reactions`, {
      method: 'POST',
      headers: { Cookie: `session=${memberToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji: '👍' }),
    })
    expect(res.status).toBe(404)
  })

  // The emoji column is attacker-controlled and the unique index is
  // (commentId, userId, emoji), so every distinct value the checker admits is
  // another chip rendered beside the comment. This was first a "contains a
  // pictograph" test ("😀BUY-CRYPTO" passed — ~12 characters of arbitrary text
  // on a public demo), then a stricter Unicode property test that still admitted
  // every emoji in existence. It is now membership in the eight the picker
  // offers, which is the only set a member can actually produce.
  describe('emoji validation — the offered set, and nothing else', () => {
    const react = (emoji: string) =>
      appFetch(`http://localhost/api/comments/${commentId}/reactions`, {
        method: 'POST',
        headers: { Cookie: `session=${memberToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji }),
      })

    // Driven off the shared list itself, so adding an emoji to the picker
    // extends this test rather than leaving a gap.
    it.each(REACTION_EMOJIS.map(e => [e] as const))('accepts offered emoji %s', async (emoji) => {
      expect((await react(emoji)).status).toBe(200)
    })

    // Every one of these was accepted by the previous character-class rule.
    // They are valid, harmless emoji — they are simply not on offer, and the
    // point of a closed set is that "valid emoji" is no longer the question.
    it.each([
      ['an emoji outside the offered set', '🥑'],
      ['a skin-tone variant of an offered emoji', '👍🏽'],
      ['regional indicators (flag)', '🇺🇸'],
      ['a ZWJ family sequence', '👨‍👩‍👧‍👦'],
      ['a retired seed emoji', '✅'],
    ])('rejects %s', async (_label, emoji) => {
      expect((await react(emoji)).status).toBe(400)
    })

    // The original defacement bug and its neighbours. With an exact-match check
    // there is no length or codepoint left to reason about, so no byte cap and
    // no property test: these are rejected for the same reason 'abc' is.
    it.each([
      ['text smuggled after a pictograph', '😀BUY-CRYPTO'],
      ['an offered emoji with a trailing letter', '👍a'],
      ['an offered emoji with a trailing space', '👍 '],
      ['an offered emoji with a trailing newline', '👍\n'],
      ['plain text', 'abc'],
      ['a very long string', '😀'.repeat(1000)],
    ])('rejects %s', async (_label, emoji) => {
      expect((await react(emoji)).status).toBe(400)
    })

    // A row already on the comment confers nothing: there is no "join" path, so
    // junk a tenant's table picked up before any of this validation existed can
    // never gain new rows. (It stays visible, and stays removable — see DELETE.)
    it.each([
      ['legacy smuggled text', '😀BUY-CRYPTO'],
      ['a retired seed emoji', '✅'],
    ])('rejects %s even when a matching row already exists on the comment', async (_label, emoji) => {
      await seedReaction(emoji)
      expect((await react(emoji)).status).toBe(400)
    })
  })
})

describe('DELETE /comments/:id/reactions/:emoji', () => {
  let memberId: string
  let memberToken: string
  let commentId: string

  beforeEach(async () => {
    stubFetch() // mention emails go out through fetch
    await clearDb()
    memberId = await seedUser()
    memberToken = await seedSession(memberId)
    const billId = await seedBill()
    const db = getDb(env.DB)
    commentId = crypto.randomUUID()
    await db.insert(comments).values({ id: commentId, billId, userId: memberId, content: 'Hi.', createdAt: new Date().toISOString() })
    await db.insert(commentReactions).values({ id: crypto.randomUUID(), commentId, userId: memberId, emoji: '👍', createdAt: new Date().toISOString() })
  })

  it('removes a reaction', async () => {
    const emoji = encodeURIComponent('👍')
    const res = await appFetch(`http://localhost/api/comments/${commentId}/reactions/${emoji}`, {
      method: 'DELETE',
      headers: { Cookie: `session=${memberToken}` },
    })
    expect(res.status).toBe(204)
    const db = getDb(env.DB)
    const rows = await db.select().from(commentReactions).all()
    expect(rows).toHaveLength(0)
  })

  it('returns 400 for a malformed percent-encoded emoji in the path (SEC-M3)', async () => {
    const res = await appFetch(
      `http://localhost/api/comments/${commentId}/reactions/%ZZ`,
      { method: 'DELETE', headers: { Cookie: `session=${memberToken}` } },
    )
    expect(res.status).toBe(400)
  })

  // DELETE deliberately never calls isReactionEmoji. A member holding a
  // reaction that predates (or falls outside) the current allowlist — a
  // retired seed emoji, or the smuggled-text row that motivated the
  // allowlist in the first place — must still be able to remove it. Validating
  // the delete path would strand that member with a chip they can never clear,
  // for no security benefit: the row is already theirs, scoped by userId, and
  // deleting it can only shrink the table.
  async function seedOwnReaction(emoji: string) {
    const db = getDb(env.DB)
    await db.insert(commentReactions).values({
      id: crypto.randomUUID(), commentId, userId: memberId, emoji, createdAt: new Date().toISOString(),
    })
  }

  it.each([
    ['a retired seed emoji', '✅'],
    ['legacy smuggled text', '😀BUY-CRYPTO'],
  ])('removes a legacy reaction outside the offered set (%s)', async (_label, emoji) => {
    await seedOwnReaction(emoji)
    const res = await appFetch(
      `http://localhost/api/comments/${commentId}/reactions/${encodeURIComponent(emoji)}`,
      { method: 'DELETE', headers: { Cookie: `session=${memberToken}` } },
    )
    expect(res.status).toBe(204)
    const db = getDb(env.DB)
    const rows = await db.select().from(commentReactions).where(eq(commentReactions.emoji, emoji)).all()
    expect(rows).toHaveLength(0)
  })
})

describe('DELETE /comments/:id', () => {
  let memberId: string
  let memberToken: string
  let adminToken: string
  let billId: string
  let commentId: string

  beforeEach(async () => {
    stubFetch() // mention emails go out through fetch
    await clearDb()
    memberId = await seedUser({ role: 'member' })
    memberToken = await seedSession(memberId)
    const adminId = await seedUser({ role: 'admin' })
    adminToken = await seedSession(adminId)
    billId = await seedBill()
    const db = getDb(env.DB)
    const res = await appFetch(`http://localhost/api/bills/${billId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `session=${memberToken}` },
      body: JSON.stringify({ content: 'My comment' }),
    })
    const body = await res.json() as { id: string }
    commentId = body.id
  })

  it('deletes own comment and returns 204', async () => {
    const res = await appFetch(`http://localhost/api/comments/${commentId}`, {
      method: 'DELETE',
      headers: { Cookie: `session=${memberToken}` },
    })
    expect(res.status).toBe(204)
    const db = getDb(env.DB)
    const { comments } = await import('../../src/db/schema')
    const row = await db.select().from(comments).all()
    expect(row).toHaveLength(1)
    expect(row[0].deletedAt).not.toBeNull()
    expect(row[0].deletedBy).toBe(memberId)
  })

  it('suppresses the matching comment_added feed event', async () => {
    await appFetch(`http://localhost/api/comments/${commentId}`, {
      method: 'DELETE',
      headers: { Cookie: `session=${memberToken}` },
    })
    const db = getDb(env.DB)
    const events = await db.select().from(feedEvents).all()
    const commentEvent = events.find((e) => e.type === 'comment_added')
    expect(commentEvent).toBeDefined()
    expect(commentEvent!.suppressed).toBe(true)
  })

  it('returns 403 when member tries to delete another member\'s comment', async () => {
    const otherId = await seedUser({ role: 'member', email: 'other@example.com' })
    const otherToken = await seedSession(otherId)
    const res = await appFetch(`http://localhost/api/comments/${commentId}`, {
      method: 'DELETE',
      headers: { Cookie: `session=${otherToken}` },
    })
    expect(res.status).toBe(403)
  })

  it('allows admin to delete any comment', async () => {
    const res = await appFetch(`http://localhost/api/comments/${commentId}`, {
      method: 'DELETE',
      headers: { Cookie: `session=${adminToken}` },
    })
    expect(res.status).toBe(204)
  })
})
