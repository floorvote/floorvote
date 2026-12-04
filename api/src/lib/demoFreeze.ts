import { and, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm'
import {
  associationConfig, bills, billIdenticalLinks, billTexts, calendarEventBills, calendarEvents, commentReactions, comments,
  feedEvents, memberVotes, notes, officialPositions,
} from '../db/schema'
import { getDb } from '../db/client'
import { centralFetch } from './centralFetch'
import { recomputeGroups } from './companionGroups'
import { demoCutoffDate } from './demoCutoff'
import { resolveDemoSeed } from './demoSeeds'
import { handleForms, isHandle, normalizeHandle, parseHandle } from '../../../shared/billHandle'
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
 * events for GovInfo, or a Wisconsin bill vetoed since) is deleted like one
 * introduced later and counted as `unresolvedDropped`, since a demo bill
 * showing a later status is worse than a missing one. Not when the seed
 * tracks it or a person's work hangs off it (`protectedBills`): that bill is
 * kept whole and named by id in `unresolvedProtected`, for the seed to be fixed.
 * A bill central doesn't hold, or has no dated action for, is left whole. AI summaries are never touched: one written from a text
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
 * One call does a slice, not the whole set (2,125 bills took 5.9 s, which is
 * about 0.25 s a round). A round costs three D1 queries and one call to central
 * however many bills it rewrites, and a Worker invocation may make 1,000 of
 * those, so the whole set in one call stops at about 22,000 bills even before
 * the regrouping a deletion costs. A request on the demo's own domain also gets
 * 100 seconds before Cloudflare answers 524. So a call takes `rounds` rounds
 * (SLICE_ROUNDS unless it asks for fewer or more, up to MAX_SLICE_ROUNDS),
 * writes where it stopped, and says whether it is done; the caller calls again
 * until it is. The cursor and the running counts live in one `association_config`
 * row (`DEMO_FREEZE_PROGRESS_KEY`) that is written in each round's own
 * transaction, so a call that dies resumes from its last whole round and the
 * counts never count a round twice.
 *
 * The instance is marked frozen (`DEMO_FREEZE_KEY`) only when the last slice
 * finds no bill left, in the same transaction that clears the progress row. A
 * freeze under way already drops deliveries, as `demoBillsFrozen` reads either
 * row, so no delivery rewrites a bill behind the cursor. Once marked, a call
 * starts a new pass from the first bill, which finds nothing to change.
 */

/** The association_config row that marks a dated demo's bills frozen, written when every bill is done. Its value is the cutoff. */
export const DEMO_FREEZE_KEY = 'demo_bills_frozen'

/**
 * The association_config row a freeze under way keeps: where it stopped and what it has done so far, as JSON.
 * Absent before a freeze starts and after one is done.
 */
export const DEMO_FREEZE_PROGRESS_KEY = 'demo_freeze_progress'

/**
 * The association_config row naming the companion groups that lost a bill and
 * are still to be recomputed: a JSON array of group keys. Absent when none are.
 */
const REGROUP_KEY = 'demo_freeze_regroup'

/** Bills per round: one read, one call to central, and one write batch each. Central takes at most 100. */
const CHUNK = 90
/** Groups recomputed between two writes of what is left to recompute. */
const REGROUP_CHUNK = 20
/** Rounds a call takes when it doesn't say: 25 rounds of 90 bills, about 6 s and 100 queries at the measured pace. */
export const SLICE_ROUNDS = 25
/** The most rounds a call may take, so no request asks for more than a Worker invocation can do. */
export const MAX_SLICE_ROUNDS = 50

export type DemoFreezeOptions = {
  /** Rounds of bills this call takes (a whole number from 1 to MAX_SLICE_ROUNDS). Default SLICE_ROUNDS. */
  rounds?: number
}

