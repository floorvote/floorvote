// What a central answers for each path an instance reads, with entries on both
// sides of a demo date of 2026-03-06, for the dated-demo tests (#1137). Hearings
// may run 30 days past it, so the last day kept is 2026-04-05.

export const DEMO_DATE = '2026-03-06'
export const LAST_HEARING_DAY = '2026-04-05'

const action = (order: number, date: string, description: string) =>
  ({ description, date, chamber: 'A', classification: [], order, videoUrl: null })

const dated = (id: number, date: string | null, dateResolved: string | null, title: string) => ({
  amendmentId: id, supplementId: id, typeId: 1, type: 'Fiscal Note', adopted: false, chamber: 'A',
  date, dateResolved, dateInferred: date === null && dateResolved !== null, title, description: null,
  mime: 'text/html', url: null, stateLink: null,
})

const vote = (id: string, date: string, motionText: string) => ({
  id, motionText, date, result: 'pass', chamber: 'A', legislatorVotes: [],
  counts: [{ option: 'yes', value: 93 }, { option: 'no', value: 0 }, { option: 'not voting', value: 0 }, { option: 'absent', value: 6 }],
})

const hearing = (date: string, description: string) =>
  ({ eventHash: `h-${date}`, typeId: 1, type: 'Hearing', kind: 'hearing', date, time: '10:00', location: 'Room 412', description })

export const AMENDMENTS = [
  dated(1, '2026-03-01', '2026-03-01', 'Amendment before'),
  dated(2, '2026-03-09', '2026-03-09', 'Amendment after'),
  dated(3, null, '2026-04-01', 'Amendment after, date read from its title'),
  dated(4, null, null, 'Amendment with no date'),
]
export const SUPPLEMENTS = [
  dated(11, '2026-02-10', '2026-02-10', 'Fiscal note before'),
  dated(12, '2026-03-30', '2026-03-30', 'Fiscal note after'),
]
export const VOTES = [vote('501', '2026-02-19', 'Passage'), vote('502', '2026-03-10', 'Concurrence')]

/** `GET /bills/:id`. */
export function centralBill(billId = 'bill:9001') {
  return {
    billId, sessionId: '2200', sessionName: '2025-2026 Regular Session', sessionSlug: '2025-2026', yearStart: 2025, yearEnd: 2026,
    state: 'WI', number: 'AB131', title: 'Great Lakes shoreline protection', abstract: null,
    status: 'Enacted', statusStage: 'enacted', statusRank: 700, statusDate: '2026-05-01',
    lastAction: 'Published as Act 99', lastActionDate: '2026-05-01',
    billType: 'B', body: 'A', titleKey: null, updatedAt: '2026-05-01 12:00:00',
    stateUrl: null, legiscanUrl: null, textHash: 'hash-103', textR2Key: 'WI/9001/103.html', textStatus: 'in_r2',
    texts: [
      { docId: '101', note: 'Introduced', date: '2026-01-10', textHash: 'hash-101', links: [] },
      { docId: '102', note: 'Engrossed', date: '2026-03-06', textHash: 'hash-102', links: [] },
      { docId: '103', note: 'Enrolled', date: '2026-04-02', textHash: 'hash-103', links: [] },
    ],
    actions: [
      action(1, '2026-01-10', 'Introduced'),
      action(2, '2026-02-19', 'Read a third time and passed, Ayes 93, Noes 0'),
      action(3, '2026-03-06', 'Received from Assembly'),
      action(4, '2026-03-07', 'Read first time and referred to Joint Committee on Finance'),
      action(5, '2026-05-01', 'Published as Act 99'),
    ],
    sponsors: [{ name: 'Rep. Novak', party: 'R', role: 'Rep', primary: true, personId: '7', url: null }],
    votes: VOTES,
    relatedBills: [],
    calendar: [
      hearing('2026-02-18', 'Public hearing'),
      hearing('2026-03-11', 'Executive session'),
      hearing(LAST_HEARING_DAY, 'Hearing on the last day of the window'),
      hearing('2026-04-06', 'Hearing past the window'),
    ],
    supplements: SUPPLEMENTS,
    amendments: AMENDMENTS,
    subjects: [],
    committee: { committeeId: '31', name: 'Joint Committee on Finance', chamber: 'J' },
    referrals: [
      { date: '2026-01-15', committeeId: '30', name: 'Environment', chamber: 'A' },
      { date: '2026-03-07', committeeId: '31', name: 'Joint Committee on Finance', chamber: 'J' },
    ],
    extras: {
      providerName: 'Test Legislature',
      fields: [
        { key: 'introduced', label: 'Introduced', explainer: null, display: 'date', value: '2026-01-10' },
        { key: 'effective', label: 'Effective', explainer: null, display: 'date', value: '2026-06-01' },
        { key: 'act', label: 'Act number', explainer: null, display: 'identifier', value: 'Act 99' },
      ],
    },
  }
}

