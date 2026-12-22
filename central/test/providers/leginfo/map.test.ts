import { describe, it, expect } from 'vitest'
import { COLUMNS, parseRow } from '../../../src/providers/leginfo/client'
import { tableInventory } from '../../../src/providers/leginfo/inventory'
import {
  caBillUrl, caDisplayNumber, caStatus, caSteps, caTextUrl, houseOfCode, pack, unpack, versionOfUrl, type CaAction, type CaStored,
} from '../../../src/providers/leginfo/map'
import { checkTextPreserved, renderCaml, titleOf } from '../../../src/providers/leginfo/render'
import { agendaPlace } from '../../../src/providers/leginfo/snapshot'
import { vocabulary } from '../../../src/providers/leginfo/vocabulary'
import { unfedExtras } from '../../helpers/fieldInventory'
import { sample } from '../../helpers/leginfoExport'

const label = (code: number) => vocabulary.statuses[code].label
const act = (at: string, place: string, item: string, status: string, text = '', date = '2026-01-01'): CaAction => ({ date, text, at, place, item, status })
const status = (type: string, actions: CaAction[], current = actions[actions.length - 1].status) => label(caStatus({ type, actions, status: current }).status)

describe('the California field inventory', () => {
  it('lists as many columns for each table as the client requires, and as the recorded rows have', () => {
    for (const [table, columns] of Object.entries(COLUMNS)) {
      expect(Object.keys(tableInventory[table]), table).toHaveLength(columns)
      for (const line of sample.get(`${table}.dat`)!.trimEnd().split('\n')) expect(parseRow(line), table).toHaveLength(columns)
    }
  })

  it('feeds every extra', () => {
    expect(unfedExtras(vocabulary, ...Object.values(tableInventory))).toEqual([])
  })
})

describe('reading a row', () => {
  it('takes text out of its backticks, and NULL as null', () => {
    expect(parseRow('`202720280AB1`\t99\tNULL\t``\t`NULL`\t`a `quoted` word`\r')).toEqual(['202720280AB1', '99', null, '', 'NULL', 'a `quoted` word'])
  })
})

describe('naming a measure', () => {
  it('numbers one as the Legislature does, extraordinary sessions included', () => {
    expect(caDisplayNumber({ type: 'AB', number: 507, special: 0 })).toBe('AB507')
    expect(caDisplayNumber({ type: 'SB', number: 1, special: 1 })).toBe('SBX1-1')
  })

  it('links a version by a fragment, and reads the version back from the link', () => {
    const url = caTextUrl('202520261SB1', '20251SB196CHP')
    expect(url).toBe('https://leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id=202520261SB1#96CHP')
    expect(versionOfUrl(url)).toEqual({ billId: '202520261SB1', versionId: '20251SB196CHP' })
    expect(versionOfUrl(caBillUrl('202520261SB1'))).toBeNull()
  })

  it('knows a committee or floor\'s house from its code', () => {
    expect(['CX08', 'AFLOOR', 'CS60', 'SFLOOR', 'CONFCM'].map(houseOfCode)).toEqual(['A', 'A', 'S', 'S', ''])
  })
})

