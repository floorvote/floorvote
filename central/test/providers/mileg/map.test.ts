import { describe, it, expect } from 'vitest'
import type { XmlNode } from '../../../src/providers/sdk'
import { parseXml } from '../../../src/providers/sdk'
import { analysisInventory, documentInventory, statusInventory } from '../../../src/providers/mileg/inventory'
import {
  MI_STATUS, buildMiBill, miAnalyses, miBillUrl, miNumber, miRecordHash, miStatus, miTexts, miVotes, parseMiName, toMiMasterListEntry,
  type MiAction, type MiDetail, type MiRecord,
} from '../../../src/providers/mileg/map'
import { vocabulary } from '../../../src/providers/mileg/vocabulary'
import { inventoryProblems, unfedExtras } from '../../helpers/fieldInventory'
import { analysesAnswer, documentsAnswer, record, rowsOf, statusFiles } from '../../helpers/milegSite'

const ids = new Map<string, number>()
const id = (key: string) => ids.get(key) ?? ids.set(key, ids.size + 1).get(key)!
const session = { session_id: 1, session_name: '2025-2026 Regular Session', year_start: 2025, year_end: 2026 }
const build = (r: MiRecord, d: Partial<MiDetail> = {}) =>
  buildMiBill(r, { texts: [], analyses: [], ...d }, 9, 'hash', session, { person: id, doc: id, committee: id, subject: id, rollCall: id, bill: id })

/** An element as an object of its leaves, for the inventory. The files that repeat a list's element per item get the item's name. */
const ITEM: Record<string, string> = { sponsors: 'Sponsor', categories: 'Category', historyitems: 'HistoryItem', tiebars: 'TieBar' }
function plain(n: XmlNode, path = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const add = (key: string, value: unknown) => { out[key] = value !== null && typeof value === 'object' ? { ...(out[key] as object), ...value } : value }
  for (const c of n.children) {
    const item = path === '' ? ITEM[c.name] : undefined
    if (c.children.length === 0) {
      if (!item && !(c.name === 'publicact' && c.text === '')) add(c.name, c.text)
    } else if (item && !c.children.some(g => g.name === item)) add(c.name, { [item]: plain(c, c.name) })
    else add(c.name, plain(c, c.name))
  }
  return out
}

describe('the Michigan field inventory', () => {
  it('lists every field of the recorded files and answers', () => {
    expect(inventoryProblems(statusInventory, Object.values(statusFiles()).map(xml => plain(parseXml(xml).root)), vocabulary)).toEqual([])
    expect(inventoryProblems(documentInventory, rowsOf(documentsAnswer).map(n => plain(n, 'row')))).toEqual([])
    expect(inventoryProblems(analysisInventory, rowsOf(analysesAnswer).map(n => plain(n, 'row')))).toEqual([])
  })

  it('feeds every extra', () => {
    expect(unfedExtras(vocabulary, statusInventory)).toEqual([])
  })
})

