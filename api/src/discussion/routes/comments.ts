import { Hono } from 'hono'
import { and, eq, sql, isNull } from 'drizzle-orm'
import { requireAuth } from '../../middleware/auth'
import { getDb } from '../../db/client'
import { comments, commentReactions, feedEvents } from '../../db/schema'
import { syncMentionsOnEdit } from '../mentions'
import { notifyAuthorOfReaction } from '../reactions'
import { sanitizeCommentHtml } from '../../lib/sanitizeHtml'
import { nowDb } from '../../lib/dbTime'
import { demoNowDb } from '../../lib/demoClock'
import { attachmentSummaryText, loadCommentAttachments, softDeleteCommentAttachments } from '../attachments'
import { isReactionEmoji } from '../../../../shared/reactionEmojis'
import { COMMENT_PREVIEW_MAX, commentPreviewText, commentQuotingContext, commentReplyContext, truncateWithEllipsis } from '../../../../shared/feedUtils'
import type { AppEnv } from '../../types'
import { requireDiscussion } from './guard'

export const commentsApiRouter = new Hono<AppEnv>()

// `emoji` is attacker-controlled and the unique index is (comment, user, emoji),
// so every distinct value it admits is another chip rendered beside the comment.
// It used to be checked with a Unicode property test ("is this all emoji
// characters, under N bytes"), which still admitted every emoji that exists and
// left "what can be smuggled through a property test" as a live question — the
// rule before that admitted "😀BUY-CRYPTO", i.e. arbitrary text.
//
// The picker offers eight emoji and always has, so the set is closed: membership
// in REACTION_EMOJIS is the whole rule. A closed set of eight known-short
// literals makes the character class and the byte cap dead weight — there is no
// length or codepoint to reason about, only eight exact strings — so both are
// gone. This applies everywhere, not just under DEMO_MODE: text smuggled into an
// "emoji" field is a bug on a real tenant too.

commentsApiRouter.use('*', requireAuth)
commentsApiRouter.use('*', requireDiscussion)

// PATCH /comments/:id — edit own comment
commentsApiRouter.patch('/:id', async (c) => {
  const db = getDb(c.env.DB)
  const { id } = c.req.param()
  const currentUser = c.get('user')
  const body = await c.req.json<{ content?: string }>().catch(() => ({} as { content?: string }))
  const text = typeof body.content === 'string' ? body.content.trim() : ''
  if (new TextEncoder().encode(text).length > 10_240) {
    return c.json({ error: 'Comment too long (max 10 KB)' }, 400)
  }
  // Sanitize on write to the same allowlist the on-screen renderer uses — the
  // raw value is otherwise interpolated into mention emails unescaped (H5).
  const content = sanitizeCommentHtml(text)

  const comment = await db.select().from(comments).where(
    and(eq(comments.id, id), isNull(comments.deletedAt))
  ).get()
  if (!comment) return c.json({ error: 'not found' }, 404)
  if (comment.userId !== currentUser.id) return c.json({ error: 'forbidden' }, 403)
  // Text can be cleared only from a comment that still has files to show.
  const files = text ? [] : (await loadCommentAttachments(db, [id])).get(id) ?? []
  if (!text && files.length === 0) {
    return c.json({ error: 'content is required' }, 400)
  }

  await db.update(comments).set({ content }).where(eq(comments.id, id))

  // Diff against the existing mention records rather than rebuilding them, so a
  // typo fix doesn't re-email everyone or reset their read state.
  const mentionedUserIds = await syncMentionsOnEdit(id, comment.content, content, currentUser.id, currentUser.role, comment.billId, c.env, c.executionCtx.waitUntil.bind(c.executionCtx))

  // The feed renders a snapshot of the comment taken at creation (metadata.preview),
  // not a join back to `comments` — so without this the edit is invisible on the
  // feed forever. Rebuild the same fields the create path writes, preserving any
  // other keys the event carries.
  const events = await db.select({ id: feedEvents.id, metadata: feedEvents.metadata })
    .from(feedEvents)
    .where(and(
      eq(feedEvents.type, 'comment_added'),
      eq(feedEvents.billId, comment.billId),
      sql`json_extract(${feedEvents.metadata}, '$.commentId') = ${id}`,
    ))
    .all()
  for (const event of events) {
    const parsed = JSON.parse(event.metadata) as Record<string, unknown>
    delete parsed.mentionedUserIds
    delete parsed.replyingTo
    delete parsed.quoting
    const replyingTo = commentReplyContext(content)
    const quoting = commentQuotingContext(content)
    const metadata = JSON.stringify({
      ...parsed,
      preview: truncateWithEllipsis(commentPreviewText(content) || attachmentSummaryText(files), COMMENT_PREVIEW_MAX),
      ...(replyingTo ? { replyingTo } : {}),
      ...(quoting ? { quoting } : {}),
      ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
    })
    await db.update(feedEvents).set({ metadata }).where(eq(feedEvents.id, event.id))
  }

  return c.json({ ok: true })
})

