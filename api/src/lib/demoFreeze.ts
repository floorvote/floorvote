import { and, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm'
import {
  associationConfig, bills, billIdenticalLinks, billTexts, calendarEventBills, calendarEvents, commentReactions, comments,
  feedEvents, memberVotes, notes, officialPositions,
} from '../db/schema'
import { getDb } from '../db/client'
import { centralFetch } from './centralFetch'
import { recomputeGroups } from './companionGroups'
import { demoCutoffDate } from './demoCutoff'
import { handleForms, isHandle, parseHandle } from '../../../shared/billHandle'
import type { AppDb, Env } from '../types'

/**
 * Freezing a dated demo's stored bills at its date (#1136).
 *
 * A dated demo shows the legislature as it stood on one calendar day (the
 * cutoff). Its bills arrive from central in their current state, so once they
 * have arrived this step, run by hand when the instance is built:
 *
 * - deletes each bill introduced after the cutoff (central says its earliest
 *   action is later), with everything that hangs off it,
 * - sets each other bill's status, stage, and rank to the ones central says it
 *   held on the cutoff, drops the actions and texts dated after it, and sets
 *   the last action to the last one left,
 * - and marks the instance frozen, after which the queue consumer drops every
 *   bill delivery (`demoBillsFrozen`, read in index.ts).
 *
 * It never guesses. A bill whose status on the cutoff central can't give (a
 * federal bill whose status changed since: central keeps no dated status
 * events for GovInfo) is left whole and named in the result, as is a bill with
 * no dated action. AI summaries are never touched: one written from a text
 * dated after the cutoff is counted, and regenerating it is the owner's call.
 *
 * It asks central two things about each bill (`POST /bills/status-as-of`):
 * whether it was introduced after the cutoff, and the status it held on it. The
 * instance can tell neither. Its deliveries pass the dated demo's filter
 * (lib/centralAsOf.ts), which stores a later bill with no history at all, and
 * the status vocabulary lives in central.
 *
 * The filter already cuts a delivery's actions, last action, and texts to the
 * cutoff, so on a demo that was dated from its first delivery this step finds
 * none of those to cut. It still cuts them, from `bills.history` and
 * `bill_texts`, for a demo whose bills were stored before it was dated (an
 * existing demo switched to a dated seed).
 *
 * Safe to run again: a second run finds nothing after the cutoff and writes
 * nothing, and a run after one that failed partway finishes it. Each round's
 * writes are one transaction, and the companion groups a round's deletions
 * broke are written down in that transaction (`REGROUP_KEY`) until they have
 * been recomputed, so a later run still knows them once the deleted bills are
 * gone. It refuses to run anywhere `demoCutoffDate` gives no date, which is
 * every instance but a dated demo.
 *
 * D1 allows a Worker 1,000 queries an invocation and counts a batch as one, so
 * a round costs three however many bills it rewrites.
 */

/** The association_config row that marks a dated demo's bills frozen. Its value is the cutoff. */
export const DEMO_FREEZE_KEY = 'demo_bills_frozen'

/**
 * The association_config row naming the companion groups that lost a bill and
 * are still to be recomputed: a JSON array of group keys. Absent when none are.
 */
const REGROUP_KEY = 'demo_freeze_regroup'

/** Bills per round: one read, one call to central, and one write batch each. Central takes at most 100. */
const CHUNK = 90
/** Groups recomputed between two writes of what is left to recompute. */
const REGROUP_CHUNK = 20

export type DemoFreezeResult = {
  /** The day the bills were frozen at (YYYY-MM-DD). */
  cutoff: string
  /** Central bills this run looked at, the deleted ones included. */
  bills: number
  /** Bills introduced after the cutoff, deleted with their dependent rows. */
  deleted: number
  /** Bills whose status, last action, history, or texts this run cut back. */
  trimmed: number
  /** Bills already as they were on the cutoff. */
  unchanged: number
  /** Bills left whole because central couldn't give their status on the cutoff, or doesn't hold them. */
  unresolved: Array<{ state: string; billNumber: string }>
  /** Bills left whole because central has no dated action to place them by. */
  undated: number
  /** Kept bills whose AI summary was written from a text that isn't among their texts dated on or before the cutoff. */
  summariesFromLaterText: number
}

type Held = { status: string; statusStage: string | null; statusRank: number; statusDate: string }
/** Central's answer for one bill. `introducedAfter` null: central has no dated action for it. `status` null: central can't say. */
type AsOf = { introducedAfter: boolean | null; status: Held | null }
type HistoryEntry = { date?: unknown; action?: unknown }

const DAY = /^\d{4}-\d{2}-\d{2}/
/** The calendar day of a stored date, or null when it isn't one. */
const dayOf = (value: unknown): string | null => typeof value === 'string' && DAY.test(value) ? value.slice(0, 10) : null

/**
 * Whether this instance has stopped taking bill deliveries: a dated demo whose
 * bills were frozen. False, without reading anything, on every other instance.
 */
export async function demoBillsFrozen(env: Pick<Env, 'DEMO_MODE' | 'DEMO_SEED'>, db: AppDb): Promise<boolean> {
  if (!demoCutoffDate(env)) return false
  const row = await db.select({ key: associationConfig.key }).from(associationConfig).where(eq(associationConfig.key, DEMO_FREEZE_KEY)).get()
  return !!row
}

export async function freezeDemoBills(env: Env): Promise<DemoFreezeResult> {
  // Intrinsic guard, as demoResetAndSeed has: this deletes bills, and every caller reaches it through here.
  const cutoff = demoCutoffDate(env)
  if (!cutoff) throw new Error('not a dated demo: only a demo whose seed declares a date freezes its bills')
  const db = getDb(env.DB)

  // Marked first, so no delivery rewrites a bill this run has already been past.
  const marker = JSON.stringify(cutoff)
  await db.insert(associationConfig).values({ key: DEMO_FREEZE_KEY, value: marker })
    .onConflictDoUpdate({ target: associationConfig.key, set: { value: marker } })

  // The groups an earlier run broke and failed before recomputing.
  await regroup(db, await groupsToRecompute(db))

  const result: DemoFreezeResult = { cutoff, bills: 0, deleted: 0, trimmed: 0, unchanged: 0, unresolved: [], undated: 0, summariesFromLaterText: 0 }
  let after = ''
  for (;;) {
    const rows = await db.select({
      id: bills.id, externalId: bills.externalId, state: bills.state, billNumber: bills.billNumber,
      status: bills.status, statusStage: bills.statusStage, statusRank: bills.statusRank,
      lastAction: bills.lastAction, lastActionDate: bills.lastActionDate, history: bills.history,
      textR2Key: bills.textR2Key, groupKey: bills.groupKey,
    }).from(bills)
      .where(and(eq(bills.isDraft, false), isNotNull(bills.externalId), gt(bills.id, after)))
      .orderBy(bills.id).limit(CHUNK).all()
    if (rows.length === 0) break
    after = rows[rows.length - 1].id

    const central = rows.filter(row => isHandle(row.externalId))
    result.bills += central.length
    const asOf = central.length > 0 ? await standingOn(env, central.map(r => r.externalId!), cutoff) : new Map<number, AsOf>()

    const introducedLater: typeof rows = []
    const kept: Array<{ row: (typeof rows)[number]; history: HistoryEntry[]; held: Held }> = []
    for (const row of central) {
      const answer = asOf.get(parseHandle(row.externalId)!)
      if (answer?.introducedAfter === true) introducedLater.push(row)
      // Nothing places the bill: central has no dated action for it.
      else if (answer && answer.introducedAfter === null) result.undated++
      // Central doesn't hold the bill, or can't say what its status was.
      else if (!answer?.status) result.unresolved.push({ state: row.state, billNumber: row.billNumber })
      else kept.push({ row, history: parseHistory(row.history), held: answer.status })
    }
    const texts = await textCounts(db, kept.map(k => k.row.id), cutoff)

    const statements: unknown[] = []
    for (const { row, history, held } of kept) {
      const set = trimmedFields(row, history, held, cutoff)
      const count = texts.get(row.id)
      // No text is left once the later ones go, so the bill had none on the cutoff.
      if (count && count.later > 0 && count.kept === 0 && row.textR2Key !== null) Object.assign(set, { textR2Key: null, textStatus: 'no_texts' })
      if (Object.keys(set).length > 0) statements.push(db.update(bills).set(set).where(eq(bills.id, row.id)))
      if (Object.keys(set).length > 0 || (count?.later ?? 0) > 0) result.trimmed++
      else result.unchanged++
    }
    if (kept.length > 0) {
      statements.push(db.delete(billTexts).where(and(
        sql`${billTexts.billId} IN (SELECT value FROM json_each(${JSON.stringify(kept.map(k => k.row.id))}))`,
        sql`substr(${billTexts.date}, 1, 10) > ${cutoff}`,
      )))
    }
    const brokenGroups = [...new Set(introducedLater.flatMap(r => (r.groupKey ? [r.groupKey] : [])))]
    if (introducedLater.length > 0) {
      statements.push(...deleteStatements(db, introducedLater.map(r => ({ id: r.id, externalId: r.externalId! }))))
      // Written down with the deletions, since nothing else records which groups they broke.
      if (brokenGroups.length > 0) statements.push(setGroupsToRecompute(db, brokenGroups))
    }
    // One transaction a round: a round's bills are all cut back and deleted, or none are.
    if (statements.length > 0) await db.batch(statements as unknown as Parameters<AppDb['batch']>[0])
    result.deleted += introducedLater.length
    await regroup(db, brokenGroups)
  }

  result.summariesFromLaterText = await countSummariesFromLaterText(db, cutoff)
  return result
}

/** The companion groups an earlier round or run broke and hasn't recomputed. */
async function groupsToRecompute(db: AppDb): Promise<string[]> {
  const row = await db.select({ value: associationConfig.value }).from(associationConfig).where(eq(associationConfig.key, REGROUP_KEY)).get()
  if (!row) return []
  try {
    const keys = JSON.parse(row.value) as unknown
    return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string') : []
  } catch {
    return []
  }
}

/** The statement that records `keys` as the groups still to recompute, or clears the record when none are. */
function setGroupsToRecompute(db: AppDb, keys: string[]) {
  if (keys.length === 0) return db.delete(associationConfig).where(eq(associationConfig.key, REGROUP_KEY))
  const value = JSON.stringify(keys)
  return db.insert(associationConfig).values({ key: REGROUP_KEY, value })
    .onConflictDoUpdate({ target: associationConfig.key, set: { value } })
}

/**
 * Recompute each companion group that lost a bill, for the bills it has left,
 * and strike it from the record as it is done. A few at a time, so a run that
 * fails here has less left for the next one.
 */
async function regroup(db: AppDb, keys: string[]): Promise<void> {
  for (let done = 0; done < keys.length; done += REGROUP_CHUNK) {
    const left = await db.select({ id: bills.id }).from(bills).where(inArray(bills.groupKey, keys.slice(done, done + REGROUP_CHUNK))).all()
    if (left.length > 0) await recomputeGroups(db, left.map(b => b.id))
    await setGroupsToRecompute(db, keys.slice(done + REGROUP_CHUNK))
  }
}

function parseHistory(raw: string | null): HistoryEntry[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((h): h is HistoryEntry => !!h && typeof h === 'object') : []
  } catch {
    return []
  }
}

