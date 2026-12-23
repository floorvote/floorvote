import { describe, it, expect } from 'vitest'
import { parseXml, type XmlNode } from '../../../src/providers/sdk'
import { rowInventory } from '../../../src/providers/waleg/inventory'
import {
  WA_STATUS, buildWaBill, toWaAgendaItem, toWaBodyEvent, toWaDocument, toWaHearing, toWaLine, toWaMasterListEntry, toWaMeeting, toWaMember, toWaRecords, toWaSponsor,
  toWaVersion, toWaVote, waHistory, waNumber, waRecordHash, waStatus, type WaRecord,
} from '../../../src/providers/waleg/map'
import { waTextPage } from '../../../src/providers/waleg/text'
import { vocabulary } from '../../../src/providers/waleg/vocabulary'
import { inventoryProblems, unfedExtras } from '../../helpers/fieldInventory'
import { parsed, siteRows, sponsorsOf, textPage } from '../../helpers/walegSite'

const rows = siteRows()
const records = toWaRecords(parsed(rows.Legislation, toWaVersion), () => ({ texts: '', hearings: '' }))
const record = (number: string): WaRecord => records.find(r => r.number === number)!
const ids = new Map<string, number>()
const id = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
const session = { session_id: 1, session_name: '2025-2026 Regular Session', year_start: 2025, year_end: 2026 }

function build(number: string) {
  const r = record(number)
  return buildWaBill(r, {
    history: parsed(rows.LegislativeStatus, toWaLine).filter(l => waNumber(l.billId) === number),
    sponsors: parsed(sponsorsOf(r.firstId), toWaSponsor),
    votes: parsed(rows.RollCall, toWaVote).filter(v => waNumber(v.billId) === number),
    hearings: parsed(rows.Hearing, toWaHearing).filter(h => h.number === number),
    documents: parsed(rows.LegislativeDocument, toWaDocument).filter(d => d.number === number),
    members: parsed(rows.Member, toWaMember).filter(m => m !== null),
  }, 9, 'hash', session, { person: id, doc: id, committee: id, rollCall: id, bill: id })
}

const LISTS = new Set(['Companion', 'Committee', 'Vote'])
/** An element as an object of its leaves, for the inventory. */
function plain(n: XmlNode): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of n.children) {
    const value = c.children.length > 0 ? plain(c) : c.text
    if (LISTS.has(c.name)) out[c.name] = [...(out[c.name] as unknown[] ?? []), value]
    else out[c.name] = value
  }
  return out
}

describe('the Washington field inventory', () => {
  it('lists every field of the recorded rows', () => {
    const all = Object.entries(rows).flatMap(([kind, list]) => list.map(r => ({ [kind]: plain(parseXml(r.trim()).root) })))
    expect(all.length).toBeGreaterThan(200)
    expect(inventoryProblems(rowInventory, all, vocabulary)).toEqual([])
  })

  it('feeds every extra', () => {
    expect(unfedExtras(vocabulary, rowInventory)).toEqual([])
  })
})

describe('a measure\'s number', () => {
  it.each([
    ['HB 1217', 'HB1217'], ['2SHB 1217', 'HB1217'], ['E2SHB 1108', 'HB1108'], ['SSB 5195', 'SB5195'], ['2ESSB 5801', 'SB5801'], ['ESSJM 8001', 'SJM8001'],
    ['SHCR 4403', 'HCR4403'], ['EHR 4600', 'HR4600'], ['SGA 9005', 'SGA9005'], ['HI IL26-638', 'HI26638'], ['SI IL26-001', 'SI26001'], ['', null], ['Bill 12', null],
  ])('reads %j as %j', (billId, number) => {
    expect(waNumber(billId)).toBe(number)
  })
})

