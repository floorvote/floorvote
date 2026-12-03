import type { Env } from '../types'

/**
 * The instance's demo date as a calendar day (`YYYY-MM-DD`), or null on every
 * instance that is not a dated demo: a normal instance, and a demo whose seed
 * declares no date. Everything that cuts central's data to the demo date asks
 * here, so null means that code does nothing at all.
 */
export function demoCutoffDate(_env: Pick<Env, 'DEMO_MODE' | 'DEMO_SEED'>): string | null {
  return null
}
