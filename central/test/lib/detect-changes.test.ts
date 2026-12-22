import { describe, it, expect } from 'vitest'
import { detectChanges, type BillSnapshot } from '../../src/lib/detect-changes'
import { getProvider, type CentralMeasure } from '../../src/providers'

const legiscan = getProvider('legiscan')

const baseSnapshot: BillSnapshot = {
  status: 1,
  title: 'An Act Relating to Elections',
  description: 'Relates to voter registration',
  latestHistoryCount: 3,
  textDocIds: new Set([101, 102]),
  supplementIds: new Set([201]),
  amendmentIds: new Set<number>(),
  voteIds: new Set([301]),
  sponsorKeys: new Set(['p1234']),
  sponsorDetailByKey: new Map([['p1234', 'Rep. Jane Smith (D)']]),
}

function baseBill(overrides: Partial<CentralMeasure> = {}): CentralMeasure {
  return {
    bill_id: 999,
    bill_number: 'A1',
    title: 'An Act Relating to Elections',
    description: 'Relates to voter registration',
    state: 'NJ',
    state_id: 30,
    change_hash: 'abc123',
    status: 1,
    status_date: '2026-01-01',
    bill_type: 'B',
    bill_type_id: '1',
    body: 'H',
    body_id: 1,
    current_body: 'H',
    current_body_id: 1,
    url: 'https://legiscan.com/NJ/bill/A1/2026',
    state_link: 'https://www.njleg.state.nj.us/Bills/2026/A0500/1_I1.HTM',
    pending_committee_id: 0,
    session_id: 2000,
    session: { session_id: 2000, session_name: 'NJ 2026-2027', year_start: 2026, year_end: 2027 },
    committee: null,
    referrals: [],
    progress: [],
    sponsors: [
      {
        people_id: 1234,
        name: 'Jane Smith',
        party: 'D',
        role: 'Rep.',
        role_id: 1,
        district: '5',
        sponsor_type_id: 1,
        sponsor_order: 1,
      },
    ],
    history: [
      { date: '2026-01-01', action: 'Introduced', chamber: 'H', chamber_id: 1, importance: 1 },
      { date: '2026-01-15', action: 'Referred to committee', chamber: 'H', chamber_id: 1, importance: 2 },
      { date: '2026-02-01', action: 'Committee hearing', chamber: 'H', chamber_id: 1, importance: 2 },
    ],
    sasts: [],
    subjects: [],
    votes: [
      {
        roll_call_id: 301,
        date: '2026-02-10',
        desc: 'Passed committee',
        yea: 5,
        nay: 2,
        nv: 0,
        absent: 0,
        total: 7,
        passed: 1,
        chamber: 'H',
        chamber_id: 1,
        url: 'https://legiscan.com/NJ/rollcall/2026/Y301',
        state_link: 'https://www.njleg.state.nj.us/votes/301',
      },
    ],
    texts: [
      {
        doc_id: 101,
        date: '2026-01-01',
        type: 'Introduced',
        type_id: 1,
        mime: 'text/html',
        mime_id: 1,
        url: 'https://legiscan.com/NJ/text/A1/2026',
        state_link: 'https://www.njleg.state.nj.us/Bills/2026/A0500/1_I1.HTM',
        text_size: 5000,
        text_hash: 'hash1',
        alt_bill_text: 0,
        alt_mime: '',
        alt_mime_id: 0,
        alt_state_link: '',
        alt_text_size: 0,
        alt_text_hash: '',
      },
      {
        doc_id: 102,
        date: '2026-01-20',
        type: 'Engrossed',
        type_id: 2,
        mime: 'text/html',
        mime_id: 1,
        url: 'https://legiscan.com/NJ/text/A1/2026/2',
        state_link: 'https://www.njleg.state.nj.us/Bills/2026/A0500/2_E1.HTM',
        text_size: 5200,
        text_hash: 'hash2',
        alt_bill_text: 0,
        alt_mime: '',
        alt_mime_id: 0,
        alt_state_link: '',
        alt_text_size: 0,
        alt_text_hash: '',
      },
    ],
    calendar: [],
    amendments: [],
    supplements: [
      {
        supplement_id: 201,
        date: '2026-01-10',
        type_id: 1,
        type: 'Fiscal Note',
        title: 'Fiscal Note for A1',
        description: 'Estimated cost: $1M',
        mime: 'application/pdf',
        url: 'https://legiscan.com/NJ/supplement/A1/2026',
        state_link: 'https://www.njleg.state.nj.us/Bills/2026/AR/1FN.HTM',
        supplement_size: 2000,
        supplement_hash: 'shash1',
      },
    ],
    ...overrides,
  }
}

