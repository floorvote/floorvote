import { describe, it, expect, vi, beforeEach } from 'vitest'

// Each provider gives every session it lists a sequence: its number among the
// state's specials for its year, and 0 for a regular session.

vi.mock('../../src/providers/lis/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/lis/client')>('../../src/providers/lis/client')
  return { ...actual, lisSessionExists: vi.fn() }
})
vi.mock('../../src/providers/mga/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/mga/client')>('../../src/providers/mga/client')
  return { ...actual, mgaSessionExists: vi.fn() }
})
vi.mock('../../src/providers/lims/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/lims/client')>('../../src/providers/lims/client')
  return { ...actual, getCouncilPeriods: vi.fn() }
})
vi.mock('../../src/providers/legiscan/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/legiscan/client')>('../../src/providers/legiscan/client')
  return { ...actual, getSessionList: vi.fn() }
})

import { lis } from '../../src/providers/lis'
import { mga } from '../../src/providers/mga'
import { lims } from '../../src/providers/lims'
import { govinfo } from '../../src/providers/govinfo'
import { legiscan } from '../../src/providers/legiscan'
import * as lisClient from '../../src/providers/lis/client'
import * as mgaClient from '../../src/providers/mga/client'
import * as limsClient from '../../src/providers/lims/client'
import * as legiscanClient from '../../src/providers/legiscan/client'
import type { LegiscanSession } from '../../src/providers/legiscan/client'

const ctx = (today = '2026-06-01') => ({
  today,
  env: { LIMS_API_KEY: 'test-key', LEGISCAN_API_KEY: 'test-key' },
  logCall: () => {},
  ids: async (_kind: string, keys: readonly string[]) => new Map(keys.map((k, i) => [k, 5000 + i])),
}) as any

const byTag = (sessions: { session_tag?: string; sequence?: number }[]) =>
  Object.fromEntries(sessions.map(s => [s.session_tag, s.sequence]))

beforeEach(() => vi.clearAllMocks())

describe('Virginia (LIS) session sequence', () => {
  it('takes a special\'s sequence from the session code\'s last digit, and gives the regular session 0', async () => {
    vi.mocked(lisClient.lisSessionExists).mockImplementation(async code => ['20261', '20262', '20263', '20271'].includes(code))
    expect(byTag(await lis.listSessions('VA', ctx()))).toEqual({ 20261: 0, 20262: 2, 20263: 3, 20271: 0 })
  })
})

describe('Maryland (MGA) session sequence', () => {
  it('takes a special\'s sequence from the number after S, and gives the regular session 0', async () => {
    vi.mocked(mgaClient.mgaSessionExists).mockImplementation(async code => ['2026RS', '2026S1', '2026S2', '2027RS'].includes(code))
    expect(byTag(await mga.listSessions('MD', ctx()))).toEqual({ '2026RS': 0, '2026S1': 1, '2026S2': 2, '2027RS': 0 })
  })
})

describe('DC (LIMS) and Congress (GovInfo) session sequence', () => {
  it('gives a Council Period 0', async () => {
    vi.mocked(limsClient.getCouncilPeriods).mockResolvedValue([
      { councilPeriodId: 26, councilPeriod: '26 (2025-26)', startDate: '2025-01-02T00:00:00', endDate: '2026-12-31T00:00:00' },
      { councilPeriodId: 25, councilPeriod: '25 (2023-24)', startDate: '2023-01-02T00:00:00', endDate: '2024-12-31T00:00:00' },
    ])
    const listed = await lims.listSessions('DC', ctx('2025-06-01'))
    expect(listed.length).toBe(2)
    expect(listed.map(s => s.sequence)).toEqual([0, 0])
  })

  it('gives a Congress 0', async () => {
    const listed = await govinfo.listSessions('US', ctx())
    expect(listed.map(s => s.sequence)).toEqual([0])
  })
})

