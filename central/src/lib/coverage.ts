import { STATES } from '../../../scripts/lib/state-coverage'

/** Whether `value` is a state code central knows (the 50 states, DC, and Congress as "US") or the wildcard. */
export function isKnownCoverage(value: unknown): value is string {
  return value === '*' || (typeof value === 'string' && Object.hasOwn(STATES, value))
}

/**
 * The known entries of coverage an instance sent, once each, in order. Anything
 * that isn't an array of them, such as a stray object or code, is dropped, so
 * one instance's value can't add a state nobody syncs to the set central syncs.
 */
export function knownCoverage(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter(isKnownCoverage))] : []
}

/**
 * Merge a tenant's existing state_coverage with incoming states (set union).
 *
 * A wildcard ('*') on either side collapses to ['*']. Existing order is
 * preserved and new states are appended. Used by the /register route (merge
 * instead of overwrite) and by seed-session (add the seeded session's state)
 * so that seeding a state's bills for a tenant durably makes the cron poll
 * that state — previously seed-session linked bills without ever updating
 * coverage, leaving the bills static and unpolled.
 */
export function mergeCoverage(
  existing: string[] | null | undefined,
  incoming: string[],
): string[] {
  const ex = existing ?? []
  if (ex.includes('*') || incoming.includes('*')) return ['*']
  const out = [...ex]
  for (const s of incoming) {
    if (!out.includes(s)) out.push(s)
  }
  return out
}
