import { and, inArray, eq } from 'drizzle-orm'
import { billTenants, tenants } from '../db/schema'
import { deliverBatchToTenant } from './tenantDelivery'
import { toHandle } from './billHandle'
import type { Db, Env, NotificationMessage } from '../types'

export interface ResendResult {
  /** Bills sent per tenant. */
  queued: Record<string, number>
  /** Active tenants with no delivery path at this call (a binding or the Queues REST credentials may be missing for now). */
  dropped: string[]
  /** Tenants whose send threw. */
  failed: string[]
  /** Every bill linked to a tenant whose send threw or had no delivery path: the ones worth trying again. */
  unsentBillIds: Set<number>
}

/**
 * Send `metadataOnly` for exactly these bills to every tenant linked to them in
 * bill_tenants, whatever the link's match type. A tenant that is not active (torn down) is skipped. The message carries no match type, so a
 * tenant keeps the one it has. No provider calls, no AI runs. A bill no tenant links is
 * skipped. One tenant failing never stops the others.
 */
export async function resendBills(env: Env, db: Db, billIds: number[]): Promise<ResendResult> {
  const byTenant = new Map<string, { queueId: string | null; billIds: number[] }>()
  for (let i = 0; i < billIds.length; i += 90) {
    const rows = await db.select({ billId: billTenants.billId, tenantId: billTenants.tenantId, queueId: tenants.queueId })
      .from(billTenants)
      .innerJoin(tenants, eq(tenants.tenantId, billTenants.tenantId))
      .where(and(inArray(billTenants.billId, billIds.slice(i, i + 90)), eq(tenants.active, true)))
      .all()
    for (const r of rows) {
      const t = byTenant.get(r.tenantId) ?? { queueId: r.queueId ?? null, billIds: [] }
      t.billIds.push(r.billId)
      byTenant.set(r.tenantId, t)
    }
  }

  const result: ResendResult = { queued: {}, dropped: [], failed: [], unsentBillIds: new Set() }
  for (const [tenantId, t] of [...byTenant].sort(([a], [b]) => a.localeCompare(b))) {
    const bodies = t.billIds.map(id => ({ tenantId, billId: toHandle(id), metadataOnly: true } as NotificationMessage))
    try {
      const outcome = await deliverBatchToTenant(env, tenantId, t.queueId, bodies)
      if (outcome === 'dropped') { result.dropped.push(tenantId); t.billIds.forEach(id => result.unsentBillIds.add(id)) }
      else result.queued[tenantId] = bodies.length
    } catch (e) {
      console.error(`[resend-bills] send to ${tenantId} failed`, e)
      result.failed.push(tenantId)
      t.billIds.forEach(id => result.unsentBillIds.add(id))
    }
  }
  return result
}
