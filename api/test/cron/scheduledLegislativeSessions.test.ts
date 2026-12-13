import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { env, createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test'
import { clearDb } from '../helpers'
import { getDb } from '../../src/db/client'
import { legislativeSessions } from '../../src/db/schema'

// The hourly run refreshes the instance's copy of central's session order
// (#1207), and a demo's never does. The other hourly jobs are stubbed out so the
// only central call is the one under test.
vi.mock('../../src/lib/healStalledAi', () => ({
  healStalledAiBills: vi.fn(async () => ({ queued: 0, cappedOut: 0, remaining: 0 })),
  HEAL_MAX_ATTEMPTS: 5,
}))
vi.mock('../../src/lib/emailHealthJob', () => ({ runEmailHealth: vi.fn(async () => 'none') }))
vi.mock('../../src/lib/inviteBounces', () => ({ runInviteBounceCheck: vi.fn(async () => []) }))
vi.mock('../../src/lib/inviteBounceEmail', () => ({ notifyInviteBounces: vi.fn(async () => {}) }))
vi.mock('../../src/lib/bodyEvents', () => ({ syncBodyEvents: vi.fn(async () => null) }))
vi.mock('../../src/lib/hearingAlerts', () => ({ runHearingAlerts: vi.fn(async () => {}) }))
vi.mock('../../src/lib/demoReset', () => ({ runDemoReset: vi.fn(async () => {}) }))

import worker from '../../src/index'

const NOW = Date.parse('2026-12-01T20:00:00Z')
const answer = { states: { RI: [
  { sessionId: 702, name: '2027 Regular Session', yearStart: 2027, yearEnd: 2027, special: false, sequence: 0, sineDie: false, current: true },
  { sessionId: 701, name: '2026 Regular Session', yearStart: 2026, yearEnd: 2026, special: false, sequence: 0, sineDie: true, current: false },
] } }

let central: { status?: number }
const fetchMock = vi.fn()

async function runHourly(e: object = env, cron = '0 * * * *') {
  const ctx = createExecutionContext()
  const controller = createScheduledController({ cron, scheduledTime: NOW })
  await worker.scheduled(controller as unknown as ScheduledEvent, e as never, ctx)
  await waitOnExecutionContext(ctx)
}
const rows = () => getDb(env.DB).select().from(legislativeSessions).all()

beforeEach(async () => {
  await clearDb()
  central = {}
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).endsWith('/tenants/bpc-test/sessions')) {
      return central.status ? new Response('down', { status: central.status }) : new Response(JSON.stringify(answer))
    }
    return new Response('{}')
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('the hourly run', () => {
  it('copies central\'s session order', async () => {
    await runHourly()
    expect((await rows()).map(r => [r.state, r.sessionId, r.position, r.current]).sort()).toEqual([['RI', '701', 1, false], ['RI', '702', 0, true]])
  })

  it('keeps the last copy, and still finishes, when central is down', async () => {
    await runHourly()
    central.status = 503
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await runHourly()
    expect(await rows()).toHaveLength(2)
    expect(err.mock.calls.map(c => String(c[0])).join('\n')).toMatch(/legislative-sessions/)
  })

  it('leaves the instance with no copy, and the list sorting as before, when central has never answered', async () => {
    central.status = 503
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await runHourly()
    expect(await rows()).toEqual([])
  })

  it('does not run on the daily digest cron', async () => {
    const digest = vi.fn()
    await runHourly(env, '0 11 * * *').catch(digest)
    expect(fetchMock.mock.calls.some(c => String(c[0]).endsWith('/sessions'))).toBe(false)
  })

  it('does not run on a demo, which has no central to ask', async () => {
    await runHourly({ ...env, DEMO_MODE: 'true' })
    expect(fetchMock.mock.calls.some(c => String(c[0]).endsWith('/sessions'))).toBe(false)
    expect(await rows()).toEqual([])
  })
})