describe('detectChanges', () => {
  it('returns empty array when nothing changed', () => {
    const changes = detectChanges(baseSnapshot, baseBill(), legiscan)
    expect(changes).toHaveLength(0)
  })

  it('detects status_change', () => {
    const changes = detectChanges(baseSnapshot, baseBill({ status: 4 }), legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('status_change')
    expect(changes[0].oldValue).toBe('Introduced')
    expect(changes[0].newValue).toBe('Passed')
  })

  it('detects title_changed', () => {
    const changes = detectChanges(baseSnapshot, baseBill({ title: 'An Act Relating to Voting Rights' }), legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('title_changed')
    expect(changes[0].oldValue).toBe('An Act Relating to Elections')
    expect(changes[0].newValue).toBe('An Act Relating to Voting Rights')
  })

  it('detects description_changed', () => {
    const changes = detectChanges(baseSnapshot, baseBill({ description: 'Relates to absentee ballots' }), legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('description_changed')
    expect(changes[0].oldValue).toBe('Relates to voter registration')
    expect(changes[0].newValue).toBe('Relates to absentee ballots')
  })

  it('detects action_added when a new history entry appears', () => {
    const billWithNewAction = baseBill({
      history: [
        { date: '2026-01-01', action: 'Introduced', chamber: 'H', chamber_id: 1, importance: 1 },
        { date: '2026-01-15', action: 'Referred to committee', chamber: 'H', chamber_id: 1, importance: 2 },
        { date: '2026-02-01', action: 'Committee hearing', chamber: 'H', chamber_id: 1, importance: 2 },
        { date: '2026-02-20', action: 'Passed committee', chamber: 'H', chamber_id: 1, importance: 1 },
      ],
    })
    const changes = detectChanges(baseSnapshot, billWithNewAction, legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('action_added')
    expect(changes[0].newValue).toBe('Passed committee')
    expect(changes[0].detail).toBe('2026-02-20')
  })

  it('carries the chamber of the new history entry on the action record', () => {
    const bill = baseBill({
      history: [
        ...baseBill().history,
        { date: '2026-02-20', action: 'Read first time', chamber: 'S', chamber_id: 2, importance: 2 },
      ],
    })
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('action_added')
    expect(changes[0].chamber).toBe('S')
  })

  it('carries a state-specific chamber code (Assembly) unchanged', () => {
    const bill = baseBill({
      history: [
        ...baseBill().history,
        { date: '2026-02-20', action: 'Referred to committee', chamber: 'A', chamber_id: 1, importance: 2 },
      ],
    })
    expect(detectChanges(baseSnapshot, bill, legiscan)[0].chamber).toBe('A')
  })

  it('with several new entries in different chambers, carries the chamber of the entry it reports', () => {
    const bill = baseBill({
      history: [
        ...baseBill().history,
        { date: '2026-02-15', action: 'Passed House', chamber: 'H', chamber_id: 1, importance: 1 },
        { date: '2026-02-20', action: 'Received in Senate', chamber: 'S', chamber_id: 2, importance: 2 },
      ],
    })
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].newValue).toBe('Received in Senate')
    expect(changes[0].chamber).toBe('S')
  })

  it('leaves the chamber off the record when the history entry has none', () => {
    const bill = baseBill({
      history: [
        ...baseBill().history,
        { date: '2026-02-20', action: 'Passed committee', chamber: '', chamber_id: 0, importance: 2 },
      ],
    })
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes[0].changeType).toBe('action_added')
    expect(changes[0].chamber ?? null).toBeNull()
  })

  it('reports only the latest action when multiple new history entries arrive simultaneously', () => {
    // snapshot has seen 3 entries
    const snapshot = { ...baseSnapshot, latestHistoryCount: 3 }
    const bill = baseBill()
    // add two new entries beyond the snapshot count
    bill.history = [
      ...bill.history, // 3 existing entries
      { date: '2026-02-15', action: 'Committee Hearing', chamber: 'H', chamber_id: 1, importance: 1 },
      { date: '2026-02-20', action: 'Passed Committee', chamber: 'H', chamber_id: 1, importance: 2 },
    ]
    const changes = detectChanges(snapshot, bill, legiscan)
    // Only one action_added record, for the latest entry
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('action_added')
    expect(changes[0].newValue).toBe('Passed Committee')
  })

  it('detects multiple change types in a single call', () => {
    const bill = baseBill({ status: 4 }) // status changed
    bill.texts = [
      ...bill.texts,
      {
        doc_id: 103,
        date: '2026-02-15',
        type: 'Enrolled',
        type_id: 3,
        mime: 'text/html',
        mime_id: 1,
        url: 'https://legiscan.com/NJ/text/A1/2026/3',
        state_link: 'https://www.njleg.state.nj.us/Bills/2026/A0500/3_P1.HTM',
        text_size: 5400,
        text_hash: 'hash3',
        alt_bill_text: 0,
        alt_mime: '',
        alt_mime_id: 0,
        alt_state_link: '',
        alt_text_size: 0,
        alt_text_hash: '',
      },
    ]
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes.length).toBeGreaterThanOrEqual(2)
    const types = changes.map(c => c.changeType)
    expect(types).toContain('status_change')
    expect(types).toContain('text_added')
  })

  it('detects text_added when a new doc_id appears', () => {
    const bill = baseBill()
    bill.texts = [
      ...bill.texts,
      {
        doc_id: 103,
        date: '2026-02-15',
        type: 'Enrolled',
        type_id: 3,
        mime: 'text/html',
        mime_id: 1,
        url: 'https://legiscan.com/NJ/text/A1/2026/3',
        state_link: 'https://www.njleg.state.nj.us/Bills/2026/A0500/3_P1.HTM',
        text_size: 5400,
        text_hash: 'hash3',
        alt_bill_text: 0,
        alt_mime: '',
        alt_mime_id: 0,
        alt_state_link: '',
        alt_text_size: 0,
        alt_text_hash: '',
      },
    ]
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('text_added')
    expect(changes[0].newValue).toBe('103')
  })

  it('detects amendment_added', () => {
    const bill = baseBill({
      amendments: [
        {
          amendment_id: 401,
          adopted: 0,
          chamber: 'H',
          date: '2026-02-10',
          title: 'Amendment 1',
          description: 'Strike section 2',
          mime: 'text/html',
          url: 'https://legiscan.com/NJ/amendment/401',
          state_link: 'https://www.njleg.state.nj.us/Bills/2026/A0500/A401.HTM',
          amendment_size: 1000,
          amendment_hash: 'ahash1',
        },
      ],
    })
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('amendment_added')
    expect(changes[0].newValue).toBe('401')
  })

  it('detects supplement_added when a new supplement_id appears', () => {
    const bill = baseBill()
    bill.supplements = [
      ...bill.supplements,
      {
        supplement_id: 202,
        date: '2026-02-05',
        type_id: 2,
        type: 'Statement',
        title: 'Statement for A1',
        description: 'Statement of purpose',
        mime: 'application/pdf',
        url: 'https://legiscan.com/NJ/supplement/A1/2026/2',
        state_link: 'https://www.njleg.state.nj.us/Bills/2026/AR/1ST.HTM',
        supplement_size: 1500,
        supplement_hash: 'shash2',
      },
    ]
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('supplement_added')
    expect(changes[0].newValue).toBe('202')
  })

  it('detects sponsor_added when a new sponsor appears', () => {
    const bill = baseBill()
    bill.sponsors = [
      ...bill.sponsors,
      {
        people_id: 5678,
        name: 'John Doe',
        party: 'R',
        role: 'Rep.',
        role_id: 1,
        district: '7',
        sponsor_type_id: 2,
        sponsor_order: 2,
      },
    ]
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('sponsor_added')
    expect(changes[0].newValue).toBe('Rep. John Doe (R)')
  })

  it('detects sponsor_removed when a sponsor disappears', () => {
    const bill = baseBill({ sponsors: [] })
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('sponsor_removed')
    expect(changes[0].oldValue).toBe('Rep. Jane Smith (D)')
  })

  it('detects vote_added when a new roll_call_id appears', () => {
    const bill = baseBill()
    bill.votes = [
      ...bill.votes,
      {
        roll_call_id: 302,
        date: '2026-02-25',
        desc: 'Passed full House',
        yea: 50,
        nay: 20,
        nv: 5,
        absent: 2,
        total: 77,
        passed: 1,
        chamber: 'H',
        chamber_id: 1,
        url: 'https://legiscan.com/NJ/rollcall/2026/Y302',
        state_link: 'https://www.njleg.state.nj.us/votes/302',
      },
    ]
    const changes = detectChanges(baseSnapshot, bill, legiscan)
    expect(changes).toHaveLength(1)
    expect(changes[0].changeType).toBe('vote_added')
    expect(changes[0].newValue).toBe('302')
  })

  it('uses name fallback for sponsor key when people_id is 0', () => {
    const snapshotWithNameKey: BillSnapshot = {
      ...baseSnapshot,
      sponsorKeys: new Set(['nJane Smith']),
      sponsorDetailByKey: new Map([['nJane Smith', 'Rep. Jane Smith (D)']]),
    }
    const bill = baseBill({
      sponsors: [
        {
          people_id: 0,
          name: 'Jane Smith',
          party: 'D',
          role: 'Rep.',
          role_id: 1,
          district: '5',
          sponsor_type_id: 1,
          sponsor_order: 1,
        },
      ],
    })
    const changes = detectChanges(snapshotWithNameKey, bill, legiscan)
    expect(changes).toHaveLength(0)
  })

  it('does not emit status_change when snapshot.status is null', () => {
    const snapshotNoStatus: BillSnapshot = { ...baseSnapshot, status: null }
    const changes = detectChanges(snapshotNoStatus, baseBill({ status: 4 }), legiscan)
    const statusChanges = changes.filter((c) => c.changeType === 'status_change')
    expect(statusChanges).toHaveLength(0)
  })
})

