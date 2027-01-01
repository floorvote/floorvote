// The bill-page discussion routes: member votes, comments, and muting a bill's comments.
import { Hono } from 'hono'
import { eq, and, inArray, isNull, sql } from 'drizzle-orm'
import { getDb } from '../../db/client'
import { rowidOf } from '../../db/rowid'
import { bills, memberVotes, comments, users, commentReactions, feedEvents } from '../../db/schema'
import { extractAndNotifyMentions } from '../mentions'
import { notifyParticipantsOfReply } from '../replies'
import { muteBill, unmuteBill } from '../billMutes'
import { COMMENT_PREVIEW_MAX, commentPreviewText, commentQuotingContext, commentReplyContext, truncateWithEllipsis } from '../../../../shared/feedUtils'
import { sanitizeCommentHtml } from '../../lib/sanitizeHtml'
import { attachmentSummaryText, attachToComment, checkAttachable, loadCommentAttachments } from '../attachments'
import type { AppEnv } from '../../types'
import { requireDiscussion } from './guard'
import { demoNowDb } from '../../lib/demoClock'
import { activeUser } from '../../lib/accountDeletion'
import { displayName } from '../../lib/displayName'
import { inGroupOf, loadGroupBills } from '../../lib/companionGroups'

// Max live (non-deleted) comments one bill may hold on a DEMO_MODE tenant. The
// per-IP limiter in demoReadOnly bounds the *rate* an anonymous visitor can
// write; this bounds total growth, which a slow drip from many IPs would
// otherwise leave unbounded between resets. 60 is far past anything a visitor
// can see: the busiest seeded bill carries 8 comments, and the bill-detail
// payload returns only the first 20.
export const DEMO_BILL_COMMENT_CAP = 60