/** Where each bill stood on `date`, by central bill id, from central. Missing: central doesn't hold the bill. */
async function standingOn(env: Env, handles: string[], date: string): Promise<Map<number, AsOf>> {
  const res = await centralFetch(env, '/bills/status-as-of', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: handles, date }),
  })
  if (!res.ok) throw new Error(`Central API returned ${res.status} for the bills' statuses on ${date}`)
  const body = await res.json() as { byId?: Record<string, AsOf> }
  return new Map(Object.entries(body.byId ?? {}).map(([id, value]) => [Number(id), value]))
}

/** How many of each bill's texts are dated after the cutoff, and how many aren't. */
async function textCounts(db: AppDb, billIds: string[], cutoff: string): Promise<Map<string, { later: number; kept: number }>> {
  if (billIds.length === 0) return new Map()
  const rows = await db.all(sql`SELECT bill_id AS id,
      SUM(CASE WHEN substr(date, 1, 10) > ${cutoff} THEN 1 ELSE 0 END) AS later,
      SUM(CASE WHEN substr(date, 1, 10) > ${cutoff} THEN 0 ELSE 1 END) AS kept
    FROM bill_texts WHERE bill_id IN (SELECT value FROM json_each(${JSON.stringify(billIds)})) GROUP BY bill_id`) as Array<{ id: string; later: number; kept: number }>
  return new Map(rows.map(r => [r.id, { later: Number(r.later), kept: Number(r.kept) }]))
}