// DELETE /comments/:id — soft-delete own comment or admin/owner deletes any
commentsApiRouter.delete('/:id', async (c) => {
  const db = getDb(c.env.DB)
  const { id } = c.req.param()
  const currentUser = c.get('user')

  const comment = await db.select().from(comments).where(
    and(eq(comments.id, id), isNull(comments.deletedAt))
  ).get()
  if (!comment) return c.json({ error: 'not found' }, 404)
  if (comment.userId !== currentUser.id && currentUser.role !== 'admin' && currentUser.role !== 'owner') {
    return c.json({ error: 'forbidden' }, 403)
  }
  const now = nowDb()
  await db.update(comments).set({ deletedAt: now, deletedBy: currentUser.id }).where(eq(comments.id, id))
  await db.update(commentReactions).set({ deletedAt: now }).where(eq(commentReactions.commentId, id))
  // Its files stop downloading now and are purged 30 days on (discussion/attachments.ts).
  await softDeleteCommentAttachments(db, id)
  await db.update(feedEvents)
    .set({ suppressed: true })
    .where(and(
      eq(feedEvents.type, 'comment_added'),
      eq(feedEvents.billId, comment.billId),
      sql`json_extract(${feedEvents.metadata}, '$.commentId') = ${id}`,
    ))
  return new Response(null, { status: 204 })
})

// POST /comments/:id/reactions
commentsApiRouter.post('/:id/reactions', async (c) => {
  const db = getDb(c.env.DB)
  const { id: commentId } = c.req.param()
  const currentUser = c.get('user')
  const body = await c.req.json<{ emoji?: string }>().catch(() => ({} as { emoji?: string }))
  if (!body.emoji) return c.json({ error: 'emoji is required' }, 400)
  if (!isReactionEmoji(body.emoji)) {
    return c.json({ error: 'emoji must be one of the offered reactions' }, 400)
  }

  const comment = await db.select({ id: comments.id, billId: comments.billId, userId: comments.userId }).from(comments).where(
    and(eq(comments.id, commentId), isNull(comments.deletedAt))
  ).get()
  if (!comment) return c.json({ error: 'not found' }, 404)

  await db.insert(commentReactions)
    .values({
      id: crypto.randomUUID(),
      commentId,
      userId: currentUser.id,
      emoji: body.emoji,
      createdAt: demoNowDb(c.env),
    })
    .onConflictDoNothing()

  // Always attempted: the notification outlives the reaction, so a re-add is
  // already recorded and the unique index turns this into a no-op.
  await notifyAuthorOfReaction(db, comment, currentUser.id, body.emoji, c.env)

  return c.json({ ok: true })
})

// DELETE /comments/:id/reactions/:emoji
commentsApiRouter.delete('/:id/reactions/:emoji', async (c) => {
  const db = getDb(c.env.DB)
  const { id: commentId, emoji } = c.req.param()
  const currentUser = c.get('user')

  let decodedEmoji: string
  try {
    decodedEmoji = decodeURIComponent(emoji)
  } catch {
    return c.json({ error: 'invalid emoji encoding' }, 400)
  }

  await db
    .delete(commentReactions)
    .where(
      and(
        eq(commentReactions.commentId, commentId),
        eq(commentReactions.userId, currentUser.id),
        eq(commentReactions.emoji, decodedEmoji),
      ),
    )

  return new Response(null, { status: 204 })
})
