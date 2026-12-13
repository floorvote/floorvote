// Member votes as other queries read them: a companion group's votes, a member's vote on a bill's group in a list,
// and the bills a member has voted on. A member's vote on a group is their most recent vote on any bill in it.
import { eq, sql } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import { memberVotes } from '../db/schema'
import { rowidOf } from '../db/rowid'
import { groupMemberIds, inGroupOf } from '../lib/companionGroups'
import type { AppDb } from '../types'
import { discussionOn, type DiscussionEnv } from './setting'

/**
 * Each member's vote on `billId`'s group: their most recently updated vote on
 * any bill in it. A subquery of `{ userId, position, updatedAt }`, one row per
 * member who has voted. A vote updated in the same second as another resolves
 * to the one written last. With discussion off it has no rows.
 */
export function groupVotes(env: DiscussionEnv, db: AppDb, billId: string) {
  const ranked = db.select({
    userId: memberVotes.userId,
    position: memberVotes.position,
    updatedAt: memberVotes.updatedAt,
    rank: sql<number>`ROW_NUMBER() OVER (PARTITION BY ${memberVotes.userId} ORDER BY ${memberVotes.updatedAt} DESC, ${rowidOf(memberVotes)} DESC)`.as('vote_rank'),
  }).from(memberVotes).where(discussionOn(env) ? inGroupOf(memberVotes.billId, billId) : sql`0`).as('ranked_votes')
  return db.select({ userId: ranked.userId, position: ranked.position, updatedAt: ranked.updatedAt })
    .from(ranked).where(eq(ranked.rank, 1)).as('group_votes')
}

/**
 * A member's vote on the group of the bill in `billId` (the outer query's
 * `bills.id`), as a correlated scalar: their most recent vote on any bill in
 * it, or null (always null with discussion off). For lists of bills. One bill's page uses `groupVotes`.
 */
export function myGroupVote(env: DiscussionEnv, billId: SQLiteColumn, userId: string) {
  if (!discussionOn(env)) return sql<'support' | 'oppose' | 'neutral' | null>`NULL`
  return sql<'support' | 'oppose' | 'neutral' | null>`(SELECT mv.position FROM member_votes mv
    WHERE mv.user_id = ${userId} AND mv.bill_id IN ${groupMemberIds(billId)}
    ORDER BY mv.updated_at DESC, mv.rowid DESC LIMIT 1)`
}

/**
 * The bills a member has voted on, and every bill in their groups: the bills the
 * bill list's Unvoted filter leaves out, since a member's vote on a group is on
 * all of it. Read once for the request, so the filter is one `NOT IN` over this
 * list on a bill's id, with no probe of the bill's group. None with discussion off.
 */
export async function loadVotedInGroups(env: DiscussionEnv, db: AppDb, userId: string): Promise<string[]> {
  if (!discussionOn(env)) return []
  const rows = await db.all(sql`SELECT bill_id AS id FROM member_votes WHERE user_id = ${userId}
    UNION SELECT g.id FROM bills g WHERE g.group_key IN
      (SELECT b.group_key FROM member_votes v JOIN bills b ON b.id = v.bill_id WHERE v.user_id = ${userId} AND b.group_key IS NOT NULL)`) as { id: string }[]
  return rows.map(r => r.id)
}