describe('a list of versions', () => {
  it('makes one measure of them, from the one that is current', () => {
    expect(record('HB1217')).toMatchObject({
      billId: 'EHB 1217', firstId: 'HB 1217', type: 'B', introduced: '2025-01-13', status: WA_STATUS.law, statusDate: '2025-05-07', act: 'Chapter 209, Laws of 2025',
      companions: ['SB5222'], fiscal: ['State', 'Local'], lastAction: 'Effective date 5/7/2025.',
    })
    expect(record('HB1217').title).toMatch(/^Improving housing stability/)
    expect(record('HB1217').legal).toMatch(/^AN ACT Relating to improving housing stability/)
  })

  it('keeps each chamber\'s copy of an initiative apart, named by its subject', () => {
    expect(['HI26638', 'SI26638'].map(n => [record(n).title, record(n).type, record(n).sponsored])).toEqual([
      ['K-12 athletics participation', 'I', false], ['K-12 athletics participation', 'I', false],
    ])
  })

  it('names an appointment by the person', async () => {
    expect(record('SGA9005')).toMatchObject({ title: 'Gubernatorial Appointment: RICHARD, JR. E. LEIGH', status: WA_STATUS.confirmed, type: 'GA' })
  })

  it('gives a prefiled bill the day it was filed', () => {
    expect(record('HB1000')).toMatchObject({ biennium: '2027-28', status: WA_STATUS.prefiled, statusDate: '2026-12-07', introduced: '' })
  })

  it('takes the title of the version before from one that has none', () => {
    const [v] = parsed(rows.Legislation, toWaVersion).filter(x => x.billId === 'HB 1217')
    const blank = { ...v, billId: 'SHB 1217', order: 100, title: '', legal: '', active: false, status: '' }
    expect(toWaRecords([blank, { ...v, active: true }], () => ({ texts: '', hearings: '' }))[0]).toMatchObject({ billId: 'HB 1217', title: v.title })
    expect(() => toWaRecords([blank], () => ({ texts: '', hearings: '' }))).toThrow(/no title or no status/)
  })

  it('links to the bill\'s page', () => {
    expect(toWaMasterListEntry(record('HB1217'), 9, 'h')).toMatchObject({ number: 'HB1217', state_link: 'https://app.leg.wa.gov/billsummary?BillNumber=1217&Year=2025&Initiative=false', bill_type: 'B' })
    expect(toWaMasterListEntry(record('SI26638'), 9, 'h').state_link).toMatch(/BillNumber=26638&Year=2025&Initiative=true$/)
  })

  it('hashes what it keeps', async () => {
    const r = record('HB1217')
    expect(await waRecordHash({ ...r, hearings: '1|Public' })).not.toBe(await waRecordHash(r))
  })
})

