import { runDemoReset } from '../../src/lib/demoReset'
import { seedAnchorMs } from '../../src/lib/demoClock'
import { toDbTs } from '../../src/lib/dbTime'
import { LAKE_MICHIGAN_2026_03_SEED } from '../../src/lib/demoSeeds/lakeMichigan2026'

/** The start of the seed's date in its time zone: the instant the reset counts back from, and the latest any seeded row is. */
export const SEED_DATE_START = toDbTs(new Date(seedAnchorMs(LAKE_MICHIGAN_2026_03_SEED)!))

/** Reset `db` to the dated Lake Michigan seed. The seed declares its date, so this writes the same rows on any day. */
export async function resetToLakeMichigan2026(db: D1Database): Promise<void> {
  await runDemoReset(db, LAKE_MICHIGAN_2026_03_SEED)
}
