import type { Env } from '../types'

/**
 * The seeds that declare a date, until the seed itself carries it (#1134).
 * TODO(#1134): delete this table and read the date from `resolveDemoSeed(env.DEMO_SEED)`.
 */
const DATED_SEEDS: Readonly<Record<string, string>> = {
  'lake-michigan-2026-03': '2026-03-06',
}

/**
 * The calendar day (YYYY-MM-DD) a dated demo is frozen at, or null on every
 * other instance: one that isn't a demo, and a demo whose seed declares no
 * date. Everything that freezes a demo's bills asks this one function, so
 * nothing of the freeze is reachable anywhere it returns null.
 */
export function demoCutoffDate(env: Pick<Env, 'DEMO_MODE' | 'DEMO_SEED'>): string | null {
  if (env.DEMO_MODE !== 'true') return null
  return (env.DEMO_SEED && Object.hasOwn(DATED_SEEDS, env.DEMO_SEED) ? DATED_SEEDS[env.DEMO_SEED] : null) ?? null
}
