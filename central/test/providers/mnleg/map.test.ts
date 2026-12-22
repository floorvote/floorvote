import { describe, it, expect } from 'vitest'
import { parseXml, type XmlNode } from '../../../src/providers/sdk'
import { statusInventory } from '../../../src/providers/mnleg/inventory'
import {
  MN_STATUS, buildMnBill, mnActionText, mnBillUrl, mnEffective, mnHistory, mnRecord, mnRecordHash, mnStatus, mnVotes, readMnStatus, toMnMasterListEntry,
  type MnAction, type MnBill,
} from '../../../src/providers/mnleg/map'
import { mnTextPage } from '../../../src/providers/mnleg/text'
import { vocabulary } from '../../../src/providers/mnleg/vocabulary'
import { inventoryProblems, unfedExtras } from '../../helpers/fieldInventory'
import { allRecords, record, textPage } from '../../helpers/mnlegSite'

const REGULAR = '0942025'
const ids = new Map<string, number>()
const id = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
const session = { session_id: 1, session_name: '2025-2026 Regular Session', year_start: 2025, year_end: 2026 }
const build = (b: MnBill) => buildMnBill(b, 9, 'hash', session, { person: id, doc: id, committee: id, rollCall: id, bill: id })

const LISTS = new Set(['DOCUMENT', 'AUTHOR', 'ACTION'])
/** An element as an object of its leaves, for the inventory. */
function plain(n: XmlNode): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of n.children) {
    if (LISTS.has(c.name)) (out[c.name] ??= [] as unknown[] as never, (out[c.name] as unknown[]).push(plain(c)))
    else out[c.name] = c.children.length > 0 ? plain(c) : c.text
  }
  return out
}

describe('the Minnesota field inventory', () => {
  it('lists every field of the recorded status records', () => {
    expect(inventoryProblems(statusInventory, allRecords().map(xml => plain(parseXml(xml).root)), vocabulary)).toEqual([])
  })

  it('feeds every extra', () => {
    expect(unfedExtras(vocabulary, statusInventory)).toEqual([])
  })
})

