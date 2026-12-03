// The rule for a keyword-matched bill that no longer matches: one nobody has touched goes back to
// monitored only (match_type null), and one a member or admin has engaged with, or marked with a
// priority, is kept as 'manual' so their work doesn't vanish. Shared by the admin keyword resync
// (which decides from the tenant's own keyword list) and the queue processor (which decides from
// central's `matchType: null`), so the two can't drift.

import { and, eq, isNotNull, isNull, ne, or } from 'drizzle-orm'
import { bills, memberVotes, officialPositions, comments, notes } from '../db/schema'
import type { AppDb } from '../types'

/**
 * The ids of keyword-matched bills with engagement: any member vote, official position,
 * non-deleted comment, or non-empty note. Pass `billId` to look at one bill.
 *
 * With no `billId` it reads every keyword bill and leaves the caller to filter in memory,
 * rather than binding the stale ids with inArray, which hits D1's ~100 bind-parameter limit.
 */
export async function engagedKeywordBillIds(db: AppDb, billId?: string): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ id: bills.id })
    .from(bills)
    .leftJoin(memberVotes, eq(memberVotes.billId, bills.id))
    .leftJoin(officialPositions, eq(officialPositions.billId, bills.id))
    .leftJoin(comments, and(eq(comments.billId, bills.id), isNull(comments.deletedAt)))
    .leftJoin(notes, and(eq(notes.billId, bills.id), ne(notes.content, '')))
    .where(and(
      eq(bills.matchType, 'keyword'),
      ...(billId ? [eq(bills.id, billId)] : []),
      or(isNotNull(memberVotes.id), isNotNull(officialPositions.id), isNotNull(comments.id), isNotNull(notes.id)),
    ))
    .all()
  return new Set(rows.map(r => r.id))
}

/** What becomes of a stale keyword bill: 'manual' when engaged or prioritized, else null. */
export function staleKeywordOutcome(
  bill: { id: string; priority: string | null },
  engagedIds: Set<string>,
): 'manual' | null {
  return engagedIds.has(bill.id) || bill.priority != null ? 'manual' : null
}