/** `GET /bills/:id/changes`. */
export const CHANGES = {
  changes: [
    { id: 'c3', billId: 9001, changeType: 'status', oldValue: 'Passed', newValue: 'Enacted', detail: null, detectedAt: '2026-05-01 14:00:00' },
    { id: 'c2', billId: 9001, changeType: 'text', oldValue: null, newValue: 'Engrossed', detail: null, detectedAt: '2026-03-06 09:00:00' },
    { id: 'c1', billId: 9001, changeType: 'status', oldValue: 'Introduced', newValue: 'Passed', detail: null, detectedAt: '2026-02-19T18:00:00.000Z' },
  ],
}

/** `POST /bills/rich-batch`. */
export const RICH_BATCH = { byId: { '9001': { amendments: AMENDMENTS, supplements: SUPPLEMENTS, votes: VOTES } } }

/** `GET /tenants/:id/upcoming-hearings`. */
export const UPCOMING_HEARINGS = ['2026-03-11', LAST_HEARING_DAY, '2026-04-06'].map(date => ({
  ...hearing(date, `Hearing ${date}`), billId: 9001, billNumber: 'AB131', billTitle: 'Great Lakes shoreline protection', state: 'WI', sessionName: '2025-2026 Regular Session',
}))

const bodyEvent = (uid: string, date: string, title: string) => ({
  uid, state: 'WI', kind: 'hearing', type: 'Hearing', date, time: '10:00', timezone: 'America/Chicago',
  committee: { committeeId: '31', name: 'Joint Committee on Finance' }, jointWith: null, location: 'Room 412', title,
  agenda: [], url: null, eventHash: `e-${uid}`, cancelled: false, bills: [], covers: [],
})

/** `GET /tenants/:id/body-events`. */
export const BODY_EVENTS = {
  capabilities: { WI: { bodyEvents: true, deadlines: false } },
  events: [
    bodyEvent('ev-before', '2026-03-02', 'Committee meeting before'),
    bodyEvent('ev-ahead', '2026-03-11', 'Committee meeting ahead'),
    bodyEvent('ev-edge', LAST_HEARING_DAY, 'Committee meeting on the last day of the window'),
    bodyEvent('ev-late', '2026-04-06', 'Committee meeting past the window'),
  ],
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/**
 * A central that answers every path an instance reads. A document is served
 * for docs 101, 102, and 103, each saying which it is.
 */
export function centralAnswer(url: string, init?: RequestInit): Response {
  const { pathname } = new URL(url)
  const path = pathname.replace(/^\/api/, '')
  const method = (init?.method ?? 'GET').toUpperCase()
  const doc = /^\/bills\/[^/]+\/text\/(\d+)$/.exec(path)
  if (doc) {
    return ['101', '102', '103'].includes(doc[1])
      ? new Response(`<p>Text of document ${doc[1]}</p>`, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      : json({ error: 'no text available' }, 404)
  }
  if (/^\/bills\/[^/]+\/text$/.test(path)) return json({ type: 'html', content: '<p>Text of document 103</p>', docId: '103', textHash: 'hash-103' })
  if (/^\/bills\/[^/]+\/changes$/.test(path)) return json(CHANGES)
  if (path === '/bills/rich-batch' && method === 'POST') return json(RICH_BATCH)
  if (path === '/bills/sessions') return json({ sessions: [{ sessionId: 2200, sessionName: '2025-2026 Regular Session', slug: '2025-2026', state: 'WI', yearStart: 2025, yearEnd: 2026 }] })
  if (path === '/bills/labels') return json({ state: 'WI', statuses: {}, hasEvents: true, capabilities: { bodyEvents: true } })
  if (/^\/tenants\/[^/]+\/upcoming-hearings$/.test(path)) return json(UPCOMING_HEARINGS)
  if (/^\/tenants\/[^/]+\/body-events$/.test(path)) return json(BODY_EVENTS)
  if (/^\/tenants\/[^/]+\/body-event-options$/.test(path)) return json({ states: [] })
  if (/^\/tenants\/current-session\/[^/]+$/.test(path)) return json({ yearStart: 2025, yearEnd: 2026, sineDie: false })
  if (/^\/bills\/[^/]+$/.test(path) && method === 'GET') return json(centralBill(decodeURIComponent(path.split('/')[2]).replace(/^legiscan:/, 'bill:')))
  return json({ ok: true })
}
