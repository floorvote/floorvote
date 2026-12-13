import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { clearDb } from '../helpers/migrations'

// The session refreshes write each session's sequence to central's sessions
// table, and a later refresh corrects it.

vi.mock('../../src/providers/mga/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/mga/client')>('../../src/providers/mga/client')
  return { ...actual, mgaSessionExists: vi.fn() }
})
vi.mock('../../src/providers/legiscan/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/legiscan/client')>('../../src/providers/legiscan/client')
  return { ...actual, getSessionList: vi.fn(), getMasterListBySession: vi.fn().mockResolvedValue([]), getMasterListRaw: vi.fn().mockResolvedValue([]) }
})
vi.mock('../../src/lib/sync-schedule', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/sync-schedule')>('../../src/lib/sync-schedule')
  return { ...actual, getCurrentEtHour: vi.fn(() => 5) }
})
vi.stubGlobal('fetch', vi.fn())

import { refreshProviderSessions } from '../../src/cron/sync-snapshots'
import { runSync } from '../../src/cron/sync'
import { providerContext } from '../../src/lib/providerContext'
import { mga as mgaProvider } from '../../src/providers/mga'
import * as mga from '../../src/providers/mga/client'
import * as legiscan from '../../src/providers/legiscan/client'
import { nowDb } from '../../src/lib/dbTime'

const db = drizzle(env.DB, { schema })
const YEAR = Number(nowDb().slice(0, 4))
const sequences = async () => Object.fromEntries((await db.select().from(schema.sessions).all()).map(s => [s.sessionName, s.sequence]))

beforeEach(async () => {
  await clearDb()
  vi.clearAllMocks()
})

describe('a snapshot provider\'s session refresh', () => {
  it('writes each session\'s sequence', async () => {
    vi.mocked(mga.mgaSessionExists).mockImplementation(async code => [`${YEAR}RS`, `${YEAR}S1`, `${YEAR}S2`].includes(code))
    await refreshProviderSessions(mgaProvider, 'MD', providerContext(mgaProvider, env as any, db), db)
    const rows = await db.select({ tag: schema.sessions.sessionTag, sequence: schema.sessions.sequence }).from(schema.sessions).all()
    expect(Object.fromEntries(rows.map(r => [r.tag, r.sequence]))).toEqual({ [`${YEAR}RS`]: 0, [`${YEAR}S1`]: 1, [`${YEAR}S2`]: 2 })
  })
})

describe('the LegiScan session refresh', () => {
  beforeEach(async () => {
    await db.insert(schema.tenants).values({ tenantId: 'team', name: 'Team', stateCoverage: '["AZ"]', active: true })
    await db.insert(schema.keywordRegistry).values({ tenantId: 'team', keyword: 'water' })
  })

  const listed = (id: number, name: string, special = 1) =>
    ({ session_id: id, session_name: name, session_tag: name, year_start: 2010, year_end: 2010, special, state_id: 3 })

  it('writes each session\'s sequence, and corrects one a migration backfill got wrong', async () => {
    // As migration 0053 would leave a backfilled year whose ids run out of order: by id.
    await db.insert(schema.sessions).values([
      { sessionId: 100, state: 'AZ', stateId: 3, yearStart: 2010, yearEnd: 2010, special: 1, sequence: 1, sessionTitle: '2010 Eighth Special Session', sessionName: '2010 Eighth Special Session' },
      { sessionId: 101, state: 'AZ', stateId: 3, yearStart: 2010, yearEnd: 2010, special: 1, sequence: 2, sessionTitle: '2010 Seventh Special Session', sessionName: '2010 Seventh Special Session' },
    ])
    vi.mocked(legiscan.getSessionList).mockResolvedValue([
      listed(99, '2010 Regular Session', 0),
      listed(100, '2010 Eighth Special Session'),
      listed(101, '2010 Seventh Special Session'),
    ])
    await runSync(env as any, db)
    expect(await sequences()).toEqual({ '2010 Regular Session': 0, '2010 Eighth Special Session': 8, '2010 Seventh Special Session': 7 })
  })
})