describe('detectChanges: action_added from the stored history count', () => {
  type Entry = CentralMeasure['history'][number]
  const entry = (date: string, action: string, chamber = 'H'): Entry => ({ date, action, chamber, chamber_id: 1, importance: 2 })
  const actionsAdded = (stored: number, history: Entry[]) =>
    detectChanges({ ...baseSnapshot, latestHistoryCount: stored }, baseBill({ history }), legiscan).filter(c => c.changeType === 'action_added')

  it('reports the same text on a new date', () => {
    const before = [entry('2026-01-10', 'Prefiled'), entry('2026-01-30', 'Read second time')]
    expect(actionsAdded(2, [...before, entry('2026-02-02', 'Read second time')]))
      .toEqual([expect.objectContaining({ newValue: 'Read second time', detail: '2026-02-02' })])
  })

  it('reports the same date and text in the other chamber', () => {
    const before = [entry('2026-03-01', 'Conference report agreed to', 'S')]
    expect(actionsAdded(1, [...before, entry('2026-03-01', 'Conference report agreed to', 'H')]))
      .toEqual([expect.objectContaining({ newValue: 'Conference report agreed to', chamber: 'H' })])
  })

  it('reports nothing for the same history, or an empty one', () => {
    const before = [entry('2026-01-10', 'Prefiled'), entry('2026-01-30', 'Read second time')]
    expect(actionsAdded(2, before)).toEqual([])
    expect(actionsAdded(1, [])).toEqual([])
  })
})
