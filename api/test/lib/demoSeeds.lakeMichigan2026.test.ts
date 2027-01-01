import { describe, it, expect } from 'vitest'
import { LAKE_MICHIGAN_2026_03_SEED as seed, LAKE_MICHIGAN_2026_03_DATE as SEED_DATE } from '../../src/lib/demoSeeds/lakeMichigan2026'
import { DEMO_SEEDS } from '../../src/lib/demoSeeds'
import { LM26_BILLS, LM26_COMPANION_BILLS } from '../../src/lib/demoSeeds/lakeMichigan2026/bills'
import { LM_USERS, LM_ROLES, LM_USER_ROLES, LM_CUSTOM_FIELDS } from '../../src/lib/demoSeeds/lakeMichigan/roster'
import { LM_ORG } from '../../src/lib/demoSeeds/lakeMichigan/org'
import type { DemoSeedFeedEvent } from '../../src/lib/demoSeeds/types'
import { parseHandle } from '../../../shared/billHandle'
import { stripHtml, commentPreviewText, COMMENT_PREVIEW_MAX, LEGISLATIVE_EVENT_TYPES } from '../../../shared/feedUtils'
import {
  RECORD_BILLS, RECORD_ACTIONS, RECORD_HEARINGS, RECORD_FEDERAL_BILLS, type RecordBill,
} from '../fixtures/lakeMichigan2026Record'
import { RECORD_WINDOW_BILLS, RECORD_WINDOW_ACTIONS } from '../fixtures/lakeMichigan2026RecordWindow'

/**
 * Guards for the dated Lake Michigan seed (#1138): its legislative content is the real
 * record and nothing else. The record is test/fixtures/lakeMichigan2026Record.ts, an export
 * of what central holds for the tracked bills, so each guard compares the seed with a fact
 * it did not write.
 *
 * The seed says when in days: `daysAgo` and `offsetDays`, counted from the seed's date,
 * 2026-03-06. `dateOf` turns them back into calendar days, which is what the record holds.
 */
const DAY = 86400_000
const dateOf = (daysAgo: number) => new Date(Date.parse(`${SEED_DATE}T00:00:00Z`) - daysAgo * DAY).toISOString().slice(0, 10)
const dateAhead = (offsetDays: number) => dateOf(-offsetDays)

// A bill the seed names only as a companion is known from a narrower export: what it did from March 2 through 6.
const windowBills: RecordBill[] = RECORD_WINDOW_BILLS.map(b => ({ ...b, provider: 'legiscan', status: 0, statusDate: '', progress: [] }))
const recordBillByHandle = new Map<number, RecordBill>([...RECORD_BILLS, ...windowBills].map(b => [b.billId, b]))
const recordBill = (externalId: string) => recordBillByHandle.get(parseHandle(externalId)!)
const actionsOf = (b: RecordBill) => [...RECORD_ACTIONS, ...RECORD_WINDOW_ACTIONS].filter(a => a.state === b.state && a.billNumber === b.billNumber)
const hearingsOf = (b: RecordBill) => RECORD_HEARINGS.filter(h => h.state === b.state && h.billNumber === b.billNumber)
const name = (externalId: string) => {
  const b = recordBill(externalId)
  return b ? `${b.state} ${b.billNumber}` : externalId
}

/** LegiScan's progress events that are a bill's status (the rest are steps, not a status). */
const STATUS_LABELS: Record<number, string> = { 1: 'Introduced', 2: 'Engrossed', 3: 'Enrolled', 4: 'Passed', 5: 'Vetoed', 6: 'Failed' }
/** A LegiScan bill's status on `date`: its newest status event on or before it. */
const statusOn = (b: RecordBill, date: string): string | null => {
  const events = b.progress.filter(p => p.date <= date && STATUS_LABELS[p.event])
  if (events.length === 0) return null
  const newest = events.reduce((a, p) => (p.date >= a.date ? p : a))
  return STATUS_LABELS[newest.event]
}

type Change = { changeType: string; oldValue: string | null; newValue: string | null; detail: string | null; chamber?: string }
const changesOf = (e: DemoSeedFeedEvent) => (e.metadata as { changes?: Change[] }).changes ?? []
const legislativeEvents = [...seed.feedEvents, ...(seed.noPriorityEvents ?? [])]
  .filter(e => LEGISLATIVE_EVENT_TYPES.includes(e.type))
const tracked = seed.priorities.map(p => p.externalId)

