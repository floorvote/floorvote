import { describe, it, expect } from 'vitest'
import { parseXml, type XmlNode } from '../../../src/lib/xml'
import { parsePaExport, type PaAction, type PaRecord } from '../../../src/providers/palegis/client'
import { billInventory } from '../../../src/providers/palegis/inventory'
import {
  buildPaBill, PA_STATUS, paBillUrl, paCommitteeName, paIdKeys, paRecordHash, paSponsorName, paStatus, toPaMasterListEntry, type PaIds,
} from '../../../src/providers/palegis/map'
import { vocabulary } from '../../../src/providers/palegis/vocabulary'
import { inventoryProblems, unfedExtras } from '../../helpers/fieldInventory'
import { exportOf, recordsOf, sample } from '../../helpers/palegisExport'

const records = recordsOf()
const rec = (n: string): PaRecord => structuredClone(records.get(n)!)
const label = (r: PaRecord) => vocabulary.statuses[paStatus(r).status].label

const SESSION = { session_id: 1, session_name: '2025-2026 Regular Session', year_start: 2025, year_end: 2026 }
const counter = (base: number) => { const m = new Map<string, number>(); return (k: string) => m.get(k) ?? (m.set(k, base + m.size), base + m.size - 1) }
const committeeId = counter(4000)
const ids: PaIds = { person: counter(1000), doc: counter(2000), rollCall: counter(3000), committee: (c, n) => committeeId(`${c}/${n}`) }
const build = async (r: PaRecord) => buildPaBill(r, '2025_0', 7, await paRecordHash(r), SESSION, ids)

/** "H: Final passage, @3077 (102-101) on May 1, 2025" */
function act(chamber: string, verb: string, printersNumber: string, date: string, vote = '', extra = ''): PaAction {
  return { chamber, verb, committee: '', date: '', printersNumber, vote, text: `${verb}${extra} ${date}${vote ? ` ${vote}` : ''}` }
}

/** A bill as an object keyed as the inventory names its fields: `@attribute`, `#text`, and lists. */
const LISTS = new Set(['sponsor', 'action', 'amendment', 'pnSupportingDocuments', 'document'])
function fields(node: XmlNode, inList = false): unknown {
  const attrs = Object.entries(node.attrs)
  if (attrs.length === 0 && node.children.length === 0) return node.text
  const out: Record<string, unknown> = Object.fromEntries(attrs.map(([k, v]) => [`@${k}`, v]))
  if (node.children.length === 0 && (node.text || inList)) out['#text'] = node.text
  for (const c of node.children) {
    if (LISTS.has(c.name) || (c.name === 'number' && node.name === 'printersNumberHistory')) ((out[c.name] ??= []) as unknown[]).push(fields(c, true))
    else out[c.name] = fields(c)
  }
  return out
}

describe('the Pennsylvania field inventory', () => {
  const bills = () => parseXml(sample).root.children[0].children.map(b => fields(b))

  it('lists every field of the recorded bills', () => {
    expect(bills()).toHaveLength(9)
    expect(inventoryProblems(billInventory, bills(), vocabulary)).toEqual([])
  })

  it('names a field the export starts sending', () => {
    const xml = exportOf({ HB1866: b => b.replace('<body>', '<committeeVote>12-13</committeeVote><body>') })
    expect(inventoryProblems(billInventory, parseXml(xml).root.children[0].children.map(b => fields(b)), vocabulary))
      .toEqual(['not in the inventory: committeeVote'])
  })

  it('feeds every extra but the act number, which comes from the actions', () => {
    expect(unfedExtras(vocabulary, billInventory)).toEqual(['act'])
  })
})

describe('reading the export', () => {
  const parse = (xml: string) => parsePaExport('2025_0', new TextEncoder().encode(xml))

  it('reads each bill whole however the file is sliced', () => {
    // A comment before each bill moves every one across the decoder's 256 KB slices.
    const padded = sample.replace(/\t\t<bill /g, `<!--${'x'.repeat(150_000)}-->\t\t<bill `)
    expect(parse(padded)).toEqual(parse(sample))
  })

  it('reads a session with no bills yet as empty', () => {
    expect(parse('<historyExport exportDate="January 5, 2027 1:00:00 AM EST" totalDocuments="0"><session year="2025" session="0"></session></historyExport>')).toEqual([])
  })
})

