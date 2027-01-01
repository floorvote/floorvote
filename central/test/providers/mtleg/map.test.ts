import { describe, it, expect } from 'vitest'
import {
  billInventory, committeeInventory, committeeVoteInventory, cosponsorInventory, hearingInventory, legislatorInventory, versionInventory, voteInventory,
} from '../../../src/providers/mtleg/inventory'
import {
  MT_STATUS, buildMtBill, mtBillUrl, mtCommitteeVotes, mtFloorVotes, mtNumber, mtRecordHash, mtStatus, mtTally, mtTexts, mtWords, toHearing, toMtMasterListEntry,
  type MtAction, type MtDetail, type MtRecord,
} from '../../../src/providers/mtleg/map'
import { vocabulary } from '../../../src/providers/mtleg/vocabulary'
import { inventoryProblems, unfedExtras } from '../../helpers/fieldInventory'
import { billRow, lists, records, sample } from '../../helpers/mtlegApi'

const record = (number: string, l = lists()): MtRecord => records(l).find(r => mtNumber(r) === number)!
/** The bill's status once it had had its first `n` actions. */
const after = (r: MtRecord, name: string) => mtStatus({ type: r.type, actions: r.actions.slice(0, r.actions.findIndex(a => a.name === name) + 1) }).status

const ids = new Map<string, number>()
const id = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
const session = { session_id: 1, session_name: '2025 Regular Session', year_start: 2025, year_end: 2025 }
const build = (r: MtRecord, d: Partial<MtDetail> = {}) =>
  buildMtBill(r, { texts: [], votes: [], hearings: [], ...d }, 9, 'hash', session, { person: id, doc: id, committee: id, subject: id, rollCall: id })

describe('the Montana field inventory', () => {
  it('lists every field of the recorded rows', () => {
    expect(inventoryProblems(billInventory, sample.bills, vocabulary)).toEqual([])
    expect(inventoryProblems(cosponsorInventory, sample.cosponsors)).toEqual([])
    expect(inventoryProblems(legislatorInventory, sample.legislators)).toEqual([])
    expect(inventoryProblems(committeeInventory, sample.committees)).toEqual([])
    expect(inventoryProblems(hearingInventory, sample.hearings)).toEqual([])
    expect(inventoryProblems(voteInventory, sample.votes)).toEqual([])
    expect(inventoryProblems(committeeVoteInventory, sample.committeeVotes)).toEqual([])
    expect(inventoryProblems(versionInventory, sample.versions)).toEqual([])
  })

  it('feeds every extra', () => {
    expect(unfedExtras(vocabulary, billInventory)).toEqual([])
  })
})

describe('statuses', () => {
  it('ends each bill where the Legislature did', () => {
    expect(Object.fromEntries(records().map(r => [mtNumber(r), vocabulary.statuses[mtStatus(r).status].label]))).toEqual({
      HB135: 'Became Law', HB3: 'Became Law', SB7: 'Governor\'s Veto Process', HB65: 'Progress Stopped', HR1: 'Adopted', HJ3: 'Bill or Draft Died',
    })
  })

  it('moves to the other chamber when a bill is transmitted, and leaves a fiscal note out of it', () => {
    const r = record('SB7')
    expect(after(r, 'Fiscal Note Printed')).toBe(MT_STATUS.introduced)
    expect(after(r, 'Transmitted to House')).toBe(MT_STATUS.transmitted)
  })

  it('keeps a bill whose committee concurred moving, whatever its report is coded', () => {
    const r = record('HB3')
    const report = r.actions.findIndex(a => a.name === 'Committee Report' && a.category === 'Progress Stopped')
    expect(r.actions[report].result).toBe('BILL_NOT_CONCURRED_AS_AMENDED')
    expect(mtStatus({ type: 'HB', actions: r.actions.slice(0, report + 1) }).status).toBe(MT_STATUS.secondCommittee)
  })

  it('reads a vote on the other chamber\'s amendments as that, and not as a second first reading', () => {
    const r = record('HB3')
    for (const name of ['Returned to House with Amendments', '2nd Reading Senate Amendments', '3rd Reading Senate Amendments']) expect(after(r, name), name).toBe(MT_STATUS.secondAmendments)
  })

  it('stays as it was for a step the Legislature gives no category', () => {
    const step: MtAction = { id: 9, at: '2025-02-01T00:00:00', chamber: 'H', name: 'New Step', result: '', category: 'New Category', committee: 0 }
    expect(mtStatus({ type: 'HB', actions: [...record('SB7').actions.slice(0, 1), step] }).status).toBe(MT_STATUS.introduced)
  })
})