describe('lake-michigan-2026-03: legislative feed events are the real record', () => {
  it('reports only actions the record holds for that bill on that date', () => {
    const invented: string[] = []
    for (const e of legislativeEvents) {
      const bill = recordBill(e.externalId)
      const date = dateOf(e.daysAgo)
      if (!bill) { invented.push(`${e.id}: no record for ${e.externalId}`); continue }
      if (e.type !== 'bill_updated') {
        // central's hearings carry no announced-on date, so a notice's day would be made up.
        invented.push(`${e.id}: a ${e.type} event, and the record has no date a hearing was announced or changed`)
        continue
      }
      if (e.minutesLater !== undefined) invented.push(`${e.id}: minutesLater can carry an action off its real day`)
      if (changesOf(e).length === 0) invented.push(`${e.id}: no changes`)
      for (const c of changesOf(e)) {
        if (c.changeType === 'action_added') {
          const real = actionsOf(bill).find(a => a.date === date && a.action === c.newValue)
          if (!real) invented.push(`${e.id}: ${name(e.externalId)} has no action "${c.newValue}" on ${date}`)
          // The chamber the action happened in, as central's change records carry it (the feed reads "Senate action: ...").
          else if (c.chamber !== real.chamber || !real.chamber) invented.push(`${e.id}: "${c.newValue}" was in chamber ${real.chamber}, shown as ${c.chamber}`)
          if (c.detail !== date) invented.push(`${e.id}: action dated ${c.detail}, shown on ${date}`)
        } else if (c.changeType === 'status_change') {
          const dayBefore = dateOf(e.daysAgo + 1)
          const realNew = bill.progress.some(p => p.date === date && STATUS_LABELS[p.event] === c.newValue)
          if (!realNew) invented.push(`${e.id}: ${name(e.externalId)} did not become "${c.newValue}" on ${date}`)
          if (c.oldValue !== statusOn(bill, dayBefore)) invented.push(`${e.id}: ${name(e.externalId)} was "${statusOn(bill, dayBefore)}" before ${date}, not "${c.oldValue}"`)
        } else {
          invented.push(`${e.id}: a ${c.changeType} change, which the record cannot confirm`)
        }
      }
    }
    expect(invented).toEqual([])
  })

  it('shows the weeks before the date as they were: the signing, the 93 to 0 vote, the new bill', () => {
    const has = (billNumber: string, date: string, action: string) => legislativeEvents.some(e =>
      recordBill(e.externalId)?.billNumber === billNumber && dateOf(e.daysAgo) === date
      && changesOf(e).some(c => c.changeType === 'action_added' && c.newValue === action))
    expect(has('SB0006', '2026-03-04', 'Signed by the Governor')).toBe(true)
    expect(has('AB131', '2026-02-19', 'Read a third time and passed, Ayes 93, Noes 0')).toBe(true)
    expect(has('HB5674', '2026-03-05', 'Introduced By Representative Rep. Jennifer Wortz')).toBe(true)
    const lastFourWeeks = legislativeEvents.filter(e => e.daysAgo <= 28)
    expect(lastFourWeeks.length).toBeGreaterThanOrEqual(20)
    expect(new Set(lastFourWeeks.map(e => e.externalId)).size).toBeGreaterThanOrEqual(7)
  })

  it('reports each real action once', () => {
    const seen = new Set<string>()
    for (const e of legislativeEvents) {
      for (const c of changesOf(e).filter(c => c.changeType === 'action_added')) {
        const key = `${e.externalId}|${c.detail}|${c.newValue}`
        expect(seen.has(key), `${e.id} repeats ${key}`).toBe(false)
        seen.add(key)
      }
    }
  })
})

