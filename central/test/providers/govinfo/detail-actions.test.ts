import { describe, it, expect } from 'vitest'
import { readBillDetail } from '../../../src/providers/govinfo/detail'
import { parseBillFile, type CongressBillType } from '../../../src/providers/govinfo/map'
import { fixtureFiles } from '../../helpers/govinfoZip'

// Bill Status lists most actions twice: once by the chamber's own system and once by the Library of Congress,
// which has no chamber and sometimes a "Passed/agreed to in Senate: " prefix. These are shaped like the real files.

interface Act { date: string; text: string; source: 'Senate' | 'House floor' | 'House committee' | 'LoC'; code?: string; type?: string }

const SOURCE = {
  Senate: '<sourceSystem><name>Senate</name></sourceSystem>',
  'House floor': '<sourceSystem><code>2</code><name>House floor actions</name></sourceSystem>',
  'House committee': '<sourceSystem><code>1</code><name>House committee actions</name></sourceSystem>',
  LoC: '<sourceSystem><code>9</code><name>Library of Congress</name></sourceSystem>',
}

const item = (a: Act) => `<item><actionDate>${a.date}</actionDate>${a.code ? `<actionCode>${a.code}</actionCode>` : ''}`
  + `${SOURCE[a.source]}<text>${a.text}</text><type>${a.type ?? 'Floor'}</type></item>`

/** A recorded file with its actions swapped for these, which are listed oldest first here and newest first in the file, as GovInfo writes them. */
async function read(fixture: string, type: CongressBillType, actions: Act[]) {
  const xml = fixtureFiles.get(fixture)!.replace(/<actions>[\s\S]*?<\/actions>/, `<actions>${[...actions].reverse().map(item).join('')}</actions>`)
  const { record } = await parseBillFile(fixture, xml, { congress: 119, type }, null)
  return readBillDetail(fixture, xml, record).history
}
const senate = (actions: Act[]) => read('BILLSTATUS-119s296.xml', 'S', actions)
const house = (actions: Act[]) => read('BILLSTATUS-119hr361.xml', 'HR', actions)
const rows = (h: { date: string; chamber: string; text: string }[]) => h.map(a => `${a.date} ${a.chamber || '-'} ${a.text}`)

const D1 = '2026-09-29'
const DISCHARGE = 'Senate Committee on Environment and Public Works discharged by Unanimous Consent.'
const PASSED = 'Passed Senate with an amendment by Unanimous Consent. (text: CR S5184)'

