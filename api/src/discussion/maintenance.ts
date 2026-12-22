// Writes that keep discussion rows consistent when something else changes: a member or a draft is deleted, a draft
// is linked to its filed bill, or an owner clears every interaction. They run whatever the discussion setting says,
// since none of them shows anything, and a hidden comment must still follow its bill or leave with its author.
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import { billMutes, bills, commentReactions, comments, memberVotes, notifications, notes, officialPositions } from '../db/schema'
import type { AppDb } from '../types'

type BatchItem = Parameters<AppDb['batch']>[0][number]

/**
 * Deletes the reactions on a member's comments and the reactions they placed, then returns the statements that
 * delete their comments and votes, for the caller's batch with the member's other rows.
 */
export async function deleteMembersDiscussion(db: AppDb, userId: string): Promise<BatchItem[]> {
  const userCommentIds = await db.select({ id: comments.id }).from(comments).where(eq(comments.userId, userId)).all()
  if (userCommentIds.length > 0) {
    await db.delete(commentReactions).where(inArray(commentReactions.commentId, userCommentIds.map((c) => c.id)))
  }
  await db.delete(commentReactions).where(eq(commentReactions.userId, userId))
  return [
    db.delete(comments).where(eq(comments.userId, userId)),
    db.delete(memberVotes).where(eq(memberVotes.userId, userId)),
  ]
}

/** Deletes every comment, reaction, and member vote, for an owner's "Clear all member interactions". */
export async function clearAllDiscussion(db: AppDb): Promise<void> {
  await db.delete(commentReactions)
  await db.delete(comments)
  await db.delete(memberVotes)
}

/**
 * The statements that move a draft's comments, notifications, votes, and mutes to the filed bill it is linked to,
 * for the link's batch. Where a member has a vote or a mute on both, the filed bill's is kept.
 */
export async function moveDiscussionToBill(db: AppDb, draftId: string, filedBillId: string): Promise<BatchItem[]> {
  const [filedVoteUserIds, filedMuteUserIds] = await Promise.all([
    db.select({ userId: memberVotes.userId }).from(memberVotes).where(eq(memberVotes.billId, filedBillId)).all(),
    db.select({ userId: billMutes.userId }).from(billMutes).where(eq(billMutes.billId, filedBillId)).all(),
  ]).then((rows) => rows.map((r) => r.map((x) => x.userId)))
  const ops: BatchItem[] = []
  ops.push(db.update(comments).set({ billId: filedBillId }).where(eq(comments.billId, draftId)))
  // Notifications name their bill and cascade-delete with it, so they follow their comments.
  ops.push(db.update(notifications).set({ billId: filedBillId }).where(eq(notifications.billId, draftId)))
  if (filedVoteUserIds.length) {
    ops.push(db.delete(memberVotes).where(and(eq(memberVotes.billId, draftId), inArray(memberVotes.userId, filedVoteUserIds))))
  }
  ops.push(db.update(memberVotes).set({ billId: filedBillId }).where(eq(memberVotes.billId, draftId)))
  // A member who muted the draft stays muted on the filed bill. Mutes cascade-delete with the draft.
  if (filedMuteUserIds.length) {
    ops.push(db.delete(billMutes).where(and(eq(billMutes.billId, draftId), inArray(billMutes.userId, filedMuteUserIds))))
  }
  ops.push(db.update(billMutes).set({ billId: filedBillId }).where(eq(billMutes.billId, draftId)))
  return ops
}

// ── Keeping stored discussion ───────────────────────────────────────────
// These read discussion whatever the setting says, and show none of it: they stop FloorVote from deleting or
// dropping a bill that still holds comments or votes, which a hidden instance keeps stored.

/**
 * Whether the bill `billId` names has a member vote or a live comment, as a SQL condition. With `includeDeleted`,
 * a deleted comment counts too.
 */