describe('lake-michigan-2026-03: hearings are the real record', () => {
  const hearings = seed.calendarEvents.filter(e => e.source === 'hearing')
  const hhmm = (t: string | null) => (t ?? '').slice(0, 5)
  // One record row is a street address over three lines, cut off by the provider. Its first line is the room.
  const room = (location: string) => location.split('\n')[0].trim()

  it('seeds no hearing the record lacks, or with another date, time, room, or committee', () => {
    const invented: string[] = []
    for (const h of hearings) {
      const bill = h.externalId ? recordBill(h.externalId) : undefined
      if (!bill) { invented.push(`${h.id}: no record for ${h.externalId}`); continue }
      const date = dateAhead(h.offsetDays)
      const real = hearingsOf(bill).some(r =>
        r.date === date && r.time === hhmm(h.time) && room(r.location) === h.location && r.description === h.description)
      if (!real) invented.push(`${h.id}: ${name(h.externalId!)} has no hearing on ${date} at ${hhmm(h.time)} in "${h.location}" (${h.description})`)
    }
    expect(invented).toEqual([])
  })

  // Left off though the record holds them. WI AB131's March 11 Joint Finance session: the bill was referred to Joint
  // Finance on March 10, so the session could not be on a March 6 calendar. IL HB5268 on March 18, 24, and 26: the
  // record does not say when their notices were posted. Nor does it for the two kept, five days out: a notice
  // that close is the usual case, and the team's talk leans on one of them.
  it('has only the two March 11 hearings ahead of the date', () => {
    const upcoming = hearings.filter(h => h.offsetDays > 0)
      .map(h => `${dateAhead(h.offsetDays)} ${name(h.externalId!)} ${hhmm(h.time)}`).sort()
    expect(upcoming).toEqual(['2026-03-11 IL SB4025 15:00', '2026-03-11 MI HB5308 12:00'])
  })

  it('has real hearings behind the date too, and none twice', () => {
    expect(hearings.filter(h => h.offsetDays < 0).length).toBeGreaterThanOrEqual(5)
    const keys = hearings.map(h => `${h.externalId}|${h.offsetDays}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('lake-michigan-2026-03: nothing is dated after 2026-03-06 but the hearings ahead', () => {
  it('dates every seeded row, calendar entry, and date field on or before the date, hearings aside', () => {
    const rows: Array<{ what: string; daysAgo: number; minutesLater?: number }> = [
      ...seed.users.flatMap(u => [
        { what: `user ${u.id} created`, daysAgo: u.createdDaysAgo }, { what: `user ${u.id} last active`, daysAgo: u.lastActiveDaysAgo },
      ]),
      ...seed.positions.map(r => ({ what: `position ${r.id}`, ...r })),
      ...seed.votes.map(r => ({ what: `vote ${r.id}`, ...r })),
      ...seed.comments.map(r => ({ what: `comment ${r.id}`, ...r })),
      ...seed.reactions.map(r => ({ what: `reaction ${r.id}`, ...r })),
      ...seed.mentions.map(r => ({ what: `mention ${r.id}`, ...r })),
      ...seed.feedEvents.map(r => ({ what: `feed event ${r.id}`, ...r })),
      ...(seed.noPriorityEvents ?? []).map(r => ({ what: `feed event ${r.id}`, ...r })),
      ...seed.customFieldValues.map(r => ({ what: `field value ${r.fieldId} on ${r.externalId}`, ...r })),
      ...seed.notes.map(r => ({ what: `note ${r.id}`, ...r })),
      ...seed.teamFieldChanges.map(r => ({ what: `field change ${r.id}`, ...r })),
    ]
    // The reset counts from the start of the date in the seed's zone (lib/demoClock.ts). A row on the date itself
    // may carry working-hour minutes, which the display reads as "Just now" while the demo's clock is earlier
    // (web lib/time.ts). A row anywhere with negative minutes would land on the evening before its day.
    const late = rows
      .filter(r => r.daysAgo < 0 || (r.minutesLater ?? 0) < 0)
      .map(r => `${r.what}: ${r.daysAgo} days ago, ${r.minutesLater ?? 0} minutes later`)
    expect(rows.length).toBeGreaterThan(300)
    // The calendar: nothing ahead of the date but hearings.
    late.push(...seed.calendarEvents.filter(e => e.offsetDays > 0 && e.source !== 'hearing')
      .map(e => `calendar ${e.id} (${e.description}) on ${dateAhead(e.offsetDays)}`))
    // A date a member typed into a date field.
    const dateFields = new Set(seed.customFields.filter(f => f.type === 'date').map(f => f.id))
    late.push(...seed.customFieldValues.filter(v => dateFields.has(v.fieldId) && v.value > SEED_DATE)
      .map(v => `${name(v.externalId)} ${v.fieldId} = ${v.value}`))
    expect(late).toEqual([])
  })

  // WI AB131 was not referred to Joint Finance until March 10, so on the date nobody could name its March 11 session.
  // IL SB4025 reached Local Government on March 4, and the record does not say when its March 11 hearing was posted.
  it('names no hearing in a comment or note that the record cannot show was public yet', () => {
    const b = (n: string) => LM26_BILLS.find(x => x.billNumber === n)!.externalId
    const prose = [...seed.comments, ...seed.notes].map(r => ({ id: r.id, externalId: r.externalId, text: stripHtml(r.content) }))
    const early = prose.filter(r =>
      (r.externalId === b('AB131') && /Joint Finance|the 11th|March 11|Madison/i.test(r.text))
      // Nor does the SB4025 thread say that no hearing is posted: the calendar beside it holds one.
      || (r.externalId === b('SB4025') && /the 11th|March 11|Room 409|3:00|posted|notice/i.test(r.text)))
    expect(early.map(r => `${r.id}: ${r.text}`)).toEqual([])
    const referred = RECORD_ACTIONS.find(a => a.billNumber === 'AB131' && /joint committee on Finance/i.test(a.action))
    expect(referred?.date).toBe('2026-03-10')
  })

  // What became of these bills after the date, which the team could not have known on it.
  it('says nothing in the team\'s words that only happened later', () => {
    const later = [
      /Act 201/, /104-0572/, /105 to 1/, /Senate Joint Resolution 1|SJR ?1/, /third reading order/i, /substitute \(?s-2/i,
      /died|is dead/i, /HB ?8876/,
    ]
    const prose = [
      ...seed.comments.map(c => ({ what: c.id, text: stripHtml(c.content) })),
      ...seed.notes.map(n => ({ what: n.id, text: stripHtml(n.content) })),
      ...seed.customFieldValues.map(v => ({ what: `${v.fieldId} on ${name(v.externalId)}`, text: stripHtml(v.value) })),
      { what: 'bannerText', text: seed.bannerText },
    ]
    const told = prose.flatMap(p => later.filter(re => re.test(p.text)).map(re => `${p.what}: ${re} in "${p.text}"`))
    expect(told).toEqual([])
  })

})

describe('lake-michigan-2026-03: every bill existed on the date', () => {
  it('tracks no bill whose first real action is after the date', () => {
    const late: string[] = []
    for (const externalId of tracked) {
      const bill = recordBill(externalId)
      if (!bill) { late.push(`${externalId}: no record`); continue }
      const first = actionsOf(bill).map(a => a.date).sort()[0]
      if (!first || first > SEED_DATE) late.push(`${name(externalId)}: first action ${first}`)
    }
    expect(late).toEqual([])
    expect(tracked.length).toBe(20)
  })

  it('puts no row on a bill it neither tracks nor names as a companion, and every companion existed on the date', () => {
    const companions = new Map(LM26_COMPANION_BILLS.map(c => [c.externalId, c]))
    for (const c of LM26_COMPANION_BILLS) {
      expect(tracked, `${c.billNumber} is the companion of a tracked bill`).toContain(c.companionOf)
      if (c.jurisdiction === 'WI') {
        // Known from its actions in the week before the date: an action on or before it shows it existed.
        const first = actionsOf(recordBill(c.externalId)!).map(a => a.date).sort()[0]
        expect(first && first <= SEED_DATE, `${c.billNumber} first action ${first}`).toBe(true)
        continue
      }
      const fed = RECORD_FEDERAL_BILLS.find(f => c.jurisdiction === 'US' && f.billNumber === c.billNumber)
      expect(fed, `${c.jurisdiction} ${c.billNumber} has no record`).toBeDefined()
      expect(fed!.introduced <= SEED_DATE, `${c.billNumber} introduced ${fed!.introduced}`).toBe(true)
    }
    const known = new Set([...tracked, ...companions.keys()])
    const rows = [
      ...seed.positions, ...seed.votes, ...seed.comments, ...seed.feedEvents, ...(seed.noPriorityEvents ?? []),
      ...seed.customFieldValues, ...seed.notes, ...seed.teamFieldChanges,
      ...seed.calendarEvents.filter(e => e.externalId !== null),
    ] as Array<{ externalId: string }>
    const stray = [...new Set(rows.map(r => r.externalId).filter(id => !known.has(id)))]
    expect(stray).toEqual([])
  })

  it('lists each tracked bill once, with the status the record gives it on the date', () => {
    expect(LM26_BILLS.map(b => b.externalId).sort()).toEqual([...tracked].sort())
    const wrong: string[] = []
    for (const b of LM26_BILLS) {
      const bill = recordBill(b.externalId)
      if (!bill) { wrong.push(`${b.externalId}: no record`); continue }
      if (bill.billNumber !== b.billNumber || bill.state !== b.jurisdiction) wrong.push(`${b.externalId} is ${name(b.externalId)}, not ${b.jurisdiction} ${b.billNumber}`)
      // A GovInfo bill carries no dated status events, so its status is read off its actions on or before the date:
      // reported once a committee has reported it, in committee while its newest action is a referral.
      const sofar = actionsOf(bill).filter(a => a.date <= SEED_DATE)
      const govinfo = sofar.some(a => /\. Reported by /.test(a.action)) ? 'Reported'
        : sofar.at(-1)?.action.startsWith('Referred to') ? 'In committee' : `unknown (newest action "${sofar.at(-1)?.action}")`
      const expected = bill.provider === 'legiscan' ? statusOn(bill, SEED_DATE) : govinfo
      if (b.status !== expected) wrong.push(`${name(b.externalId)}: ${b.status}, and the record says ${expected}`)
    }
    expect(wrong).toEqual([])
  })

  it('holds a position, a priority, and a view of each bill that fit where it stood on the date', () => {
    const byNumber = (n: string) => LM26_BILLS.find(b => b.billNumber === n)!
    const priority = (n: string) => seed.priorities.find(p => p.externalId === byNumber(n).externalId)?.priority
    // Not failed, not signed into law, not through its second chamber: these stood differently on the date.
    expect(byNumber('AB131').status).toBe('Engrossed')
    expect(byNumber('AB129').status).toBe('Introduced')
    expect(byNumber('SB628').status).toBe('Introduced')
    expect(byNumber('SB4025').status).toBe('Introduced')
    expect(byNumber('HB5308').status).toBe('Introduced')
    expect(byNumber('SB0006').status).toBe('Passed')
    // The bills with a hearing on March 11 are the week's work.
    for (const n of ['HB5308', 'AB131', 'SB4025']) expect(priority(n), n).toBe('high')
    // US SB1523 stands in for US HB8876, which did not exist yet: reported in October 2025 and on the Senate calendar.
    expect(byNumber('SB1523')).toMatchObject({ externalId: 'legiscan:2027870', jurisdiction: 'US', status: 'Reported' })
    expect(LM26_BILLS.some(b => b.billNumber === 'HB8876')).toBe(false)
    // A bill introduced the day before has no official position yet.
    expect(seed.positions.some(p => p.externalId === byNumber('HB5674').externalId)).toBe(false)
  })
})

describe('lake-michigan-2026-03: the team is the Lake Michigan Alliance, in the weeks before the date', () => {
  it('keeps the organization and the roster as they are, and says what is real in place of the old disclaimer', () => {
    expect(seed.slug).toBe('lake-michigan-2026-03')
    // The seed the slug resolves to, declaring its date so the reset and the demo clock count from it (#1134).
    expect(DEMO_SEEDS['lake-michigan-2026-03']).toBe(seed)
    expect(seed.date).toBe(SEED_DATE)
    expect(seed.associationName).toBe(LM_ORG.associationName)
    // The shared roster, but for the persona's name.
    expect(seed.users.map(u => ({ ...u, name: '' }))).toEqual(LM_USERS.map(u => ({ ...u, name: '' })))
    expect(seed.users.filter((u, i) => u.name !== LM_USERS[i].name).map(u => u.id)).toEqual(['demo-user'])
    expect(seed.roles).toBe(LM_ROLES)
    expect(seed.userRoles).toBe(LM_USER_ROLES)
    expect(seed.customFields).toBe(LM_CUSTOM_FIELDS)
    expect(seed.keywords).toBe(LM_ORG.keywords)
    expect(seed.users.find(u => u.id === 'demo-user')!.name).toBe('Wade Rivers')
    expect(seed.bannerText).toMatch(/March 6, 2026/)
    expect(seed.bannerText).toMatch(/fictional/i)
    expect(seed.bannerText).not.toMatch(/hearing dates/i)
    expect(seed.bannerText).not.toMatch(/most recent legislative activity/i)
    expect(seed.bannerText).not.toMatch(/instance/i)
  })

  it('has nobody act before they joined', () => {
    const joined = new Map(seed.users.map(u => [u.id, u.createdDaysAgo]))
    const acts: Array<{ what: string; userId: string; daysAgo: number }> = [
      ...seed.comments.map(c => ({ what: `comment ${c.id}`, userId: c.userId, daysAgo: c.daysAgo })),
      ...seed.votes.map(v => ({ what: `vote ${v.id}`, userId: v.userId, daysAgo: v.daysAgo })),
      ...seed.reactions.map(r => ({ what: `reaction ${r.id}`, userId: r.userId, daysAgo: r.daysAgo })),
      ...seed.positions.map(p => ({ what: `position ${p.id}`, userId: p.setBy, daysAgo: p.daysAgo })),
      ...seed.teamFieldChanges.map(c => ({ what: `field change ${c.id}`, userId: c.userId, daysAgo: c.daysAgo })),
      ...seed.customFieldValues.map(v => ({ what: `field value ${v.fieldId} on ${v.externalId}`, userId: v.setBy, daysAgo: v.daysAgo })),
      ...seed.notes.map(n => ({ what: `note ${n.id}`, userId: 'demo-user', daysAgo: n.daysAgo })),
      ...seed.feedEvents.filter(e => e.userId !== 'system').map(e => ({ what: `feed event ${e.id}`, userId: e.userId, daysAgo: e.daysAgo })),
    ]
    const early = acts.filter(a => !joined.has(a.userId) || a.daysAgo > joined.get(a.userId)!)
      .map(a => `${a.what}: ${a.userId} joined ${joined.get(a.userId)} days ago, acted ${a.daysAgo} days ago`)
    expect(early).toEqual([])
  })

  it('has the team at work on weekdays', () => {
    const weekend = [...seed.comments, ...seed.votes, ...seed.positions, ...seed.teamFieldChanges]
      .filter(r => [0, 6].includes(new Date(`${dateOf(r.daysAgo)}T00:00:00Z`).getUTCDay()))
      .map(r => `${'id' in r ? r.id : ''} on ${dateOf(r.daysAgo)}`)
    expect(weekend).toEqual([])
  })

  it('gives every tracked bill a thread, makes the last week a working week, and puts each comment after the action it is about', () => {
    for (const externalId of tracked) {
      // WI AB131's thread is two comments on purpose: the demo tour's third stop spotlights the whole discussion area.
      const least = externalId === LM26_BILLS.find(b => b.billNumber === 'AB131')!.externalId ? 2 : 3
      expect(seed.comments.filter(c => c.externalId === externalId).length, name(externalId)).toBeGreaterThanOrEqual(least)
    }
    for (const c of seed.comments) {
      const text = commentPreviewText(c.content)
      expect(text.length, `${c.id}: ${text}`).toBeLessThanOrEqual(COMMENT_PREVIEW_MAX)
      expect(c.content).not.toContain('<ul>')
      expect(c.content).not.toContain('<strong>')
    }
    expect(new Set(seed.comments.map(c => c.id)).size).toBe(seed.comments.length)

    for (let daysAgo = 0; daysAgo <= 4; daysAgo++) {
      const talked = new Set(seed.comments.filter(c => c.daysAgo === daysAgo).map(c => c.externalId))
      // The two newest days are kept to one thread each: the feed lists a day's team rows above its legislative rows
      // (the record's actions carry no time of day, so they sit at its start), so a day with many comments buries the
      // day's actions below the first screen. See 'opens the feed on a mix' below.
      expect(talked.size, `bills discussed on ${dateOf(daysAgo)}`).toBeGreaterThanOrEqual(daysAgo <= 1 || daysAgo === 4 ? 1 : 3)
      expect(legislativeEvents.some(e => e.daysAgo === daysAgo), `legislative activity on ${dateOf(daysAgo)}`).toBe(true)
    }

  })

  // Minutes count from the start of the day in the seed's zone, America/Chicago (lib/demoClock.ts).
  const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  /** Every row a person wrote on a bill that carries a time, or sits at the start of its day for want of one. */
  const teamRows = [
    ...seed.comments.map(r => ({ what: `comment ${r.id}`, ...r })),
    ...seed.positions.map(r => ({ what: `position ${r.id}`, ...r })),
    ...seed.teamFieldChanges.map(r => ({ what: `field change ${r.id}`, ...r })),
    ...seed.notes.map(r => ({ what: `note ${r.id}`, ...r, minutesLater: undefined })),
    ...seed.customFieldValues.map(r => ({ what: `field value ${r.fieldId}`, ...r, minutesLater: undefined })),
  ].map(r => ({ what: r.what, externalId: r.externalId, daysAgo: r.daysAgo, at: r.minutesLater ?? 0 }))

  it('stamps no team row on a bill before a hearing or team meeting on that bill that day has started', () => {
    // The record's hearing times are local to the statehouse. Lansing, Indianapolis, and Washington are an hour
    // ahead of Chicago.
    const EASTERN = new Set(['MI', 'IN', 'US'])
    const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
    const early: string[] = []
    let compared = 0
    for (const r of teamRows) {
      const bill = recordBill(r.externalId)
      if (!bill) continue
      const date = dateOf(r.daysAgo)
      const starts = [
        // Every hearing the record holds that day, seeded or not.
        ...hearingsOf(bill).filter(h => h.date === date)
          .map(h => ({ what: h.description, at: toMinutes(h.time) - (EASTERN.has(bill.state) ? 60 : 0) })),
        // The team's own calendar entries on the bill, which are on Chicago time.
        ...seed.calendarEvents.filter(e => e.source === 'custom' && e.externalId === r.externalId && dateAhead(e.offsetDays) === date && e.time)
          .map(e => ({ what: e.description, at: toMinutes(e.time!) })),
      ]
      for (const s of starts) {
        compared++
        if (r.at <= s.at) early.push(`${r.what} on ${name(r.externalId)}, ${date} at ${clock(r.at)}, before "${s.what}" at ${clock(s.at)}`)
      }
    }
    expect(early).toEqual([])
    expect(compared).toBeGreaterThanOrEqual(5)
  })

  // The record gives a floor vote, a referral, or a signing a day and no time. A team row on such a day is stamped
  // at 16:00 or later, late enough for the action to have happened, and after that day's feed event either way.
  it('stamps a comment or a field change on a day its bill acted at 16:00 or later', () => {
    const actionDays = new Set(legislativeEvents.map(e => `${e.externalId}|${e.daysAgo}`))
    const timed = [
      ...seed.comments.map(r => ({ what: `comment ${r.id}`, ...r })),
      ...seed.positions.map(r => ({ what: `position ${r.id}`, ...r })),
      ...seed.teamFieldChanges.map(r => ({ what: `field change ${r.id}`, ...r })),
    ]
    const early = timed
      .filter(r => r.daysAgo > 0 && actionDays.has(`${r.externalId}|${r.daysAgo}`) && (r.minutesLater ?? 0) < 16 * 60)
      .map(r => `${r.what} on ${name(r.externalId)}, ${dateOf(r.daysAgo)} at ${clock(r.minutesLater ?? 0)}`)
    expect(early).toEqual([])
    // The one action whose text carries a time: the Assembly took WI AB131 up at 11:06 AM on February 19.
    const special = RECORD_ACTIONS.find(a => a.billNumber === 'AB131' && a.action.includes('11:06 AM on 2-19-2026'))
    expect(special).toBeDefined()
    const ab131 = LM26_BILLS.find(b => b.billNumber === 'AB131')!.externalId
    const thatDay = timed.filter(r => r.externalId === ab131 && dateOf(r.daysAgo) === '2026-02-19')
    expect(thatDay.length).toBeGreaterThanOrEqual(2)
    for (const r of thatDay) expect(r.minutesLater ?? 0, r.what).toBeGreaterThan(11 * 60 + 6)
    // Nobody votes on a bill or files it under a working group before the day it was introduced is over.
    const born = new Map(tracked.map(id => [id, actionsOf(recordBill(id)!).map(a => a.date).sort()[0]]))
    const unborn = [...seed.votes.map(v => ({ what: `vote ${v.id}`, ...v })), ...teamRows]
      .filter(r => born.has(r.externalId) && (dateOf(r.daysAgo) < born.get(r.externalId)!
        || (dateOf(r.daysAgo) === born.get(r.externalId) && !('at' in r && r.at >= 16 * 60))))
      .map(r => `${r.what} on ${name(r.externalId)}, ${dateOf(r.daysAgo)}`)
    expect(unborn).toEqual([])
  })

  it('keeps every row well formed: references, votes, reactions, mentions, and each field ending on its newest change', () => {
    const uids = new Set(seed.users.map(u => u.id))
    const comments = new Map(seed.comments.map(c => [c.id, c]))
    for (const c of seed.comments) expect(uids.has(c.userId), c.id).toBe(true)
    for (const r of seed.reactions) {
      const c = comments.get(r.commentId)
      expect(c, `reaction ${r.id}`).toBeDefined()
      expect(uids.has(r.userId), r.id).toBe(true)
      expect(r.daysAgo, `reaction ${r.id}`).toBeLessThanOrEqual(c!.daysAgo)
      expect(r.userId, `reaction ${r.id} is on the author's own comment`).not.toBe(c!.userId)
    }
    expect(new Set(seed.reactions.map(r => `${r.commentId}|${r.userId}|${r.emoji}`)).size).toBe(seed.reactions.length)
    expect(new Set(seed.reactions.map(r => r.id)).size).toBe(seed.reactions.length)
    expect(new Set(seed.reactions.map(r => r.emoji)).size).toBeGreaterThanOrEqual(4)
    const nonVoters = new Set(seed.users.filter(u => !u.canVote).map(u => u.id))
    for (const v of seed.votes) {
      expect(uids.has(v.userId), v.id).toBe(true)
      expect(nonVoters.has(v.userId), `${v.id}: ${v.userId} cannot vote`).toBe(false)
      expect(['support', 'oppose', 'neutral']).toContain(v.position)
    }
    expect(new Set(seed.votes.map(v => `${v.externalId}|${v.userId}`)).size).toBe(seed.votes.length)
    for (const p of ['support', 'oppose', 'neutral']) expect(seed.votes.some(v => v.position === p), p).toBe(true)
    expect(new Set(seed.feedEvents.map(e => e.id)).size).toBe(seed.feedEvents.length)

    const members = (roleId: string) => LM_USER_ROLES.filter(ur => ur.roleId === roleId).map(ur => ur.userId)
    const expected: string[] = []
    for (const c of seed.comments) {
      for (const m of c.content.matchAll(/data-id="(user|role):([^"]+)"/g)) {
        const audience = m[1] === 'role' ? members(m[2]) : [m[2]]
        expect(audience.length, `${c.id} mentions ${m[2]}`).toBeGreaterThan(0)
        for (const userId of audience) if (userId !== c.userId) expected.push(`${c.id}|${userId}|${m[1]}|${m[2]}`)
      }
    }
    expect(seed.mentions.map(m => `${m.commentId}|${m.userId}|${m.sourceType}|${m.sourceId}`).sort()).toEqual(expected.sort())
    expect(new Set(seed.mentions.map(m => m.id)).size).toBe(seed.mentions.length)
    for (const m of seed.mentions) expect(m.daysAgo).toBe(seed.comments.find(c => c.id === m.commentId)!.daysAgo)
    expect(seed.mentions.some(m => m.sourceType === 'role')).toBe(true)
    const bell = seed.mentions.filter(m => m.userId === 'demo-user')
    expect(bell.length).toBeGreaterThanOrEqual(3)
    for (const m of bell) expect(m.daysAgo, m.id).toBeLessThanOrEqual(14)

    for (const p of seed.priorities) {
      const changes = seed.teamFieldChanges.filter(c => c.externalId === p.externalId && c.field === 'priority')
      expect(changes.length, `${name(p.externalId)} priority changes`).toBeGreaterThanOrEqual(1)
      const newest = changes.reduce((a, c) => (c.daysAgo <= a.daysAgo ? c : a))
      expect(newest.new, name(p.externalId)).toBe(p.priority)
      expect(changes[0].old, `${name(p.externalId)} first priority`).toBeNull()
    }
    for (const p of seed.positions) {
      const newest = seed.teamFieldChanges.filter(c => c.externalId === p.externalId && c.field === 'position')
        .reduce((a, c) => (c.daysAgo <= a.daysAgo ? c : a))
      expect(newest.new, name(p.externalId)).toBe(p.position)
      expect(seed.positionVocabulary).toContain(p.position)
      expect(seed.users.find(u => u.id === p.setBy)!.role, `${p.id} set by an admin`).toBe('admin')
    }
    const fields = new Map(seed.customFields.map(f => [f.id, f]))
    for (const v of seed.customFieldValues) {
      const f = fields.get(v.fieldId)!
      expect(f, v.fieldId).toBeDefined()
      if (f.type === 'dropdown') expect(f.options).toContain(v.value)
      if (f.type === 'binary') expect(v.value).toBe('1')
    }
    // Every high-priority bill has an official position.
    for (const p of seed.priorities.filter(p => p.priority === 'high')) {
      expect(seed.positions.some(o => o.externalId === p.externalId), name(p.externalId)).toBe(true)
    }
  })
})

