import { and, eq, isNull, isNotNull, lt, sql } from 'drizzle-orm'
import { bills } from '../db/schema'
import { isPulledByGroup } from './companionAnalysis'
import type { AppDb, Env } from '../types'
import { errorText } from '../../../shared/errorText'

/** Attempts after which a bill is left for a human rather than re-queued. */
export const HEAL_MAX_ATTEMPTS = 5
/**
 * Bills re-queued per run.
 *
 * The cost is Gemini calls through the same AI Gateway that shed these bills in
 * the first place, so the limit is really a "don't re-stampede the thing that
 * just fell over" bound: 50/hour re-analyzes a full outage's backlog over a few
 * hours instead of one spike.
 *
 * It costs NO LegiScan quota. The heal sends to the tenant's own BILL_QUEUE;
 * the consumer reads the bill and its text from central via centralFetch, which
 * are D1 and R2 reads. getBill() is spent by central's ingestor, which the heal
 * never touches.
 */
export const HEAL_DEFAULT_LIMIT = 50
/**
 * How old ai_attempted_at must be before a bill counts as stalled.
 *
 * LOAD-BEARING. recordShedAttempt writes ai_attempted_at on EVERY shed, so a bill
 * working through its backoff is indistinguishable from one that exhausted it.
 * This floor is what separates them: it must exceed the longest a live message
 * can sit between retries, or the heal double-queues messages still in flight.
 *
 * It is therefore COUPLED TO THE QUEUE'S max_retries, which lives in the
 * operator's own api/wrangler.toml and is not visible from here — the code
 * cannot check it, so treat this as a contract. shedRetryDelay doubles a 60s
 * base per attempt and caps at 3600s, so the gap between the last two retries
 * grows to a full hour once max_retries is high enough to reach the cap.
 *
 * Rule: raising max_retries above ~4 requires raising HEAL_MIN_AGE_MS to match.
 * (max_retries has been 10 in the past — see processor.ts's shed backoff notes —
 * and at that setting a live message can sit an hour past its last
 * ai_attempted_at write, colliding exactly with this floor.)
 */
export const HEAL_MIN_AGE_MS = 60 * 60 * 1000

export interface HealResult {
  /** Bills re-queued this run. */
  queued: number
  /** Bills that would qualify but have hit HEAL_MAX_ATTEMPTS. These need a human. */
  cappedOut: number
  /** Qualifying bills left over because the per-run limit was reached. */
  remaining: number
}

/** UTC, space-separated, no T/Z — the format nowDb() writes and the columns store. */
function toDbTime(d: Date): string {
  return d.toISOString().slice(0, 19).replace('T', ' ')
}

/**
 * Bills that were attempted but never processed and are not permanently skipped.
 *
 * Only bills the instance analyzes: one that matches, or one that doesn't and
 * is pulled in by a tracked bill of its companion group (lib/companionAnalysis.ts).
 * Any other unmatched bill is not this instance's to analyze, whatever stamped
 * it, and forcing it would run the model on a bill nobody here tracks.
 *
 * A bill waiting for its text is not here either: a forced pass that finds
 * central holds no text clears the stamp (queue/processor.ts), and the
 * delivery that brings the text analyzes it.
 *
 * ai_skip_reason IS NULL excludes deliberate permanent skips (pdf_too_large,
 * unreadable_document) — retrying those burns quota to fail identically.
 *
 * Out of scope, by construction: a first-time bill that sheds before its row
 * exists has nothing to write ai_attempted_at to, so this predicate cannot see
 * it. Those remain log-only, as recordShedAttempt already documents.
 */
function stalledWhere(cutoff: string) {
  return and(
    isNotNull(bills.aiAttemptedAt),
    isNull(bills.aiProcessedAt),
    isNull(bills.aiSkipReason),
    lt(bills.aiAttemptedAt, cutoff),
    sql`(${bills.matchType} IS NOT NULL OR EXISTS (SELECT 1 FROM bills tracked WHERE tracked.group_key = ${bills.groupKey} AND tracked.match_type IS NOT NULL))`,
  )
}

/**
 * Bills this instance owns the outcome of: tracked (has a match type), or pulled in by a companion group
 * that has a tracked member. An untracked bill with a stale attempt stamp is not the instance's problem.
 * Applies to what the instance REPORTS as stalled; the heal's own selection is unchanged.
 */
function trackedOrPulledWhere() {
  return sql`(${bills.matchType} IS NOT NULL OR (${bills.groupKey} IS NOT NULL AND EXISTS (
    SELECT 1 FROM bills t WHERE t.group_key = ${bills.groupKey} AND t.match_type IS NOT NULL)))`
}