/** What a freeze has done so far, over every call of the pass, and where it stopped. */
type Progress = {
  /** The id of the last bill a whole round covered: the next call starts after it. Empty before the first round. */
  after: string
  bills: number
  deleted: number
  trimmed: number
  unchanged: number
  unresolved: Array<{ state: string; billNumber: string }>
  unresolvedDropped: number
  unresolvedProtected: ProtectedBill[]
  undated: number
}

/** An unresolved bill the step kept because the seed tracks it or a person's work hangs off it. */
export type ProtectedBill = { id: string; state: string; billNumber: string }

export type DemoFreezeResult = {
  /** The day the bills were frozen at (YYYY-MM-DD). */
  cutoff: string
  /** Whether every bill is done and the instance is marked frozen. When false, call again. */
  done: boolean
  /** The id of the last bill done so far, or null before the first. Only for watching a freeze move. */
  cursor: string | null
  /** Central bills looked at so far in this pass, over every call, the deleted ones included. */
  bills: number
  /** Bills introduced after the cutoff, deleted with their dependent rows. */
  deleted: number
  /** Bills whose status, last action, history, or texts this pass cut back. */
  trimmed: number
  /** Bills already as they were on the cutoff. */
  unchanged: number
  /** Bills left whole because central doesn't hold them, or couldn't give their status on the cutoff and the bill is protected (below). */
  unresolved: Array<{ state: string; billNumber: string }>
  /**
   * Bills deleted, with everything that hangs off them, because central couldn't give their status on the cutoff:
   * a bill showing a later status is worse in a demo than a missing one. Counted apart from `deleted`.
   */
  unresolvedDropped: number
  /**
   * Bills central couldn't place that were kept: the seed gives them a priority, or they carry a comment, vote,
   * position, note, field value, or calendar entry. The seed or the content needs changing, so they are named by id.
   */
  unresolvedProtected: ProtectedBill[]
  /** Bills left whole because central has no dated action to place them by. */
  undated: number
  /** Kept bills whose AI summary was written from a text that isn't among their texts dated on or before the cutoff. Null until done. */
  summariesFromLaterText: number | null
}

type Held = { status: string; statusStage: string | null; statusRank: number; statusDate: string }
/** Central's answer for one bill. `introducedAfter` null: central has no dated action for it. `status` null: central can't say. */
type AsOf = {
  introducedAfter: boolean | null
  status: Held | null
  /**
   * For a bill central holds no history for (a federal stub), the newest action it had on the date, or null for none.
   * Absent for every other bill, whose last action is read from its own history.
   */
  lastAction?: { date: string; text: string } | null
}
type HistoryEntry = { date?: unknown; action?: unknown }

const DAY = /^\d{4}-\d{2}-\d{2}/
/** The calendar day of a stored date, or null when it isn't one. */
const dayOf = (value: unknown): string | null => typeof value === 'string' && DAY.test(value) ? value.slice(0, 10) : null

/**
 * Whether this instance has stopped taking bill deliveries: a dated demo whose
 * bills were frozen, or are being. False, without reading anything, on every
 * other instance.
 */
export async function demoBillsFrozen(env: Pick<Env, 'DEMO_MODE' | 'DEMO_SEED'>, db: AppDb): Promise<boolean> {
  if (!demoCutoffDate(env)) return false
  const row = await db.select({ key: associationConfig.key }).from(associationConfig)
    .where(inArray(associationConfig.key, [DEMO_FREEZE_KEY, DEMO_FREEZE_PROGRESS_KEY])).get()
  return !!row
}