// ── What a visitor sees first (#1138 follow-up) ──────────────────────────────

const PRIORITY_RANK: Record<string, number> = { high: 3, medium: 2, low: 1 }
const POSITION_RANK: Record<string, number> = { Support: 5, Oppose: 4, Amend: 3, Monitor: 2, 'No Position': 1 }
/** What the bills list sorts a bill on after the year: priority, then the organization's position (api/src/routes/billsApi/groupList.ts). */
const listKey = (externalId: string): [priority: number, position: number] => [
  PRIORITY_RANK[seed.priorities.find(p => p.externalId === externalId)?.priority ?? ''] ?? 0,
  POSITION_RANK[seed.positions.find(p => p.externalId === externalId)?.position ?? ''] ?? 0,
]
const aheadOrTied = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1])

describe('lake-michigan-2026-03: the bills list opens with a federal bill', () => {
  // The default order is the year (the session in progress ties for every bill here), then priority, then the
  // organization's position, then relevance (the instance's analysis, which the seed does not hold), then last
  // action. A bill in the top priority-and-position tier with at most two others is in the top three whatever
  // those last two say.
  it('puts a US bill in the top three of the default order, by priority and position alone', () => {
    const usBills = LM26_BILLS.filter(b => b.jurisdiction === 'US')
    const guaranteed = usBills.filter(b => {
      const mine = listKey(b.externalId)
      return tracked.filter(o => o !== b.externalId && aheadOrTied(listKey(o), mine)).length <= 2
    })
    expect(guaranteed.map(b => b.billNumber)).toEqual(['HB284'])
    // The tier it shares: High with a Support position, three bills in all.
    const top = tracked.filter(o => aheadOrTied(listKey(o), listKey(guaranteed[0].externalId)))
    expect(top.map(name).sort()).toEqual(['MI HB5308', 'US HB284', 'WI AB131'])
    // Nothing in it is a bill the team has reason to demote: each is a bill the record has moving or the week's work.
    expect(seed.priorities.find(p => p.externalId === guaranteed[0].externalId)?.priority).toBe('high')
  })

  it('keeps the high bills with hearings on March 11 high, and the two Illinois bills that left the top tier out of it for a reason', () => {
    const hb1175 = LM26_BILLS.find(b => b.billNumber === 'HB1175')!.externalId
    const sb4025 = LM26_BILLS.find(b => b.billNumber === 'SB4025')!.externalId
    expect(listKey(hb1175)).toEqual([PRIORITY_RANK.medium, POSITION_RANK.Support])
    expect(listKey(sb4025)).toEqual([PRIORITY_RANK.high, POSITION_RANK.Amend])
    // Each change is a team row with a comment from the same person, minutes before it.
    for (const [id, field] of [[hb1175, 'priority'], [sb4025, 'position']] as const) {
      const change = seed.teamFieldChanges.filter(c => c.externalId === id && c.field === field).at(-1)!
      const said = seed.comments.filter(c => c.externalId === id && c.userId === change.userId && c.daysAgo === change.daysAgo
        && (c.minutesLater ?? 0) <= (change.minutesLater ?? 0))
      expect(said.length, `${name(id)} ${field} change has a comment before it`).toBeGreaterThanOrEqual(1)
    }
  })
})

