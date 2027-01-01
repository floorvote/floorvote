import { describe, it, expect } from 'vitest'
import { inventory } from '../../../src/providers/ndleg/inventory'
import {
  addNdVotes, buildNdBill, ND_STATUS, ndDocuments, ndRecordHash, ndStatus, ndTitle, toNdMasterListEntry, toNdMembers, toNdRecords, type NdAction, type NdRecord,
} from '../../../src/providers/ndleg/map'
import { vocabulary } from '../../../src/providers/ndleg/vocabulary'
import { inventoryProblems, unfedExtras } from '../../helpers/fieldInventory'
import { ndFeed, type NdFeed } from '../../helpers/ndFiles'

const ASSEMBLY = '69-2025'
function from(feed: NdFeed = ndFeed(), session = '202501'): NdRecord[] {
  const rows = toNdRecords(ASSEMBLY, session, Object.values(feed.bills.bills))
  addNdVotes(rows, feed.roll_call.roll_call)
  return rows
}
const record = (number: string, feed?: NdFeed, session?: string): NdRecord => from(feed, session).find(r => r.number === number)!

const ids = new Map<string, number>()
const id = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
const session = { session_id: 1, session_name: '69th Legislative Assembly, 2025 Regular Session', year_start: 2025, year_end: 2026 }
const members = (feed = ndFeed()) => new Map(toNdMembers(ASSEMBLY, feed.members.members).map(m => [m.id, m]))
const build = (r: NdRecord) => buildNdBill(r, 9, 'hash', session, members(), { person: id, doc: id, committee: id, rollCall: id })

describe('the North Dakota field inventory', () => {
  const feed = ndFeed()
  it.each([['bills', Object.values(feed.bills.bills)], ['roll_call', feed.roll_call.roll_call], ['members', feed.members.members]] as const)('lists every field of %s', (file, rows) => {
    expect(inventoryProblems(inventory[file], rows, file === 'bills' ? vocabulary : undefined)).toEqual([])
  })

  it('feeds every extra', () => {
    expect(unfedExtras(vocabulary, inventory.bills)).toEqual([])
  })
})

describe('a signed bill', () => {
  it('has its title, status, links, and the agency that asked for it', async () => {
    const b = await build(record('HB1123'))
    expect(b).toMatchObject({
      bill_number: 'HB1123', title: 'Fees charged by the insurance commissioner.', status: ND_STATUS.signed, status_date: '2025-03-18', bill_type: 'B', body: 'H',
      state: 'ND', state_id: 34, committee: null, pending_committee_id: 0, state_link: 'https://ndlegis.gov/assembly/69-2025/regular/bill-overview/bo1123.html',
      extras: { agency: 'Insurance Commissioner', testimony: 'https://ndlegis.gov/assembly/69-2025/regular/bill-testimony/bt1123.html' },
    })
    expect(b.description).toMatch(/^AN ACT to amend and reenact sections 26\.1-01-07/)
  })

  it('has its texts, oldest first, apart from the amendments drafted to them', async () => {
    const b = await build(record('HB1123'))
    expect(b.texts.map(t => [t.type, t.date, t.state_link.split('/').pop()])).toEqual([
      ['Introduced', '2025-01-07', '25-8124-01000.pdf'], ['First engrossment', '2025-01-17', '25-8124-02000.pdf'],
      ['Second engrossment', '2025-02-05', '25-8124-03000.pdf'], ['Enrollment', '2025-03-12', '25-8124-04000.pdf'],
    ])
    expect(new Set(b.texts.map(t => t.text_hash)).size).toBe(4)
    expect(b.amendments.map(a => [a.title, a.chamber, a.adopted, a.date])).toEqual([['Amendment 25.8124.01001', 'H', 1, '2025-01-16'], ['Amendment 25.8124.02001', 'H', 1, '2025-01-31']])
  })

  it('has each committee it was sent to', async () => {
    const b = await build(record('HB1123'))
    expect(b.referrals.map(c => [c.date, c.chamber, c.name])).toEqual([
      ['2025-01-07', 'H', 'Industry, Business and Labor'], ['2025-01-17', 'H', 'Appropriations'], ['2025-02-11', 'S', 'Industry and Business'],
    ])
  })

  it('has its hearings and committee work, with their times and rooms', async () => {
    const b = await build(record('HB1123'))
    expect(b.calendar.map(c => [c.type, c.date, c.time, c.location])).toEqual([
      ['Bill Hearing', '2025-01-08', '11:15', '327C'], ['Committee Work', '2025-01-13', '14:30', '327C'], ['Committee Work', '2025-01-30', '08:30', 'Roughrider'],
      ['Bill Hearing', '2025-02-18', '09:30', 'Fort Union'],
    ])
    expect(b.calendar[0].description).toBe('House Industry, Business and Labor bill hearing')
  })

  it('names the committee of a hearing in the history', async () => {
    const b = await build(record('HB1123'))
    expect(b.history.map(h => h.action)).toContain('Committee Hearing 11:15 (Industry, Business and Labor)')
  })

  it('has a committee for a sponsor', async () => {
    const b = await build(record('HB1123'))
    expect(b.sponsors).toEqual([expect.objectContaining({ name: 'House Industry, Business and Labor', role: 'Committee', sponsor_type_id: 1 })])
  })
})