export function billHasDiscussion(billId: SQL | SQLiteColumn, opts: { includeDeleted?: boolean } = {}): SQL {
  const live = opts.includeDeleted ? sql`` : sql` AND dc.deleted_at IS NULL`
  return sql`(EXISTS (SELECT 1 FROM member_votes dv WHERE dv.bill_id = ${billId})
    OR EXISTS (SELECT 1 FROM comments dc WHERE dc.bill_id = ${billId}${live}))`
}

/**
 * Engagement with the bill row being selected or updated: any member vote, official position, non-deleted comment,
 * or non-empty note, as a SQL condition. It counts stored discussion whatever the setting says, so a hidden vote or
 * comment still keeps a bill from being untracked or its analysis cleared. It shows none of it: only the files in
 * UNCHECKED_USERS (eslint-discussion-boundary.mjs) may use it. The in-memory lookup (engagedKeywordBillIds) and the
 * atomic statements (settleStaleKeywordBill, settleUntrackedCompanions) share this one definition.
 */
export function engagementCondition(): SQL {
  return sql`(
    ${billHasDiscussion(bills.id)}
    OR EXISTS (SELECT 1 FROM ${officialPositions} WHERE ${officialPositions.billId} = ${bills.id})
    OR EXISTS (SELECT 1 FROM ${notes} WHERE ${notes.billId} = ${bills.id} AND ${notes.content} <> '')
  )`
}

/** Which of `billIds` have a member vote or a live comment. */
export async function billsWithDiscussion(db: AppDb, billIds: readonly string[]): Promise<Set<string>> {
  if (billIds.length === 0) return new Set()
  const [votes, live] = await Promise.all([
    db.select({ id: memberVotes.billId }).from(memberVotes).where(inArray(memberVotes.billId, [...billIds])).all(),
    db.select({ id: comments.billId }).from(comments).where(and(inArray(comments.billId, [...billIds]), isNull(comments.deletedAt))).all(),
  ])
  return new Set([...votes, ...live].map(r => r.id))
}

/** How many votes and live comments the bills in `billIds` (a subquery of ids) hold, as scalar SQL. */
export function discussionCounts(billIds: SQL): { votes: SQL; comments: SQL } {
  return {
    votes: sql`(SELECT COUNT(*) FROM member_votes WHERE bill_id IN ${billIds})`,
    comments: sql`(SELECT COUNT(*) FROM comments WHERE bill_id IN ${billIds} AND deleted_at IS NULL)`,
  }
}

/**
 * The statements that delete the comments, their reactions, and the votes of bills that were deleted, for a
 * batch that deletes the bills first. `ofDeleted(column)` is true of a row whose bill was one of them. The
 * comments statement returns the deleted comments' ids, whose files the caller then removes.
 */
export function deleteDiscussionOfDeletedBills(db: AppDb, named: SQL, ofDeleted: (column: SQLiteColumn) => SQL) {
  return {
    // Reactions name their comment and have no foreign key, so they go before the comments do.
    reactions: db.delete(commentReactions).where(sql`${commentReactions.commentId} IN (SELECT c.id FROM comments c
      WHERE c.bill_id IN ${named} AND NOT EXISTS (SELECT 1 FROM bills WHERE bills.id = c.bill_id))`),
    // Their files' rows stay until the caller has removed the bytes.
    comments: db.delete(comments).where(ofDeleted(comments.billId)).returning({ id: comments.id }),
    votes: db.delete(memberVotes).where(ofDeleted(memberVotes.billId)),
  }
}

/** The statements that delete the comments, their reactions, and the votes of the bills in `named` (a subquery of ids), before the bills go. */
export function deleteDiscussionOfBills(db: AppDb, named: SQL): BatchItem[] {
  return [
    db.delete(commentReactions).where(sql`${commentReactions.commentId} IN (SELECT c.id FROM comments c WHERE c.bill_id IN ${named})`),
    db.delete(comments).where(sql`${comments.billId} IN ${named}`),
    db.delete(memberVotes).where(sql`${memberVotes.billId} IN ${named}`),
  ]
}
