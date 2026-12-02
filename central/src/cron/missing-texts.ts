import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, not, or } from 'drizzle-orm'
import { bills, billTenants, billTexts } from '../db/schema'
import { holdsForeignDocumentsSql } from '../lib/cutover'
import { dbTimeAgo, nowDb } from '../lib/dbTime'
import { groupByIngestQueue } from '../lib/providerRouting'
import { fetchRequestCutoff } from '../lib/fetchRequests'
import type { BillMessage, Db, Env } from '../types'

/**
 * Bills a run queues. Each makes no `getBill` call and downloads only the texts
 * the sweep picked (the message's `docIds`); one whose state link fails falls
 * back to the provider's copy, one call per document, once.
 */
export const MISSING_TEXTS_PER_RUN = 50

/** A bill ingested more recently than this may still be downloading its texts. */
const INGEST_SETTLE_MS = 60 * 60 * 1000

/** D1 binds at most 100 parameters. */
const STAMP_CHUNK = 90

/**
 * Queue the bills instances read whose texts no download attempt ever reached:
 * tracked bills, and leads an instance has asked for (lib/fetchRequests.ts).
 *
 * An ingest writes a bill's detail and its text rows before it downloads the
 * texts, so one that dies in between leaves texts with no `r2_key` and no
 * `fetch_attempted_at`, on a bill whose detail reads as current. No later sync
 * revisits it, and the instance shows "Text not cached" until the bill changes
 * upstream. Each queued bill downloads the texts the sweep picked from their state
 * links (the `skipFetch` path, with `docIds`). The sweep stamps the texts it picks as
 * attempted, so it picks each one once; a download that fails records its
 * error, and retrying it is POST /admin/refetch-bill-text's job.
 */
// A text no download attempt has reached. Kept in step with the partial index
// idx_bill_texts_unattempted (migration 0050), which the sweep's query uses.
const unattempted = and(
  isNull(billTexts.r2Key),
  isNull(billTexts.fetchAttemptedAt),
  isNotNull(billTexts.stateLink),
)

export async function queueMissingTexts(env: Env, db: Db): Promise<{ queued: number }> {
  // CROSS JOIN makes SQLite keep this join order. Left to itself, the planner
  // walks every unattempted text (most belong to bulk-seeded bills no instance
  // reads) and checks each one's bill: 447,138 rows and 4.7 s on 2026-11-04,
  // while D1 held every other hourly job's query behind it. Starting from the
  // few thousand links instances read, each text is one index lookup.
  const rows = await db.selectDistinct({ billId: billTexts.billId })
    .from(billTenants)
    .crossJoin(billTexts)
    .crossJoin(bills)
    .where(and(
      eq(billTexts.billId, billTenants.billId),
      eq(bills.billId, billTexts.billId),
      // A bill a cutover moved holds the previous provider's texts until its first ingest from the new
      // one replaces them. Downloading them through the new provider would use the wrong links and ids.
      not(holdsForeignDocumentsSql),
      // Tracked, or read without tracking while the instance's request is in
      // effect: a companion group's lead, whose text the tracked bill's page shows.
      or(isNotNull(billTenants.matchType), gt(billTenants.fetchRequestedAt, fetchRequestCutoff())),
      unattempted,
      or(
        lt(bills.textsFetchedAt, dbTimeAgo(INGEST_SETTLE_MS)),
        // A bulk seed stamps the detail but not the texts. A first full ingest
        // stamps both only once it has written everything, so it's left alone.
        and(isNull(bills.textsFetchedAt), isNotNull(bills.detailHash)),
      ),
    ))
    .orderBy(asc(billTexts.billId))
    .limit(MISSING_TEXTS_PER_RUN)
    .all()

  const billIds = rows.map(r => r.billId)
  // The texts to stamp, read before queuing: a text an ingest adds while the
  // messages go out was never picked, so it must stay unattempted for a later run.
  const picked: number[] = []
  const pickedByBill = new Map<number, number[]>()
  for (let i = 0; i < billIds.length; i += STAMP_CHUNK) {
    for (const t of await db.select({ docId: billTexts.docId, billId: billTexts.billId }).from(billTexts).where(and(
      inArray(billTexts.billId, billIds.slice(i, i + STAMP_CHUNK)),
      unattempted,
    )).all()) {
      picked.push(t.docId)
      const ids = pickedByBill.get(t.billId) ?? []
      ids.push(t.docId)
      pickedByBill.set(t.billId, ids)
    }
  }

  for (const { queue, billIds: ids } of await groupByIngestQueue(billIds, env, db)) {
    for (let i = 0; i < ids.length; i += 100) {
      await queue.sendBatch(ids.slice(i, i + 100).map(billId => ({
        // The picked texts only: a failed sibling stays with the admin refetch route,
        // instead of costing a provider call each time a new text is swept.
        body: { billId, forceMetadata: true, skipFetch: true, docIds: pickedByBill.get(billId) ?? [] } satisfies BillMessage,
      })))
    }
  }
  // Stamped as attempted once queued, so a download that hangs or errors before
  // stamping its own attempt never brings the bill back. Only the texts picked,
  // the ones the message names: one the queued download already reached keeps
  // its stamp, and a failed sibling keeps its own record.
  const queuedAt = nowDb()
  for (let i = 0; i < picked.length; i += STAMP_CHUNK) {
    await db.update(billTexts).set({ fetchAttemptedAt: queuedAt }).where(and(
      inArray(billTexts.docId, picked.slice(i, i + STAMP_CHUNK)),
      isNull(billTexts.fetchAttemptedAt),
    ))
  }
  return { queued: billIds.length }
}
