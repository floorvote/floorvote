// Every read of comments, reactions, attachments, notifications, mutes, and member votes that code outside this
// module needs. Each one asks discussionOn first and returns nothing when discussion is off (#1172), so a feature
// that shows discussion data can't forget the setting: it can only reach the data through here.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { comments, memberVotes } from '../db/schema'
import type { AppDb } from '../types'
import { discussionOn, type DiscussionEnv } from './setting'

/** A member's own votes and comments, for their My bills page (GET /users/me/bills). */
export async function membersOwnDiscussion(env: DiscussionEnv, db: AppDb, userId: string): Promise<{
  votes: { billId: string; position: 'support' | 'oppose' | 'neutral'; updatedAt: string }[]
  comments: { billId: string; content: string; createdAt: string }[]
}> {
  if (!discussionOn(env)) return { votes: [], comments: [] }
  const [votes, mine] = await Promise.all([
    db.select({ billId: memberVotes.billId, position: memberVotes.position, updatedAt: memberVotes.updatedAt })
      .from(memberVotes).where(eq(memberVotes.userId, userId)).all(),
    db.select({ billId: comments.billId, content: comments.content, createdAt: comments.createdAt })
      .from(comments).where(eq(comments.userId, userId)).all(),
  ])
  return { votes, comments: mine }
}

/** How many votes each of these members has cast, for the admin Members list. */
export async function voteCountsByMember(env: DiscussionEnv, db: AppDb, userIds: readonly string[]): Promise<Map<string, number>> {
  if (!discussionOn(env) || userIds.length === 0) return new Map()
  const rows = await db
    .select({ userId: memberVotes.userId, count: sql<number>`COUNT(*)` })
    .from(memberVotes)
    .where(inArray(memberVotes.userId, [...userIds]))
    .groupBy(memberVotes.userId)
    .all()
  return new Map(rows.map((r) => [r.userId, r.count]))
}

/** The bills a member has voted on or has a live comment on, for the "my bills" scope (with their noted bills). */
export async function myDiscussedBillIds(env: DiscussionEnv, db: AppDb, userId: string): Promise<string[]> {
  if (!discussionOn(env)) return []
  const [voteRows, commentRows] = await Promise.all([
    db.select({ billId: memberVotes.billId }).from(memberVotes).where(eq(memberVotes.userId, userId)).all(),
    db.select({ billId: comments.billId }).from(comments).where(and(eq(comments.userId, userId), isNull(comments.deletedAt))).all(),
  ])
  return [...voteRows, ...commentRows].map(r => r.billId)
}
