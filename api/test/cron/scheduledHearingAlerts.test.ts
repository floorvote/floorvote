import { describe, it, expect, vi, beforeEach } from 'vitest'
import { env, createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test'
import { clearDb, seedUser, seedSession, seedBill, seedCalendarEvent } from '../helpers'
import { getDb } from '../../src/db/client'
import { feedEvents } from '../../src/db/schema'
import { mail, resetMail } from '../mail'

// The hourly scheduled run sends short-notice hearing alerts (#1074), and a
// demo's never does. The other hourly jobs are stubbed out so the only email is
// the alert.
vi.mock('../../src/lib/email', async (importOriginal) =>
  (await import('../mail')).withFakeSender(await importOriginal<typeof import('../../src/lib/email')>()))
vi.mock('../../src/lib/healStalledAi', () => ({
  healStalledAiBills: vi.fn(async () => ({ queued: 0, cappedOut: 0, remaining: 0 })),
  HEAL_MAX_ATTEMPTS: 5,
}))
vi.mock('../../src/lib/emailHealthJob', () => ({ runEmailHealth: vi.fn(async () => 'none') }))
vi.mock('../../src/lib/inviteBounces', () => ({ runInviteBounceCheck: vi.fn(async () => []) }))
vi.mock('../../src/lib/inviteBounceEmail', () => ({ notifyInviteBounces: vi.fn(async () => {}) }))
vi.mock('../../src/lib/bodyEvents', () => ({ syncBodyEvents: vi.fn(async () => null) }))
vi.mock('../../src/lib/legislativeSessions', () => ({ syncLegislativeSessions: vi.fn(async () => ({ states: 0, sessions: 0 })) }))
vi.mock('../../src/lib/demoReset', () => ({ runDemoReset: vi.fn(async () => {}) }))

import worker from '../../src/index'

// Tuesday, December 1, 2026, 3 p.m. in DC.
const NOW = Date.parse('2026-12-01T20:00:00Z')

async function runHourly(e: object = env) {
  const ctx = createExecutionContext()
  const controller = createScheduledController({ cron: '0 * * * *', scheduledTime: NOW })
  await worker.scheduled(controller as unknown as ScheduledEvent, e as never, ctx)
  await waitOnExecutionContext(ctx)
}

beforeEach(async () => {
  await clearDb()
  resetMail()
  await seedSession(await seedUser({ email: 'on@example.test' }))
  const bill = await seedBill({ billNumber: 'SB 12', state: 'DC', priority: 'high' })
  const h = { date: '2026-12-02', time: '09:00:00', location: 'Room 412', description: 'Committee on Housing' }
  await seedCalendarEvent(bill, { kind: 'hearing', ...h })
  await getDb(env.DB).insert(feedEvents).values({
    id: crypto.randomUUID(), type: 'hearing_added', billId: bill, userId: 'system',
    metadata: JSON.stringify(h), createdAt: '2026-12-01 19:30:00',
  })
})

describe('the hourly run', () => {
  it('sends short-notice hearing alerts', async () => {
    await runHourly()
    expect(mail.sent().map(m => m.subject)).toEqual(['Hearing tomorrow: SB 12'])
  })

  it('sends none on a demo, though the same instance would otherwise', async () => {
    await runHourly({ ...env, DEMO_MODE: 'true' })
    expect(mail.sent()).toEqual([])
    await runHourly()
    expect(mail.sent()).toHaveLength(1)
  })
})
