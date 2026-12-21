// The rule for a keyword-matched bill that no longer matches: one nobody has touched goes back to
// monitored only (match_type null), and one a member or admin has engaged with, or marked with a
// priority, is kept as 'manual' so their work doesn't vanish. Shared by the admin keyword resync
// (which decides from the tenant's own keyword list) and the queue processor (which decides from
// central's `matchType: null`), so the two can't drift. A bill that goes back to monitored only also
// loses its analysis (clearedAnalysis), so it reads as unanalyzed and doesn't sort by an old score.

import { and, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import { bills, memberVotes, officialPositions, comments, notes } from '../db/schema'
import { centralFetch } from './centralFetch'
import { errorText } from '../../../shared/errorText'
import type { AppDb, Env } from '../types'

/**
 * Engagement with the bill row being selected or updated: any member vote, official position,
 * non-deleted comment, or non-empty note. The one definition: the in-memory lookup
 * (engagedKeywordBillIds) and the atomic statement (settleStaleKeywordBill) both use it.
 */
function engagementCondition(): SQL {
  return sql`(
    EXISTS (SELECT 1 FROM ${memberVotes} WHERE ${memberVotes.billId} = ${bills.id})
    OR EXISTS (SELECT 1 FROM ${officialPositions} WHERE ${officialPositions.billId} = ${bills.id})
    OR EXISTS (SELECT 1 FROM ${comments} WHERE ${comments.billId} = ${bills.id} AND ${comments.deletedAt} IS NULL)
    OR EXISTS (SELECT 1 FROM ${notes} WHERE ${notes.billId} = ${bills.id} AND ${notes.content} <> '')
  )`
}

/**
 * The ids of keyword-matched bills with engagement. Pass `billId` to look at one bill.
 *
 * With no `billId` it reads every keyword bill and leaves the caller to filter in memory,
 * rather than binding the stale ids with inArray, which hits D1's ~100 bind-parameter limit.
 */
export async function engagedKeywordBillIds(db: AppDb, billId?: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: bills.id })
    .from(bills)
    .where(and(
      eq(bills.matchType, 'keyword'),
      ...(billId ? [eq(bills.id, billId)] : []),
      engagementCondition(),
    ))
    .all()
  return new Set(rows.map(r => r.id))
}

/**
 * What an analysis leaves on a bill, back to the values of one never analyzed (#1296). Everything the
 * queue processor's analysis writes is here (queue/processor.ts), the heal's and the companion
 * pull's bookkeeping too. Teams' own values (priority, position, custom fields) are not the analysis's.
 */
const NO_ANALYSIS = {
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
 * The `set` that clears a bill's analysis, for a bill that stops being tracked: it reads as an
 * unanalyzed monitored bill, and a group's tags and subjects follow by the triggers on these columns.
 * With `keepWhen`, each column keeps its value where that holds, so one statement can decide
 * and write (settleStaleKeywordBill). Writes no event: it is not a change anyone made.
 */
function clearedAnalysis(keepWhen?: SQL) {
  return Object.fromEntries(Object.entries(NO_ANALYSIS).map(([column, cleared]) => {
    const keep = bills[column as keyof typeof NO_ANALYSIS]
    return [column, keepWhen ? sql`CASE WHEN ${keepWhen} THEN ${keep} ELSE ${cleared} END` : cleared]
  })) as { [K in keyof typeof NO_ANALYSIS]: SQL | (typeof NO_ANALYSIS)[K] }
}

/**
 * Clear the analysis of the pulled companions among these bills that have no tracked bill in their
 * group (see **Pulled companion** in CONTEXT.md): a group split can leave one so, and a pulled
 * companion is analyzed only while its group has a tracked bill. A bill in no group counts as having none.
 * Engagement doesn't keep it: it was never tracked, and its comments and votes are not touched.
 */
export async function clearUntrackedCompanions(db: AppDb, billIds: readonly string[]): Promise<void> {
  if (billIds.length === 0) return
  // The ids ride as one JSON parameter, so a large split stays under D1's bind limit.
  await db.update(bills)
    .set(clearedAnalysis())
    .where(and(
      sql`${bills.id} IN (SELECT value FROM json_each(${JSON.stringify(billIds)}))`,
      isNull(bills.matchType),
      sql`NOT EXISTS (SELECT 1 FROM bills g WHERE g.group_key = ${bills.groupKey} AND g.match_type IS NOT NULL)`,
    ))
}

/** What becomes of a stale keyword bill: 'manual' when engaged or prioritized, else null. */
export function staleKeywordOutcome(
  bill: { id: string; priority: string | null },
  engagedIds: Set<string>,
): 'manual' | null {
  return engagedIds.has(bill.id) || bill.priority != null ? 'manual' : null
}

/**
 * The rule as one statement: a bill still held as 'keyword' becomes 'manual' when it has
 * engagement or a priority, else null, and the returned row says which. Deciding and writing in
 * one statement means engagement that lands in between can't be missed, and a bill promoted to
 * manual meanwhile (no longer 'keyword') is left alone and returns no row. A bill that becomes null
 * loses its analysis in that statement too, and one that becomes 'manual' keeps it.
 */
export function settleStaleKeywordBill(db: AppDb, billId: string) {
  const keep = sql`(${engagementCondition()} OR ${isNotNull(bills.priority)})`
  return db.update(bills)
    .set({
      matchType: sql`CASE WHEN ${keep} THEN 'manual' ELSE NULL END`,
      // A bill going back to monitored only loses its analysis, in the same statement.
      ...clearedAnalysis(keep),
    })
    .where(and(eq(bills.id, billId), eq(bills.matchType, 'keyword')))
    .returning({ id: bills.id, matchType: bills.matchType })
}

/**
 * Tell central the match types the tenant settled on (central's `update-bill-match-types`).
 * A failure is logged under `tag` and never thrown: the tenant's write already happened, and
 * failing the caller would only retry work that is done.
 */
export async function tellCentralMatchTypes(
  env: Env,
  updates: Array<{ externalId: string; matchType: 'manual' | null }>,
  tag: string,
): Promise<void> {
  try {
    const res = await centralFetch(env, `/admin/update-bill-match-types/${env.TENANT_ID}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updates }),
    })
    if (!res.ok) console.warn(`[${tag}] central update-bill-match-types returned ${res.status}`)
  } catch (err) {
    console.error(`[${tag}] central update-bill-match-types failed:`, errorText(err), err)
  }
}