export async function freezeDemoBills(env: Env, options: DemoFreezeOptions = {}): Promise<DemoFreezeResult> {
  // Intrinsic guard, as demoResetAndSeed has: this deletes bills, and every caller reaches it through here.
  const cutoff = demoCutoffDate(env)
  if (!cutoff) throw new Error('not a dated demo: only a demo whose seed declares a date freezes its bills')
  const db = getDb(env.DB)
  const asked = Math.floor(Number(options.rounds ?? SLICE_ROUNDS))
  const maxRounds = Math.min(MAX_SLICE_ROUNDS, Math.max(1, Number.isFinite(asked) ? asked : SLICE_ROUNDS))

  // The bills the seed names anywhere, which the step keeps whatever a visitor has done to them since the reset.
  const seedNames = seedBillHandles(env)

  // Deliveries stop from the first call: the progress row counts, so no delivery rewrites a bill this pass has been past.
  const progress = await readProgress(db) ?? await startProgress(db)

  // The groups an earlier round or run broke and failed before recomputing.
  await regroup(db, await groupsToRecompute(db))

  let rounds = 0
  let finished = false
  while (rounds < maxRounds) {
    const rows = await db.select({
      id: bills.id, externalId: bills.externalId, state: bills.state, billNumber: bills.billNumber,
      status: bills.status, statusStage: bills.statusStage, statusRank: bills.statusRank,
      lastAction: bills.lastAction, lastActionDate: bills.lastActionDate, history: bills.history,
      textR2Key: bills.textR2Key, groupKey: bills.groupKey,
    }).from(bills)
      .where(and(eq(bills.isDraft, false), isNotNull(bills.externalId), gt(bills.id, progress.after)))
      .orderBy(bills.id).limit(CHUNK).all()
    if (rows.length === 0) {
      finished = true
      break
    }
    rounds++
    const round = { bills: 0, deleted: 0, trimmed: 0, unchanged: 0, undated: 0, unresolvedDropped: 0, unresolved: [] as Progress['unresolved'], unresolvedProtected: [] as ProtectedBill[] }

    const central = rows.filter(row => isHandle(row.externalId))
    round.bills = central.length
    const asOf = central.length > 0 ? await standingOn(env, central.map(r => r.externalId!), cutoff) : new Map<number, AsOf>()

    const introducedLater: typeof rows = []
    const cannotPlace: typeof rows = []
    const kept: Array<{ row: (typeof rows)[number]; history: HistoryEntry[]; held: Held; lastAction: AsOf['lastAction'] }> = []
    for (const row of central) {
      const answer = asOf.get(parseHandle(row.externalId)!)
      if (answer?.introducedAfter === true) introducedLater.push(row)
      // Nothing places the bill: central has no dated action for it.
      else if (answer && answer.introducedAfter === null) round.undated++
      // Central doesn't hold the bill: nothing says what it was, and it stays.
      else if (!answer) round.unresolved.push({ state: row.state, billNumber: row.billNumber })
      // Central holds it and can't say what its status was.
      else if (!answer.status) cannotPlace.push(row)
      else kept.push({ row, history: parseHistory(row.history), held: answer.status, lastAction: answer.lastAction })
    }
    // A bill that can't be shown as it was goes, unless the seed tracks it or someone's work hangs off it.
    const protectedIds = await protectedBills(db, cannotPlace.map(r => r.id))
    for (const row of cannotPlace) if (seedNames.has(normalizeHandle(row.externalId!))) protectedIds.add(row.id)
    const dropped = cannotPlace.filter(r => !protectedIds.has(r.id))
    for (const row of cannotPlace) {
      if (!protectedIds.has(row.id)) continue
      round.unresolved.push({ state: row.state, billNumber: row.billNumber })
      round.unresolvedProtected.push({ id: row.id, state: row.state, billNumber: row.billNumber })
    }
    const texts = await textCounts(db, kept.map(k => k.row.id), cutoff)

    const statements: unknown[] = []
    for (const { row, history, held, lastAction } of kept) {
      const set = trimmedFields(row, history, held, cutoff, lastAction)
      const count = texts.get(row.id)
      // No text is left once the later ones go, so the bill had none on the cutoff.
      if (count && count.later > 0 && count.kept === 0 && row.textR2Key !== null) Object.assign(set, { textR2Key: null, textStatus: 'no_texts' })
      if (Object.keys(set).length > 0) statements.push(db.update(bills).set(set).where(eq(bills.id, row.id)))
      if (Object.keys(set).length > 0 || (count?.later ?? 0) > 0) round.trimmed++
      else round.unchanged++
    }
    if (kept.length > 0) {
      statements.push(db.delete(billTexts).where(and(
        sql`${billTexts.billId} IN (SELECT value FROM json_each(${JSON.stringify(kept.map(k => k.row.id))}))`,
        sql`substr(${billTexts.date}, 1, 10) > ${cutoff}`,
      )))
    }
    const going = [...introducedLater, ...dropped]
    const brokenGroups = [...new Set(going.flatMap(r => (r.groupKey ? [r.groupKey] : [])))]
    if (going.length > 0) {
      statements.push(...deleteStatements(db, going.map(r => ({ id: r.id, externalId: r.externalId! }))))
      // Written down with the deletions, since nothing else records which groups they broke.
      if (brokenGroups.length > 0) statements.push(setGroupsToRecompute(db, brokenGroups))
    }
    round.deleted = introducedLater.length
    round.unresolvedDropped = dropped.length
    // Where this pass stands once the round is in, written with the round: a round's bills are all cut back and
    // deleted and counted, or none are, and a call that dies here resumes after the last round that was.
    const next: Progress = {
      after: rows[rows.length - 1].id,
      bills: progress.bills + round.bills, deleted: progress.deleted + round.deleted, trimmed: progress.trimmed + round.trimmed,
      unchanged: progress.unchanged + round.unchanged, undated: progress.undated + round.undated,
      unresolved: [...progress.unresolved, ...round.unresolved], unresolvedDropped: progress.unresolvedDropped + round.unresolvedDropped,
      unresolvedProtected: [...progress.unresolvedProtected, ...round.unresolvedProtected],
    }
    statements.push(setProgress(db, next))
    await db.batch(statements as unknown as Parameters<AppDb['batch']>[0])
    Object.assign(progress, next)
    await regroup(db, brokenGroups)
  }

  const result: DemoFreezeResult = {
    cutoff, done: false, cursor: progress.after === '' ? null : progress.after,
    bills: progress.bills, deleted: progress.deleted, trimmed: progress.trimmed, unchanged: progress.unchanged,
    unresolved: progress.unresolved, unresolvedDropped: progress.unresolvedDropped, unresolvedProtected: progress.unresolvedProtected,
    undated: progress.undated, summariesFromLaterText: null,
  }
  if (!finished) return result

  // The last slice: no bill is left, so the instance is frozen, and what the pass kept is no longer needed.
  const summariesFromLaterText = await countSummariesFromLaterText(db, cutoff)
  const marker = JSON.stringify(cutoff)
  await db.batch([
    db.insert(associationConfig).values({ key: DEMO_FREEZE_KEY, value: marker })
      .onConflictDoUpdate({ target: associationConfig.key, set: { value: marker } }),
    db.delete(associationConfig).where(eq(associationConfig.key, DEMO_FREEZE_PROGRESS_KEY)),
  ])
  return { ...result, done: true, summariesFromLaterText }
}

