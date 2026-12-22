import { describe, it, expect } from 'vitest'
import { fiscalNoteInventory, historyInventory, instrumentInventory } from '../../../src/providers/alison/inventory'
import {
  alActionText, alBillType, alBillUrl, alCommitteeName, alRecordHash, alReferrals, alStatus, alTitle, buildAlBill, toAlMasterListEntry, toAlRecords, type AlRecord,
} from '../../../src/providers/alison/map'
import { vocabulary } from '../../../src/providers/alison/vocabulary'
import { inventoryProblems, unfedExtras } from '../../helpers/fieldInventory'
import { instrument, lists, sample } from '../../helpers/alisonApi'

const from = (l = lists()) => toAlRecords(l.instruments, l.histories, l['fiscal-notes'])
const record = (number: string, l = lists()): AlRecord => from(l).find(r => r.number === number)!
const label = (code: number) => vocabulary.statuses[code].label

const ids = new Map<string, number>()
const id = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
const session = { session_id: 1, session_name: '2026 Regular Session', year_start: 2026, year_end: 2026 }
const build = (r: AlRecord) => buildAlBill(r, 9, 'hash', session, { person: id, doc: id, committee: id, bill: id, subject: id })

describe('the Alabama field inventory', () => {
  it('lists every field of the recorded rows', () => {
    expect(inventoryProblems(instrumentInventory, sample.instruments, vocabulary)).toEqual([])
    expect(inventoryProblems(historyInventory, sample.histories)).toEqual([])
    expect(inventoryProblems(fiscalNoteInventory, sample['fiscal-notes'])).toEqual([])
  })

  it('feeds every extra', () => {
    expect(unfedExtras(vocabulary, instrumentInventory)).toEqual([])
  })
})

describe('an enacted bill', () => {
  it('has its texts dated by the actions that made them, oldest first', async () => {
    const b = await build(record('HB2'))
    expect(b.texts.map(t => [t.type, t.date, t.state_link.split('/').pop()])).toEqual([
      ['Introduced', '2025-06-25', 'HB2-int.pdf'], ['Engrossed', '2026-02-24', 'HB2-eng.pdf'], ['Enrolled', '2026-04-01', 'HB2-enr.pdf'],
    ])
    expect(new Set(b.texts.map(t => t.text_hash)).size).toBe(3)
  })

  it('dates an engrossed text with no Engrossed action by its own house\'s passage', async () => {
    const l = lists()
    l.histories = l.histories.filter(h => h.matter !== 'Engrossed')
    expect((await build(record('HB2', l))).texts[1].date).toBe('2026-02-24')
  })

  it('has its referrals, actions, act, and no committee holding it', async () => {
    const b = await build(record('HB2'))
    expect(b).toMatchObject({ status: 725, status_date: '2026-04-07', bill_type: 'B', body: 'H', committee: null, pending_committee_id: 0, votes: [] })
    expect(b.referrals.map(c => [c.date, c.chamber, c.name])).toEqual([
      ['2026-01-13', 'H', 'State Government'], ['2026-02-25', 'S', 'County and Municipal Government'],
    ])
    expect(b.history).toHaveLength(22)
    expect(b.history.at(-1)).toMatchObject({ date: '2026-04-07', action: 'Enacted', chamber: 'H', importance: 1 })
    expect(b.extras).toMatchObject({ act: '2026-364', effective: '2026-10-01', effectiveOther: null, board: null })
    expect(b.extras!.actSummary).toMatch(/^This act /)
    expect(b.subjects.map(s => s.subject_name)).toEqual(['Government Administration'])
  })

  it('lists its sponsor first, then its cosponsors', async () => {
    const b = await build(record('HB1'))
    expect(b.sponsors.slice(0, 3).map(s => [s.name, s.sponsor_type_id, s.role])).toEqual([['Boyd (B)', 1, 'Rep'], ['Chestnut (P)', 2, 'Rep'], ['England (C)', 2, 'Rep']])
  })

  it('names its companion', async () => {
    expect((await build(record('HB227'))).sasts).toEqual([{ type_id: 1, type: 'Companion', sast_bill_number: 'SB181', sast_bill_id: id('2026RS/SB181') }])
  })
})

describe('committees', () => {
  it('names the committee and the amendment an action is about, once', () => {
    const at = { date: '2026-01-21', house: 'H' }
    const amendment = { id: 1, number: 'AB12CD-1', kind: 'AMENDMENT', url: 'https://alaleg.gov/a.pdf' }
    expect(alActionText({ ...at, matter: 'Pending Committee Action in House of Origin', committee: 'Judiciary' })).toBe('Pending Committee Action in House of Origin (Judiciary)')
    expect(alActionText({ ...at, matter: 'Reported Out of Committee House of Origin', committee: 'Judiciary', amendment })).toBe('Reported Out of Committee House of Origin (Judiciary, AB12CD-1)')
    expect(alActionText({ ...at, matter: 'Judiciary 1st Amendment Offered', committee: 'Judiciary', amendment })).toBe('Judiciary 1st Amendment Offered (AB12CD-1)')
    expect(alActionText({ ...at, matter: 'Read for the first time and referred to the House Committee on Judiciary', committee: 'Judiciary' })).toBe('Read for the first time and referred to the House Committee on Judiciary')
    expect(alActionText({ ...at, matter: 'Read for the Second Time and placed on the Calendar', committee: 'Judiciary' })).toBe('Read for the Second Time and placed on the Calendar')
  })

  it('says which one a bill waits in', async () => {
    expect((await build(record('HB1'))).committee).toMatchObject({ name: 'Fiscal Responsibility and Economic Development', chamber: 'S' })
  })

  it('takes a re-referral from the row that names the committee', () => {
    const at = (matter: string, committee?: string) => ({ date: '2026-02-01', house: 'H', matter, ...(committee ? { committee } : {}) })
    expect(alReferrals({ actions: [
      at('Received in the House and referred to the House committee on RULES'), at('Pending Committee Action in House of Origin', 'Rules'),
      at('Re-referred to Committee in House of Origin', 'Judiciary'), at('Pending Committee Action in House of Origin', 'Judiciary'),
      at('Pending Committee Action in House of Origin', 'Insurance'),
    ] }).map(c => c.name)).toEqual(['Rules', 'Judiciary', 'Insurance'])
  })

  it('writes a name in capitals as the rest are', () => {
    expect(alCommitteeName('WAYS AND MEANS EDUCATION')).toBe('Ways and Means Education')
    expect(alCommitteeName('Boards, Agencies and Commissions')).toBe('Boards, Agencies and Commissions')
  })
})