describe('roll calls', () => {
  it('have every member\'s vote', async () => {
    const b = await build(record('SB2313'))
    expect(b.votes).toHaveLength(1)
    const [v] = b.votes
    expect(v).toMatchObject({ desc: 'Final Passage', date: '2025-02-19', chamber: 'S', yea: 7, nay: 40, absent: 0, total: 47, passed: 0 })
    const count = (text: string) => v.member_votes.filter(m => m.vote_text === text).length
    expect([count('Yea'), count('Nay'), v.member_votes.length]).toEqual([7, 40, 47])
    const sponsor = b.sponsors[0]
    expect(sponsor).toMatchObject({ name: 'Jeffery J. Magrum', first_name: 'Jeffery J.', last_name: 'Magrum', party: 'R', role: 'Sen', bio: { social: { biography: expect.stringContaining('/biography/') } } })
    expect(v.member_votes.find(m => m.people_id === sponsor.people_id)?.vote_text).toBe('Yea')
  })

  it('that name no bill go to the one whose action has their count that day', () => {
    expect(record('HB1123').votes.map(v => v.id)).toEqual(['202501H00256', '202501S00532'])
  })

  it('that name no bill go to none when two bills could be the one', () => {
    const feed = ndFeed()
    feed.bills.bills['5001'].actions.push({ ...feed.bills.bills['1123'].actions.find(a => a.description.includes('yeas 80'))! })
    expect(record('HB1123', feed).votes.map(v => v.id)).toEqual(['202501S00532'])
    expect(record('HR5001', feed).votes).toEqual([])
  })

  it('go to every bill whose action names one', () => {
    const feed = ndFeed()
    const shared = feed.roll_call.roll_call.find(r => r.id === '202501H00258')!
    for (const n of ['1123', '2313']) feed.bills.bills[n].actions[0].roll_call = { id: shared.id }
    expect(record('HB1123', feed).votes.map(v => v.id)).toContain(shared.id)
    expect(record('SB2313', feed).votes.map(v => v.id)).toContain(shared.id)
  })

  it('refuses a bill that names one the file lacks', () => {
    const feed = ndFeed()
    feed.roll_call.roll_call = feed.roll_call.roll_call.filter(r => r.id !== '202501S00532')
    expect(() => from(feed)).toThrow(/HB1123 names a roll call, 202501S00532/)
  })

  it('refuses a vote by someone who isn\'t a member', async () => {
    const feed = ndFeed()
    feed.roll_call.roll_call.find(r => r.id === '202501S00353')!.member_votes[0].member_id = 1
    await expect(build(record('SB2313', feed))).rejects.toThrow(/names a member, 1/)
  })
})

describe('status', () => {
  it.each([
    ['HB1123', ND_STATUS.signed, '2025-03-18'],
    ['HB1540', ND_STATUS.sustained, '2025-04-25'],
    ['SB2313', ND_STATUS.failedSenate, '2025-02-19'],
    ['SCR4017', ND_STATUS.adopted, '2025-04-22'],
    ['HR5001', ND_STATUS.withdrawn, '2025-01-16'],
    ['HMR7001', ND_STATUS.adopted, '2025-03-13'],
  ])('of %s', (number, status, date) => {
    expect(ndStatus(record(number))).toEqual({ status, date })
  })

  /** The status after each of a bill's first actions, without repeats. */
  const steps = (r: NdRecord) => r.actions.map((_, i) => vocabulary.statuses[ndStatus({ ...r, actions: r.actions.slice(0, i + 1) }).status].label).filter((l, i, all) => l !== all[i - 1])

  it('follows a bill through a reconsidered vote, the other chamber\'s amendments, and a veto', () => {
    expect(steps(record('HB1540'))).toEqual([
      'In First Chamber Committee', 'On First Chamber Calendar', 'Passed First Chamber', 'On First Chamber Calendar', 'In First Chamber Committee', 'On First Chamber Calendar',
      'Passed First Chamber', 'In Second Chamber Committee', 'On Second Chamber Calendar', 'In Second Chamber Committee', 'On Second Chamber Calendar',
      'Returned to First Chamber', 'Passed Both Chambers', 'Sent to Governor', 'Vetoed by Governor', 'Veto Sustained',
    ])
  })

  it('follows a resolution through a conference committee', () => {
    expect(steps(record('SCR4017')).slice(-2)).toEqual(['In Conference Committee', 'Adopted'])
  })

  const act = (category: string, text: string, chamber: 'H' | 'S' | '' = 'H'): NdAction => ({ date: '2025-04-01', time: '', text, category, chamber, version: '' })
  const after = (number: string, ...actions: NdAction[]) => ndStatus({ number, actions }).status
  const vetoed = [act('Delivered to Governor', 'Sent to Governor'), act('Vetoed by Governor', 'Vetoed by Governor')]

  it('is overridden once both chambers pass it over the veto', () => {
    const [h, s] = [act('Passed', 'Passed over veto, yeas 88 nays 0'), act('Passed', 'Passed over veto, yeas 45 nays 1', 'S')]
    expect(after('HB1463', ...vetoed, h)).toBe(ND_STATUS.vetoed)
    expect(after('HB1463', ...vetoed, h, s)).toBe(ND_STATUS.overridden)
    expect(after('HB1463', ...vetoed, h, s, act('Filed with Secretary of State', 'Filed with Secretary Of State 04/18', ''))).toBe(ND_STATUS.overridden)
  })

  it('is filed when the Governor lets a bill become law unsigned', () => {
    expect(after('HB1', act('Delivered to Governor', 'Sent to Governor'), act('Filed with Secretary of State', 'Filed', ''))).toBe(ND_STATUS.filed)
  })

  it('is voided when a court says so', () => {
    expect(after('SB2015', act('Governor signed (Item veto)', 'Signed'), act('Voided by judicial action', 'Judgment filed', ''))).toBe(ND_STATUS.voided)
  })

  it.each(['Motion to reconsider failed', 'Motion to reconsider laid on table'])('stays failed after "%s"', text => {
    expect(after('HB1514', act('Failed', 'Second reading, failed to pass, yeas 28 nays 62'), act('Reconsider', text))).toBe(ND_STATUS.failedHouse)
  })

  it('is prefiled before it has any actions', () => {
    expect(after('HB1001')).toBe(ND_STATUS.prefiled)
  })
})