describe('a bill', () => {
  it('has its actions, referrals, sponsor, subjects, and chapter', async () => {
    const b = await build(record('HB135'))
    expect(b).toMatchObject({ bill_number: 'HB135', state: 'MT', status: 817, status_date: '2025-04-18', bill_type: 'B', body: 'H', current_body: 'H', committee: null, pending_committee_id: 0 })
    expect(b.referrals.map(c => [c.date, c.chamber, c.name])).toEqual([['2025-01-08', 'H', 'Business and Labor'], ['2025-02-17', 'S', 'Judiciary']])
    expect(b.sponsors).toEqual([expect.objectContaining({ name: 'Steve Fitzpatrick', party: 'R', district: '24', role: 'Rep', sponsor_type_id: 1 })])
    expect(b.subjects.map(s => s.subject_name)).toEqual(['Liability', 'Property', 'Torts'])
    expect(b.extras).toEqual({ chapter: '193', draft: 'LC0196' })
    expect(b.history[0]).toMatchObject({ date: '2025-01-08', action: 'Introduced', chamber: 'H' })
    expect(b.history.map(h => h.action)).toContain('3rd Reading: Bill Concurred')
  })

  it('has none of the drafting office\'s steps, and no outcome on a committee report', async () => {
    const said = (await build(record('HB3'))).history.map(h => h.action)
    expect(said[0]).toBe('Introduced')
    expect(said).toContain('Committee Executive Action, Finance and Claims: Bill Concurred as Amended')
    expect(said).toContain('Committee Report, Finance and Claims')
  })

  it('lists its sponsor first, then its cosponsors', async () => {
    expect((await build(record('HJ3'))).sponsors.map(s => [s.name, s.sponsor_type_id])).toEqual([['Zack Wirth', 1], ['Russ Miner', 2], ['Llew Jones', 2]])
  })

  it('says which committee it waits in', async () => {
    const r = record('SB7')
    const b = await build({ ...r, actions: r.actions.slice(0, r.actions.findIndex(a => a.chamber === 'H' && a.name === 'Hearing') + 1) })
    expect(b).toMatchObject({ status: MT_STATUS.secondCommittee, current_body: 'H', committee: { name: 'State Administration', chamber: 'H' } })
    expect(b.pending_committee_id).toBe(b.committee!.committee_id)
  })

  it('types a joint resolution apart from one chamber\'s, and links to the bill\'s page', () => {
    expect(['HB3', 'HR1', 'HJ3'].map(n => toMtMasterListEntry(record(n), 1, 'h').bill_type)).toEqual(['B', 'R', 'JR'])
    expect(mtBillUrl(record('HB135'))).toBe('https://bills.legmt.gov/#/laws/bill/2/LC0196?open_tab=sum')
  })
})

describe('texts', () => {
  it('has each printed version once, from its first file', async () => {
    const b = await build(record('HB135'), { texts: mtTexts([...sample.versions].reverse()) })
    expect(b.texts.map(t => [t.type, t.date, t.state_link])).toEqual([
      ['Introduced', '2025-01-08', 'https://api-public.legmt.gov/docs/v1/documents/getContent?documentId=270011'],
      ['Amended', '2025-01-21', 'https://api-public.legmt.gov/docs/v1/documents/getContent?documentId=273105'],
      ['Enrolled', '2025-03-28', 'https://api-public.legmt.gov/docs/v1/documents/getContent?documentId=300130'],
      ['Chaptered', '2025-04-15', 'https://api-public.legmt.gov/docs/v1/documents/getContent?documentId=310604'],
    ])
  })

  it('leaves out a file that isn\'t a printed version', () => {
    expect(mtTexts([{ ...sample.versions[0], fileName: 'HB0002_Section_B.pdf' }, { ...sample.versions[0], fileName: 'HB0135_1.docx' }])).toEqual([])
  })
})

