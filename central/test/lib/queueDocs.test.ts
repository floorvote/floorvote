import { describe, it, expect } from 'vitest'
import syncPipeline from '../../../docs/internal/sync-pipeline.md?raw'
import providerGuide from '../../../docs/content/contributing/providers.md?raw'
import legislatureData from '../../../docs/content/setup/legislature-data.md?raw'

// The operator runbook and the provider guide both tell an operator to bind a
// provider's ingest queue before claiming (or, in the runbook, cutting over) a
// large state (#401).
describe('the queue docs', () => {
  it.each([
    ['the cutover runbook (sync-pipeline.md)', syncPipeline],
    ['the provider guide (providers.md)', providerGuide],
  ])('%s says to bind a provider\'s queue before a large cutover', (_name, doc) => {
    expect(doc).toMatch(/binds? (the provider's|its) queue before claiming( or cutting over)? a large state/i)
  })

  it('names every provider queue binding in the runbook', () => {
    for (const binding of ['LIMS_INGESTOR_QUEUE', 'MGA_INGESTOR_QUEUE', 'LIS_INGESTOR_QUEUE', 'GOVINFO_INGESTOR_QUEUE', 'PALEGIS_INGESTOR_QUEUE', 'LEGINFO_INGESTOR_QUEUE', 'ALISON_INGESTOR_QUEUE', 'MTLEG_INGESTOR_QUEUE', 'MILEG_INGESTOR_QUEUE', 'MNLEG_INGESTOR_QUEUE', 'WALEG_INGESTOR_QUEUE', 'CGA_INGESTOR_QUEUE', 'NDLEG_INGESTOR_QUEUE']) expect(syncPipeline).toContain(binding)
  })

  it('no longer says MGA and LIS declare no queue', () => {
    expect(syncPipeline).not.toMatch(/MGA and LIS\*\* declare no queue/)
  })

  // #1082: GovInfo has its own queue now, which the operator page's cutover
  // section tells an operator to bind first.
  it('tells an operator to bind each provider queue, GOVINFO_INGESTOR_QUEUE included, before a cutover', () => {
    for (const binding of ['LIMS_INGESTOR_QUEUE', 'MGA_INGESTOR_QUEUE', 'LIS_INGESTOR_QUEUE', 'GOVINFO_INGESTOR_QUEUE', 'PALEGIS_INGESTOR_QUEUE', 'LEGINFO_INGESTOR_QUEUE', 'ALISON_INGESTOR_QUEUE', 'MTLEG_INGESTOR_QUEUE', 'MILEG_INGESTOR_QUEUE', 'MNLEG_INGESTOR_QUEUE', 'WALEG_INGESTOR_QUEUE', 'CGA_INGESTOR_QUEUE', 'NDLEG_INGESTOR_QUEUE']) expect(legislatureData).toContain(binding)
    expect(legislatureData).toMatch(/bind the provider's ingest queue first\*\* \([^)]*GOVINFO_INGESTOR_QUEUE/i)
    expect(legislatureData).not.toMatch(/GovInfo has no ingest queue of its own/)
  })

  it('says a cutover to GovInfo queues first ingests only for tracked bills', () => {
    expect(syncPipeline).not.toMatch(/That pass queues a first ingest for \*\*every\*\* moved bill, tracked or not/)
  })
})
