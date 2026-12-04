import { and, asc, gte, inArray, sql } from 'drizzle-orm'
import { pendingBillResends } from '../db/schema'
import { resendBills } from '../lib/resendBills'
import type { Db, Env } from '../types'

/** Bills a run takes. Each tenant gets one batch, so a run's cost is bounded by this and the tenant count. */
export const PENDING_RESENDS_PER_RUN = 200

/**
 * Failed runs after which a bill is given up on, so one a queue keeps refusing can't sit
 * in the table for ever. Hourly, so a day of failures.
 */
export const PENDING_RESEND_MAX_ATTEMPTS = 24

/** D1 binds at most 100 parameters. */
const CHUNK = 90

/**
 * Send the bills a repair of central's child rows recorded (migration 0053, or
 * scripts/dedupe-seed-child-rows.ts --apply) to the tenants that track them, so tenants
 * store the repaired history without waiting for the provider to report a change. It
 * takes the bills tried the fewest times, oldest first, sends them as POST
 * /admin/resend-bills does, and deletes the rows it sent. A bill no tenant links is just
 * removed. A bill linked to an active tenant whose send threw, or that has no delivery path
 * at the moment (the Queues REST credentials may be missing for a tick), keeps its row, with
 * its attempts counted so it goes behind the bills not yet tried, and the next tick sends it
 * again, until PENDING_RESEND_MAX_ATTEMPTS failed runs, when it is deleted with a warning
 * naming it.
 * Only active tenants are sent to (lib/resendBills.ts).
 *
 * This job can be removed, with its table, once migration 0053 has shipped to every
 * deployment: it only drains what the migration (or the repair script) records.
 */
export async function runPendingResends(env: Env, db: Db): Promise<{ sent: number; kept: number }> {
  const rows = await db.select({ billId: pendingBillResends.billId }).from(pendingBillResends)
    .orderBy(asc(pendingBillResends.attempts), asc(pendingBillResends.queuedAt), asc(pendingBillResends.billId))
    .limit(PENDING_RESENDS_PER_RUN).all()
  if (rows.length === 0) return { sent: 0, kept: 0 }

  const billIds = rows.map(r => r.billId)
  const result = await resendBills(env, db, billIds)
  let kept = 0
  const keep = billIds.filter(id => result.unsentBillIds.has(id))
  const done = billIds.filter(id => !result.unsentBillIds.has(id))
  for (let i = 0; i < done.length; i += CHUNK) {
    await db.delete(pendingBillResends).where(inArray(pendingBillResends.billId, done.slice(i, i + CHUNK)))
  }
  for (let i = 0; i < keep.length; i += CHUNK) {
    const chunk = keep.slice(i, i + CHUNK)
    await db.update(pendingBillResends).set({ attempts: sql`${pendingBillResends.attempts} + 1` })
      .where(inArray(pendingBillResends.billId, chunk))
    const spent = await db.select({ billId: pendingBillResends.billId }).from(pendingBillResends)
      .where(and(inArray(pendingBillResends.billId, chunk), gte(pendingBillResends.attempts, PENDING_RESEND_MAX_ATTEMPTS))).all()
    if (spent.length > 0) {
      const spentIds = spent.map(r => r.billId)
      console.warn(`[pending-resends] giving up on bill(s) ${spentIds.join(', ')} after ${PENDING_RESEND_MAX_ATTEMPTS} failed sends`)
      await db.delete(pendingBillResends).where(inArray(pendingBillResends.billId, spentIds))
      kept -= spentIds.length
    }
  }
  kept += keep.length
  return { sent: done.length, kept }
}
