import { describe, it, expect } from 'vitest'
import { govinfoAsOf } from '../../../src/providers/govinfo/asOf'
import { parseBillFile, type CongressBillType } from '../../../src/providers/govinfo/map'
import { GOVINFO_STATUS } from '../../../src/providers/govinfo/status'
import { sha256Hex } from '../../../src/providers/sdk'
import { fileType, fixtureFiles } from '../../helpers/govinfoZip'

// Where a federal bill stood on a calendar day, read from the compact record the full read stores (#1150): the
// introduced date, a dated status progress, and the dated actions. Recorded Bill Status files go in.

const BASE_RECORDS_SHA256 = '196e7f929d921135247795fbc33bc5fc2370106a242e993a5e093dfb54a799e3'

const record = async (name: string, type: CongressBillType) =>
  (await parseBillFile(`BILLSTATUS-119${name}.xml`, fixtureFiles.get(`BILLSTATUS-119${name}.xml`)!, { congress: 119, type }, null, { dated: true })).record

// Production reaches parseBillFile with no option, so its record, in memory and stored, is the record it was before
// #1150 (the owner's rule: a production central is byte for byte unchanged). Only the loader script asks for the
// dated fields.
describe('the record production sync makes', () => {
  const parse = async (file: string, dated: boolean) => {
    const type = fileType(file).toUpperCase() as CongressBillType
    return parseBillFile(file, fixtureFiles.get(file)!, { congress: 119, type }, '2026-10-17T00:19:30Z', dated ? { dated: true } : undefined)
  }

  it('has no dated fields, in memory or as stored', async () => {
    for (const file of fixtureFiles.keys()) {
      const { record } = await parse(file, false)
      expect(Object.keys(record), file).not.toContain('progress')
      expect(Object.keys(record), file).not.toContain('actions')
    }
  })

  // The sha-256 of every recorded file's stored JSON, in file order, as computed with parseBillFile on
  // origin/demo-freeze-1136 (the base of #1150) before this change.
  it('is byte for byte the record the base mapping made for every recorded file', async () => {
    const stored: string[] = []
    for (const file of [...fixtureFiles.keys()].sort()) stored.push(JSON.stringify((await parse(file, false)).record))
    expect(await sha256Hex(stored.join('\n'))).toBe(BASE_RECORDS_SHA256)
  })

  it('is the dated record without the two dated fields', async () => {
    for (const file of fixtureFiles.keys()) {
      const { progress: _p, actions: _a, ...dated } = (await parse(file, true)).record
      expect((await parse(file, false)).record, file).toEqual(dated)
      expect((await parse(file, true)).hash, file).toBe((await parse(file, false)).hash)
    }
  })
})