/** The columns of a kept bill that differ from its state on the cutoff, set to that state. Empty when none do. */
function trimmedFields(
  row: { status: string; statusStage: string | null; statusRank: number; lastActionDate: string | null },
  history: HistoryEntry[],
  held: Held,
  cutoff: string,
): Partial<typeof bills.$inferInsert> {
  const set: Partial<typeof bills.$inferInsert> = {}
  if (row.status !== held.status || row.statusStage !== held.statusStage || row.statusRank !== held.statusRank) {
    Object.assign(set, { status: held.status, statusStage: held.statusStage, statusRank: held.statusRank })
  }
  const isLater = (h: HistoryEntry) => (dayOf(h.date) ?? '') > cutoff
  const lastActionDay = dayOf(row.lastActionDate)
  if (history.some(isLater) || (lastActionDay !== null && lastActionDay > cutoff)) {
    const left = history.filter(h => !isLater(h))
    // The last action is the latest one left, and of a day's actions the one listed last.
    let last: HistoryEntry | null = null
    for (const h of left) if (dayOf(h.date) !== null && (last === null || dayOf(h.date)! >= dayOf(last.date)!)) last = h
    Object.assign(set, {
      history: left.length > 0 ? JSON.stringify(left) : null,
      lastAction: last && typeof last.action === 'string' ? last.action : null,
      lastActionDate: last ? String(last.date) : null,
    })
  }
  return set
}