/** Where a pass under way stands, or null when none is. */
async function readProgress(db: AppDb): Promise<Progress | null> {
  const row = await db.select({ value: associationConfig.value }).from(associationConfig).where(eq(associationConfig.key, DEMO_FREEZE_PROGRESS_KEY)).get()
  if (!row) return null
  try {
    const p = JSON.parse(row.value) as Partial<Progress>
    return {
      after: typeof p.after === 'string' ? p.after : '',
      bills: Number(p.bills) || 0, deleted: Number(p.deleted) || 0, trimmed: Number(p.trimmed) || 0,
      unchanged: Number(p.unchanged) || 0, undated: Number(p.undated) || 0,
      unresolved: Array.isArray(p.unresolved) ? p.unresolved : [],
      unresolvedDropped: Number(p.unresolvedDropped) || 0,
      unresolvedProtected: Array.isArray(p.unresolvedProtected) ? p.unresolvedProtected : [],
    }
  } catch {
    // A row nothing can read: the pass starts over, which is safe, as every round finds what is already done and leaves it.
    return null
  }
}

/** Begin a pass from the first bill. */
async function startProgress(db: AppDb): Promise<Progress> {
  const fresh: Progress = { after: '', bills: 0, deleted: 0, trimmed: 0, unchanged: 0, unresolved: [], unresolvedDropped: 0, unresolvedProtected: [], undated: 0 }
  await setProgress(db, fresh)
  return fresh
}

