import { describe, it, expect } from 'vitest'
import { parseCsv, type CtFile } from '../../../src/providers/cga/client'
import { inventory } from '../../../src/providers/cga/inventory'
import {
  buildCtBill, ctActionText, ctChamber, ctRecordHash, ctStatus, ctTitle, mergeMembers, toCtMasterListEntry, toCtMembers, toCtRecords, type CtAction, type CtRecord,
} from '../../../src/providers/cga/map'
import { vocabulary } from '../../../src/providers/cga/vocabulary'
import { inventoryProblems, unfedExtras } from '../../helpers/fieldInventory'
import { ctFiles, toCsv, type CtFiles } from '../../helpers/cgaFiles'

const from = (files: CtFiles = ctFiles()) => toCtRecords('2026', files, mergeMembers([], toCtMembers(files.LegislatorDatabase), '2026-02-04'))
const record = (number: string, files?: CtFiles): CtRecord => from(files).find(r => r.number === number)!
const label = (code: number) => vocabulary.statuses[code].label

const ids = new Map<string, number>()
const id = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
const session = { session_id: 1, session_name: '2026 Regular Session', year_start: 2026, year_end: 2026 }
const build = (r: CtRecord) => buildCtBill(r, 9, 'hash', session, { person: id, doc: id, committee: id, subject: id })
const file = (url: string) => url.split('/').pop()

describe('the Connecticut field inventory', () => {
  it.each(Object.keys(inventory) as CtFile[])('lists every column of %s', name => {
    expect(inventoryProblems(inventory[name], ctFiles()[name], name === 'bill_info' ? vocabulary : undefined)).toEqual([])
  })

  it('feeds every extra', () => {
    expect(unfedExtras(vocabulary, inventory.bill_info)).toEqual([])
  })
})