describe('where a bill stands', () => {
  it('reads each recorded bill\'s status from its actions', () => {
    expect(Object.fromEntries([...records.keys()].map(n => [n, label(rec(n))]))).toEqual({
      HB1866: 'Defeated',
      HB1957: 'Passed the House',
      HB2089: 'In committee',
      HB2401: 'Approved by the Governor',
      HB2405: 'Approved by the Governor',
      HR25: 'Passed the House',
      HR453: 'Introduced',
      SB1439: 'Reported from committee',
      SR2: 'Adopted',
    })
  })

  it('follows a bill the second chamber amends, action by action', () => {
    const r = rec('HB2405')
    const after = (verb: string) => {
      const at = r.actions.findLastIndex(a => a.verb.startsWith(verb))
      return paStatus({ ...r, actions: r.actions.slice(0, at + 1) })
    }
    expect(after('Reported as amended').status).toBe(PA_STATUS.passedHouse)
    expect(after('Third consideration and final passage')).toMatchObject({ status: PA_STATUS.awaitingConcurrence, statusDate: '2026-06-09' })
    expect(after('House concurred').status).toBe(PA_STATUS.passedBoth)
    expect(after('Presented to the Governor').status).toBe(PA_STATUS.presented)
  })

  it('has both chambers agreeing once each passes the same printed version', () => {
    const r = rec('HB2401')
    r.actions = r.actions.slice(0, 15)
    expect(paStatus(r).status).toBe(PA_STATUS.passedBoth)
  })

  it('keeps a bill awaiting concurrence while a chamber agrees with changes of its own', () => {
    // SB 160 of 2025, whose House step names its change only in the action's text.
    const r = rec('SB1439')
    r.actions = [
      act('S', 'Third consideration and final passage,', '0529', 'Aug. 12, 2025', '(27-22)'),
      act('H', 'Third consideration and final passage,', '1225', 'Oct. 8, 2025', '(105-98)'),
      act('S', 'Senate concurred in House amendments, as amended by the Senate,', '1258', 'Oct. 21, 2025', '(27-23)'),
    ]
    expect(paStatus(r).status).toBe(PA_STATUS.awaitingConcurrence)
    r.actions.push(act('H', 'House concurred in Senate amendments to House amendments,', '1309', 'Nov. 12, 2025', '(156-47)', ' as further amended by the House'))
    expect(paStatus(r).status).toBe(PA_STATUS.awaitingConcurrence)
    r.actions.push(act('S', 'Senate concurred in House amendments to Senate amendments, as amended by the House,', '1309', 'Nov. 12, 2025', '(40-9)'))
    expect(paStatus(r).status).toBe(PA_STATUS.passedBoth)
  })

  it('goes back to where a bill stood when its vote is reconsidered', () => {
    // SB 49 of 2025.
    const r = rec('SB1439')
    r.actions.push(act('S', 'Third consideration and defeated on final passage,', '1805', 'June 10, 2026', '(23-27)'))
    expect(label(r)).toBe('Defeated')
    r.actions.push(act('S', 'Vote by which this bill was defeated on final passage, reconsidered,', '1805', 'June 10, 2026', '(29-21)'))
    expect(label(r)).toBe('Reported from committee')
  })

  it('reads a veto, a failed override, and a law made without the Governor\'s signature', () => {
    const r = rec('HB2401')
    r.actions = r.actions.slice(0, 18)
    const presented = structuredClone(r)
    r.actions.push(act('E', 'Vetoed by the Governor,', '3077', 'Sept. 30, 2022'), { ...act('E', 'Veto No.', '3077', ''), text: 'Veto No. 10' })
    expect(label(r)).toBe('Vetoed by the Governor')
    r.actions.push(act('H', 'Motion to override the Governor\'s Veto, defeated', '3077', 'Oct. 25, 2022', '(132-68)'))
    expect(label(r)).toBe('Vetoed by the Governor')
    r.actions.push(act('E', 'Act No.', '3077', 'Nov. 1, 2022', '', ' 90 of 2022,'))
    expect(label(r)).toBe('Enacted over the Governor\'s veto')

    presented.actions.push(act('E', 'Became Law without Governor\'s signature,', '3077', 'July 20, 2024'), act('E', 'Act No.', '3077', 'July 20, 2024', '', ' 92 of 2024,'))
    expect(label(presented)).toBe('Became law without the Governor\'s signature')
  })

  it('leaves an enacted bill enacted when it is referred again, as one with a line-item veto is', () => {
    const r = rec('HB2405')
    r.actions.push({ ...act('E', '(Line Item Veto)', '3489', ''), text: '(Line Item Veto) ' }, { ...act('H', 'Referred to', '3489', 'Sept. 22, 2026'), committee: 'RULES' })
    expect(label(r)).toBe('Approved by the Governor')
  })

  it('files a joint resolution with the Secretary, and a concurrent resolution is adopted once both chambers adopt it', () => {
    const jr = rec('HB1957')
    jr.actions.push(act('E', 'Filed in the Office of the Secretary of the Commonwealth,', '2711', 'April 20, 2026'))
    expect(label(jr)).toBe('Filed with the Secretary of the Commonwealth')
    const cr = rec('HR25')
    cr.actions.push(act('S', 'Adopted,', '0280', 'June 24, 2025', '(50-0)'))
    expect(label(cr)).toBe('Adopted')
  })

  it('names the committee a bill waits in, and none once it is reported', () => {
    expect(paStatus(rec('HB1957')).pending).toEqual({ chamber: 'S', name: 'STATE GOVERNMENT' })
    // A corrective reprint leaves the bill in committee.
    expect(paStatus(rec('HB2089')).pending).toEqual({ chamber: 'H', name: 'COMMUNICATIONS AND TECHNOLOGY' })
    expect(paStatus(rec('SB1439')).pending).toBeNull()
  })
})

