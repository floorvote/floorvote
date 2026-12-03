// The rule for a keyword-matched bill that no longer matches: one nobody has touched goes back to
// monitored only (match_type null), and one a member or admin has engaged with, or marked with a
// priority, is kept as 'manual' so their work doesn't vanish. Shared by the admin keyword resync
// (which decides from the tenant's own keyword list) and the queue processor (which decides from
// central's `matchType: null`), so the two can't drift.

import { and, eq, isNotNull, sql, type SQL } from 'drizzle-orm'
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
 * manual meanwhile (no longer 'keyword') is left alone and returns no row.
 */
export function settleStaleKeywordBill(db: AppDb, billId: string) {
  return db.update(bills)
    .set({ matchType: sql`CASE WHEN ${engagementCondition()} OR ${isNotNull(bills.priority)} THEN 'manual' ELSE NULL END` })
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
