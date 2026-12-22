import { sql } from 'drizzle-orm'
import { billTenants, bills, sessions, tenants } from '../db/schema'

/** A fixed lower bound on the years a session spans, independent of the current date. */
export function coversSession(start: number | null, session: { yearEnd: number }): boolean {
  return start === null || session.yearEnd >= start
}

/**
 * Recheck old links before delivery, including delayed ingests. Deliberate manual
 * picks survive. With a known unrestricted instance emit no extra predicate.
 * In fan-out queries CASE skips both primary-key lookups for unrestricted rows.
 */
export function deliverableLink(start: number | null | typeof tenants.coverageStartYear) {
  if (start === null) return undefined
  const eligible = sql`EXISTS (
    SELECT 1 FROM ${bills} INNER JOIN ${sessions} ON ${sessions.sessionId} = ${bills.sessionId}
    WHERE ${bills.billId} = ${billTenants.billId} AND ${sessions.yearEnd} >= ${start}
  )`
  const allowed = sql`(${billTenants.matchType} = 'manual' OR ${eligible})`
  return typeof start === 'number' ? allowed : sql`CASE WHEN ${start} IS NULL THEN 1 ELSE ${allowed} END`
}
