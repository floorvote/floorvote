// What a bill's page shows of its companion group's discussion: the viewer's vote and mute, the vote counts, the
// first page of comments with their reactions and attachments, and, for an admin, each member's vote. A group
// shares one conversation and one vote per member (lib/companionGroups.ts). For an ungrouped bill the group is
// the bill alone. With discussion off, the page shows none of it.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { billMutes, commentReactions, comments, users } from '../db/schema'
import { rowidOf } from '../db/rowid'
import { activeUser } from '../lib/accountDeletion'
import { inGroupOf } from '../lib/companionGroups'
import { displayName } from '../lib/displayName'
import { dbTsToEpoch } from '../../../shared/time'
import type { AppDb } from '../types'
import { loadCommentAttachments } from './attachments'
import { isReplyParticipant } from './replies'
import { discussionOn, type DiscussionEnv } from './setting'
import { groupVotes } from './votes'

type Position = 'support' | 'oppose' | 'neutral'

export type BillPageComment = {
  id: string
  /** The bill the comment was posted on, which in a group may be a companion. */
  billId: string
  userId: string
  userName: string
  userTitle: string | null
  content: string
  createdAt: string
  reactions: { emoji: string; count: number; userReacted: boolean; reactors: { name: string; title: string | null }[] }[]
  attachments: Awaited<ReturnType<typeof loadCommentAttachments>> extends Map<string, infer A> ? A : never
}

export type BillPageDiscussion = {
  myVote: Position | null
  voteCounts: { support: number; oppose: number; neutral: number; total: number }
  muted: boolean
  participant: boolean
  /** The first 20 comments, oldest first. */
  comments: BillPageComment[]
  commentsTotal: number
  /** Each member's vote, for an admin. Empty for anyone else. */
  memberVotes: { userId: string; userName: string | null; userEmail: string; position: Position; votedAt: string }[]
}

const NONE: BillPageDiscussion = {
  myVote: null, voteCounts: { support: 0, oppose: 0, neutral: 0, total: 0 }, muted: false, participant: false,
  comments: [], commentsTotal: 0, memberVotes: [],
}

export async function loadBillPageDiscussion(
  env: DiscussionEnv, db: AppDb, billId: string, viewer: { id: string; isAdmin: boolean },
): Promise<BillPageDiscussion> {
  if (!discussionOn(env)) return { ...NONE, voteCounts: { ...NONE.voteCounts } }
  const votes = groupVotes(env, db, billId)
  const [myVoteRow, myMuteRow, participant, voteRows, commentRows, commentCountRow, memberVoteRows] = await Promise.all([
    db.select({ position: votes.position }).from(votes).where(eq(votes.userId, viewer.id)).get(),
    // Muting any bill in the group mutes its one conversation.
    db.select({ userId: billMutes.userId }).from(billMutes)
      .where(and(inGroupOf(billMutes.billId, billId), eq(billMutes.userId, viewer.id)))
      .get(),
    isReplyParticipant(db, viewer.id, billId),
    db.select({ position: votes.position })
      .from(votes)
      .innerJoin(users, eq(votes.userId, users.id))
      .where(and(eq(users.canVote, 1), activeUser))
      .all(),
    db.select({
        c: comments,
        userName: users.name,
        userEmail: users.email,
        userTitle: users.title,
      })
      .from(comments)
      .innerJoin(users, eq(comments.userId, users.id))
      .where(and(inGroupOf(comments.billId, billId), isNull(comments.deletedAt), activeUser))
      // daysAgoDb truncates to seconds, so seeded comments sharing a daysAgo —
      // and a visitor's new comment landing the same second — collide on
      // created_at. rowid follows insert order, which is the intended reading
      // order for the seed's question/answer pairs.
      .orderBy(comments.createdAt, rowidOf(comments))
      .limit(20)
      .all(),
    db.select({ count: sql<number>`count(*)` })
      .from(comments)
      .innerJoin(users, eq(comments.userId, users.id))
      .where(and(inGroupOf(comments.billId, billId), isNull(comments.deletedAt), activeUser))
      .get(),
    viewer.isAdmin
      ? db.select({ userId: votes.userId, userName: users.name, userEmail: users.email, position: votes.position, votedAt: votes.updatedAt })
          .from(votes)
          .innerJoin(users, eq(votes.userId, users.id))
          .all()
      : Promise.resolve([]),
  ])

  const voteCounts = { support: 0, oppose: 0, neutral: 0, total: 0 }
  for (const v of voteRows) {
    voteCounts[v.position]++
    voteCounts.total++
  }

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
    if (r.userId === viewer.id) entry.userReacted = true
  }

  return {
    myVote: myVoteRow?.position ?? null,
    voteCounts,
    muted: !!myMuteRow,
    participant,
    comments: commentRows.map(({ c: comment, userName, userEmail, userTitle }) => ({
      id: comment.id,
      billId: comment.billId,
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
    commentsTotal: commentCountRow?.count ?? 0,
    memberVotes: memberVoteRows,
  }
}

/**
 * When each of these bills first had a comment the thread would show, as an epoch. A bill with none is absent,
 * as is every bill with discussion off. Timestamps come in two shapes (see dbTsToEpoch), so the earliest is found
 * here rather than in SQL.
 */
export async function firstCommentTimes(env: DiscussionEnv, db: AppDb, billIds: string[]): Promise<Map<string, number>> {
  const first = new Map<string, number>()
  if (billIds.length === 0 || !discussionOn(env)) return first
  const rows = await db.select({ billId: comments.billId, createdAt: comments.createdAt })
    .from(comments)
    .innerJoin(users, eq(comments.userId, users.id))
    .where(and(inArray(comments.billId, [...new Set(billIds)]), isNull(comments.deletedAt), activeUser))
    .all()
  for (const r of rows) {
    const at = dbTsToEpoch(r.createdAt)
    if (at < (first.get(r.billId) ?? Infinity)) first.set(r.billId, at)
  }
  return first
}