describe('a status', () => {
  const at = (number: string, status: string, line = '', more: Partial<Parameters<typeof waStatus>[0]> = {}) => {
    const type = number.replace(/^[HS]|\d+$/g, '')
    return Object.entries(WA_STATUS).find(([, code]) => code === waStatus({ number, type, status, line, amendedByOther: false, veto: false, ...more }))![0]
  }
  const RETAINED = 'By resolution, reintroduced and retained in present status.'
  it.each([
    ['HB1', 'H Prefiled', 'Prefiled for introduction.', 'prefiled'],
    ['HR1', 'H Introduced', 'Introduced.', 'introduced'],
    ['SCR1', 'S Held', RETAINED, 'introduced'],
    ['HB1', 'H Approps', RETAINED, 'firstCommittee'],
    ['HB1', 'H ConsPro&Bus', 'First reading, referred to Consumer Protection & Business.', 'firstCommittee'],
    ['HB1', 'H Rules R', 'Referred to Rules 2 Review.', 'firstRules'],
    ['HB1', 'H Rules X', 'House Rules "X" file.', 'firstRules'],
    ['HB1', 'H 2nd Reading', 'Placed on second reading by Rules Committee.', 'firstFloor'],
    ['HB1', 'H Passed 3rd', 'Third reading, passed; yeas, 53; nays, 42; absent, 0; excused, 3.', 'passedFirst'],
    ['HB1', 'S Ways & Means', 'First reading, referred to Ways & Means.', 'secondCommittee'],
    ['HB1', 'S Rules 2', 'Passed to Rules Committee for second reading.', 'secondRules'],
    ['SB1', 'H 3rd Reading', 'Rules suspended. Placed on Third Reading.', 'secondFloor'],
    ['HB1', 'S Passed 3rd', 'Third reading, passed; yeas, 49; nays, 0; absent, 0; excused, 0.', 'passed'],
    ['HB1', 'S insists', 'Senate refuses to recede and insists on its position.', 'amended'],
    ['HB1', 'H Concurred', 'House concurred in Senate amendments.', 'amended'],
    ['HB1', 'H Conf appoint', 'Conference committee appointed. Representatives Berry, Doglio, Schmidt.', 'conference'],
    ['HB1', 'S Passed Conf', 'Passed final passage as recommended by conference committee; yeas, 27; nays, 20; absent, 0; excused, 1.', 'conference'],
    ['HB1', 'H Passed FP', 'Passed final passage; yeas, 94; nays, 4; absent, 0; excused, 0.', 'passed'],
    ['HB1', 'S Pres signed', 'President signed.', 'passed'],
    ['HB1', 'Del to Gov', 'Delivered to Governor.', 'delivered'],
    ['HB1', 'Gov signed', 'Governor signed.', 'signed'],
    ['HB1', 'Gov part veto', 'Governor partially vetoed.', 'signed'],
    ['HB1', 'C 1 L 27', 'Effective date 7/25/2027.', 'law'],
    ['HB1', 'S 3rd Reading', 'Third reading, failed; yeas, 20; nays, 29; absent, 0; excused, 0.', 'defeated'],
    ['HR1', 'H Adopted', 'Adopted.', 'adopted'],
    ['HCR1', 'H Adopted', 'Third reading, adopted.', 'passedFirst'],
    ['HCR1', 'S Adopted', 'Third reading, adopted.', 'passed'],
    ['SJM1', 'S Filed Sec/St', 'Filed with Secretary of State.', 'filed'],
    ['SGA1', 'S Rules', 'Passed to Rules.', 'firstRules'],
    ['SGA1', 'S Term expired', RETAINED, 'ended'],
    ['SGA1', 'Ret to Gov', 'On motion, returned to Governor.', 'returnedToGovernor'],
  ])('puts %s, "%s", at the right step', (number, status, line, step) => {
    expect(at(number, status, line)).toBe(step)
  })

  it('tells a bill the other chamber amended from one that passed as it was', () => {
    expect(at('HB1', 'S Passed 3rd', 'Third reading, passed; yeas, 42; nays, 6; absent, 0; excused, 1.', { amendedByOther: true })).toBe('amended')
  })

  it('takes a veto from its flag', () => {
    expect(at('HB1', 'Gov vetoed', '', { veto: true })).toBe('vetoed')
  })

  it('is one the vocabulary has', () => {
    expect(Object.values(WA_STATUS)).toEqual(Object.keys(vocabulary.statuses).map(Number))
  })
})

describe('a history', () => {
  const lines = parsed(rows.LegislativeStatus, toWaLine)
  it('is the current version\'s, with nothing twice that happened once', () => {
    const history = waHistory(record('HB1217'), lines)
    expect(history).toHaveLength(lines.filter(l => l.billId === 'EHB 1217').length)
    // Each chamber adopted the conference's report on the last day.
    expect(history.filter(l => l.date === '2025-04-27' && l.line === 'Conference committee report adopted.')).toHaveLength(2)
  })

  it('follows the measure from chamber to chamber, and leaves out what it can\'t tell', () => {
    const of = (number: string) => waHistory(record(number), lines).map(l => `${l.date} ${l.chamber || '-'} ${l.line.slice(0, 24)}`)
    expect(of('HB1217')).toEqual(expect.arrayContaining([
      '2025-03-10 H Third reading, passed; y', '2025-03-12 S First reading, referred ', '2025-04-10 S Third reading, passed; y', '2025-04-23 H House refuses to concur ',
      '2025-04-24 - Conference committee req', '2025-04-27 S President signed.', '2025-05-07 - Governor signed.',
    ]))
    // This one was sent back to the House at the end of the first year, and passed there again.
    expect(of('HB1923')).toEqual(expect.arrayContaining([
      '2025-03-11 S First reading, referred ', '2025-04-27 H By resolution, returned ', '2026-02-16 H Third reading, passed; y', '2026-02-18 S First reading, referred ', '2026-03-06 S Third reading, passed; y',
    ]))
  })

  it('takes a line that only another version has', () => {
    const r = { billId: 'SHB 1', number: 'HB1' }
    const l = (billId: string, line: string, date: string) => ({ billId, line, date })
    expect(waHistory(r, [l('SHB 1', 'B.', '2025-01-02'), l('HB 1', 'A.', '2025-01-01'), l('HB 1', 'B.', '2025-01-02'), l('HB 12', 'C.', '2025-01-03')]).map(x => x.line)).toEqual(['A.', 'B.'])
  })
})