describe('amendments', () => {
  it('lists each once, and marks one adopted only when an action adopts it', async () => {
    const l = lists()
    const offered = l.histories.find(h => h.instrumentNbr === 'HB1' && h.matter === 'Tillman 1st Amendment Offered')!
    l.histories.push(
      { ...offered, id: 1, amdId: 1, amdSub: 'AAA-1', sortOrder: 20, matter: 'Smith motion to Table - Adopted Roll Call 9' },
      { ...offered, id: 2, amdId: 2, amdSub: 'BBB-1', sortOrder: 21, matter: 'Smith motion to Adopt - Lost Roll Call 10' },
    )
    const b = await build(record('HB1', l))
    expect(b.amendments.map(a => [a.title, a.adopted])).toEqual([['Amendment JP8ATFN-1', 1], ['Amendment AAA-1', 0], ['Amendment BBB-1', 0]])
  })
})

describe('statuses', () => {
  const base = record('HB1')
  const status = (over: Partial<AlRecord>) => label(alStatus({ ...base, ...over }))

  it('keeps the Legislature\'s own words', () => {
    for (const r of from()) {
      const said = instrument(lists(), r.number).currentStatus
      if (!/^Carried Over|^Passed by House/.test(said as string)) expect(label(alStatus(r)), r.number).toBe(said)
    }
  })

  it('reads one house\'s passage as the end for its resolution or a confirmation, and not for a joint resolution', () => {
    expect(label(alStatus(record('HR101')))).toBe('Adopted')
    expect(label(alStatus(record('SCF101')))).toBe('Confirmed')
    expect(status({ number: 'HJR9', type: 'R', status: 'Passed by House of Origin' })).toBe('Passed by House of Origin')
  })

  it('says which house carried a bill over', () => {
    expect(status({ status: 'Carried Over', currentHouse: 'H' })).toBe('Carried Over in House of Origin')
    expect(status({ status: 'Carried Over to Call of the Chair', currentHouse: 'S' })).toBe('Carried Over in Second House')
  })

  it('falls back to the houses that passed it for a status it hasn\'t seen', () => {
    expect(status({ status: 'In Conference Committee', passedOrigin: true, passedSecond: true })).toBe('Passed by Second House')
    expect(status({ status: 'New Step', passedOrigin: true, passedSecond: false })).toBe('Passed by House of Origin')
    expect(status({ status: 'New Step', passedOrigin: false, passedSecond: false })).toBe('Pending')
  })
})

describe('names', () => {
  it('types a joint resolution apart from one house\'s', () => {
    expect(['HB1', 'HR101', 'HJR4', 'SJR17', 'SCF101'].map(n => alBillType(record(n)).type)).toEqual(['B', 'R', 'JR', 'JR', 'CF'])
  })

  it('titles a confirmation with the nominee and describes it with the board', () => {
    const entry = toAlMasterListEntry(record('SCF101'), 1, 'h')
    expect(entry).toMatchObject({ title: 'Troy Skipworth', description: record('SCF101').extras.board })
    expect(entry.description).not.toBe('')
  })

  it('names a resolution with no title by its number', () => {
    expect(alTitle({ title: '', number: 'HR199' })).toBe('House Resolution 199')
    expect(alTitle({ title: '', number: 'SCF3' })).toBe('SCF3')
  })

  it('links to the instrument\'s page', () => {
    expect(alBillUrl(record('HB2'))).toBe('https://alaleg.gov/legislation/HB2-2026RS')
  })
})

describe('the record', () => {
  it('is the same whatever order the rows came in, and whenever they were rewritten', async () => {
    const l = lists()
    const again = lists()
    for (const list of Object.values(again)) list.reverse()
    for (const r of [...again.instruments, ...again.histories]) r.updatedAt = '2027-01-01T00:00:00.000Z'
    expect(await alRecordHash(record('HB2', again))).toBe(await alRecordHash(record('HB2', l)))
  })

  it('changes with a new action', async () => {
    const l = lists()
    l.histories.push({ ...l.histories.find(h => h.instrumentNbr === 'HB1')!, id: 5, sortOrder: 99, calendarDate: '2026-04-01', matter: 'Reported Out of Committee Second House' })
    expect(await alRecordHash(record('HB1', l))).not.toBe(await alRecordHash(record('HB1')))
  })

  it('refuses an instrument without a status, one listed twice, and instruments with no history', () => {
    const l = lists()
    instrument(l, 'HB1').currentStatus = null
    expect(() => from(l)).toThrow(/without a number, house, type, or status/)
    const twice = lists()
    twice.instruments.push(twice.instruments[0])
    expect(() => from(twice)).toThrow(/twice/)
    expect(() => from({ ...lists(), histories: [] })).toThrow(/no history/)
  })
})