describe('the record of a Bill Status file keeps what a day needs', () => {
  it('lists the status changes in order, with the date each took effect', async () => {
    const r = await record('hr837', 'HR')
    expect(r.progress).toEqual([
      ['2025-01-31', GOVINFO_STATUS.introduced],
      ['2025-01-31', GOVINFO_STATUS.inCommittee],
      ['2025-02-05', GOVINFO_STATUS.passedHouse],
      ['2026-09-30', GOVINFO_STATUS.passedBoth],
      ['2026-10-15', GOVINFO_STATUS.presented],
    ])
    // The last change is the status the record holds.
    expect(r.progress!.at(-1)).toEqual([r.statusDate, r.status])
  })

  it('lists the dated actions, newest first as the feed does', async () => {
    const r = await record('hr837', 'HR')
    expect(r.actions![0]).toEqual(['2026-10-15', 'Presented to President.'])
    expect(r.actions!.at(-1)![0]).toBe('2025-01-31')
    // Every action of the feed that has a date and a text is there.
    expect(r.actions!.every(([date, text]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && text.length > 0)).toBe(true)
  })

  // Twin: the snapshot sync compares this hash, so a bill whose file is unchanged must not look changed because
  // its record gained fields. These are the hashes the files had before the record kept progress and actions.
  it('leaves each file\'s hash as it was, so the sync sees no change in a bill whose file is the same', async () => {
    const hashes = async (name: string, type: CongressBillType) =>
      (await parseBillFile(`BILLSTATUS-119${name}.xml`, fixtureFiles.get(`BILLSTATUS-119${name}.xml`)!, { congress: 119, type }, null)).hash
    expect(await hashes('hr3132', 'HR')).toBe('513e66c4cfeff1cea6aa4b1fdfe837d85d2f97dfd23b31041958292a7808f074')
    expect(await hashes('hr837', 'HR')).toBe('f6ac5a93167dfc67ce821dda0f58e112881a6a3684a2e9255306549edba0fd69')
    expect(await hashes('s2503', 'S')).toBe('838e34e24cba021b531836eccb174a6d9534001965ef406702237eb51e7621f3')
  })

  it('keeps each action text to a bounded length', async () => {
    const xml = fixtureFiles.get('BILLSTATUS-119hr7895.xml')!
      .replace('Committee Consideration and Mark-up Session Held', 'x'.repeat(5000))
    const { record: r } = await parseBillFile('BILLSTATUS-119hr7895.xml', xml, { congress: 119, type: 'HR' }, null, { dated: true })
    const cutText = r.actions!.map(a => a[1]).find(t => t.startsWith('xxx'))!
    expect(cutText).toHaveLength(280)
    // A cut action says so, so a last action never ends mid-sentence without a sign.
    expect(cutText.endsWith('…')).toBe(true)
  })
})

describe('govinfoAsOf', () => {
  it('says a bill introduced after the day was introduced after it', async () => {
    const r = await record('hr7895', 'HR') // introduced 2026-03-12
    expect(govinfoAsOf(r, '2026-03-06')).toEqual({ introducedAfter: true, status: null, lastAction: null })
  })

  it('gives the introduction itself on the day it happened', async () => {
    const r = await record('hr7895', 'HR')
    const held = govinfoAsOf(r, '2026-03-12')!
    expect(held.introducedAfter).toBe(false)
    expect(held.status).toEqual({ status: GOVINFO_STATUS.inCommittee, statusDate: '2026-03-12' })
    expect(held.lastAction).toEqual({ date: '2026-03-12', text: 'Referred to the House Committee on Education and Workforce.' })
  })

  it('rolls a status back across a change after the day, and the last action with it', async () => {
    const r = await record('hr837', 'HR') // passed the House in 2025, the Senate on 2026-09-30
    const held = govinfoAsOf(r, '2026-03-06')!
    expect(held.introducedAfter).toBe(false)
    expect(held.status).toEqual({ status: GOVINFO_STATUS.passedHouse, statusDate: '2025-02-05' })
    expect(held.lastAction!.date).toBe('2026-02-04')
    expect(held.lastAction!.text).toMatch(/^Committee on Energy and Natural Resources\. Ordered to be rep/)
  })

  it('gives the current status and the latest action when nothing has moved since the day', async () => {
    const r = await record('hr837', 'HR')
    const held = govinfoAsOf(r, '2026-12-01')!
    expect(held.status).toEqual({ status: GOVINFO_STATUS.presented, statusDate: '2026-10-15' })
    expect(held.lastAction).toEqual({ date: r.latestAction!.date, text: r.latestAction!.text })
  })

  it('gives the last action of a day with several as the one the feed lists first', async () => {
    const r = await record('hr7895', 'HR')
    const held = govinfoAsOf(r, '2026-06-01')!
    expect(held.status).toEqual({ status: GOVINFO_STATUS.inCommittee, statusDate: '2026-03-12' })
    expect(held.lastAction).toEqual({ date: '2026-05-21', text: expect.stringMatching(/^Ordered to be Reported/) })
  })

  it('gives no status when the progress does not end at the status the record holds', async () => {
    const r = await record('hr837', 'HR')
    const broken = { ...r, progress: r.progress!.slice(0, 3) }
    expect(govinfoAsOf(broken, '2026-03-06')!.status).toBeNull()
  })

  it('reads a record from before progress and actions were kept as far as it can, and guesses nothing', async () => {
    const { progress: _p, actions: _a, ...old } = await record('hr837', 'HR')
    // The status has not changed since the day: known. The last action after the day: unknown, so absent.
    const known = govinfoAsOf(old, '2026-12-01')!
    expect(known.status).toEqual({ status: GOVINFO_STATUS.presented, statusDate: '2026-10-15' })
    expect(known.lastAction).toEqual({ date: old.latestAction!.date, text: old.latestAction!.text })
    // The status changed after the day: unknown.
    const unknown = govinfoAsOf(old, '2026-03-06')!
    expect(unknown.introducedAfter).toBe(false)
    expect(unknown.status).toBeNull()
    expect('lastAction' in unknown).toBe(false)
  })

  // docs/internal/sync-pipeline.md: the feed can list items out of date order, so neither answer may trust list order.
  it('gives the newest action on or before the day when the feed lists actions out of date order', async () => {
    const r = await record('hr837', 'HR')
    const actions: [string, string][] = [['2026-10-15', 'After'], ['2026-01-10', 'Older, listed first'], ['2026-02-04', 'Newer, listed second'], ['2025-02-05', 'Oldest']]
    const held = govinfoAsOf({ ...r, latestAction: { date: '2026-10-15', text: 'After' }, actions }, '2026-03-06')!
    expect(held.lastAction).toEqual({ date: '2026-02-04', text: 'Newer, listed second' })
    // Two on the newest day: the one the feed lists first.
    const tied = govinfoAsOf({ ...r, latestAction: { date: '2026-10-15', text: 'After' }, actions: [['2026-02-04', 'First'], ['2026-01-10', 'Old'], ['2026-02-04', 'Second']] }, '2026-03-06')!
    expect(tied.lastAction).toEqual({ date: '2026-02-04', text: 'First' })
  })

  it('gives the status with the latest date on or before the day when the progress is out of date order', async () => {
    const r = await record('hr837', 'HR')
    const progress: [string, number][] = [
      ['2025-01-31', GOVINFO_STATUS.introduced], ['2025-02-05', GOVINFO_STATUS.passedHouse],
      ['2025-01-31', GOVINFO_STATUS.inCommittee], ['2026-10-15', GOVINFO_STATUS.presented],
    ]
    const held = govinfoAsOf({ ...r, status: GOVINFO_STATUS.presented, statusDate: '2026-10-15', progress }, '2026-03-06')!
    expect(held.status).toEqual({ status: GOVINFO_STATUS.passedHouse, statusDate: '2025-02-05' })
  })

  it('answers null for a record that is not a GovInfo record', () => {
    expect(govinfoAsOf(null, '2026-03-06')).toBeNull()
    expect(govinfoAsOf({ introducedDate: 'soon' }, '2026-03-06')).toBeNull()
  })
})