describe('lake-michigan-2026-03: the feed opens on a mix of legislative and team activity', () => {
  // Minutes from the date's midnight, as the reset stamps them. The feed lists newest first.
  const isTeam = (e: DemoSeedFeedEvent) => !LEGISLATIVE_EVENT_TYPES.includes(e.type)
  const stamp = (e: DemoSeedFeedEvent) => -e.daysAgo * 1440 + (e.minutesLater ?? 0)
  const newestFirst = [...seed.feedEvents].sort((a, b) => stamp(b) - stamp(a))
  /** A feed card is one bill, or one companion group, on one day. */
  const groupOf = new Map(LM26_COMPANION_BILLS.map(c => [c.externalId, c.companionOf]))
  const card = (e: DemoSeedFeedEvent) => `${groupOf.get(e.externalId!) ?? e.externalId}|${e.daysAgo}`

  // The newest ten: the real actions of the last two days, and the team's talk about them. A US bill's card needs a
  // team row among them (the record has no federal action that week), which costs one real action its place.
  it('has four legislative and six team events among the newest ten', () => {
    const first = newestFirst.slice(0, 10)
    expect(first.filter(e => !isTeam(e)).length).toBe(4)
    expect(first.filter(isTeam).length).toBe(6)
    // And not buried: a legislative event is among the newest two.
    expect(newestFirst.slice(0, 2).some(e => !isTeam(e))).toBe(true)
  })

  it('has a US bill among the first three cards, though the record has no federal action that week', () => {
    const cards: string[] = []
    for (const e of newestFirst) { if (!cards.includes(card(e))) cards.push(card(e)) }
    const firstThree = cards.slice(0, 3)
    const federal = (key: string) => LM26_BILLS.find(b => b.externalId === key.split('|')[0])?.jurisdiction === 'US'
    expect(firstThree.filter(federal).length).toBeGreaterThanOrEqual(1)
    const key = firstThree.find(federal)!
    // Its card is team rows only: nothing federal was real that week.
    expect(newestFirst.filter(e => card(e) === key).every(isTeam)).toBe(true)
    expect(legislativeEvents.filter(e => e.daysAgo <= 4 && LM26_BILLS.find(b => b.externalId === e.externalId)?.jurisdiction === 'US')).toEqual([])
  })

  it('opens on a bill that shows both: the newest card holds a real action and the team talking about the bill', () => {
    const newestAt = stamp(newestFirst[0])
    const openers = newestFirst.filter(e => stamp(e) === newestAt)
    // Rows at the same instant would leave the first card to chance, so they are all one card.
    expect(new Set(openers.map(card)).size).toBe(1)
    const cardEvents = seed.feedEvents.filter(e => card(e) === card(openers[0]))
    expect(cardEvents.some(e => !isTeam(e))).toBe(true)
    expect(cardEvents.some(isTeam)).toBe(true)
    // The newest row is a morning team comment on the demo date itself.
    expect(newestAt).toBeGreaterThan(0)
    expect(newestAt).toBeLessThan(1440)
    // Every legislative event in the newest ten is a real action on its own day: the guards above hold for the rest.
    for (const e of newestFirst.slice(0, 10).filter(e => !isTeam(e))) expect(changesOf(e).length, e.id).toBeGreaterThan(0)
  })
})