describe('a bill', () => {
  it('has its sponsors once each, with party and district', async () => {
    const b = await build('HB1217')
    expect(b.sponsors.map(s => [s.name, s.party, s.district, s.role, s.sponsor_type_id])).toEqual([
      ['Emily Alvarado', 'D', '34', 'Rep', 1], ['Nicole Macri', 'D', '43', 'Rep', 2], ['Alex Ramel', 'D', '40', 'Rep', 2],
    ])
  })

  it('has every version of its text, oldest first', async () => {
    const b = await build('HB1217')
    expect(b.texts.map(t => [t.date, t.type])).toEqual([
      ['2025-01-09', 'Original'], ['2025-01-23', 'Substitute'], ['2025-02-12', 'Second Substitute'], ['2025-03-10', 'Engrossed'], ['2025-04-27', 'Passed Legislature'], ['2025-05-13', 'Session Law'],
    ])
    expect(b.texts[1]).toMatchObject({ mime: 'text/html', state_link: 'https://lawfilesext.leg.wa.gov/biennium/2025-26/Htm/Bills/House%20Bills/1217-S.htm' })
    expect(new Set(b.texts.map(t => t.text_hash)).size).toBe(6)
  })

  it('has its roll calls with each member\'s vote, and whether they carried', async () => {
    const b = await build('HB1217')
    expect(b.votes.map(v => [v.date, v.chamber, v.yea, v.nay, v.passed])).toEqual([
      ['2025-03-10', 'H', 53, 42, 1], ['2025-04-10', 'S', 23, 26, 0], ['2025-04-10', 'S', 29, 20, 1], ['2025-04-23', 'H', 48, 50, 0], ['2025-04-25', 'H', 58, 40, 1],
    ])
    expect(b.votes[0]).toMatchObject({ nv: 3, absent: 0, total: 98 })
    expect(new Set(b.votes[0].member_votes!.map(m => `${m.vote_id} ${m.vote_text}`))).toEqual(new Set(['1 Yea', '2 Nay', '3 Excused']))
    const named = new Set(b.people!.map(p => p.people_id))
    expect(b.votes.every(v => v.member_votes!.every(m => named.has(m.people_id!)))).toBe(true)
  })

  it('has its hearings, each under the agenda it was on', async () => {
    const b = await build('HB1217')
    expect(b.calendar).toHaveLength(8)
    expect(b.calendar![0]).toMatchObject({ event_id: '32398/1', type: 'Public Hearing', date: '2025-01-13', time: '13:30', description: 'House Housing public hearing', location: expect.stringContaining('House Hearing Rm') })
    expect(b.calendar![1]).toMatchObject({ event_id: '32455/2', type: 'Executive Session' })
  })

  it('has its committees, amendments, reports, companion, and law', async () => {
    const b = await build('HB1217')
    expect(b.referrals.map(r => [r.date, r.chamber, r.name])).toEqual([
      ['2025-01-13', 'H', 'Housing'], ['2025-01-24', 'H', 'Appropriations'], ['2025-02-13', 'H', 'Rules'],
      ['2025-03-12', 'S', 'Housing'], ['2025-03-27', 'S', 'Ways & Means'], ['2025-04-08', 'S', 'Rules'],
    ])
    expect(b.amendments.map(a => a.adopted).sort()).toEqual([0, 0, 1])
    expect(b.supplements.map(s => s.type)).toEqual(['Bill Report', 'Bill Report'])
    expect(b.sasts.map(s => [s.type, s.sast_bill_number])).toEqual([['Companion', 'SB5222']])
    expect(b.extras).toEqual({ act: 'Chapter 209, Laws of 2025', effective: '2025-05-07', requestedBy: null, fiscalNote: 'State and local' })
  })

  it('names the committee that has it', async () => {
    const [v] = parsed(rows.Legislation, toWaVersion).filter(x => x.billId === 'HB 1217')
    const r = toWaRecords([{ ...v, active: true, status: 'S Ways & Means', line: 'Referred to Ways & Means.' }], () => ({ texts: '', hearings: '' }))[0]
    const b = await buildWaBill(r, {
      history: parsed(rows.LegislativeStatus, toWaLine).filter(l => l.billId === 'EHB 1217' && l.date <= '2025-03-27').map(l => ({ ...l, billId: r.billId })),
      sponsors: [], votes: [], hearings: [], documents: [], members: [],
    }, 9, 'hash', session, { person: id, doc: id, committee: id, rollCall: id, bill: id })
    expect(b).toMatchObject({ status: WA_STATUS.secondCommittee, current_body: 'S', committee: { chamber: 'S', name: 'Ways & Means' } })
  })

  it('names Rules while it has the bill', async () => {
    const [v] = parsed(rows.Legislation, toWaVersion).filter(x => x.billId === 'HB 1217')
    const r = toWaRecords([{ ...v, active: true, status: 'H Rules R', line: 'By resolution, returned to House Rules Committee for third reading.' }], () => ({ texts: '', hearings: '' }))[0]
    const [line] = parsed(rows.LegislativeStatus, toWaLine)
    const b = await buildWaBill(r, {
      history: [{ ...line, billId: r.billId, date: '2026-01-12', line: 'By resolution, returned to House Rules Committee for third reading.' }],
      sponsors: [], votes: [], hearings: [], documents: [], members: [],
    }, 9, 'hash', session, { person: id, doc: id, committee: id, rollCall: id, bill: id })
    expect(b).toMatchObject({ status: WA_STATUS.firstRules, committee: { chamber: 'H', name: 'Rules' } })
  })

  it('leaves out an effective date that has exceptions', async () => {
    const r = record('HB1217')
    const history = [{ billId: 'EHB 1217', line: 'Effective date 7/27/2025*.', date: '2025-05-20' }]
    const b = await buildWaBill(r, { history, sponsors: [], votes: [], hearings: [], documents: [], members: [] }, 9, 'hash', session, { person: id, doc: id, committee: id, rollCall: id, bill: id })
    expect(b.extras!.effective).toBeNull()
  })
})

