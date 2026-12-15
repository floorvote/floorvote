import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb } from '../helpers/migrations'
import { runAnomalyWatch } from '../../src/lib/anomalyWatch'
import { pruneCallLogs } from '../../src/lib/pruneCallLogs'
import worker from '../../src/index'

// The retention job rides central's hourly cron, once a day with the other daily
// jobs, and as its own job: if it fails, the rest of that cron still runs.

vi.mock('../../src/lib/pruneCallLogs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/pruneCallLogs')>()),
  pruneCallLogs: vi.fn(async () => ({ apiCallLog: 0, sessionSyncLog: 0 })),
}))
vi.mock('../../src/lib/anomalyWatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/anomalyWatch')>()),
  runAnomalyWatch: vi.fn(async () => {}),
}))
const prune = vi.mocked(pruneCallLogs)
const anomalyWatch = vi.mocked(runAnomalyWatch)

async function tick(isoUtc: string) {
  vi.setSystemTime(new Date(isoUtc))
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p) }, passThroughOnException() {} } as unknown as ExecutionContext
  await worker.scheduled!({ cron: '0 * * * *', scheduledTime: Date.now() } as ScheduledController, { ...env, ALERT_EMAILS: '' } as any, ctx)
  await Promise.all(pending)
}

beforeEach(async () => {
  await clearDb()
  prune.mockReset()
  anomalyWatch.mockReset()
  anomalyWatch.mockImplementation(async () => ({}) as any)
  prune.mockImplementation(async () => ({ apiCallLog: 0, sessionSyncLog: 0 }))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('scheduled: call-log retention', () => {
  it('prunes the call logs on the daily tick', async () => {
    await tick('2026-10-14T06:00:00Z')
    expect(prune).toHaveBeenCalledTimes(1)
  })

  it('does not prune on the other hours', async () => {
    for (const h of ['00', '05', '07', '12', '23']) await tick(`2026-10-14T${h}:00:00Z`)
    expect(prune).not.toHaveBeenCalled()
  })

  it('still runs the rest of the daily jobs when the prune fails', async () => {
    prune.mockRejectedValue(new Error('D1 is down'))
    await tick('2026-10-14T06:00:00Z')
    expect(prune).toHaveBeenCalledTimes(1)
    // The anomaly watch is another daily job: it still ran.
    expect(anomalyWatch).toHaveBeenCalledTimes(1)
  })

  it('does not let a failing sibling daily job stop the prune', async () => {
    anomalyWatch.mockRejectedValueOnce(new Error('analytics API down'))
    await tick('2026-10-14T06:00:00Z')
    expect(anomalyWatch).toHaveBeenCalledTimes(1)
    expect(prune).toHaveBeenCalledTimes(1)
  })
})
