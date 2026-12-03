import { vi } from 'vitest'
import { runDemoReset } from '../../src/lib/demoReset'
import { LAKE_MICHIGAN_2026_03_SEED, LAKE_MICHIGAN_2026_03_DATE } from '../../src/lib/demoSeeds/lakeMichigan2026'

/** Noon in Chicago on the seed's date: the instant the reset below runs at. */
export const SEED_DATE_NOON = `${LAKE_MICHIGAN_2026_03_DATE} 18:00:00`

/**
 * Reset `db` to the dated Lake Michigan seed as it stands on the seed's date.
 *
 * STUB FOR #1134. That ticket gives a seed its date, and the reset then computes every
 * seeded time from it on whatever day it runs. Until then the reset counts from the real
 * clock, so this pins the clock to the seed's date and runs it. Once #1134 lands this is
 * `runDemoReset(db, seed)` on any day, and the tests that call it should pass unchanged.
 */
export async function resetToLakeMichigan2026(db: D1Database): Promise<void> {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(`${SEED_DATE_NOON.replace(' ', 'T')}Z`))
  try {
    await runDemoReset(db, LAKE_MICHIGAN_2026_03_SEED)
  } finally {
    vi.useRealTimers()
  }
}