describe('a committee meeting', () => {
  const meeting = (agendaId: string) => parsed(rows.CommitteeMeeting, toWaMeeting).find(m => m.id === agendaId)!
  const items = parsed(rows.CommitteeMeetingItem, toWaAgendaItem)

  it('is an event with its agenda and the committees that share it', async () => {
    const e = await toWaBodyEvent(meeting('34329'), items.filter(i => i.billId), id)
    expect(e).toMatchObject({
      event_id: '34329', kind: 'hearing', type: 'Public Hearing', date: '2027-01-07', time: '10:00', timezone: 'America/Los_Angeles', title: 'Senate Business, Trade & Economic Development',
      joint_with: 'House State Government & Tribal Relations', location: 'Virtual', url: 'https://app.leg.wa.gov/committeeschedules/Home/Agenda/34329',
      agenda: [{ bill_number: 'HB2721' }, { bill_number: 'HB2616' }],
    })
    expect(e.committee).toMatchObject({ name: 'Business, Trade & Economic Development', chamber: 'S' })
  })

  it('calls a joint committee what it calls itself', async () => {
    const e = await toWaBodyEvent(meeting('34348'), items.filter(i => !i.billId), id)
    expect(e).toMatchObject({ title: 'Joint Committee on Employment Relations', type: 'Executive Session', kind: 'markup' })
  })

  it('says when it is cancelled, and nothing of an agenda it lacks', async () => {
    expect(await toWaBodyEvent(meeting('33490'), [], id)).toMatchObject({ cancelled: true, type: 'Committee Meeting', kind: 'meeting', agenda: [] })
  })
})

describe('a bill\'s text', () => {
  it('marks what it strikes and adds, and changes no words', () => {
    const html = waTextPage(textPage)!
    expect(html).toMatch(/\(\(<strike[^>]*>thirty<\/strike>\)\)<u[^>]*>30<\/u>/)
    expect(html).toContain('<meta charset="utf-8">')
    const words = (s: string) => s.replace(/<title>.*?<\/title>/, '').replace(/<[^>]*>/g, '').replace(/^\uFEFF/, '')
    expect(words(html)).toBe(words(textPage))
  })

  it('gives a page that has a head its encoding', () => {
    expect(waTextPage('<html lang="en"><head><title>house bill 1</title></head><body><div>AN ACT</div></body></html>')).toContain('<head><meta charset="utf-8"><title>house bill 1</title>')
  })

  it('is null for a page with none', () => {
    expect(waTextPage('<html><body><div> </div></body></html>')).toBeNull()
    expect(waTextPage('Not found')).toBeNull()
  })
})
