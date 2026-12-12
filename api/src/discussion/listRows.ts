// The bill list's reads of votes and comments. The list reads everything the team and the viewer have on a page's
// bills as one compound SELECT (routes/billsApi/groupList.ts), so these are its vote and comment terms, each a
// `UNION ALL SELECT` of the same seven columns: kind, a (the bill), then b to f. With discussion off each is empty,
// so the list has no vote or comment rows. `pb` is the page's bills, a CTE of the statement.
import { sql, type SQL } from 'drizzle-orm'
import { comments, memberVotes } from '../db/schema'
import { rowidOf } from '../db/rowid'
import { activeUser } from '../lib/accountDeletion'
import { discussionOn, type DiscussionEnv } from './setting'

/**
 * Every counted vote on the page's bills, and the viewer's own: `'vote'`, bill, voter, position, updated at,
 * rowid, and whether it counts (cast by an active member who can vote).
 */
export function listVoteRows(env: DiscussionEnv, viewerId: string): SQL {
  if (!discussionOn(env)) return sql``
  return sql`UNION ALL SELECT 'vote', ${memberVotes.billId}, ${memberVotes.userId}, ${memberVotes.position}, ${memberVotes.updatedAt}, ${rowidOf(memberVotes)},
          CASE WHEN users.can_vote = 1 AND ${activeUser} THEN 1 ELSE 0 END
        FROM member_votes JOIN users ON users.id = ${memberVotes.userId}
        WHERE ${memberVotes.billId} IN (SELECT id FROM pb) AND ((users.can_vote = 1 AND ${activeUser}) OR ${memberVotes.userId} = ${viewerId})`
}

/** Each page bill's live comments: `'comments'`, bill, how many, and how many are the viewer's. */
export function listCommentRows(env: DiscussionEnv, viewerId: string): SQL {
  if (!discussionOn(env)) return sql``
  return sql`UNION ALL SELECT 'comments', ${comments.billId}, COUNT(*), SUM(CASE WHEN ${comments.userId} = ${viewerId} THEN 1 ELSE 0 END), NULL, NULL, NULL
        FROM comments JOIN users ON users.id = ${comments.userId}
        WHERE ${comments.billId} IN (SELECT id FROM pb) AND ${comments.deletedAt} IS NULL AND ${activeUser} GROUP BY ${comments.billId}`
}