export function registerBillDiscussionRoutes(router: Hono<AppEnv>) {
  // POST /bills/:id/votes
  router.post('/:id/votes', requireDiscussion, async (c) => {
    const db = getDb(c.env.DB)
    const { id } = c.req.param()
    const currentUser = c.get('user')
    if (!currentUser.canVote) {
      return c.json({ error: 'You are not eligible to vote' }, 403)
    }
    const bill = await db.select({ id: bills.id }).from(bills).where(eq(bills.id, id)).get()
    if (!bill) return c.json({ error: 'Not found' }, 404)
    const body = await c.req.json<{ position?: string }>().catch(() => ({} as { position?: string }))
    const VALID = ['support', 'oppose', 'neutral'] as const
    if (!body.position || !VALID.includes(body.position as (typeof VALID)[number])) {
      return c.json({ error: 'position must be support, oppose, or neutral' }, 400)
    }
    const position = body.position as 'support' | 'oppose' | 'neutral'

    const existing = await db
      .select()
      .from(memberVotes)
      .where(and(eq(memberVotes.billId, id), eq(memberVotes.userId, currentUser.id)))
      .get()

    const now = demoNowDb(c.env)
    if (existing) {
      // Rewritten rather than updated in place, so its rowid follows this
      // write. A companion group resolves a member's vote to the latest on any
      // of its bills, and times are stored to the second, so rowid breaks the
      // tie between votes cast in the same second.
      await db.batch([
        db.delete(memberVotes).where(eq(memberVotes.id, existing.id)),
        db.insert(memberVotes).values({ ...existing, position, updatedAt: now }),
      ])
    } else {
      await db.insert(memberVotes).values({
        id: crypto.randomUUID(),
        userId: currentUser.id,
        billId: id,
        position,
        createdAt: now,
        updatedAt: now,
      })
    }

    return c.json({ position })
  })

  // DELETE /bills/:id/votes
  router.delete('/:id/votes', requireDiscussion, async (c) => {
    const db = getDb(c.env.DB)
    const { id } = c.req.param()
    const currentUser = c.get('user')
    if (!currentUser.canVote) {
      return c.json({ error: 'You are not eligible to vote' }, 403)
    }
    // A member has one vote on a companion group, resolved from their votes on
    // any of its bills, so retracting it removes them all. Leaving an older one
    // on a companion would bring that vote back.
    await db
      .delete(memberVotes)
      .where(and(inGroupOf(memberVotes.billId, id), eq(memberVotes.userId, currentUser.id)))
    return new Response(null, { status: 204 })
  })

  // GET /bills/:id/comments
  router.get('/:id/comments', requireDiscussion, async (c) => {
    const db = getDb(c.env.DB)
    const { id } = c.req.param()
    const currentUser = c.get('user')

    // The whole companion group's conversation, as on the bill page.
    const billNumberOf = new Map((await loadGroupBills(db, id)).map(b => [b.billId, b.billNumber]))
    const commentRows = await db
      .select({
        c: comments,
        userName: users.name,
        userEmail: users.email,
        userTitle: users.title,
      })
      .from(comments)
      .innerJoin(users, eq(comments.userId, users.id))
      .where(and(inGroupOf(comments.billId, id), isNull(comments.deletedAt), activeUser))
      // Same tiebreaker as the bill-detail comment block (billsApi/detail.ts):
      // created_at is truncated to seconds, so seeded comments sharing a daysAgo
      // — and a visitor's comment landing the same second — collide, and rowid
      // (insert order) is the intended reading order. This endpoint has no web
      // caller today, but the two must not disagree about comment order.
      .orderBy(comments.createdAt, rowidOf(comments))
      .all()

    const commentIds = commentRows.map((r) => r.c.id)
    const reactionRows = commentIds.length > 0
      ? await db.select({ reaction: commentReactions, user: users })
          .from(commentReactions)
          .innerJoin(users, eq(commentReactions.userId, users.id))
          .where(and(inArray(commentReactions.commentId, commentIds), isNull(commentReactions.deletedAt), activeUser))
          .all()
      : []
    const attachmentsByComment = await loadCommentAttachments(db, commentIds)

    const reactionsByComment = new Map<string, Map<string, { count: number; userReacted: boolean; reactors: { name: string; title: string | null }[] }>>()
    for (const { reaction: r, user: reactor } of reactionRows) {
      if (!reactionsByComment.has(r.commentId)) reactionsByComment.set(r.commentId, new Map())
      const emojiMap = reactionsByComment.get(r.commentId)!
      if (!emojiMap.has(r.emoji)) emojiMap.set(r.emoji, { count: 0, userReacted: false, reactors: [] })
      const entry = emojiMap.get(r.emoji)!
      entry.count++
      entry.reactors.push({ name: displayName(reactor), title: reactor.title })
      if (r.userId === currentUser.id) entry.userReacted = true
    }

    return c.json(
      commentRows.map(({ c: comment, userName, userEmail, userTitle }) => ({
        id: comment.id,
        billId: comment.billId,
        billNumber: billNumberOf.get(comment.billId) ?? null,
        userId: comment.userId,
        userName: userName || userEmail,
        userTitle,
        content: comment.content,
        createdAt: comment.createdAt,
        reactions: Array.from(reactionsByComment.get(comment.id)?.entries() ?? []).map(
          ([emoji, data]) => ({ emoji, count: data.count, userReacted: data.userReacted, reactors: data.reactors }),
        ),
        attachments: attachmentsByComment.get(comment.id) ?? [],
      })),
    )
  })

  // POST /bills/:id/comments
  router.post('/:id/comments', requireDiscussion, async (c) => {
    const db = getDb(c.env.DB)
    const { id } = c.req.param()
    const currentUser = c.get('user')
    const bill = await db.select({ id: bills.id }).from(bills).where(eq(bills.id, id)).get()
    if (!bill) return c.json({ error: 'Not found' }, 404)
    const body = await c.req.json<{ content?: string; attachmentIds?: unknown }>().catch(() => ({} as { content?: string; attachmentIds?: unknown }))
    const text = typeof body.content === 'string' ? body.content.trim() : ''
    if (new TextEncoder().encode(text).length > 10_240) {
      return c.json({ error: 'Comment too long (max 10 KB)' }, 400)
    }
    // Files the composer uploaded and confirmed (#465), checked before the
    // comment is written so a refused file posts nothing.
    const attachable = await checkAttachable(c.env, db, currentUser.id, body.attachmentIds)
    if (!attachable.ok) return c.json({ error: attachable.error }, attachable.status)
    // A comment is text, files, or both: blank text needs at least one file.
    if (!text && attachable.ids.length === 0) return c.json({ error: 'content is required' }, 400)
    if (c.env.DEMO_MODE === 'true') {
      const live = await db
        .select({ n: sql<number>`count(*)` })
        .from(comments)
        .where(and(eq(comments.billId, id), isNull(comments.deletedAt)))
        .get()
      if ((live?.n ?? 0) >= DEMO_BILL_COMMENT_CAP) {
        // 403, not 429: waiting doesn't clear this. The bill stays full until
        // the next reset, so "try again shortly" would be a false promise. The
        // per-IP limiter in demoReadOnly is the genuinely temporary one.
        return c.json({ error: 'This bill has reached the demo comment limit — try another bill' }, 403)
      }
    }
    // Sanitize on write to the same allowlist the on-screen renderer uses — the
    // raw value is otherwise interpolated into mention emails unescaped (H5).
    const content = sanitizeCommentHtml(text)

    const commentId = crypto.randomUUID()
    const now = demoNowDb(c.env)
    await db.insert(comments).values({
      id: commentId,
      billId: id,
      userId: currentUser.id,
      content,
      createdAt: now,
    })
    const attachments = await attachToComment(db, commentId, attachable.ids)
    if (!text && attachments.length === 0) {
      // Another post claimed the files first (two tabs, or a retry after a lost
      // response). Nothing references this row yet, so remove it.
      await db.delete(comments).where(eq(comments.id, commentId))
      return c.json({ error: 'Those files were already attached' }, 409)
    }

    // A file-only comment has no body to preview, so notifications and the feed
    // say what was attached instead. This is not stored as the comment's content.
    const typed = commentPreviewText(content)
    const preview = typed || attachmentSummaryText(attachments)
    const replyingTo = commentReplyContext(content)
    const quoting = commentQuotingContext(content)
    const notifyHtml = typed || !preview ? content : sanitizeCommentHtml(`<p>${preview}</p>`)

    const mentionedUserIds = await extractAndNotifyMentions(commentId, content, currentUser.id, currentUser.role, id, c.env, c.executionCtx.waitUntil.bind(c.executionCtx))
    // Everyone else who has commented here hears about it too, except the people
    // this comment mentions (they got the mention).
    await notifyParticipantsOfReply({ id: commentId, html: notifyHtml, createdAt: now }, currentUser.id, id, mentionedUserIds, c.env, c.executionCtx.waitUntil.bind(c.executionCtx))

    await db.insert(feedEvents).values({
      id: crypto.randomUUID(),
      type: 'comment_added',
      billId: id,
      userId: currentUser.id,
      metadata: JSON.stringify({
        preview: truncateWithEllipsis(preview, COMMENT_PREVIEW_MAX),
        ...(replyingTo ? { replyingTo } : {}),
        ...(quoting ? { quoting } : {}),
        commentId,
        ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
      }),
      createdAt: now,
    })

    return c.json({ id: commentId, content, createdAt: now, attachments }, 201)
  })

  // PUT /bills/:id/mute: mute this bill's comments for the member (#355). No
  // reply notifications for it, in the app or by email. Mentions still arrive.
  // Works whether or not the member has commented on the bill.
  router.put('/:id/mute', requireDiscussion, async (c) => {
    const db = getDb(c.env.DB)
    const { id } = c.req.param()
    const bill = await db.select({ id: bills.id }).from(bills).where(eq(bills.id, id)).get()
    if (!bill) return c.json({ error: 'Not found' }, 404)
    await muteBill(db, c.get('user').id, id)
    return c.json({ muted: true })
  })

  // DELETE /bills/:id/mute: unmute it.
  router.delete('/:id/mute', requireDiscussion, async (c) => {
    const db = getDb(c.env.DB)
    await unmuteBill(db, c.get('user').id, c.req.param('id'))
    return c.json({ muted: false })
  })

}