describe('a built bill', () => {
  it('dates each action by its text, and takes the date out of the text', async () => {
    const bill = await build(rec('HB2401'))
    // The date field says July 13 for the signing, the day it was entered.
    expect(bill.history.slice(-3)).toEqual([
      { date: '2026-07-12', action: 'Presented to the Governor', chamber: '', chamber_id: 0, importance: 1 },
      { date: '2026-07-12', action: 'Approved by the Governor', chamber: '', chamber_id: 0, importance: 1 },
      { date: '2026-07-12', action: 'Act No. 22 of 2026', chamber: '', chamber_id: 0, importance: 1 },
    ])
    expect(bill.history[8]).toMatchObject({ date: '2026-04-27', action: 'Third consideration and final passage (182-18)', chamber: 'H' })
    // "In the Senate" has no date in its text.
    expect(bill.history[9]).toMatchObject({ date: '2026-05-01', action: 'In the Senate', chamber: 'S' })
    expect(bill.extras).toEqual({ act: 'Act 22 of 2026', memo: null, memoLink: null })
  })

  it('never dates "In the House" after the referral that follows it', async () => {
    const r = rec('HB2401')
    r.actions[9].date = '05/02/26'
    expect((await build(r)).history.slice(9, 11).map(h => h.date)).toEqual(['2026-05-01', '2026-05-01'])
  })

  it('leaves out journal notes, so one added later isn\'t a new action or a change', async () => {
    const r = rec('HB1957')
    const without = { ...r, actions: r.actions.filter(a => !a.verb.startsWith('(Remarks')) }
    expect(without.actions).toHaveLength(r.actions.length - 2)
    expect(await build(r)).toEqual(await build(without))
    expect(toPaMasterListEntry(rec('HB1866'), '2025_0', 1, 'h')).toMatchObject({ last_action: 'Motion to reconsider final passage', last_action_date: '2025-10-01' })
  })

  it('lists printed versions oldest first, each dated by its first action', async () => {
    const bill = await build(rec('HB2405'))
    expect(bill.texts.map(t => [t.type, t.date, t.state_link])).toEqual([
      ['Printer\'s No. 3081', '2026-03-24', 'https://www.palegis.us/legislation/bills/text/PDF/2025/0/HB2405/PN3081'],
      ['Printer\'s No. 3489', '2026-06-02', 'https://www.palegis.us/legislation/bills/text/PDF/2025/0/HB2405/PN3489'],
    ])
    expect(bill.texts[0].doc_id).toBeLessThan(bill.texts[1].doc_id)
    expect(new Set(bill.texts.map(t => t.text_hash)).size).toBe(2)
    for (const t of bill.texts) expect(t.text_hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('keeps the current version newest when a bill goes back to an earlier printer\'s number', async () => {
    const r = rec('HB2405')
    r.texts.reverse()
    const dates = (await build(r)).texts.map(t => [t.type, t.date])
    expect(dates).toEqual([['Printer\'s No. 3489', '2026-06-02'], ['Printer\'s No. 3081', '2026-06-02']])
  })

  it('maps every tallied vote, and says which failed', async () => {
    const passed = await build(rec('HB2405'))
    expect(passed.votes.map(v => [v.chamber, v.date, v.desc, v.yea, v.nay, v.passed])).toEqual([
      ['H', '2026-04-27', 'Third consideration and final passage', 182, 18, 1],
      ['S', '2026-06-09', 'Third consideration and final passage', 49, 0, 1],
      ['H', '2026-06-10', 'House concurred in Senate amendments', 188, 14, 1],
    ])
    expect((await build(rec('HB1866'))).votes).toEqual([expect.objectContaining({ yea: 101, nay: 102, total: 203, passed: 0 })])
    // An override needs two thirds, so more yeas than nays still failed.
    const r = rec('HB2401')
    r.actions.push(act('H', 'Motion to override the Governor\'s Veto, defeated', '3077', 'Oct. 25, 2026', '(132-68)'))
    expect((await build(r)).votes.at(-1)).toMatchObject({ yea: 132, passed: 0 })
  })

  it('gives votes on one day in one chamber on the same action their own ids', () => {
    const r = rec('SB1439')
    r.actions.push(act('S', 'Amended on third consideration,', '2015', 'Oct. 20, 2026', '(30-20)'), act('S', 'Amended on third consideration,', '2016', 'Oct. 20, 2026', '(29-21)'))
    expect(paIdKeys('2025_0', r).rollCalls).toEqual([
      '2025_0/SB1439/2026-10-20/S/amended-on-third-consideration/1', '2025_0/SB1439/2026-10-20/S/amended-on-third-consideration/2',
    ])
  })

  it('lists sponsors by chamber and district, and none when they all withdrew', async () => {
    const bill = await build(rec('HB1866'))
    expect(bill.sponsors.map(s => [s.name, s.party, s.role, s.district, s.sponsor_type_id])).toEqual([
      ['Steele', 'D', 'Rep', 'HD-033', 1], ['Sanchez', 'D', 'Rep', 'HD-153', 2], ['Cepeda-Freytiz', 'D', 'Rep', 'HD-129', 2], ['McNeill', 'D', 'Rep', 'HD-133', 2],
    ])
    expect((await build(rec('HB2089'))).sponsors).toEqual([])
    expect(bill.extras).toEqual({
      act: null, memo: 'Ban on Machine Gun Conversion Devices', memoLink: 'https://www.palegis.us/house/co-sponsorship/memo?memoID=47304&document=HB1866',
    })
  })

  it('maps amendments, fiscal notes, referrals, and no calendar at all', async () => {
    const bill = await build(rec('HB2405'))
    expect(bill.amendments).toEqual([expect.objectContaining({
      title: 'Amendment A03307 to Printer\'s No. 3081', chamber: 'S', date: '2026-06-02', adopted: 0,
      state_link: 'https://www.palegis.us/legislation/amendments/text/2025/0/A03307',
    })])
    expect(bill.supplements.map(s => [s.type, s.title, s.date])).toEqual([
      ['Fiscal Note', 'House Fiscal Note, Printer\'s No. 3489', '2026-06-02'],
      ['Fiscal Note', 'Senate Fiscal Note, Printer\'s No. 3489', '2026-06-02'],
      ['Fiscal Note', 'House Fiscal Note, Printer\'s No. 3081', '2026-03-24'],
    ])
    expect(bill.referrals.map(r => [r.chamber, r.name, r.date])).toEqual([
      ['H', 'Appropriations', '2026-03-24'], ['H', 'Appropriations', '2026-04-15'], ['S', 'Appropriations', '2026-05-01'], ['H', 'Rules', '2026-06-10'],
    ])
    expect(bill.referrals[0].committee_id).not.toBe(bill.referrals[2].committee_id)
    expect(bill).not.toHaveProperty('calendar')
  })
})

describe('names and links', () => {
  it('writes names in the case members use', () => {
    expect(['J. HARRIS', 'O\'MARA', 'McNEILL', 'HILL-EVANS', 'D\'ORSIE', 'MACKENZIE'].map(paSponsorName))
      .toEqual(['J. Harris', 'O\'Mara', 'McNeill', 'Hill-Evans', 'D\'Orsie', 'Mackenzie'])
    expect(paCommitteeName('TOURISM, RECREATION AND ECONOMIC DEVELOPMENT')).toBe('Tourism, Recreation and Economic Development')
  })

  it('links a special session\'s bill under its session number', () => {
    expect(paBillUrl('2025_0', rec('HB2401'))).toBe('https://www.palegis.us/legislation/bills/2025/hb2401')
    expect(paBillUrl('2023_1', { body: 'H', type: 'B', number: '0001' })).toBe('https://www.palegis.us/legislation/bills/2023/1/hb1')
  })
})
