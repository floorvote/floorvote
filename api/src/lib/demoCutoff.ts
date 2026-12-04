import { datedDemo, type DemoEnv } from './demoClock'

/**
 * The instance's demo date as a calendar day (`YYYY-MM-DD`), or null on every
 * instance that is not a dated demo: a normal instance, and a demo whose seed
 * declares no date. Everything that cuts central's data to the demo date asks
 * here, so null means that code does nothing at all. The demo clock
 * (lib/demoClock.ts) is what decides: `DEMO_MODE` on, and a seed with a date.
 */
export function demoCutoffDate(env: DemoEnv): string | null {
  return datedDemo(env)?.date ?? null
}