/** The statement that records where a pass stands. */
function setProgress(db: AppDb, progress: Progress) {
  const value = JSON.stringify(progress)
  return db.insert(associationConfig).values({ key: DEMO_FREEZE_PROGRESS_KEY, value })
    .onConflictDoUpdate({ target: associationConfig.key, set: { value } })
}

/**
 * Every bill handle the instance's seed names, in the stored spelling: anything in it with an `externalId`
 * (tracked bills, companions, priorities, comments, votes, feed events, calendar entries, and the rest). Read from
 * the seed itself and not from the rows a reset wrote, because a visitor can clear a seeded priority, and a bill
 * dropped for that would lose its seed content on every later reset.
 */
function seedBillHandles(env: Env): Set<string> {
  const names = new Set<string>()
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk)
    if (!value || typeof value !== 'object') return
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'externalId' && typeof inner === 'string') names.add(normalizeHandle(inner))
      else walk(inner)
    }
  }
  walk(resolveDemoSeed(env.DEMO_SEED))
  return names
}

/**
 * Which of these bills the step must not delete for want of a status, beyond the ones the seed names
 * (`seedBillHandles`): one with a priority, comment, member vote, official position, note, custom field value,
 * or calendar entry, which is a visitor's work since the reset.
 */
async function protectedBills(db: AppDb, billIds: string[]): Promise<Set<string>> {
  if (billIds.length === 0) return new Set()
  const rows = await db.all(sql`SELECT b.id AS id FROM bills b
    WHERE b.id IN (SELECT value FROM json_each(${JSON.stringify(billIds)}))
      AND (b.priority IS NOT NULL
        OR EXISTS (SELECT 1 FROM comments x WHERE x.bill_id = b.id)
        OR EXISTS (SELECT 1 FROM member_votes x WHERE x.bill_id = b.id)
        OR EXISTS (SELECT 1 FROM official_positions x WHERE x.bill_id = b.id)
        OR EXISTS (SELECT 1 FROM notes x WHERE x.bill_id = b.id)
        OR EXISTS (SELECT 1 FROM bill_custom_field_values x WHERE x.bill_id = b.id)
        OR EXISTS (SELECT 1 FROM calendar_event_bills x WHERE x.bill_id = b.id))`) as Array<{ id: string }>
  return new Set(rows.map(r => r.id))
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
  row: { status: string; statusStage: string | null; statusRank: number; lastAction: string | null; lastActionDate: string | null },
  history: HistoryEntry[],
  held: Held,
  cutoff: string,
  /** What central says the last action was on the cutoff, for a bill with no history to read it from. Undefined when central says nothing. */
  centralLastAction?: AsOf['lastAction'],
): Partial<typeof bills.$inferInsert> {
  const set: Partial<typeof bills.$inferInsert> = {}
  if (row.status !== held.status || row.statusStage !== held.statusStage || row.statusRank !== held.statusRank) {
    Object.assign(set, { status: held.status, statusStage: held.statusStage, statusRank: held.statusRank })
  }
  const isLater = (h: HistoryEntry) => (dayOf(h.date) ?? '') > cutoff
  const lastActionDay = dayOf(row.lastActionDate)
  // A bill with no history (a federal stub) has no action to fall back to, so central's answer is the last action.
  if (history.length === 0 && centralLastAction !== undefined) {
    const text = centralLastAction?.text ?? null
    if (lastActionDay !== (centralLastAction?.date ?? null) || row.lastAction !== text) {
      Object.assign(set, { lastAction: text, lastActionDate: centralLastAction?.date ?? null })
    }
    return set
  }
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