/**
 * The statements that remove these bills and everything of theirs. The tables
 * with a foreign key to `bills` (bill_texts, bill_subjects, bill_committees,
 * team_events, notifications, bill_mutes, bill_custom_field_values,
 * bill_group_overrides, companion_suggestion_dismissals) empty as the bill
 * goes. The rest name the bill with no key, so they are deleted here first,
 * as lib/draftDelete.ts does for a draft.
 */
function deleteStatements(db: AppDb, gone: Array<{ id: string; externalId: string }>): unknown[] {
  const named = sql`(SELECT value FROM json_each(${JSON.stringify(gone.map(g => g.id))}))`
  const handles = sql`(SELECT value FROM json_each(${JSON.stringify(gone.flatMap(g => handleForms(g.externalId)))}))`
  return [
    db.delete(commentReactions).where(sql`${commentReactions.commentId} IN (SELECT c.id FROM comments c WHERE c.bill_id IN ${named})`),
    db.delete(comments).where(sql`${comments.billId} IN ${named}`),
    db.delete(feedEvents).where(sql`${feedEvents.billId} IN ${named}`),
    db.delete(officialPositions).where(sql`${officialPositions.billId} IN ${named}`),
    db.delete(memberVotes).where(sql`${memberVotes.billId} IN ${named}`),
    db.delete(notes).where(sql`${notes.billId} IN ${named}`),
    db.delete(calendarEventBills).where(sql`${calendarEventBills.billId} IN ${named}`),
    // The bill's own hearings. An event an admin made that only mentions the bill stays, as it does when a draft is deleted.
    db.delete(calendarEvents).where(and(sql`${calendarEvents.billId} IN ${named}`, eq(calendarEvents.source, 'hearing'))),
    // The companions this bill named. Another bill's row naming it stays, and groups nothing while the bill is gone.
    db.delete(billIdenticalLinks).where(sql`${billIdenticalLinks.externalId} IN ${handles}`),
    db.delete(bills).where(sql`${bills.id} IN ${named}`),
  ]
}

/**
 * Kept bills whose summary was written from a text that isn't among the bill's
 * texts dated on or before the cutoff: the text was dated later, so this run or
 * an earlier one removed it. Counted from what is left, so every run gives the
 * same number. It also counts the rare summary pinned to a document central no
 * longer lists. A summary with no recorded document isn't counted.
 */
async function countSummariesFromLaterText(db: AppDb, cutoff: string): Promise<number> {
  const rows = await db.all(sql`SELECT COUNT(*) AS n FROM bills b
    WHERE b.is_draft = 0 AND b.external_id IS NOT NULL AND b.tenant_summary IS NOT NULL AND b.last_ai_text_doc_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM bill_texts t
        WHERE t.bill_id = b.id AND t.doc_id = b.last_ai_text_doc_id AND substr(t.date, 1, 10) <= ${cutoff})`) as Array<{ n: number }>
  return Number(rows[0]?.n ?? 0)
}