describe('statuses', () => {
  const introduced = act('Assembly', 'Desk', '', 'Pending Referral')
  const inCommittee = act('Assembly', 'Committee', 'CX08', 'In Committee Process')
  const passedAssembly = act('Assembly', 'Desk', '', 'Passed', 'Read third time. Passed. Ordered to the Senate.')
  const inSenate = act('Senate', 'Committee', 'CS60', 'In Committee Process')
  const passedSenate = act('Senate', 'Desk', '', 'Passed', 'Read third time. Passed. Ordered to the Assembly.')
  const enrolling = act('Assembly', 'E&E', 'Enrollment', 'Passed')
  const vetoed = act('Assembly', 'Desk', '', 'Vetoed', 'Vetoed by the Governor.')

  it('follows a bill from house to house', () => {
    const path: [CaAction, string][] = [
      [introduced, 'Introduced'], [inCommittee, 'In committee'], [act('Assembly', 'Floor', 'Third Reading', 'In Floor Process'), 'On the floor'],
      [passedAssembly, 'Passed the Assembly'], [act('Senate', 'Rules', '', 'Pending Referral'), 'Passed the Assembly'], [inSenate, 'Passed the Assembly'],
      [passedSenate, 'Passed the Senate'], [act('Assembly', 'Desk', '', 'In Floor Process', 'In Assembly.  Concurrence in Senate amendments pending.'), 'Awaiting concurrence'],
      [enrolling, 'Passed both houses'], [act('Governor', '', '', 'Enrolled'), 'Presented to the Governor'],
      [act('Governor', '', '', 'Signed by Governor'), 'Signed by the Governor'], [act('Secretary of State', '', '', 'Chaptered'), 'Chaptered'],
    ]
    expect(caSteps({ type: 'AB', actions: path.map(p => p[0]) }).map(s => label(s.code))).toEqual(path.map(p => p[1]))
  })

  it('reads a resolution\'s enrollment as filed with the Secretary of State, and a single house\'s passage as adoption', () => {
    expect(status('ACR', [introduced, passedAssembly, passedSenate, enrolling, act('Secretary of State', '', '', 'Enrolled')])).toBe('Filed with the Secretary of State')
    expect(status('HR', [act('Assembly', 'Desk', '', 'Passed', 'Read. Adopted.')])).toBe('Adopted')
  })

  it('keeps a vetoed bill vetoed while the veto can still be taken up, and after', () => {
    const pending = act('Senate', 'Floor', 'Unfinished Business', 'In Floor Process', 'Consideration of Governor\'s veto pending.')
    expect(status('SB', [enrolling, vetoed, pending])).toBe('Vetoed by the Governor')
    expect(status('SB', [enrolling, vetoed, act('Senate', 'Floor', 'Inactive', 'Died')])).toBe('Vetoed by the Governor')
  })

  it('goes back to where a bill stood when a failed vote is reconsidered', () => {
    const failed = act('Senate', 'Committee', 'CS60', 'Failed Passage in Committee')
    expect(status('AB', [inCommittee, passedAssembly, inSenate, failed])).toBe('Failed passage in committee')
    expect(status('AB', [inCommittee, passedAssembly, inSenate, failed, inSenate])).toBe('Passed the Assembly')
  })

  it('does not count a passage the house rescinded', () => {
    const steps = caSteps({ type: 'AB', actions: [inCommittee, { ...passedAssembly, undone: 1 }, act('Assembly', 'Floor', 'Third Reading', 'In Floor Process')] })
    expect(steps.map(s => label(s.code))).toEqual(['In committee', 'In committee', 'On the floor'])
  })

  it('takes the bill\'s own status when its history is behind', () => {
    expect(caStatus({ type: 'AB', actions: [introduced, inCommittee], status: 'Died' })).toEqual({ status: 612, statusDate: '2026-01-01' })
  })
})

describe('a stored record', () => {
  it('unpacks to what was packed', () => {
    const action = { ...act('Assembly', 'Desk', '', 'Passed', 'Read. Adopted.'), undone: 1 as const }
    const vote = {
      key: 'CX08/2026-01-01 00:00:00/1/5', date: '2026-01-01', code: 'CX08', motion: 'Do pass', passed: true, yea: 2, nay: 1, abstain: 0,
      yeas: [7, 9], nays: [null], none: [],
    }
    const stored = {
      actions: [pack.action(action)], votes: [pack.vote(vote)], versions: [pack.version({ id: 'v', date: 'd', action: 'Introduced', crc: '' })],
      authors: [pack.author({ id: 3, name: 'Ward', house: 'A', party: 'D', district: '078', part: 'PRIMARY' })],
      hearings: [pack.hearing({ date: 'd', time: '', code: 'CX08', location: 'Room 1' })], analyses: [pack.analysis({ id: '1', date: 'd', by: 'Assembly Health' })],
    } as Partial<CaStored> as CaStored
    expect(unpack(stored)).toEqual({
      actions: [action], votes: [vote], versions: [{ id: 'v', date: 'd', action: 'Introduced', crc: '' }],
      authors: [{ id: 3, name: 'Ward', house: 'A', party: 'D', district: '078', part: 'PRIMARY' }],
      hearings: [{ date: 'd', time: '', code: 'CX08', location: 'Room 1' }], analyses: [{ id: '1', date: 'd', by: 'Assembly Health' }],
    })
  })
})

