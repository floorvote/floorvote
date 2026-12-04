import { asc, inArray, sql } from 'drizzle-orm'
import { pendingBillResends } from '../db/schema'
import { resendBills } from '../lib/resendBills'
import type { Db, Env } from '../types'

/** Bills a run takes. Each tenant gets one batch, so a run's cost is bounded by this and the tenant count. */
export const PENDING_RESENDS_PER_RUN = 200

/** D1 binds at most 100 parameters. */
const CHUNK = 90

/**
 * Send the bills a repair of central's child rows recorded (migration 0053, or
 * scripts/dedupe-seed-child-rows.ts --apply) to the tenants that track them, so tenants
 * store the repaired history without waiting for the provider to report a change. It
 * takes the bills tried the fewest times, oldest first, sends them as POST
 * /admin/resend-bills does, and deletes the rows it sent. A bill no tenant links is just
 * removed. A bill linked to a tenant the send failed for keeps its row, with its attempts
 * counted so it goes behind the bills not yet tried, and the next tick sends it again.
 */
export async function runPendingResends(env: Env, db: Db): Promise<{ sent: number; kept: number }> {
  const rows = await db.select({ billId: pendingBillResends.billId }).from(pendingBillResends)
    .orderBy(asc(pendingBillResends.attempts), asc(pendingBillResends.queuedAt), asc(pendingBillResends.billId))
    .limit(PENDING_RESENDS_PER_RUN).all()
  if (rows.length === 0) return { sent: 0, kept: 0 }

  const billIds = rows.map(r => r.billId)
  const result = await resendBills(env, db, billIds)
  const keep = billIds.filter(id => result.unsentBillIds.has(id))
  const done = billIds.filter(id => !result.unsentBillIds.has(id))
  for (let i = 0; i < done.length; i += CHUNK) {
    await db.delete(pendingBillResends).where(inArray(pendingBillResends.billId, done.slice(i, i + CHUNK)))
  }
  for (let i = 0; i < keep.length; i += CHUNK) {
    await db.update(pendingBillResends).set({ attempts: sql`${pendingBillResends.attempts} + 1` })
      .where(inArray(pendingBillResends.billId, keep.slice(i, i + CHUNK)))
  }
  return { sent: done.length, kept: keep.length }
}