describe('reading the bills', () => {
  it('keeps a special session\'s bills in that session', () => {
    expect(from(ndFeed(), '202502').map(r => r.number)).toEqual(['HB1621'])
    expect(from().map(r => r.number)).not.toContain('HB1621')
  })

  it('uses the title when there is no summary', () => {
    expect(ndTitle(record('HR5001'))).toMatch(/^A resolution urging the United States Supreme Court/)
  })

  it('leaves out the links to testimony and video before a first hearing', async () => {
    expect((await build(record('HR5001'))).extras).toEqual({ agency: null, testimony: null, video: null })
  })

  it('reads a hyphen that never breaks a line as a hyphen', () => {
    const feed = ndFeed()
    feed.bills.bills['1123'].title = 'AN ACT to amend section 26.1\u201101\u201107'
    expect(record('HB1123', feed).title).toBe('AN ACT to amend section 26.1-01-07')
  })

  it('names a printed version plainly', () => {
    expect(ndDocuments(record('SCR4017')).texts.map(t => t.name)).toEqual([
      'Introduced', 'Senate Concurrent Resolution No. 4017 with House Amendments', 'Senate Concurrent Resolution No. 4017 with Conference Committee Amendments', 'Enrollment',
    ])
  })

  it.each([
    ['has no title', (f: NdFeed) => { f.bills.bills['1123'].title = '' }, /without a number or title/],
    ['has a number it can\'t read', (f: NdFeed) => { f.bills.bills['1123'].name = 'XX 1' }, /without a number or title/],
    ['comes twice', (f: NdFeed) => { f.bills.bills.again = f.bills.bills['1123'] }, /twice/],
    ['has a date it can\'t read', (f: NdFeed) => { f.bills.bills['1123'].actions[0].date = 'soon' }, /a date this can't read/],
  ])('refuses a bill that %s', (_what, change, message) => {
    const feed = ndFeed()
    change(feed)
    expect(() => from(feed)).toThrow(message)
  })

  it('changes a bill\'s hash only when something the mapping reads changes', async () => {
    const feed = ndFeed()
    const before = await ndRecordHash(record('HB1123', feed))
    ;(feed.bills.bills['1123'] as unknown as Record<string, unknown>).last_action = 'Other'
    expect(await ndRecordHash(record('HB1123', feed))).toBe(before)
    feed.bills.bills['1123'].actions[0].description = 'Other'
    expect(await ndRecordHash(record('HB1123', feed))).not.toBe(before)
  })

  it('lists a bill as its page will show it', async () => {
    const r = record('HB1123')
    const b = await build(r)
    expect(toNdMasterListEntry(r, 9, 'hash')).toMatchObject({ number: b.bill_number, title: b.title, description: b.description, status: b.status, status_date: b.status_date, last_action: b.history.at(-1)!.action })
  })
})

describe('members', () => {
  it('are known by their page, since their ids change with each assembly', () => {
    const [m] = toNdMembers(ASSEMBLY, ndFeed().members.members.filter(r => r.name === 'Anderson, Bert'))
    expect(m).toMatchObject({ key: 'bert-anderson', name: 'Bert Anderson', chamber: 'H', party: 'R', district: '2' })
  })
})