describe('a hearing\'s time and room', () => {
  const agenda = (time: string | null, ...lines: (string | null)[]) => agendaPlace(['CX08', 'Health', '2026-01-01 00:00:00', time, ...[...lines, null, null, null, null, null].slice(0, 5)])
  it.each([
    ['1:30 p.m.', '13:30'], ['9 a.m.', '09:00'], ['09:00   AM', '09:00'], ['12 noon', '12:00'], ['12:15 a.m.', '00:15'], ['12:15 PM', '12:15'],
  ])('reads %s as %s', (said, time) => {
    expect(agenda(said, 'State Capitol, Room 126')).toEqual({ time, location: 'State Capitol, Room 126' })
  })

  it('keeps what isn\'t a clock time beside the room', () => {
    expect(agenda('Upon adjournment of Session', '1021 O Street, Room 1200')).toEqual({ time: '', location: '1021 O Street, Room 1200, Upon adjournment of Session' })
    expect(agenda('9:30 a.m. or upon adjournment of Session', 'Room 1')).toEqual({ time: '09:30', location: 'Room 1, 9:30 a.m. or upon adjournment of Session' })
    expect(agenda('     ', 'Room 1')).toEqual({ time: '', location: 'Room 1' })
  })

  it('takes a place off site from all its lines, and an older one from its building and room', () => {
    expect(agenda('10 a.m.', 'Civic Center', '100 Main St.', 'Fresno').location).toBe('Civic Center, 100 Main St., Fresno')
    expect(agenda('10 a.m.', null, null, null, 'STATE CAPITOL', '126').location).toBe('STATE CAPITOL 126')
  })
})

describe('bill text', () => {
  const lobs = [...sample].filter(([name]) => name.endsWith('.lob'))
  const doc = (body: string, description = '') => '<?xml version="1.0"?><caml:MeasureDoc xmlns:caml="x"><caml:Description><caml:Id>1</caml:Id><caml:LegislativeInfo><caml:SessionNum>1</caml:SessionNum>'
    + `<caml:MeasureType>AB</caml:MeasureType><caml:MeasureNum>12</caml:MeasureNum></caml:LegislativeInfo>${description}</caml:Description><caml:Bill>${body}</caml:Bill></caml:MeasureDoc>`
  const body = (html: string) => html.slice(html.indexOf('<main>'))

  it('renders every recorded version with all its words', () => {
    expect(lobs).toHaveLength(4)
    for (const [name, xml] of lobs) expect(checkTextPreserved(xml, renderCaml(xml)), name).toBeNull()
  })

  it('reads a resolution\'s long title', () => {
    expect(titleOf(sample.get('BILL_VERSION_TBL_29.lob')!)).toMatch(/^Relative to /)
  })

  it('heads the page with the measure\'s number, and leaves out what the record has', () => {
    const html = renderCaml(doc('<p>x</p>', '<caml:DigestKey><caml:VoteRequired>MAJORITY</caml:VoteRequired></caml:DigestKey>'))
    expect(html).toContain('<h1>ABX1 12</h1>')
    expect(html).not.toContain('MAJORITY')
  })

  it('writes a fraction with its line, a set space as a space, and a table with its spans', () => {
    const xml = doc('<p>(a)<span class="EnSpace"/>By <caml:Fraction><caml:Numerator>2</caml:Numerator><caml:Denominator>3</caml:Denominator></caml:Fraction> of voters</p>'
      + '<table><colgroup><col width="1"/></colgroup><tbody><tr><td colspan="2" align="right" style="x">1,000</td></tr></tbody></table>')
    expect(body(renderCaml(xml))).toContain('(a)\u2002By 2/3 of voters')
    expect(body(renderCaml(xml))).toContain('<table class="ca-table"><tbody><tr><td colspan="2" class="ca-right">1,000</td></tr></tbody></table>')
    expect(checkTextPreserved(xml, renderCaml(xml))).toBeNull()
  })

  it('reads an amended version as its text now, without the marks of what changed', () => {
    const xml = doc('<p>A <?xm-deletion_mark data="former"?><?xm-insertion_mark_start?>new<?xm-insertion_mark_end?> rule</p>')
    expect(body(renderCaml(xml))).toContain('A new rule')
    expect(checkTextPreserved(xml, renderCaml(xml))).toBeNull()
  })

  it('escapes the text and drops attributes, and keeps the words of an element it doesn\'t know', () => {
    const xml = doc('<p onclick="x()">&lt;script&gt; <caml:Novel href="javascript:1">kept</caml:Novel></p>')
    const html = body(renderCaml(xml))
    expect(html).toContain('&#60;script&#62; kept')
    expect(html).not.toMatch(/onclick|javascript/)
  })

  it('notices a page with a word missing or added', () => {
    const xml = doc('<p>shall not apply</p>')
    const html = renderCaml(xml)
    expect(checkTextPreserved(xml, html.replace(' not', ''))).toMatch(/differs/)
    expect(checkTextPreserved(xml, html.replace('apply', 'apply here'))).toMatch(/differs/)
  })

  it('refuses XML that is broken or something else', () => {
    expect(() => renderCaml('<caml:MeasureDoc><p>x</caml:MeasureDoc>')).toThrow(/can't be read/)
    expect(() => renderCaml('<html><body>Down</body></html>')).toThrow(/not a measure/)
  })
})