describe('LegiScan session sequence', () => {
  const session = (id: number, name: string, year: number, special = 1, end = year): LegiscanSession =>
    ({ session_id: id, session_name: name, session_tag: name, year_start: year, year_end: end, special, state_id: 3 })
  const listedFrom = async (sessions: LegiscanSession[]) => {
    vi.mocked(legiscanClient.getSessionList).mockResolvedValue(sessions)
    return byTag(await legiscan.listSessions('AZ', ctx()))
  }

  it('gives a regular session 0', async () => {
    expect(await listedFrom([session(2100, '2025-2026 Regular Session', 2025, 0, 2026)])).toEqual({ '2025-2026 Regular Session': 0 })
  })

  it.each([
    ['2026 1st Special Session', 1],
    ['2026 2nd Special Session', 2],
    ['2026 3rd Special Session', 3],
    ['2026 Fourth Special Session', 4],
    ['Ninth Special Session', 9],
    ['2026 Twenty-First Special Session', 21],
    ['34th Special Session', 34],
    ['2026 First Extraordinary Session', 1],
    ['2024 Special Session I', 1],
    ['2024 Special Session III', 3],
    ['2024 Special Session 2', 2],
    // A legislature's own number is not the special's.
    ['Fifty-seventh Legislature - Second Special Session', 2],
    ['57th Legislature 3rd Special Session', 3],
  ])('reads "%s" as sequence %i', async (name, sequence) => {
    expect(await listedFrom([session(3000, name, 2026)])).toEqual({ [name]: sequence })
  })

  it.each([
    ['Special Session XII', 12],
    ['87th Legislature 2nd Called Session', 2],
    ['2023 Called Session 3', 3],
  ])('reads "%s" as sequence %i', async (name, sequence) => {
    expect(await listedFrom([session(3000, name, 2026)])).toEqual({ [name]: sequence })
  })

  it.each([
    'Special Session 2021',
    '2022 Special Session C',
    '2024 Special Session Civil',
    '2024 Special Session XXI',
  ])('reads no ordinal in "%s", so falls to id order', async name => {
    expect(await listedFrom([session(3001, name, 2026), session(3000, '2026 Special Session', 2026)])).toEqual({ [name]: 2, '2026 Special Session': 1 })
  })

  it('with no ordinal in the name, orders the year\'s specials by session id', async () => {
    expect(await listedFrom([
      session(3002, '2026 Special Session', 2026),
      session(3001, '2026 Budget Special Session', 2026),
      session(2999, '2025 Special Session', 2025),
      session(2990, '2025-2026 Regular Session', 2025, 0, 2026),
    ])).toEqual({ '2026 Special Session': 2, '2026 Budget Special Session': 1, '2025 Special Session': 1, '2025-2026 Regular Session': 0 })
  })

  it('reads a backfilled year whose ids run out of order by its names', async () => {
    // One state's 2010 specials were created eighth, ninth, seventh, sixth.
    const names = ['2010 Eighth Special Session', '2010 Ninth Special Session', '2010 Seventh Special Session', '2010 Sixth Special Session']
    expect(await listedFrom(names.map((n, i) => session(100 + i, n, 2010)))).toEqual({
      '2010 Eighth Special Session': 8, '2010 Ninth Special Session': 9, '2010 Seventh Special Session': 7, '2010 Sixth Special Session': 6,
    })
  })

  it('keeps the rest of the session as LegiScan listed it', async () => {
    vi.mocked(legiscanClient.getSessionList).mockResolvedValue([{ ...session(3000, '2026 1st Special Session', 2026), sine_die: 1, prior: 1 }])
    expect(await legiscan.listSessions('AZ', ctx())).toEqual([expect.objectContaining({
      session_id: 3000, session_name: '2026 1st Special Session', year_start: 2026, year_end: 2026, special: 1, sine_die: 1, prior: 1, state_id: 3, sequence: 1,
    })])
  })
})