describe('votes', () => {
  it('has the floor\'s, with each member\'s', async () => {
    const votes = mtFloorVotes(sample.votes)
    expect(votes.map(v => [v.date, v.chamber, v.desc, v.passed])).toEqual([
      ['2025-01-24', 'H', '2nd Reading: Do Pass', true], ['2025-01-27', 'H', '3rd Reading: Do Pass', true],
      ['2025-03-26', 'S', '2nd Reading: Do Concur', true], ['2025-03-27', 'S', '3rd Reading: Do Concur', true],
    ])
    const vote = (await build(record('HB135'), { votes })).votes[1]
    expect(vote).toMatchObject({ yea: 4, nay: 1, nv: 2, absent: 0, total: 7, passed: 1 })
    expect(vote.member_votes).toHaveLength(7)
  })

  it('has the committees\', with proxies counted as cast', () => {
    const votes = mtCommitteeVotes(sample.committeeVotes)
    expect(votes.map(v => [v.chamber, v.desc])).toEqual([
      ['H', 'Business and Labor: Do Pass as Amended'], ['H', 'Business and Labor: Be Amended'], ['S', 'Judiciary: Be Concurred in'],
    ])
    expect(mtTally(['YES', 'YES_BY_PROXY', 'YES_EXCUSED', 'NO', 'NO_BY_PROXY', 'NO_EXCUSED', 'NO_VOTE', 'ABSTAINED', 'EXCUSED', 'ABSENT'].map(vote => ({ vote }))))
      .toEqual({ yea: 3, nay: 3, nv: 3, absent: 1 })
  })

  it('reads a motion that failed from its outcome', () => {
    const result = (r: string) => mtFloorVotes([{ ...sample.votes[0], billStatus: { ...sample.votes[0].billStatus, result: r } }])[0].passed
    expect(['BILL_PASSED_AS_AMENDED', 'MOTION_CARRIED', 'BILL_NOT_PASSED', 'MOTION_FAILED', 'VETO_NOT_OVERRIDDEN'].map(result)).toEqual([true, true, false, false, false])
  })
})

describe('hearings', () => {
  it('are on the day they are held, and say when one is canceled', async () => {
    const mine = sample.hearings.filter(h => h.billId === billRow(sample, 'HB135').id)
    const b = await build(record('HB135'), { hearings: [toHearing(mine[0]), toHearing({ ...mine[1], status: 'CANCELED' })] })
    expect(b.calendar).toEqual([
      expect.objectContaining({ type_id: 1, date: '2025-01-16', time: '08:00', location: 'Room 172', description: 'House Business and Labor hearing', event_id: '180' }),
      expect.objectContaining({ date: '2025-03-20', description: 'Senate Judiciary hearing', cancelled: true }),
    ])
    expect(b.calendar[0]).not.toHaveProperty('cancelled')
  })
})

describe('the record', () => {
  it('is the same whatever order the rows came in', async () => {
    const again = lists()
    for (const list of Object.values(again)) list.reverse()
    for (const b of again.bills) b.draft.billStatuses.reverse()
    expect(await mtRecordHash(record('HB3', again))).toBe(await mtRecordHash(record('HB3')))
  })

  it('changes when a hearing is scheduled or moved', async () => {
    const hearing = sample.hearings.find(h => h.billId === billRow(sample, 'HB3').id)!
    const hash = (rows: any[]) => mtRecordHash(records(lists(), rows).find(r => mtNumber(r) === 'HB3')!)
    const hashes = await Promise.all([hash([]), hash([hearing]), hash([{ ...hearing, committeeMeeting: { ...hearing.committeeMeeting, location: 'Room 1' } }])])
    expect(new Set(hashes).size).toBe(3)
  })

  it('refuses a bill without a title, of another session, or naming someone the lists don\'t have', () => {
    const broken = (change: (l: ReturnType<typeof lists>) => void) => () => { const l = lists(); change(l); records(l) }
    expect(broken(l => { l.bills[0].draft.shortTitle = '' })).toThrow(/without an id, type, number, title, or status/)
    expect(broken(l => { l.bills[0].sessionId = 3 })).toThrow(/one of session 3/)
    expect(broken(l => { l.bills[0].sponsorId = 9999 })).toThrow(/legislator 9999/)
    expect(broken(l => { l.committees = [] })).toThrow(/names committee/)
  })
})

it('writes a code in words', () => {
  expect(mtWords('BILL_NOT_CONCURRED_AS_AMENDED')).toBe('Bill Not Concurred as Amended')
})
