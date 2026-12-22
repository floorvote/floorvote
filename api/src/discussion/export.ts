// The admin data export's discussion tables (routes/exportApi.ts): member votes, comments, their reactions, and
// their attachments' rows, each dumped whole, a page at a time by id. With discussion off they export no rows.
import { gt, sql, type SQL } from 'drizzle-orm'
import { commentAttachments, commentReactions, comments, memberVotes } from '../db/schema'
import type { AppDb } from '../types'
import { discussionOn, type DiscussionEnv } from './setting'

const TABLES = { memberVotes, comments, commentReactions, commentAttachments } as const
export type DiscussionExportTable = keyof typeof TABLES
export const DISCUSSION_EXPORT_TABLES = Object.keys(TABLES) as DiscussionExportTable[]

export function isDiscussionExportTable(name: string): name is DiscussionExportTable {
  return Object.hasOwn(TABLES, name)
}

/** One page of a discussion table, ordered by id, after `cursor` when given. */
export async function exportDiscussionPage(
  env: DiscussionEnv, db: AppDb, name: DiscussionExportTable, cursor: string | undefined, limit: number,
): Promise<{ rows: Record<string, unknown>[]; nextCursor: string | null }> {
  if (!discussionOn(env)) return { rows: [], nextCursor: null }
  const table = TABLES[name]
  const page = await db.select().from(table)
    .where(cursor ? gt(table.id, cursor) : undefined)
    .orderBy(table.id)
    .limit(limit + 1)
    .all() as Record<string, unknown>[]
  if (page.length <= limit) return { rows: page, nextCursor: null }
  const rows = page.slice(0, limit)
  return { rows, nextCursor: rows[rows.length - 1].id as string }
}

/**
 * The bills with a member vote or a comment (a deleted one too), as a subquery of ids, for the export's rule for
 * which bills are worth exporting. None with discussion off.
 */
export function discussedBillIdsForExport(env: DiscussionEnv): SQL {
  if (!discussionOn(env)) return sql`(SELECT NULL WHERE 0)`
  return sql`(SELECT bill_id FROM member_votes UNION SELECT bill_id FROM comments)`
}