describe('a status record', () => {
  it('gives a bill its title, companion, authors, versions, and law', async () => {
    const b = await build(record(REGULAR, '2025/HF/2432'))
    expect(b).toMatchObject({
      bill_number: 'HF2432', title: 'Judiciary, public safety, and corrections policy and finance bill.', bill_type: 'B', body: 'H',
      status: MN_STATUS.law, status_date: '2025-05-23', state_link: 'https://www.revisor.mn.gov/bills/94/2025/0/HF/2432/',
      extras: { act: 'Chapter 35 of 2025', effective: null },
    })
    expect(b.sasts.map(s => [s.type, s.sast_bill_number])).toEqual([['Companion', 'SF1417']])
    expect(b.sponsors[0]).toMatchObject({ role: 'Rep', sponsor_type_id: 1, party: '' })
    expect(b.sponsors.some(s => s.role === 'Sen')).toBe(true)
    expect(b.texts.map(t => [t.date, t.type])).toEqual([
      ['2025-03-17', 'Introduced'], ['2025-04-10', '1st Engrossment'], ['2025-04-23', '2nd Engrossment'], ['2025-04-28', '3rd Engrossment'],
      ['2025-05-01', '1st Unofficial Engrossment'], ['2025-05-17', 'Conference Committee Report'], ['2025-05-19', '4th Engrossment'],
    ])
  })

  it('names the special session a law was made in', async () => {
    const b = await build(record('1942025', '2025/SF/2'))
    expect(b.extras).toEqual({ act: 'Chapter 7 of 2025, 1st Special Session', effective: '2025-06-15' })
    expect(b.state_link).toBe('https://www.revisor.mn.gov/bills/94/2025/1/SF/2/')
  })

  it('refuses a record that is another bill\'s, or that lacks what every one has', () => {
    const xml = allRecords().find(x => x.includes('<FILE_NUMBER>5211<'))!
    const read = (x: string, name = '2026/SF/5211') => () => readMnStatus(REGULAR, name, x)
    expect(read(xml)).not.toThrow()
    expect(read(xml, '2026/SF/5212')).toThrow(/holds 94\/2026\/0\/SF\/5211/)
    expect(read(xml.replace(/<DESCRIPTION>[^<]*</, '<DESCRIPTION><'))).toThrow(/no description/)
    expect(read(xml.replace(/<ACTIONS>[\s\S]*<\/ACTIONS>/, ''))).toThrow(/no action/)
    expect(read(xml.replace(/2026-04-23 00:00:00/g, 'soon'))).toThrow(/date this can't read/)
    expect(read(xml.replace(/2026-04-23 00:00:00/g, ''))).toThrow(/no dated action/)
    expect(read(xml.slice(0, 900))).toThrow()
  })
})

describe('the history', () => {
  const history = (session: string, name: string) => mnHistory(record(session, name)).map(a => `${a.date} ${a.chamber} ${mnActionText(a)}`)

  it('makes one of both journals, with the Governor\'s part from the bill\'s own chamber', () => {
    expect(history(REGULAR, '2025/HF/129')).toEqual([
      '2025-02-10 H Introduction and first reading, referred to Public Safety Finance and Policy',
      '2025-02-13 H Authors added Engen, Knudsen, and Pinto',
      '2025-02-17 H Committee report, to adopt and re-refer to Health Finance and Policy',
      '2025-02-27 H Author added Zeleznikar',
      '2025-03-03 H Committee report, to adopt',
      '2025-03-03 H Second reading',
      '2025-03-05 H House rule 1.21, placed on Calendar for the Day: Thursday, March 6, 2025',
      '2025-03-06 H Third reading',
      '2025-03-06 H Bill was passed (132-0)',
      '2025-03-06 H Author added Robbins',
      '2025-03-10 H Author added Bahner',
      '2025-03-10 S Received from House',
      '2025-03-10 S Introduction and first reading',
      '2025-03-10 S Referred to Judiciary and Public Safety',
      '2025-03-24 S Comm report: To pass and re-referred to Health and Human Services',
      '2025-04-03 S Comm report: To pass',
      '2025-04-03 S Second reading',
      '2025-04-22 S Special Order',
      '2025-04-22 S Third reading Passed (61-0)',
      '2025-04-23 H Returned from Senate',
      '2025-04-29 H Presented to Governor',
      '2025-04-30 H Governor approval',
      '2025-04-30 H Secretary of State, Filed',
      '2025-04-30 H Chapter number 12',
    ])
  })

  it('takes the effective date out, when it is one date', () => {
    expect(mnEffective(record(REGULAR, '2025/HF/129'))).toBe('2025-08-01')
    expect(mnEffective(record(REGULAR, '2025/HF/2432'))).toBeNull()
  })
})

/** A journal in short: "03-05 Second reading", "03-06 Bill was passed", and "03-01 Referred to @Taxes" for a committee. */
const lines = (chamber: 'H' | 'S', list: string[]): MnAction[] => list.map(l => {
  const [, day, text, committee = ''] = /^(\S+) ([^@]*?) ?(?:@(.*))?$/.exec(l)!
  return { chamber, date: `2025-${day}`, text, committee, note: '', tally: '' }
})
const statusOf = (type: string, H: string[], S: string[] = []) => mnStatus({ type, journals: { H: lines('H', H), S: lines('S', S) } })

const IN = '01-10 Introduction and first reading, referred to @Taxes'
const PASSED = [IN, '02-01 Second reading', '02-05 Bill was passed']
const AMENDED = [...PASSED, '03-01 Returned from Senate with amendment']
const CONFERENCE = [...AMENDED, '03-02 House refuses to concur, conference committee of 3 requested', '03-03 House conferees']

describe('the status', () => {
  it.each([
    ['0942025', '2025/HF/129', 'law', '2025-04-30'],
    // Lost, then reconsidered and laid on the table the same day.
    ['0942025', '2025/HF/13', 'firstFloor', '2025-03-06'],
    ['0942025', '2026/HF/3771', 'postponed', '2026-04-16'],
    ['0942025', '2026/SF/5211', 'firstCommittee', '2026-04-23'],
    ['0942025', '2025/SC/4', 'adopted', '2025-03-24'],
    ['0902017', '2017/HF/234', 'vetoed', '2017-03-20'],
  ] as const)('reads %s %s as %s', (tag, name, step, date) => {
    expect(mnStatus(record(tag, name))).toEqual({ status: MN_STATUS[step], date })
  })

  it.each([
    ['introduced', '01-10', ['01-10 Introduction and first reading'], []],
    ['firstCommittee', '01-10', [IN, '01-20 Committee report, to adopt as amended and re-refer to @Ways and Means'], []],
    ['firstFloor', '01-20', [IN, '01-20 Committee report, to adopt as amended', '01-20 Second reading'], []],
    // A motion that fails, or has yet to be voted on, moves nothing. One that carries does.
    ['firstFloor', '01-20', [IN, '01-20 Second reading', '01-21 Motion to re-refer @Rules', '01-21 Motion did not prevail'], []],
    ['firstCommittee', '01-21', [IN, '01-20 Second reading', '01-21 Motion to re-refer @Rules', '01-21 Motion prevailed'], []],
    ['firstFloor', '02-03', [IN, '02-01 Second reading', '02-02 Bill was not passed', '02-03 Motion for reconsideration', '02-03 Motion prevailed', '02-03 Third reading'], []],
    ['firstFloor', '02-02', [IN, '02-01 Second reading', '02-02 Bill was not passed', '02-02 Motion for reconsideration', '02-02 Motion prevailed', '02-02 Motion to lay on the table', '02-02 Motion prevailed'], []],
    ['defeated', '02-02', [IN, '02-01 Second reading', '02-02 Bill was not passed', '02-02 Motion for reconsideration', '02-02 Motion did not prevail'], []],
    ['withdrawn', '02-03', [IN, '02-03 Motion to return bill to author, motion prevailed'], []],
    ['passedFirst', '02-05', PASSED, ['02-06 Received from House', '02-06 Introduction and first reading']],
    ['secondCommittee', '02-06', PASSED, ['02-06 Introduction and first reading', '02-06 Referred to @Finance']],
    ['secondFloor', '02-20', PASSED, ['02-06 Referred to @Finance', '02-20 Comm report: To pass', '02-20 Second reading']],
    ['defeated', '02-25', PASSED, ['02-20 Second reading', '02-25 Third reading Failed to pass']],
    ['returned', '02-28', PASSED, ['02-20 Second reading', '02-28 Third reading Passed as amended']],
    ['returned', '03-01', AMENDED, ['02-28 Third reading Passed as amended']],
    ['passed', '03-01', [...PASSED, '03-01 Returned from Senate'], ['02-28 Third reading Passed']],
    ['passed', '03-04', [...AMENDED, '03-04 Bill was repassed as amended by the Senate'], []],
    ['conference', '03-02', CONFERENCE, []],
    // The two journals can put the report's adoption on different days, and neither alone is enough.
    ['conference', '03-02', [...CONFERENCE, '03-20 Bill was repassed as amended by Conference'], []],
    ['passed', '03-21', [...CONFERENCE, '03-20 Bill was repassed as amended by Conference'], ['03-21 Senate adopted CC report and repassed bill']],
    ['returned', '03-01', [...CONFERENCE, '05-18 Joint rule 3.02(a), conference committee discharged, bill laid on table'], []],
    ['presented', '03-25', [...PASSED, '03-01 Returned from Senate', '03-25 Presented to Governor'], []],
    ['approved', '03-27', [...PASSED, '03-25 Presented to Governor', '03-27 Governor approval'], []],
    ['vetoed', '03-27', [...PASSED, '03-25 Presented to Governor', '03-27 Governor veto', '03-28 Motion to override veto', '03-28 Motion did not prevail', '03-28 Chapter number'], []],
    ['law', '03-30', [...PASSED, '03-25 Presented to Governor', '03-27 Governor veto', '03-30 Secretary of State, Filed'], []],
    ['law', '03-28', [...PASSED, '03-25 Presented to Governor', '03-28 Governor deposited bill with Secretary of State without signature', '03-28 Secretary of State, Filed'], []],
  ] as [keyof typeof MN_STATUS, string, string[], string[]][])('is %s on %s', (step, day, house, senate) => {
    expect(statusOf('HF', house, senate)).toEqual({ status: MN_STATUS[step], date: `2025-${day}` })
  })

  it('takes a resolution as adopted when each chamber that votes on it has', () => {
    expect(statusOf('HR', ['02-01 Resolution introduced', '02-01 Resolution was adopted']).status).toBe(MN_STATUS.adopted)
    expect(statusOf('SC', [], ['02-01 Introduction', '02-01 Adopted']).status).toBe(MN_STATUS.passedFirst)
    expect(statusOf('SC', [], ['02-01 Introduction', '02-01 Adopted', '02-04 Returned from House']).status).toBe(MN_STATUS.adopted)
  })
})

describe('the votes', () => {
  it('counts each chamber\'s own once', () => {
    expect(mnVotes(record(REGULAR, '2025/HF/2432')).map(v => [v.date, v.chamber, v.desc, v.yea, v.nay, v.passed])).toEqual([
      ['2025-04-25', 'H', 'Bill was passed as amended', 128, 4, true],
      ['2025-04-30', 'S', 'Third reading Passed as amended', 34, 32, true],
      ['2025-05-18', 'H', 'Bill was repassed as amended by Conference', 131, 3, true],
      ['2025-05-18', 'S', 'Senate adopted CC report and repassed bill', 34, 33, true],
    ])
  })

  it('names the motion a vote was on, and a vote that failed with more yeas', () => {
    const H = lines('H', ['03-01 Motion to lay on the table', '03-01 Motion did not prevail', '03-02 Bill was not passed'])
    H[1].tally = '65-68'
    H[2].tally = '67-65'
    expect(mnVotes({ journals: { H, S: [] } }).map(v => [v.desc, v.yea, v.nay, v.passed])).toEqual([
      ['Motion to lay on the table: motion did not prevail', 65, 68, false], ['Bill was not passed', 67, 65, false],
    ])
  })
})

describe('the outline central keeps', () => {
  it('becomes the sync entry, and changes when anything in the record does', async () => {
    const b = record(REGULAR, '2026/SF/5211')
    const r = await mnRecord(b)
    expect(toMnMasterListEntry(r, 9, 'hash')).toMatchObject({
      bill_id: 9, number: 'SF5211', status: MN_STATUS.firstCommittee, last_action: 'Referred to Environment, Climate, and Legacy', last_action_date: '2026-04-23', state_link: mnBillUrl(b), bill_type: 'B',
    })
    const more = await mnRecord({ ...b, authors: [...b.authors, { chamber: 'S', name: 'Dibble' }] })
    expect(await mnRecordHash(more)).not.toBe(await mnRecordHash(r))
  })
})

describe('the text of a version', () => {
  const html = mnTextPage(textPage)!

  it('is the page\'s text without its menus, line numbers, or printed line breaks', () => {
    expect(html).toContain('<h1>145.4718 PROGRAM EVALUATION.</h1>')
    expect(html).not.toMatch(/Bills<|class="pl"|<a |style="/)
    expect(html).toMatch(/A bill for an act\s+relating to public safety/)
    expect(html.replace(/<style>[\s\S]*<\/style>|<[^>]*>/g, ' ').replace(/\s+/g, ' ')).toContain('must also include examination of the ways in which penalties under section 609.3241 are assessed')
  })

  it('marks struck and added law, and says which is which in words', () => {
    expect(html).toMatch(/<span class="sr">deleted text begin <\/span><del>first evaluation must be completed by June 30,\s+2015, and must be submitted<\/del><span class="sr">deleted text end <\/span>/)
    expect(html).toContain('<ins> director must submit an updated evaluation</ins>')
  })

  it('is null for a page with no text, or one that is cut short', () => {
    expect(mnTextPage('<html><body>Not found</body></html>')).toBeNull()
    expect(mnTextPage(textPage.slice(0, 3000))).toBeNull()
    expect(mnTextPage('<div id="document"><p> </p></div>')).toBeNull()
  })
})