describe('a status file', () => {
  it('gives the bill its number, sponsors, subjects, and act', () => {
    expect(record('2025-HB-4002')).toMatchObject({
      session: '2025-2026', year: '2025', type: 'HB', number: '4002',
      title: 'Labor: benefits; requirements for an employer to provide earned sick time, modify.',
      amends: 'Amends title and secs. 2, 3, 4, 5, 6, 7, 8 & 12 of 2018 PA 338 (MCL 408.962 et seq.) & adds sec. 3a.',
      sponsors: [{ name: 'Jay DeBoyer', chamber: 'H', district: '63' }, { name: 'John R. Roth', chamber: 'H', district: '104' }, { name: 'Joseph A. Aragona', chamber: 'H', district: '60' }],
      subjects: ['Labor: benefits'],
      act: { number: '2', year: '2025', effective: '2025-02-21' },
    })
  })

  it('reads the older shape, which repeats a list\'s element for each item', () => {
    const r = record('2025-HJR-C')
    expect(r.sponsors).toEqual([{ name: 'James DeSana', chamber: 'H', district: '29' }])
    expect(r.subjects).toEqual(['Constitutional amendments: state', 'Natural resources: fishing', 'Natural resources: hunting'])
    expect(r.actions).toHaveLength(4)
    expect(r.act).toBeNull()
  })

  it('is refused when it isn\'t the bill it is named for, or lacks what every bill has', () => {
    const xml = statusFiles()['2025-HB-4002']
    expect(() => record('2025-HB-4003', xml)).toThrow(/2025-HB-4003 for 2025-2026 holds 2025-HB-4002/)
    expect(() => record('2025-HB-4002', xml.replace(/<sponsors>[\s\S]*<\/sponsors>/, '<sponsors />'))).toThrow(/no title, sponsor, or history/)
    expect(() => record('2025-HB-4002', xml.replace('<sponsorid>H063A', '<sponsorid>'))).toThrow(/sponsor without a name or district/)
    expect(() => record('2025-HB-4002', xml.replace('<historydate>2025-01-09 00:00:00', '<historydate>'))).toThrow(/history line without a date/)
  })

  it('knows the eight kinds of measure by name', () => {
    expect(['2025-HB-4002', '2025-SB-0001', '2026-HJR-AA', '2025-HR-0001', '2026-SCR-0012'].map(n => miNumber(parseMiName(n)!))).toEqual(['HB4002', 'SB1', 'HJRAA', 'HR1', 'SCR12'])
    expect(parseMiName('2025-HLA-4002')).toBeNull()
  })
})

describe('statuses', () => {
  const label = (r: MiRecord) => vocabulary.statuses[miStatus(r).status].label
  const status = (type: string, ...lines: [string, string][]) =>
    miStatus({ type, actions: lines.map(([chamber, text]): MiAction => ({ date: '2025-03-01', chamber, text })) }).status

  it('ends each measure where its history does', () => {
    expect(Object.fromEntries(Object.keys(statusFiles()).map(n => [n, label(record(n))]))).toEqual({
      '2025-HB-4002': 'Became Law', '2025-SB-0166': 'Became Law', '2025-HJR-B': 'On First Chamber Floor',
      '2025-HJR-C': 'In First Chamber Committee', '2025-SCR-0004': 'Adopted', '2026-SCR-0014': 'Adopted',
    })
  })

  it('follows a bill through both chambers', () => {
    const r = record('2025-HB-4002')
    const seen = r.actions.map((_, i) => miStatus({ type: r.type, actions: r.actions.slice(0, i + 1) }).status)
    expect(seen.filter((s, i) => s !== seen[i - 1])).toEqual([
      MI_STATUS.introduced, MI_STATUS.firstCommittee, MI_STATUS.firstFloor, MI_STATUS.passedFirst, MI_STATUS.secondCommittee, MI_STATUS.secondFloor,
      MI_STATUS.returned, MI_STATUS.enrolled, MI_STATUS.presented, MI_STATUS.approved, MI_STATUS.law,
    ])
    expect(miStatus(r).date).toBe('2025-02-25')
  })

  it('goes through conference', () => {
    const r = record('2025-SB-0166')
    const seen = r.actions.map((_, i) => miStatus({ type: r.type, actions: r.actions.slice(0, i + 1) }).status)
    expect(seen).toContain(MI_STATUS.conference)
  })

  it('is defeated when a vote fails, until the vote is reconsidered', () => {
    const r = record('2025-HJR-B')
    const lost = r.actions.findIndex(a => /^not adopted/.test(a.text))
    expect(miStatus({ type: r.type, actions: r.actions.slice(0, lost + 1) }).status).toBe(MI_STATUS.defeated)
  })

  it('leaves a bill both chambers have passed where it is when it is referred again', () => {
    expect(status('SB', ['S', 'INTRODUCED BY SENATOR X'], ['S', 'PASSED ROLL CALL # 1 YEAS 37 NAYS 0 EXCUSED 0 NOT VOTING 0'], ['H', 'passed; given immediate effect Roll Call #2 Yeas 100 Nays 0 Excused 0 Not Voting 0'],
      ['S', 'REFERRED TO COMMITTEE ON GOVERNMENT OPERATIONS'])).toBe(MI_STATUS.returned)
  })

  it('doesn\'t take the second chamber\'s note that the first passed a bill for its own passage', () => {
    expect(status('HB', ['H', 'introduced by Representative X'], ['H', 'passed Roll Call #1 Yeas 60 Nays 40 Excused 0 Not Voting 0'], ['S', 'PASSED BY HOUSE WITH IMMEDIATE EFFECT'])).toBe(MI_STATUS.passedFirst)
  })

  it('adopts a resolution in its own chamber, and a concurrent one in both', () => {
    expect(status('SR', ['S', 'INTRODUCED BY SENATOR X'], ['S', 'ADOPTED'])).toBe(MI_STATUS.adopted)
    expect(status('HCR', ['H', 'introduced by Representative X'], ['H', 'adopted'])).toBe(MI_STATUS.passedFirst)
    expect(status('HCR', ['H', 'introduced by Representative X'], ['H', 'adopted'], ['S', 'ADOPTED'])).toBe(MI_STATUS.adopted)
  })

  it('waits for the first chamber when the second adopts a concurrent resolution with a substitute', () => {
    const r = record('2026-SCR-0014')
    const back = r.actions.findIndex(a => /^RETURNED FROM HOUSE WITH SUBSTITUTE/.test(a.text))
    expect(miStatus({ type: r.type, actions: r.actions.slice(0, back + 1) }).status).toBe(MI_STATUS.returned)
  })

  it('knows a veto', () => {
    expect(status('SB', ['S', 'INTRODUCED BY SENATOR X'], ['S', 'PRESENTED TO GOVERNOR 01/02/2025 10:00 AM'], ['S', 'VETOED BY GOVERNOR 01/10/2025'])).toBe(MI_STATUS.vetoed)
  })
})

