// An analysis belongs to a tracked bill (#1296): a bill that stops being tracked loses it, so it reads
// as an unanalyzed monitored bill and no longer sorts by an old score. This is the one clearing step,
// used by the stale keyword rule (lib/staleKeywordMatch.ts) and by a group split (lib/companionGroups.ts).

import { and, isNull, sql, type SQL } from 'drizzle-orm'
import { bills, memberVotes, officialPositions, comments, notes } from '../db/schema'
import type { AppDb } from '../types'

/**
 * Engagement with the bill row being selected or updated: any member vote, official position,
 * non-deleted comment, or non-empty note. The one definition: the in-memory lookup
 * (engagedKeywordBillIds) and the atomic statements (settleStaleKeywordBill, settleUntrackedCompanions) use it.
 */
export function engagementCondition(): SQL {
  return sql`(
    EXISTS (SELECT 1 FROM ${memberVotes} WHERE ${memberVotes.billId} = ${bills.id})
    OR EXISTS (SELECT 1 FROM ${officialPositions} WHERE ${officialPositions.billId} = ${bills.id})
    OR EXISTS (SELECT 1 FROM ${comments} WHERE ${comments.billId} = ${bills.id} AND ${comments.deletedAt} IS NULL)
    OR EXISTS (SELECT 1 FROM ${notes} WHERE ${notes.billId} = ${bills.id} AND ${notes.content} <> '')
  )`
}

/**
 * What an analysis leaves on a bill, back to the values of one never analyzed. Everything the
 * queue processor's analysis writes is here (queue/processor.ts), the heal's and the companion
 * pull's bookkeeping too. Teams' own values (priority, position, custom fields) are not the analysis's.
 */
export const NO_ANALYSIS = {
  tenantSummary: null,
  relevanceScore: null,
  tags: '[]',
  affectedCitations: '[]',
  claimSources: null,
  claimSourcesDocId: null,
  claimSourcesTextHash: null,
  aiProcessedAt: null,
  lastAiTextHash: null,
  lastAiTextDocId: null,
  aiSkipReason: null,
  aiAttemptedAt: null,
  aiError: null,
  aiHealAttempts: 0,
} as const

/**
 * The `set` that clears a bill's analysis: it reads as an unanalyzed monitored bill, and a group's
 * tags and subjects follow by the triggers on these columns. With `keepWhen`, each column keeps its
 * value where that holds, so one statement can decide and write. Writes no event: it is not a
 * change anyone made.
 */
export function clearedAnalysis(keepWhen?: SQL) {
  return Object.fromEntries(Object.entries(NO_ANALYSIS).map(([column, cleared]) => {
    const keep = bills[column as keyof typeof NO_ANALYSIS]
    return [column, keepWhen ? sql`CASE WHEN ${keepWhen} THEN ${keep} ELSE ${cleared} END` : cleared]
  })) as { [K in keyof typeof NO_ANALYSIS]: SQL | (typeof NO_ANALYSIS)[K] }
}

/** The bill row being updated shares a companion group with a tracked bill other than itself. */
export function hasTrackedGroupMate(): SQL {
  return sql`EXISTS (SELECT 1 FROM bills g WHERE g.group_key = ${bills.groupKey} AND g.id <> ${bills.id} AND g.match_type IS NOT NULL)`
}

/** The bill row being updated holds an analysis, or a permanent skip. */
const analyzed = sql`(${bills.aiProcessedAt} IS NOT NULL OR ${bills.tenantSummary} IS NOT NULL OR ${bills.aiSkipReason} IS NOT NULL)`

/**
 * What becomes of the pulled companions (an analyzed bill with no match type, see **Pulled companion**
 * in CONTEXT.md) among `scope` that have no tracked bill in their group, as one statement, so engagement
 * landing in between can't be missed: it follows the stale keyword rule. One with engagement or a
 * priority becomes 'manual' and keeps its analysis, any other is cleared. The rows say which, so the
 * caller can tell central of the 'manual' ones. Not run: a caller may put it in a batch.
 */
export function settleUntrackedCompanions(db: AppDb, scope: SQL) {
  const keep = sql`(${engagementCondition()} OR ${bills.priority} IS NOT NULL)`
  return db.update(bills)
    .set({ matchType: sql`CASE WHEN ${keep} THEN 'manual' ELSE NULL END`, ...clearedAnalysis(keep) })
    .where(and(scope, isNull(bills.matchType), analyzed, sql`NOT ${hasTrackedGroupMate()}`))
    .returning({ id: bills.id, externalId: bills.externalId, matchType: bills.matchType })
}

/** These bills, as a scope for settleUntrackedCompanions. The ids ride as one JSON parameter, under D1's bind limit. */
export const billsIn = (ids: readonly string[]): SQL =>
  sql`${bills.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`

/** Every bill in the companion groups of these bills, as a scope for settleUntrackedCompanions. */
export const groupsOf = (ids: readonly string[]): SQL =>
  sql`${bills.groupKey} IN (SELECT b.group_key FROM bills b WHERE b.group_key IS NOT NULL AND b.id IN (SELECT value FROM json_each(${JSON.stringify(ids)})))`
