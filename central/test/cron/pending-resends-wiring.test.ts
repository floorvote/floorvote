import { describe, it, expect, vi } from 'vitest'
import { env } from 'cloudflare:test'

vi.mock('../../src/cron/pending-resends', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/cron/pending-resends')>()),
  runPendingResends: vi.fn().mockResolvedValue({ sent: 0, kept: 0 }),
}))
import worker from '../../src/index'
import { runPendingResends } from '../../src/cron/pending-resends'

describe('the hourly tick', () => {
  it('runs the pending resend job', async () => {
    const pending: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p) }, passThroughOnException: () => {} } as unknown as ExecutionContext
    await worker.scheduled({ cron: '0 * * * *', scheduledTime: Date.now(), type: 'scheduled' } as unknown as ScheduledEvent, env as never, ctx)
    await Promise.allSettled(pending)
    expect(runPendingResends).toHaveBeenCalledTimes(1)
  })

  it('does not run it on the daily engagement cron', async () => {
    vi.mocked(runPendingResends).mockClear()
    const pending: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p) }, passThroughOnException: () => {} } as unknown as ExecutionContext
    await worker.scheduled({ cron: '15 6 * * *', scheduledTime: Date.now(), type: 'scheduled' } as unknown as ScheduledEvent, env as never, ctx)
    await Promise.allSettled(pending)
    expect(runPendingResends).not.toHaveBeenCalled()
  })
})