describe('GovInfo history: one row per action', () => {
  it('lists a discharge and a passage the Senate and the Library of Congress both record once each, as the Senate', async () => {
    const h = await senate([
      { date: D1, text: DISCHARGE, source: 'Senate', type: 'Discharge' },
      { date: D1, text: DISCHARGE, source: 'LoC', code: '14500', type: 'Committee' },
      { date: D1, text: PASSED, source: 'Senate' },
      { date: D1, text: `Passed/agreed to in Senate: ${PASSED}`, source: 'LoC', code: '17000' },
    ])
    expect(rows(h)).toEqual([`${D1} S ${DISCHARGE}`, `${D1} S ${PASSED}`])
  })

  it('keeps the Library of Congress copy’s higher importance on the chamber’s row', async () => {
    const h = await senate([
      { date: D1, text: PASSED, source: 'Senate', type: 'Committee' },
      { date: D1, text: `Passed/agreed to in Senate: ${PASSED}`, source: 'LoC', code: '17000', type: 'Floor' },
    ])
    expect(h).toEqual([{ date: D1, text: PASSED, chamber: 'S', importance: 1 }])
  })

  it('does not lower a chamber row’s importance when the Library of Congress copy counts for less', async () => {
    const h = await senate([
      { date: D1, text: DISCHARGE, source: 'Senate', type: 'Floor' },
      { date: D1, text: DISCHARGE, source: 'LoC', code: '14500', type: 'Committee' },
    ])
    expect(h.map(a => a.importance)).toEqual([1])
  })

  it('drops a Library of Congress twin of a House floor action, whatever its prefix', async () => {
    const h = await house([
      { date: '2025-06-01', text: 'On passage Passed by the Yeas and Nays: 215 - 214 (Roll no. 145).', source: 'House floor', code: 'H37100' },
      { date: '2025-06-01', text: 'Passed/agreed to in House: On passage Passed by the Yeas and Nays: 215 - 214 (Roll no. 145).', source: 'LoC', code: '8000' },
      { date: '2025-07-01', text: 'Motion to concur in the Senate amendment agreed to.', source: 'House floor', code: 'H41610' },
      { date: '2025-07-01', text: 'Resolving differences -- House actions: Motion to concur in the Senate amendment agreed to.', source: 'LoC', code: '19500', type: 'NotUsed' },
    ])
    expect(rows(h)).toEqual([
      '2025-06-01 H On passage Passed by the Yeas and Nays: 215 - 214 (Roll no. 145).',
      '2025-07-01 H Motion to concur in the Senate amendment agreed to.',
    ])
  })

  it('drops a Library of Congress copy of a House committee report', async () => {
    const h = await house([
      { date: '2025-05-01', text: 'The House Committee on the Budget reported an original measure.', source: 'House floor', code: 'H12100' },
      { date: '2025-05-01', text: 'The House Committee on the Budget reported an original measure.', source: 'LoC', code: '1010', type: 'Committee' },
    ])
    expect(h).toHaveLength(1)
    expect(h[0].chamber).toBe('H')
  })

  it('compares text with whitespace folded', async () => {
    const h = await senate([
      { date: D1, text: 'Measure laid before   Senate by unanimous consent.', source: 'Senate' },
      { date: D1, text: 'Measure laid before Senate by unanimous consent.', source: 'LoC', code: '17000' },
    ])
    expect(h).toHaveLength(1)
  })

  it('keeps both rows when the twin is on a different day', async () => {
    const h = await senate([
      { date: '2026-09-28', text: DISCHARGE, source: 'Senate' },
      { date: D1, text: DISCHARGE, source: 'LoC', code: '14500', type: 'Committee' },
    ])
    expect(rows(h)).toEqual([`2026-09-28 S ${DISCHARGE}`, `${D1} S ${DISCHARGE}`])
  })

  it('keeps a Library of Congress action whose text only partly matches a chamber action', async () => {
    const h = await senate([
      { date: D1, text: 'Measure laid before Senate by unanimous consent.', source: 'Senate' },
      { date: D1, text: 'Measure laid before Senate by unanimous consent. Also a second sentence.', source: 'LoC', code: '17000' },
    ])
    expect(h).toHaveLength(2)
  })

  it('never drops a chamber action, even two with the same date and text from different chamber systems', async () => {
    const h = await house([
      { date: '2025-05-01', text: 'Referred to the Committee on Rules.', source: 'House floor', code: 'H11100' },
      { date: '2025-05-01', text: 'Referred to the Committee on Rules.', source: 'House committee', code: 'H11100' },
    ])
    expect(h).toHaveLength(2)
  })

  it('collapses a Library of Congress repeat of itself, as on a bill that became law, and keeps the higher importance', async () => {
    const h = await house([
      { date: '2025-07-04', text: 'Signed by President.', source: 'LoC', code: 'E30000', type: 'NotUsed' },
      { date: '2025-07-04', text: 'Signed by President.', source: 'LoC', code: '36000', type: 'BecameLaw' },
      { date: '2025-07-04', text: 'Became Public Law No: 119-21.', source: 'LoC', code: 'E40000', type: 'President' },
      { date: '2025-07-04', text: 'Became Public Law No: 119-21.', source: 'LoC', code: '36000', type: 'BecameLaw' },
    ])
    expect(h).toEqual([
      { date: '2025-07-04', text: 'Signed by President.', chamber: '', importance: 1 },
      { date: '2025-07-04', text: 'Became Public Law No: 119-21.', chamber: '', importance: 1 },
    ])
  })

  it('gives the President’s actions no chamber', async () => {
    const h = await house([
      { date: '2025-07-03', text: 'Presented to President.', source: 'LoC', code: '28000', type: 'President' },
      { date: '2025-07-04', text: 'Vetoed by President.', source: 'LoC', code: '31000', type: 'Veto' },
      { date: '2025-07-04', text: 'Vetoed by President.', source: 'LoC', code: 'E30000', type: 'President' },
    ])
    expect(rows(h)).toEqual(['2025-07-03 - Presented to President.', '2025-07-04 - Vetoed by President.'])
  })

  it('treats "Presented to President." from the House floor and the Library of Congress as one action, the House’s', async () => {
    const h = await house([
      { date: '2025-07-03', text: 'Presented to President.', source: 'House floor', code: 'E20000', type: 'President' },
      { date: '2025-07-03', text: 'Presented to President.', source: 'LoC', code: '28000', type: 'President' },
    ])
    expect(rows(h)).toEqual(['2025-07-03 H Presented to President.'])
  })

  it('keeps a row of a Library of Congress action with no twin, and reads its chamber from its text', async () => {
    const h = await senate([
      { date: '2025-01-29', text: 'Introduced in Senate', source: 'LoC', code: '10000', type: 'IntroReferral' },
      { date: '2025-02-01', text: 'Senate Committee on Finance hearings held.', source: 'LoC', code: '14000', type: 'Committee' },
      { date: '2025-02-02', text: 'Resolving differences -- House actions: Something happened.', source: 'LoC', code: '19500', type: 'NotUsed' },
      { date: '2025-02-03', text: 'Resolving differences -- Senate actions: Something else.', source: 'LoC', code: '19500', type: 'NotUsed' },
      { date: '2025-02-04', text: 'Message on House action received in Senate.', source: 'LoC', code: '17500' },
    ])
    expect(rows(h)).toEqual([
      '2025-01-29 S Introduced in Senate',
      '2025-02-01 S Senate Committee on Finance hearings held.',
      '2025-02-02 H Resolving differences -- House actions: Something happened.',
      '2025-02-03 S Resolving differences -- Senate actions: Something else.',
      '2025-02-04 S Message on House action received in Senate.',
    ])
  })

  it('reads a House-introduced bill’s introduction as the House', async () => {
    const h = await house([{ date: '2025-01-03', text: 'Introduced in House', source: 'LoC', code: '1000', type: 'IntroReferral' }])
    expect(rows(h)).toEqual(['2025-01-03 H Introduced in House'])
  })

  it('falls back to the action code’s range when the text names no chamber', async () => {
    const h = await house([
      { date: '2025-03-01', text: 'Placed on the calendar.', source: 'LoC', code: '5000' },
      { date: '2025-03-02', text: 'Placed on the calendar again.', source: 'LoC', code: '12000' },
      { date: '2025-03-03', text: 'Some summary with no code.', source: 'LoC' },
    ])
    expect(rows(h)).toEqual(['2025-03-01 H Placed on the calendar.', '2025-03-02 S Placed on the calendar again.', '2025-03-03 - Some summary with no code.'])
  })

  it('leaves a Senate-only bill with no Library of Congress twins as it was', async () => {
    const h = await senate([
      { date: '2025-02-11', text: 'Read twice and referred to the Committee on Environment and Public Works.', source: 'Senate', type: 'IntroReferral' },
      { date: '2026-04-15', text: 'Committee on Environment and Public Works. Hearings held.', source: 'Senate', type: 'Committee' },
    ])
    expect(h.map(a => a.chamber)).toEqual(['S', 'S'])
    expect(h).toHaveLength(2)
  })

  it('keeps the feed’s order within a day after dropping twins', async () => {
    const h = await senate([
      { date: D1, text: DISCHARGE, source: 'Senate' },
      { date: D1, text: DISCHARGE, source: 'LoC', code: '14500' },
      { date: D1, text: 'Measure laid before Senate by unanimous consent.', source: 'Senate' },
      { date: D1, text: PASSED, source: 'Senate' },
    ])
    expect(h.map(a => a.text)).toEqual([DISCHARGE, 'Measure laid before Senate by unanimous consent.', PASSED])
  })

  it('still keeps one introduction per bill', async () => {
    const h = await senate([
      { date: '2025-01-29', text: 'Introduced in Senate', source: 'LoC', code: '10000' },
      { date: '2025-01-29', text: 'Introduced in Senate', source: 'LoC', code: 'Intro-S' },
      { date: '2025-06-01', text: 'Introduced in Senate', source: 'LoC', code: '10000' },
    ])
    expect(h).toHaveLength(1)
  })
})