describe('reading a file', () => {
  it('reads quotes, commas, and line breaks inside a value', () => {
    expect(parseCsv('\uFEFF"a","b"\r\n"x, ""y""","1\r\n2"\r\n"",\r\n', 'f')).toEqual([['a', 'b'], ['x, "y"', '1\r\n2'], ['', '']])
  })

  it('reads back what the General Assembly wrote', () => {
    const { bill_info } = ctFiles()
    const [header, ...rows] = parseCsv(toCsv(bill_info), 'bill_info')
    expect(rows.map(r => Object.fromEntries(header.map((h, i) => [h, r[i]])))).toEqual(bill_info)
  })

  it.each([['ends mid-line', '"a","b"\r\n"1","2'], ['has a stray quote', '"a"\r\n"1"2"\r\n']])('refuses one that %s', (_what, csv) => {
    expect(() => parseCsv(csv, 'f')).toThrow(/Connecticut's f/)
  })
})

describe('a signed bill', () => {
  it('has its texts, dated by the actions that made them, and the act', async () => {
    const b = await build(record('HB05381'))
    expect(b.texts.map(t => [t.type, t.date, t.state_link])).toEqual([
      ['Introduced', '2026-02-26', 'https://www.cga.ct.gov/2026/TOB/H/PDF/2026HB-05381-R00-HB.PDF'],
      ['Appropriations: Joint Favorable Substitute', '2026-04-01', 'https://www.cga.ct.gov/2026/TOB/H/PDF/2026HB-05381-R01-HB.PDF'],
      ['Public Act', '2026-05-14', 'https://www.cga.ct.gov/2026/ACT/PA/PDF/2026PA-00057-R00HB-05381-PA.PDF'],
    ])
    expect(new Set(b.texts.map(t => t.text_hash)).size).toBe(3)
  })

  it('has its fiscal notes, analyses, and amendments', async () => {
    const b = await build(record('HB05381'))
    expect(b.supplements.map(s => [s.title, s.date, file(s.state_link)])).toEqual([
      ['Fiscal Note, File 637', '2026-04-15', '2026HB-05381-R000637-FN.PDF'], ['Analysis, File 637', '2026-04-15', '2026HB-05381-R000637-BA.PDF'],
      ['Fiscal Note, File 744', '2026-04-29', '2026HB-05381-R010744-FN.PDF'], ['Analysis, File 744', '2026-04-29', '2026HB-05381-R010744-BA.PDF'],
    ])
    expect(b.amendments.map(a => [a.title, a.description, a.adopted, a.date, file(a.state_link)])).toEqual([
      ['House Amendment Schedule A', 'LCO 4913', 1, '2026-04-28', '2026HB-05381-R00HA-AMD.pdf'],
    ])
  })

  it('has its status, committee, hearing, subjects, and act number', async () => {
    const b = await build(record('HB05381'))
    expect(b).toMatchObject({ status: 1212, status_date: '2026-05-19', bill_type: 'B', body: 'H', committee: null, pending_committee_id: 0, votes: [], extras: { act: 'Public Act 26-57', lco: '1747' } })
    expect(b.referrals.map(c => [c.date, c.name])).toEqual([['2026-02-27', 'Appropriations']])
    expect(b.calendar.map(c => [c.date, c.type, c.description])).toEqual([['2026-03-12', 'Public hearing', 'Appropriations public hearing']])
    expect(b.subjects.length).toBeGreaterThan(0)
  })

  it('has a special act\'s own link and number', async () => {
    const b = await build(record('HB05155'))
    expect(b.extras).toMatchObject({ act: 'Special Act 26-10' })
    expect(b.texts.at(-1)).toMatchObject({ type: 'Special Act', date: '2026-05-20', state_link: 'https://www.cga.ct.gov/2026/ACT/SA/PDF/2026SA-00010-R00HB-05155-SA.PDF' })
  })
})

describe('texts', () => {
  it('dates a committee\'s own draft by the day it was drafted', async () => {
    expect((await build(record('HB05109'))).texts.map(t => [t.type, t.date])).toEqual([
      ['Introduced', record('HB05109').filed], ['Committee Bill', '2026-03-02'], ['Finance, Revenue and Bonding: Joint Favorable Substitute', '2026-03-30'],
    ])
  })

  it('dates each committee\'s version by its own vote', async () => {
    expect((await build(record('SB00263'))).texts.map(t => [t.type, t.date])).toEqual([
      ['Introduced', '2026-02-18'], ['Children: Joint Favorable Change of Reference', '2026-03-03'], ['Appropriations: Joint Favorable', '2026-04-01'],
    ])
  })
})

describe('sponsors', () => {
  it('names a committee, then the legislators in order, by seat', async () => {
    const b = await build(record('HB05381'))
    expect(b.sponsors[0]).toMatchObject({ name: 'Appropriations Committee', role: 'Joint Committee', role_id: 3, sponsor_type_id: 1, party: '' })
    expect(b.sponsors.slice(1).every(s => s.sponsor_type_id === 2 && s.party !== '' && /^[HS]D-\d{3}$/.test(s.district!))).toBe(true)
    expect(b.sponsors.find(s => s.district === 'SD-035')).toMatchObject({ role: 'Sen', role_id: 2 })
  })

  it('names the Governor', async () => {
    expect((await build(record('HB05030'))).sponsors[0]).toMatchObject({ name: 'Governor', role: 'Governor', sponsor_type_id: 1 })
  })

  it('keeps nothing of a legislator but name, party, seat, and page', () => {
    const [row] = ctFiles().LegislatorDatabase
    const [m] = toCtMembers([{ ...row, 'home street address': '1 Example St', 'home phone': '555-0100', 'email': 'a@example.com' }])
    expect(Object.keys(m).sort()).toEqual(['first', 'last', 'name', 'party', 'seat', 'url'])
    expect(JSON.stringify(m)).not.toMatch(/Example|555|@/)
  })

  it('keeps a bill with the member who held the seat when it was filed', () => {
    const at = (seat: string, last: string) => ({ seat, first: 'A', last, name: `A ${last}`, party: 'D', url: '' })
    const first = mergeMembers([], [at('039', 'Old'), at('S35', 'Stays')], '2026-02-04')
    const later = mergeMembers(first, [at('039', 'New'), at('S35', 'Stays')], '2026-03-15')
    expect(later.map(m => [m.seat, m.last, m.since])).toEqual([['039', 'Old', '2026-02-04'], ['S35', 'Stays', '2026-02-04'], ['039', 'New', '2026-03-15']])
    const files = ctFiles()
    const sponsor = (filed: string) => {
      for (const r of files.bill_info) if (r.bill_num === 'HB05381') r.filed_date = `${filed} 00:00:00`
      return toCtRecords('2026', files, later).find(r => r.number === 'HB05381')!.sponsors.find(s => s.code === '039')!.last
    }
    // The first list covers bills filed before it was read.
    expect([sponsor('2026-01-10'), sponsor('2026-02-26'), sponsor('2026-03-20')]).toEqual(['Old', 'Old', 'New'])
  })

  it('replaces the members when a new legislature\'s list arrives', () => {
    const term = (last: string) => Array.from({ length: 20 }, (_, i) => ({ seat: String(i + 1).padStart(3, '0'), first: 'A', last: `${last}${i}`, name: '', party: 'R', url: '' }))
    const kept = mergeMembers([], term('Old'), '2027-01-05')
    expect(mergeMembers(kept, term('New'), '2027-01-08').map(m => [m.last, m.since])).toEqual(term('New').map(m => [m.last, '']))
  })
})

describe('statuses', () => {
  it('reads each measure\'s from its actions', () => {
    expect(Object.fromEntries(from().map(r => [r.number, [label(ctStatus(r).status), ctStatus(r).date]]))).toEqual({
      HB05030: ['Reported from committee', '2026-04-20'],
      HB05109: ['Reported from committee', '2026-04-20'],
      // The Senate passed it, then reconsidered.
      HB05125: ['Passed the House', '2026-05-05'],
      HB05155: ['Signed by the Governor', '2026-06-04'],
      HB05354: ['Signed by the Governor', '2026-06-02'],
      HB05381: ['Signed by the Governor', '2026-05-19'],
      HJ00001: ['Adopted', '2026-04-08'],
      HR00013: ['Adopted', '2026-05-05'],
      SB00263: ['Reported from committee', '2026-04-13'],
    })
  })

  it('follows a bill through the second chamber\'s amendment', () => {
    const r = record('HB05354')
    const steps = r.actions.map((_, i) => label(ctStatus({ ...r, actions: r.actions.slice(0, i + 1) }).status))
    expect(steps.filter((s, i) => s !== steps[i - 1])).toEqual([
      'In committee', 'Reported from committee', 'In committee', 'Reported from committee', 'Passed the House', 'Awaiting concurrence', 'Passed both chambers',
      'Sent to the Governor', 'Signed by the Governor',
    ])
  })

  it('says which committee a bill waits in', async () => {
    const r = record('SB00263')
    const b = await build({ ...r, actions: r.actions.slice(0, 7) })
    expect(b.status).toBe(1202)
    expect(b.committee?.name).toBe('Appropriations')
  })
})

describe('actions', () => {
  const at = (code: string, qual1 = '', qual2 = ''): CtAction => ({ date: '2026-03-01', code, qual1, qual2 })
  const r = { committees: { JUD: 'Judiciary Committee' } }

  it.each([
    [at('REF. TO JOINT COMM. ON', 'JUD'), 'Referred to Joint Committee on Judiciary'],
    [at('FAV. RPT., TAB. FOR CAL., SEN.'), 'Favorable Report, Tabled for the Calendar, Senate'],
    [at('PUBLIC HEARING', '0313'), 'Public Hearing 03/13'],
    [at('REFERRED TO OLR, OFA', '04/14/26', '5:00 PM'), 'Referred to Office of Legislative Research and Office of Fiscal Analysis (04/14/26 5:00 PM)'],
    [at('HOUSE ADOPTED HOUSE AMEND. SCH.', 'A', '4913'), 'House Adopted House Amendment Schedule A (LCO 4913)'],
    [at('SEN. PASSED, HO. AMEND. SCH.', 'A'), 'Senate Passed as Amended by House Amendment Schedule A'],
    [at('RPTD. OUT OF LCO'), 'Reported Out of Legislative Commissioners\' Office'],
    [at('PUBLIC ACT', '26-57'), 'Public Act 26-57'],
    [at('Joint Favorable Change of Reference', 'JUD'), 'Joint Favorable Change of Reference, Judiciary'],
  ])('spells out %o', (action, text) => {
    expect(ctActionText(r, action)).toBe(text)
  })

  it('leaves no abbreviation in the recorded actions', () => {
    const texts = from().flatMap(b => b.actions.map(a => ctActionText(b, a)))
    expect(texts.filter(t => /\b(?:Fav|Rpt|Rptd|Tab|Cal|Sen|Ho|Comm|Sch|Amend|Ref|Trans|No)\./i.test(t))).toEqual([])
  })

  it('knows which chamber acted', () => {
    expect(['SEN. ADOPTED HO. AMEND. SCH.', 'ADOPTED, HOUSE', 'REF. BY HOUSE TO COMMITTEE ON', 'Joint Favorable', 'SIGNED BY GOVERNOR'].map(ctChamber)).toEqual(['S', 'H', 'H', '', ''])
  })
})

describe('titles', () => {
  it('puts capitals in title case, and keeps an acronym the purpose has', () => {
    expect(ctTitle({ title: 'AN ACT CONCERNING THE USE OF DNA AND PART II OF THE STATE-FUNDED PLAN.', purpose: 'To limit the use of DNA.' }))
      .toBe('An Act Concerning the Use of DNA and Part II of the State-Funded Plan.')
    expect(ctTitle(record('HJ00001'))).toMatch(/Tammy T\. Nguyen-O'Dowd of Bloomfield/)
  })
})

describe('the record', () => {
  it('hashes the same whatever order the rows come in, and differently when one changes', async () => {
    const files = ctFiles()
    const before = await ctRecordHash(record('HB05125', files))
    for (const rows of Object.values(files)) rows.reverse()
    expect(await ctRecordHash(record('HB05125', files))).toBe(before)
    files.bill_history.push({ sess_year: '2026', bill_num: 'HB05125', act_desc: 'SENATE PASSED', act_date: '2026-05-06 00:00:00', qual1: '', qual2: '', sort_order: '2000' })
    expect(await ctRecordHash(record('HB05125', files))).not.toBe(before)
  })

  it('puts actions in order by day', () => {
    const files = ctFiles()
    files.bill_history.push({ sess_year: '2026', bill_num: 'HB05125', act_desc: 'VOTE TO DRAFT', act_date: '2026-02-11 00:00:00', qual1: '', qual2: '', sort_order: '9999' })
    expect(record('HB05125', files).actions[1].code).toBe('VOTE TO DRAFT')
  })

  it('becomes the listing\'s entry', () => {
    expect(toCtMasterListEntry(record('HB05125'), 5, 'h')).toMatchObject({
      bill_id: 5, number: 'HB05125', status: 1204, title: 'An Act Concerning Entertainment Event Tickets.', last_action: 'Matter Pass Retained', last_action_date: '2026-05-05', bill_type: 'B',
      state_link: 'https://www.cga.ct.gov/asp/cgabillstatus/cgabillstatus.asp?selBillType=Bill&bill_num=HB05125&which_year=2026',
    })
  })
})