/** Count stalled bills without queueing anything. Feeds the operator dashboard. */
export async function countStalledAiBills(db: AppDb, now: Date = new Date()): Promise<number> {
  const cutoff = toDbTime(new Date(now.getTime() - HEAL_MIN_AGE_MS))
  const row = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(bills)
    .where(and(stalledWhere(cutoff), trackedOrPulledWhere()))
    .get()
  return Number(row?.n ?? 0)
}

/**
 * Oldest ai_attempted_at among currently-stalled bills, as the raw DB
 * timestamp string (space-separated UTC), or null when nothing is stalled.
 *
 * Reuses stalledWhere so the "what counts as stalled" predicate lives in
 * exactly one place — countStalledAiBills' count and this timestamp must
 * agree on which bills they're describing. Exported so engagementStats can
 * turn this into an age without redefining the predicate itself.
 */
export async function oldestStalledAiAttemptedAt(db: AppDb, now: Date = new Date()): Promise<string | null> {
  const cutoff = toDbTime(new Date(now.getTime() - HEAL_MIN_AGE_MS))
  const row = await db
    .select({ oldest: sql<string | null>`MIN(${bills.aiAttemptedAt})` })
    .from(bills)
    .where(and(stalledWhere(cutoff), trackedOrPulledWhere()))
    .get()
  return row?.oldest ?? null
}

/**
 * Re-queue bills whose AI analysis was shed and never retried.
 *
 * Sends the same message reprocess-bill sends, minus `interactive`: the heal is a
 * background sweep, not a user waiting on a response. match_type is deliberately
 * absent: the processor keeps the match type the bill already has.
 */
export async function healStalledAiBills(
  env: Env,
  db: AppDb,
  opts: { limit?: number; now?: Date } = {},
): Promise<HealResult> {
  const limit = opts.limit ?? HEAL_DEFAULT_LIMIT
  const now = opts.now ?? new Date()
  const cutoff = toDbTime(new Date(now.getTime() - HEAL_MIN_AGE_MS))

  const cappedRow = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(bills)
    .where(and(stalledWhere(cutoff), sql`${bills.aiHealAttempts} >= ${HEAL_MAX_ATTEMPTS}`))
    .get()
  const cappedOut = Number(cappedRow?.n ?? 0)

  const eligibleWhere = and(stalledWhere(cutoff), lt(bills.aiHealAttempts, HEAL_MAX_ATTEMPTS))

  const eligibleRow = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(bills)
    .where(eligibleWhere)
    .get()
  const eligible = Number(eligibleRow?.n ?? 0)

  if (!env.BILL_QUEUE || eligible === 0) {
    return { queued: 0, cappedOut, remaining: eligible }
  }

  const rows = await db
    .select({ id: bills.id, externalId: bills.externalId })
    .from(bills)
    .where(eligibleWhere)
    .orderBy(bills.aiAttemptedAt)
    .limit(limit)
    .all()

  let queued = 0
  for (const row of rows) {
    if (!row.externalId) continue
    // Increment before sending. A double-queue is cheap; an un-incremented
    // failure loop is not, and a send that throws must not cost a free retry.
    await db.update(bills)
      .set({ aiHealAttempts: sql`${bills.aiHealAttempts} + 1` })
      .where(eq(bills.id, row.id))
      .run()
    try {
      // A bill pulled in by its companion group keeps the match type central gave it (lib/companionAnalysis.ts).
      const groupAnalysis = await isPulledByGroup(db, row.id)
      await env.BILL_QUEUE.send({ tenantId: env.TENANT_ID, billId: row.externalId, forceAI: true, ...(groupAnalysis ? { groupAnalysis: true as const } : {}) })
    } catch (err) {
      // Stop the run, don't skip the row. Retrying the rest of this batch
      // against a queue that is down would spend up to 49 more attempts on zero
      // deliveries, so breaking bounds the loss to the one row we already
      // incremented.
      //
      // What this does NOT fix: the increment above precedes the send, and the
      // select is ordered by ai_attempted_at, so the same oldest bill leads
      // every run. A sustained outage still costs that one row an increment per
      // run and can still cap it out without five real deliveries. That is
      // accepted — one poisoned row per tenant per outage, visible in
      // stalledAi, is a better trade than either losing the whole batch's
      // budget or decrementing on a send whose delivery we cannot confirm.
      //
      // Returning the partial counts is the point: the next hourly run resumes
      // from the same head of the queue, and the operator sees how far it got.
      console.error(`[heal-ai] queue send failed for ${row.externalId}, ending run early:`, errorText(err), err)
      break
    }
    queued++
  }

  return { queued, cappedOut, remaining: eligible - queued }
}
