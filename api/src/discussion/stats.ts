// The discussion counts in the engagement snapshot central pulls each day (lib/engagementStats.ts): how many votes,
// live comments, and reactions an instance holds. With discussion off they are all zero, and central learns
// nothing of what is stored.
import { and, isNull, notInArray, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { commentReactions, comments, memberVotes } from '../db/schema'
import type { AppDb } from '../types'
import { discussionOn, type DiscussionEnv } from './setting'

export type DiscussionTotals = { votes: number; comments: number; reactions: number }

/** The instance's votes, live comments, and reactions, leaving out the members in `excludedUserIds` when given. */
export async function discussionTotals(
  env: DiscussionEnv, db: AppDb, excludedUserIds?: SQLWrapper,
): Promise<DiscussionTotals> {
  if (!discussionOn(env)) return { votes: 0, comments: 0, reactions: 0 }
  const [votes, live, reactions] = await Promise.all([
    db.select({ n: sql<number>`COUNT(*)` }).from(memberVotes)
      .where(excludedUserIds ? notInArray(memberVotes.userId, excludedUserIds) : undefined).get(),
    db.select({ n: sql<number>`COUNT(*)` }).from(comments)
      .where(and(isNull(comments.deletedAt), excludedUserIds ? notInArray(comments.userId, excludedUserIds) : undefined)).get(),
    db.select({ n: sql<number>`COUNT(*)` }).from(commentReactions)
      .where(excludedUserIds ? notInArray(commentReactions.userId, excludedUserIds) : undefined).get(),
  ])
  return { votes: Number(votes?.n ?? 0), comments: Number(live?.n ?? 0), reactions: Number(reactions?.n ?? 0) }
}

/** `SELECT bill_id` terms for the bills with a vote or a live comment, each ending in UNION, for a compound SELECT. */
export function discussedBillIdTerms(env: DiscussionEnv): SQL {
  if (!discussionOn(env)) return sql``
  return sql`SELECT bill_id FROM member_votes
      UNION
      SELECT bill_id FROM comments WHERE deleted_at IS NULL
      UNION`
}