describe('votes', () => {
  it('reads each roll call\'s counts, and names one on its own line for the action before it', () => {
    expect(miVotes(record('2025-HB-4002')).map(v => [v.key, v.desc, v.yea, v.nay, v.excused, v.notVoting, v.passed])).toEqual([
      ['2025/H/5', 'Passed; given immediate effect', 67, 38, 0, 5, true],
      ['2025/S/10', 'PASSED; GIVEN IMMEDIATE EFFECT', 26, 10, 1, 0, true],
      ['2025/H/12', 'Senate substitute (S-3) concurred in', 81, 29, 0, 0, true],
    ])
  })

  it('knows a vote that failed', () => {
    expect(miVotes(record('2025-HJR-B')).map(v => v.passed)).toContain(false)
  })
})

describe('the full bill', () => {
  it('has its texts, analyses, votes, referrals, and act', async () => {
    const r = record('2025-HB-4002')
    const b = await build(r, { texts: miTexts(r, rowsOf(documentsAnswer)), analyses: miAnalyses(rowsOf(analysesAnswer)) })
    expect(b.texts.map(t => [t.type, t.date, t.state_link])).toEqual([
      ['Introduced', '2025-01-09', 'https://legislature.mi.gov/documents/2025-2026/billintroduced/House/pdf/2025-HIB-4002.pdf'],
      ['As Passed by the House', '2025-01-23', 'https://legislature.mi.gov/documents/2025-2026/billengrossed/House/pdf/2025-HEBH-4002.pdf'],
      ['As Passed by the Senate', '2025-02-20', 'https://legislature.mi.gov/documents/2025-2026/billengrossed/House/pdf/2025-HEBS-4002.pdf'],
      ['Enrolled', '2025-02-20', 'https://legislature.mi.gov/documents/2025-2026/billenrolled/House/pdf/2025-HNB-4002.pdf'],
      ['Chaptered', '2025-02-25', 'https://legislature.mi.gov/documents/2025-2026/publicact/pdf/2025-PA-0002.pdf'],
    ])
    expect(b.supplements[0]).toMatchObject({ date: '2025-01-14', type: 'House Legislative Analysis', title: 'Summary as Introduced' })
    expect(b.referrals.map(c => [c.chamber, c.name])).toEqual([['H', 'Select Committee on Protecting Michigan Employees and Small Businesses'], ['S', 'Regulatory Affairs']])
    expect(b.votes).toHaveLength(3)
    expect(b.extras).toEqual({ act: 'PA 2 of 2025', effective: '2025-02-21' })
    expect(b.committee).toBeNull()
    expect(b.sponsors.map(s => [s.name, s.role, s.sponsor_type_id])).toEqual([['Jay DeBoyer', 'Rep', 1], ['John R. Roth', 'Rep', 2], ['Joseph A. Aragona', 'Rep', 2]])
    expect(b.state_link).toBe('https://legislature.mi.gov/Bills/Bill?ObjectName=2025-HB-4002')
  })

  it('names the committee that holds it', async () => {
    expect((await build(record('2025-HJR-C'))).committee).toMatchObject({ chamber: 'H', name: 'Natural Resources and Tourism' })
  })

  it('links the bills it is tied to, under their own ids', async () => {
    const r = { ...record('2025-HB-4002'), ties: ['2025-SB-0008'] }
    expect((await build(r)).sasts).toEqual([{ type_id: 0, type: 'Tie-barred', sast_bill_number: 'SB8', sast_bill_id: id('2025-2026/SB8') }])
  })

  it('matches keywords on the statutes it amends as well as its title', async () => {
    const r = record('2025-HB-4002')
    const e = toMiMasterListEntry(r, 9, await miRecordHash(r))
    expect(e).toMatchObject({ number: 'HB4002', status: MI_STATUS.law, last_action: 'assigned PA 2\'25 with immediate effect', last_action_date: '2025-02-25', state_link: miBillUrl(r) })
    expect(e.description).toContain('MCL 408.962')
  })
})

