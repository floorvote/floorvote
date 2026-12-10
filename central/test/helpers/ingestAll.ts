import { onTestFinished } from 'vitest'
import type { Provider } from '../../src/providers'

/**
 * Gives a registered provider another `ingestAll` (a smaller budget, or none)
 * for the current test, and puts its declared one back when the test
 * finishes. Call it from a test or a `beforeEach`.
 */
export function patchIngestAll(provider: Provider<any>, value: { perPass: number } | undefined): void {
  const target = provider as { ingestAll?: { perPass: number } }
  const declared = target.ingestAll
  target.ingestAll = value
  onTestFinished(() => { target.ingestAll = declared })
}