describe('lake-michigan-2026-03: timing audit', () => {
  const dayOf = (daysAgo: number) => dateOf(daysAgo)
  const stampOf = (r: { daysAgo: number; minutesLater?: number }) => -r.daysAgo * 1440 + (r.minutesLater ?? 0)
  const happened = (externalId: string, date: string) => {
    const bill = recordBill(externalId)
    return legislativeEvents.some(e => e.externalId === externalId && dayOf(e.daysAgo) === date)
      || (bill !== undefined && hearingsOf(bill).some(h => h.date === date))
  }
  const previousDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - DAY).toISOString().slice(0, 10)

  it('says "today" only on a day its bill acted or was heard, and "yesterday" only the day after', () => {
    const wrong: string[] = []
    for (const c of seed.comments) {
      const text = stripHtml(c.content)
      const date = dayOf(c.daysAgo)
      if (/\btoday\b/i.test(text) && !happened(c.externalId, date)) wrong.push(`${c.id} says "today" on ${date}: ${text}`)
      if (/\byesterday\b/i.test(text) && !happened(c.externalId, previousDay(date))) wrong.push(`${c.id} says "yesterday" on ${date}: ${text}`)
    }
    expect(wrong).toEqual([])
  })

  it('stamps the comment that opens the feed in the morning of the demo date, after the report it answers', () => {
    const top = seed.comments.filter(c => c.daysAgo === 0).sort((x, y) => (y.minutesLater ?? 0) - (x.minutesLater ?? 0))[0]
    expect(top.id).toBe('lm26-c-wi-ab131-2')
    expect(top.minutesLater).toBe(9 * 60 + 20)
    for (const c of seed.comments.filter(c => c.daysAgo === 0)) {
      expect(c.minutesLater ?? 0, c.id).toBeGreaterThanOrEqual(9 * 60)
      expect(c.minutesLater ?? 0, c.id).toBeLessThanOrEqual(12 * 60)
    }
  })

  it('says nothing that depends on the visitor\'s hour in a row on the date itself', () => {
    const wrong = seed.comments.filter(c => c.daysAgo === 0 && /afternoon|evening|tonight|\bnoon\b|this hour/i.test(stripHtml(c.content)))
    expect(wrong.map(c => c.id)).toEqual([])
  })

  it('stamps team comments within a working day, and no two on different bills at the same minute in the last week', () => {
    const odd = seed.comments.filter(c => ((c.minutesLater ?? 0) < 9 * 60 || (c.minutesLater ?? 0) > 18 * 60))
    expect(odd.map(c => `${c.id} at ${c.minutesLater}`)).toEqual([])
    const seen = new Map<string, string>()
    const same: string[] = []
    for (const c of seed.comments.filter(c => c.daysAgo >= 1 && c.daysAgo <= 7)) {
      const key = `${c.daysAgo}|${c.minutesLater}`
      const earlier = seen.get(key)
      if (earlier && earlier !== c.externalId) same.push(`${c.id} and a comment on ${name(earlier)} at ${dayOf(c.daysAgo)} minute ${c.minutesLater}`)
      seen.set(key, c.externalId)
    }
    expect(same).toEqual([])
  })

  it('stamps every reaction after the comment it answers, and every reply after what it replies to', () => {
    const comments = new Map(seed.comments.map(c => [c.id, c]))
    const early = seed.reactions.filter(r => {
      const c = comments.get(r.commentId)!
      // A comment with minutes is answered on a later instant. One on the date itself shares its start of day.
      return stampOf(r) < stampOf(c) || (stampOf(r) === stampOf(c) && (c.minutesLater ?? 0) > 0)
    })
    expect(early.map(r => r.id)).toEqual([])
    // A mention is read off its comment, so it carries the comment's own instant.
    for (const m of seed.mentions) expect(stampOf(m), m.id).toBe(stampOf(comments.get(m.commentId)!) - (comments.get(m.commentId)!.minutesLater ?? 0))
  })
})