describe('where a printed version is', () => {
  const doc = (path: string, version = 'Introduced'): XmlNode =>
    parseXml(`<d><documenturl>http://${path}</documenturl><Version>${version}</Version><ObjectName>${path.split('/').pop()!.slice(0, -4)}</ObjectName></d>`).root
  const at = 'legislature.mi.gov/documents/2025-2026'

  // Each of these answers 404 at the service's link, and has the PDF here.
  it.each([
    ['HR', 'billAdopted/House/pdf/2025-HAR-0001.pdf', 'resolutionadopted/House/pdf/2025-HAR-0001.pdf'],
    ['SCR', 'billHouse Adopted/Senate/pdf/2025-SACRH-0001.pdf', 'concurrentresolutionadopted/Senate/pdf/2025-SACRH-0001.pdf'],
    ['HJR', 'billIntroduced/House/pdf/2025-HIJR-C.pdf', 'jointresolutionintroduced/House/pdf/2025-HIJR-C.pdf'],
    ['SB', 'billLocal Act/Senate/pdf/2026-LA-0001.pdf', 'localact/pdf/2026-LA-0001.pdf'],
  ])('puts right the service\'s link for a %s', (type, given, right) => {
    expect(miTexts({ type }, [doc(`${at}/${given}`)])[0].url).toBe(`https://${at}/${right}`)
  })

  it('puts a Senate bill\'s Senate version before the House\'s', () => {
    const versions = miTexts({ type: 'SB' }, [doc(`${at}/billEngrossed/Senate/pdf/2025-SEBH-0001.pdf`, 'As Passed by the House'), doc(`${at}/billEngrossed/Senate/pdf/2025-SEBS-0001.pdf`, 'As Passed by the Senate')])
    expect(versions.map(t => t.version)).toEqual(['As Passed by the Senate', 'As Passed by the House'])
  })

  it('takes a document listed twice once', () => {
    const act = () => doc(`${at}/billLocal Act/Senate/pdf/2026-LA-0001.pdf`, 'Local Act')
    expect(miTexts({ type: 'SB' }, [act(), act()])).toHaveLength(1)
  })

  it('refuses a link elsewhere', () => {
    expect(() => miTexts({ type: 'HB' }, [doc('example.com/documents/2025-2026/billIntroduced/House/pdf/a.pdf')])).toThrow(/without a name, version, or link/)
  })
})
