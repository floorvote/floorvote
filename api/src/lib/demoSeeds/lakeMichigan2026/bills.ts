import type { DemoSeed, DemoSeedCalendarEvent, DemoSeedFeedEvent, DemoSeedFieldChange } from '../types'
import { AFTER_THE_DAY, daysBefore, on } from './dates'

// The bills the Lake Michigan Alliance tracks, as they stood on 2026-03-06.
//
// Everything legislative in this file is the public record and nothing else: each action is
// one the bill's history holds, word for word, on the day it holds it, and each hearing is
// one central holds, with its date, time, room, and committee. Nothing is invented and
// nothing is moved to a livelier day. The record is test/fixtures/lakeMichigan2026Record.ts,
// and demoSeeds.lakeMichigan2026.test.ts fails on any row here that disagrees with it.
//
// Only the team is fiction: who set which priority and position, and when. Those are dated
// in the weeks before 2026-03-06, after each person joined (roster.ts), and each fits where
// its bill really stood that day, not where it ended up.

/** The handle of each bill by name, so a row reads as its bill. */
export const BILL = {
  miHb4427: 'legiscan:2029026',
  miHb4768: 'legiscan:2041788',
  miHb5308: 'legiscan:2055958',
  miHb5674: 'legiscan:2129983',
  miSb0771: 'legiscan:2095619',
  wiAb129: 'legiscan:2006944',
  wiAb131: 'legiscan:2006749',
  wiSb56: 'legiscan:1979645',
  wiSb628: 'legiscan:2052600',
  ilHb1175: 'legiscan:1906052',
  ilHb2516: 'legiscan:1952725',
  ilHb5268: 'legiscan:2109237',
  ilSb4025: 'legiscan:2111275',
  inHb1124: 'legiscan:2061476',
  inSb0006: 'legiscan:2056216',
  inSb0188: 'legiscan:2065860',
  usHb284: 'legiscan:1910159',
  usHb583: 'legiscan:1933798',
  usHb6668: 'legiscan:2058690',
  usSb1523: 'legiscan:2027870',
  // Companions, not tracked themselves (LM26_COMPANION_BILLS).
  usSb3457: 'legiscan:2058679',
  wiSb128: 'legiscan:2007625',
} as const

/**
 * The tracked bills. `status` is the bill's status on 2026-03-06, which a test derives from
 * the record's dated status events; the comment says where it stood in plain words.
 *
 * US HB8876, which the undated seed tracks, is not here: it was introduced 2026-05-19.
 * US SB1523 takes its place, the one water bill among the demo's other federal bills on the
 * date that the seed did not already track or pair as a companion.
 * The federal bills are handled by central's ids, which stayed the same when the demo's
 * federal bills moved from LegiScan to GovInfo, so their handles resolve as before.
 */
export const LM26_BILLS: Array<{
  externalId: string
  jurisdiction: 'MI' | 'WI' | 'IL' | 'IN' | 'US'
  billNumber: string
  theme: string
  status: 'Introduced' | 'Engrossed' | 'Enrolled' | 'Passed' | 'In committee' | 'Reported'
}> = [
  // Passed the House 94 to 10 on 2025-10-30. In Senate Local Government since 2025-11-05, with no hearing set.
  { externalId: BILL.miHb4427, jurisdiction: 'MI', billNumber: 'HB4427', theme: 'Beaches & Shoreline', status: 'Engrossed' },
  // In House Natural Resources and Tourism since 2025-08-13. Nothing since.
  { externalId: BILL.miHb4768, jurisdiction: 'MI', billNumber: 'HB4768', theme: 'Drinking Water', status: 'Introduced' },
  // Introduced 2025-12-02, in House Natural Resources and Tourism, which hears it March 11. (It passed the House in April.)
  { externalId: BILL.miHb5308, jurisdiction: 'MI', billNumber: 'HB5308', theme: 'Invasive Species', status: 'Introduced' },
  // Introduced the day before, 2026-03-05, and referred to Government Operations.
  { externalId: BILL.miHb5674, jurisdiction: 'MI', billNumber: 'HB5674', theme: 'Drinking Water', status: 'Introduced' },
  // Introduced 2026-01-28. Senate Natural Resources and Agriculture heard it March 3 and has not reported it.
  { externalId: BILL.miSb0771, jurisdiction: 'MI', billNumber: 'SB0771', theme: 'Septic & Wastewater', status: 'Introduced' },
  // In Assembly Education since 2025-03-13, with no hearing. (It failed on March 23, after the date.)
  { externalId: BILL.wiAb129, jurisdiction: 'WI', billNumber: 'AB129', theme: 'Drinking Water', status: 'Introduced' },
  // Passed the Assembly 93 to 0 on 2026-02-19. A Senate committee recommended concurrence 5 to 0 on the date itself,
  // (Joint Finance took it up March 11, after a referral on March 10, so that session is not on this calendar. Signed April 6.)
  { externalId: BILL.wiAb131, jurisdiction: 'WI', billNumber: 'AB131', theme: 'PFAS & Contaminants', status: 'Engrossed' },
  // Law since July 2025: 2025 Wisconsin Act 8.
  { externalId: BILL.wiSb56, jurisdiction: 'WI', billNumber: 'SB56', theme: 'Lead Service Lines', status: 'Passed' },
  // Out of its Senate committee 4 to 1 on 2026-02-19 and available for scheduling. (It failed on March 23.)
  { externalId: BILL.wiSb628, jurisdiction: 'WI', billNumber: 'SB628', theme: 'Water Withdrawal', status: 'Introduced' },
  // Back on the House calendar for second reading since 2026-02-13, after a year in Rules.
  { externalId: BILL.ilHb1175, jurisdiction: 'IL', billNumber: 'HB1175', theme: 'Great Lakes', status: 'Introduced' },
  // Law since 2025-08-15: Public Act 104-0231.
  { externalId: BILL.ilHb2516, jurisdiction: 'IL', billNumber: 'HB2516', theme: 'PFAS & Contaminants', status: 'Passed' },
  // Filed 2026-02-05, assigned to House Energy & Environment February 24, committee amendment filed March 2.
  { externalId: BILL.ilHb5268, jurisdiction: 'IL', billNumber: 'HB5268', theme: 'Water Withdrawal', status: 'Introduced' },
  // Filed 2026-02-06, re-assigned from Appropriations to Senate Local Government March 4, which hears it March 11.
  // (Signed July 10.)
  { externalId: BILL.ilSb4025, jurisdiction: 'IL', billNumber: 'SB4025', theme: 'Lead Service Lines', status: 'Introduced' },
  // In House Public Health since 2026-01-05, with no hearing.
  { externalId: BILL.inHb1124, jurisdiction: 'IN', billNumber: 'HB1124', theme: 'Drinking Water', status: 'Introduced' },
  // Signed two days before, 2026-03-04: Public Law 65.
  { externalId: BILL.inSb0006, jurisdiction: 'IN', billNumber: 'SB0006', theme: 'Septic & Wastewater', status: 'Passed' },
  // Withdrawn 2026-01-12, six days after it was filed. LegiScan's status stays Introduced.
  { externalId: BILL.inSb0188, jurisdiction: 'IN', billNumber: 'SB0188', theme: 'Beaches & Shoreline', status: 'Introduced' },
  // In the House Water Resources and Environment Subcommittee since 2025-01-10.
  { externalId: BILL.usHb284, jurisdiction: 'US', billNumber: 'HB284', theme: 'Great Lakes', status: 'In committee' },
  // In the same subcommittee since 2025-01-22.
  { externalId: BILL.usHb583, jurisdiction: 'US', billNumber: 'HB583', theme: 'Beaches & Shoreline', status: 'In committee' },
  // Introduced 2025-12-11, referred to the same subcommittee 2026-02-02.
  { externalId: BILL.usHb6668, jurisdiction: 'US', billNumber: 'HB6668', theme: 'PFAS & Contaminants', status: 'In committee' },
  // Reported by Senate Commerce, Science, and Transportation on 2025-10-21 with a substitute, and on the Senate
  // calendar since. Nothing in the feed: its five actions and its one committee meeting are all from 2025.
  { externalId: BILL.usSb1523, jurisdiction: 'US', billNumber: 'SB1523', theme: 'Great Lakes', status: 'Reported' },
]

/**
 * The identical Senate companions of two tracked federal bills, which the operator delivers
 * into the demo so each pair forms a group. The team's rows on them say only that the two
 * are companions. A row on a bill the instance lacks no-ops.
 *
 * The undated seed also engages two Wisconsin companions (SB128, AB59). SB128, the Senate side
 * of AB131, is here for what it really did in the last two days: it reported out of the same
 * Senate committee on March 5 and 6. The team's rows are on AB131. AB59 is left out: nothing
 * in the record this seed is checked against shows it acted, or existed, on the date.
 */
export const LM26_COMPANION_BILLS: Array<{
  externalId: string
  jurisdiction: 'WI' | 'US'
  billNumber: string
  /** The tracked bill this one is the identical companion of. */
  companionOf: string
}> = [
  { externalId: BILL.usSb3457, jurisdiction: 'US', billNumber: 'SB3457', companionOf: BILL.usHb6668 },
  { externalId: BILL.wiSb128, jurisdiction: 'WI', billNumber: 'SB128', companionOf: BILL.wiAb131 },
]

// ── Legislative activity: the real record ────────────────────────────────────
//
// One feed event per bill per day it acted, from 2025-12-08, the week the alliance started
// on FloorVote, through the date. Each action is in the bill's history on that day, and
// carries the day (`detail`) and the chamber it happened in, as central's change records do. A status change is one of
// LegiScan's dated status events. No event carries minutes: it sits on its own day whatever
// time the demo was reset.
//
// Hearings get no feed event. central keeps when a hearing is, not when it was announced or
// changed, so a notice in the feed would need an invented day. The calendar holds them.

type Status = 'Introduced' | 'Engrossed' | 'Enrolled' | 'Passed'
/** The chamber an action happened in, as the record gives it: House, Senate, or (Wisconsin) Assembly. */
type Chamber = 'H' | 'S' | 'A'
/**
 * One bill's actions on one day, all in `chamber` (which is not always the bill's own: a Senate
 * committee reports an Assembly bill). An action in the other chamber that day is a `[chamber, text]` pair.
 */
const acted = (
  externalId: string, slug: string, date: string, chamber: Chamber, actions: Array<string | [Chamber, string]>,
  status?: { from: Status; to: Status },
): DemoSeedFeedEvent => ({
  id: `lm26-fe-u-${slug}-${date}`,
  type: 'bill_updated',
  externalId,
  userId: 'system',
  daysAgo: daysBefore(date),
  metadata: { changes: [
    ...(status ? [{ changeType: 'status_change', oldValue: status.from, newValue: status.to, detail: null }] : []),
    ...actions.map(a => typeof a === 'string' ? [chamber, a] as const : a).map(([c, action]) => (
      { changeType: 'action_added', oldValue: null, newValue: action, detail: date, chamber: c })),
  ] },
})

export const LM26_BILL_UPDATED_EVENTS: DemoSeedFeedEvent[] = [
  // IN SB0006: first reading to the Governor's signature, all inside the window.
  acted(BILL.inSb0006, 'in-sb0006', '2025-12-08', 'S', ['Authored by Senator Niemeyer', 'First reading: referred to Committee on Local Government']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-01-08', 'S', ['Committee report: amend do pass, adopted', 'Senator Dernulc added as second author']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-01-12', 'S', ['Amendment #1 (Niemeyer) prevailed; voice vote', 'Second reading: amended, ordered engrossed']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-01-13', 'S', ['Third reading: passed; Roll Call 24: yeas 49, nays 0', 'House sponsor: Representative Slager']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-01-14', 'S', ['Referred to the House'], { from: 'Introduced', to: 'Engrossed' }),
  acted(BILL.inSb0006, 'in-sb0006', '2026-01-20', 'H', ['First reading: referred to Committee on Utilities, Energy and Telecommunications']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-02-17', 'H', ['Committee report: amend do pass, adopted']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-02-19', 'H', ['Second reading: ordered engrossed']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-02-23', 'H', ['Third reading: passed; Roll Call 303: yeas 91, nays 2']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-02-24', 'H', ['Returned to the Senate with amendments', ['S', 'Motion to concur filed']], { from: 'Engrossed', to: 'Enrolled' }),
  acted(BILL.inSb0006, 'in-sb0006', '2026-02-25', 'S', ['Senate concurred with House amendments; Roll Call 268: yeas 45, nays 0']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-02-26', 'S', ['Signed by the President Pro Tempore', ['H', 'Signed by the Speaker']]),
  acted(BILL.inSb0006, 'in-sb0006', '2026-02-27', 'S', ['Signed by the President of the Senate']),
  acted(BILL.inSb0006, 'in-sb0006', '2026-03-04', 'S', ['Signed by the Governor', 'Public Law 65'], { from: 'Enrolled', to: 'Passed' }),

  // IN HB1124: referred, and nothing since.
  acted(BILL.inHb1124, 'in-hb1124', '2026-01-05', 'H', ['Coauthored by Representative Aylesworth', 'Authored by Representative Jackson C', 'First reading: referred to Committee on Public Health']),

  // IN SB0188: filed and withdrawn within a week.
  acted(BILL.inSb0188, 'in-sb0188', '2026-01-06', 'S', ['Authored by Senator Bohacek', 'First reading: referred to Committee on Natural Resources']),
  acted(BILL.inSb0188, 'in-sb0188', '2026-01-12', 'S', ['Withdrawn']),

  // MI SB0771 and MI HB5674: each introduced inside the window.
  acted(BILL.miSb0771, 'mi-sb0771', '2026-01-28', 'S', ['Introduced By Senator Sam Singh', 'Referred To Committee On Natural Resources And Agriculture']),
  acted(BILL.miHb5674, 'mi-hb5674', '2026-03-05', 'H', ['Introduced By Representative Rep. Jennifer Wortz', 'Read A First Time', 'Referred To Committee On Government Operations']),

  // US HB6668
  acted(BILL.usHb6668, 'us-hb6668', '2025-12-11', 'H', ['Introduced in House', 'Referred to the House Committee on Transportation and Infrastructure.']),
  acted(BILL.usHb6668, 'us-hb6668', '2026-02-02', 'H', ['Referred to the Subcommittee on Water Resources and Environment.']),

  // WI AB131: out of Assembly Environment, through the Assembly 93 to 0, and into the Senate.
  acted(BILL.wiAb131, 'wi-ab131', '2026-01-19', 'A', ['Assembly Substitute Amendment 1 offered by Representative Mursau']),
  acted(BILL.wiAb131, 'wi-ab131', '2026-01-21', 'A', ['Public hearing held']),
  acted(BILL.wiAb131, 'wi-ab131', '2026-02-18', 'A', [
    'Executive action taken',
    'Report passage recommended by Committee on Environment, Ayes 4, Noes 2',
    'Referred to committee on Rules',
    'Made a special order of business at 11:06 AM on 2-19-2026 pursuant to Assembly Resolution 14',
  ]),
  acted(BILL.wiAb131, 'wi-ab131', '2026-02-19', 'A', [
    'Assembly Substitute Amendment 2 offered by Representative Mursau',
    'Assembly Substitute Amendment 2 adopted',
    'Read a third time and passed, Ayes 93, Noes 0',
    'Ordered immediately messaged',
  ], { from: 'Introduced', to: 'Engrossed' }),
  acted(BILL.wiAb131, 'wi-ab131', '2026-02-23', 'S', ['Received from Assembly']),
  acted(BILL.wiAb131, 'wi-ab131', '2026-02-27', 'S', ['Read first time and referred to committee on Natural Resources, Veteran and Military Affairs']),
  acted(BILL.wiAb131, 'wi-ab131', '2026-03-05', 'S', ['Executive action taken']),
  // The date itself: the newest thing in the feed.
  acted(BILL.wiAb131, 'wi-ab131', '2026-03-06', 'S', [
    'Report concurrence recommended by Committee on Natural Resources, Veteran and Military Affairs, Ayes 5, Noes 0',
    'Available for scheduling',
  ]),

  // WI SB128, AB131's Senate companion: the same committee, the same two days. Its events join AB131's card.
  acted(BILL.wiSb128, 'wi-sb128', '2026-03-05', 'S', ['Executive action taken']),
  acted(BILL.wiSb128, 'wi-sb128', '2026-03-06', 'S', [
    'Report passage as amended recommended by Committee on Natural Resources, Veteran and Military Affairs, Ayes 5, Noes 0',
    'Report adoption of Senate Substitute Amendment 2 recommended by Committee on Natural Resources, Veteran and Military Affairs, Ayes 5, Noes 0',
    'Available for scheduling',
  ]),

  // WI SB628: heard in December, out of committee in February.
  acted(BILL.wiSb628, 'wi-sb628', '2025-12-18', 'S', ['Public hearing held']),
  acted(BILL.wiSb628, 'wi-sb628', '2026-01-02', 'S', ['Fiscal estimate received']),
  acted(BILL.wiSb628, 'wi-sb628', '2026-02-17', 'S', ['Senate Amendment 1 offered by Senator James']),
  acted(BILL.wiSb628, 'wi-sb628', '2026-02-19', 'S', [
    'Executive action taken',
    'Report adoption of Senate Amendment 1 recommended by Committee on Natural Resources, Veteran and Military Affairs, Ayes 4, Noes 1',
    'Report passage as amended recommended by Committee on Natural Resources, Veteran and Military Affairs, Ayes 4, Noes 1',
    'Available for scheduling',
  ]),

  // IL HB1175: out of Rules after ten months.
  acted(BILL.ilHb1175, 'il-hb1175', '2026-02-11', 'H', ['Approved for Consideration Rules Committee; 005-000-000']),
  acted(BILL.ilHb1175, 'il-hb1175', '2026-02-13', 'H', ['Placed on Calendar 2nd Reading - Standard Debate']),

  // IL HB5268 and IL SB4025: each filed in February.
  acted(BILL.ilHb5268, 'il-hb5268', '2026-02-05', 'H', ['Filed with the Clerk by Rep. Robyn Gabel']),
  acted(BILL.ilHb5268, 'il-hb5268', '2026-02-10', 'H', ['First Reading', 'Referred to Rules Committee']),
  acted(BILL.ilHb5268, 'il-hb5268', '2026-02-24', 'H', ['Assigned to Energy & Environment Committee']),
  acted(BILL.ilHb5268, 'il-hb5268', '2026-03-02', 'H', ['House Committee Amendment No. 1 Filed with Clerk by Rep. Robyn Gabel', 'House Committee Amendment No. 1 Referred to Rules Committee']),
  acted(BILL.ilSb4025, 'il-sb4025', '2026-02-06', 'S', ['Filed with Secretary by Sen. Ram Villivalam', 'First Reading', 'Referred to Assignments']),
  acted(BILL.ilSb4025, 'il-sb4025', '2026-02-24', 'S', ['Assigned to Appropriations']),
  acted(BILL.ilSb4025, 'il-sb4025', '2026-03-03', 'S', ['Re-referred to Assignments']),
  acted(BILL.ilSb4025, 'il-sb4025', '2026-03-04', 'S', ['Re-assigned to Local Government']),
]

// ── The calendar ─────────────────────────────────────────────────────────────
//
// Hearings are central's, verbatim, from the week the alliance started on FloorVote through
// March: ten behind the date and two ahead of it.
//
// Four real hearings in that span are left off. WI AB131 in Joint Finance on March 11: the bill
// was referred to Joint Finance on March 10, so no calendar on March 6 could have held it.
// IL HB5268 on March 18, 24, and 26: the record does not say when their notices were posted,
// so nothing shows they were public by March 6.
const hearing = (
  externalId: string, slug: string, date: string, time: string, location: string, description: string,
): DemoSeedCalendarEvent => ({
  id: `lm26-hearing-${slug}-${date}`, externalId, source: 'hearing',
  offsetDays: 0 - daysBefore(date), time: `${time}:00`, location, description,
})
const teamEvent = (
  id: string, date: string, time: string | null, location: string | null, description: string, externalId: string | null = null,
): DemoSeedCalendarEvent => ({
  id: `lm26-event-${id}`, externalId, source: 'custom',
  offsetDays: 0 - daysBefore(date), time: time === null ? null : `${time}:00`, location, description,
})

const WI_SENATE_NR = 'Senate Natural Resources, Veteran and Military Affairs'
const IN_HOUSE_UTILITIES = 'House Utilities, Energy and Telecommunications Hearing'
const IL_HOUSE_EE = 'House Energy & Environment Committee Hearing'

export const LM26_CALENDAR_EVENTS: DemoSeedCalendarEvent[] = [
  // Ahead of the date.
  hearing(BILL.miHb5308, 'mi-hb5308', '2026-03-11', '12:00', 'Room 519, House Office Building', 'House Natural Resources and Tourism'),
  hearing(BILL.ilSb4025, 'il-sb4025', '2026-03-11', '15:00', 'Room 409', 'Senate Local Government Committee Hearing'),

  // Behind it.
  hearing(BILL.wiAb131, 'wi-ab131', '2026-03-05', '13:00', '7 South', `${WI_SENATE_NR} Executive Session`),
  // The record's room for this one is a street address over three lines, cut short. This is its first line.
  hearing(BILL.miSb0771, 'mi-sb0771', '2026-03-03', '14:30', 'Room 1300, Binsfeld Office Building', 'Senate Natural Resources and Agriculture'),
  hearing(BILL.wiSb628, 'wi-sb628', '2026-02-19', '10:00', '7 south', `${WI_SENATE_NR} Executive Session`),
  hearing(BILL.wiAb131, 'wi-ab131', '2026-02-18', '11:30', '328 Northwest', 'Assembly Environment Executive Session'),
  hearing(BILL.inSb0006, 'in-sb0006', '2026-02-17', '10:30', 'Room 156-A', IN_HOUSE_UTILITIES),
  hearing(BILL.inSb0006, 'in-sb0006', '2026-02-10', '11:00', 'Room 156-A', IN_HOUSE_UTILITIES),
  hearing(BILL.wiAb131, 'wi-ab131', '2026-01-21', '09:00', '400 Northeast', 'Assembly Environment Public Hearing'),
  hearing(BILL.inSb0006, 'in-sb0006', '2026-01-08', '10:00', 'Room 233', 'Senate Local Government Hearing'),
  hearing(BILL.wiSb628, 'wi-sb628', '2025-12-18', '10:00', '201 Southeast', `${WI_SENATE_NR} Public Hearing`),
  hearing(BILL.inSb0006, 'in-sb0006', '2025-12-11', '10:00', 'Room 233', 'Senate Local Government Hearing'),

  // The team's own calendar: fiction, and none of it ahead of the date.
  teamEvent('coalition-call-mar', '2026-03-06', '14:00', 'Zoom', 'Great Lakes coalition partner call'),
  teamEvent('all-staff-mar', '2026-03-02', '09:30', 'Zoom', 'Monthly all-staff call'),
  teamEvent('sb0771-prep', '2026-02-27', '15:00', 'Zoom', 'Testimony prep: MI SB0771 (onsite wastewater)', BILL.miSb0771),
  teamEvent('retreat', '2026-02-12', '09:30', 'Milwaukee, WI', 'Staff retreat: 2026 policy priorities'),
  teamEvent('coalition-call-feb', '2026-02-06', '10:00', 'Zoom', 'Great Lakes coalition partner call'),
  teamEvent('board', '2026-01-22', '14:00', 'Zoom', 'Quarterly board meeting'),
]

// ── The team's fields ────────────────────────────────────────────────────────
//
// Every priority, position, and dropdown value the team holds is the end of a change
// someone made, listed here oldest first within a bill. The seed's priorities, positions,
// field values, and their feed events are all read off this list, so the bill page's
// activity lines and the values beside them cannot disagree. Most changes sit a few minutes
// after a comment by the same person that gives the reason (discussion.ts). One made on a day
// its bill acted is at 16:00 or later, as that comment is (see `on`).

type FieldChangeRow = Omit<DemoSeedFieldChange, 'id'>
type Priority = 'high' | 'medium' | 'low'
const prio = (externalId: string, userId: string, old: Priority | null, to: Priority, date: string, minutes = 0): FieldChangeRow =>
  ({ externalId, userId, field: 'priority', old, new: to, ...on(date, minutes) })
const pos = (externalId: string, userId: string, to: string, date: string, minutes = 0): FieldChangeRow =>
  ({ externalId, userId, field: 'position', old: null, new: to, ...on(date, minutes) })
const FISCAL = 'lm-cf-1'
const GROUP = 'lm-cf-2'
const POLICY = 'lm-cf-3'
const DEADLINE = 'lm-cf-4'
const TESTIMONY = 'lm-cf-5'
const field = (externalId: string, userId: string, fieldId: string, to: string, date: string, minutes = 0): FieldChangeRow =>
  ({ externalId, userId, field: 'customField', fieldId, old: null, new: to, ...on(date, minutes) })

const JOSH = 'demo-user'
const KAREN = 'lm-user-ed'
const VARSHA = 'lm-user-dep'

const LM26_FIELD_CHANGE_ROWS: FieldChangeRow[] = [
  // MI HB4427: in a Senate committee since November. Tracked from the start, with the House testimony on file.
  prio(BILL.miHb4427, JOSH, null, 'medium', '2025-12-08', 3),
  pos(BILL.miHb4427, JOSH, 'Support', '2025-12-08', 4),
  field(BILL.miHb4427, JOSH, FISCAL, 'Moderate ($10K-$100K)', '2025-12-08', 5),
  field(BILL.miHb4427, JOSH, GROUP, 'Habitat', '2025-12-08', 6),
  // MI HB4768: nothing since August.
  prio(BILL.miHb4768, JOSH, null, 'low', '2025-12-08', 10),
  field(BILL.miHb4768, JOSH, GROUP, 'Infrastructure', '2025-12-08', 11),
  // MI HB5308: Medium on arrival, High with our Support once its March 11 hearing was on the agenda.
  prio(BILL.miHb5308, JOSH, null, 'medium', '2025-12-08', 23),
  field(BILL.miHb5308, JOSH, GROUP, 'Habitat', '2025-12-08', 24),
  prio(BILL.miHb5308, JOSH, 'medium', 'high', '2026-03-04', 3),
  pos(BILL.miHb5308, JOSH, 'Support', '2026-03-04', 4),
  field(BILL.miHb5308, JOSH, FISCAL, 'Minimal (<$10K)', '2026-03-04', 5),
  // MI HB5674: a day old. A priority and a working group, no position yet.
  prio(BILL.miHb5674, JOSH, null, 'medium', '2026-03-05', AFTER_THE_DAY + 3),
  field(BILL.miHb5674, JOSH, GROUP, 'Infrastructure', '2026-03-06'),
  // MI SB0771: High the day after it was introduced, Monitor while the county cost question is open.
  prio(BILL.miSb0771, JOSH, null, 'high', '2026-01-29', 3),
  field(BILL.miSb0771, JOSH, GROUP, 'Infrastructure', '2026-01-29', 4),
  pos(BILL.miSb0771, JOSH, 'Monitor', '2026-02-05', 3),
  field(BILL.miSb0771, JOSH, FISCAL, 'Significant (>$100K)', '2026-02-05', 4),
  // WI AB129: stalled in committee, raised to sit with Indiana's school lead testing bill.
  prio(BILL.wiAb129, KAREN, null, 'low', '2026-01-05', 3),
  field(BILL.wiAb129, KAREN, GROUP, 'Infrastructure', '2026-01-05', 4),
  pos(BILL.wiAb129, KAREN, 'Support', '2026-01-05', 5),
  prio(BILL.wiAb129, VARSHA, 'low', 'medium', '2026-02-09', 3),
  // WI AB131: Medium the day after its public hearing, High and Support the day the Assembly passed it 93 to 0. Three lines
  // only: the demo tour's third stop shows this bill's comments and activity, and more field changes drowned the
  // comments out. Its working group and fiscal impact are set with no activity line (LM26_OTHER_FIELD_VALUES).
  prio(BILL.wiAb131, VARSHA, null, 'medium', '2026-01-22', 3),
  prio(BILL.wiAb131, KAREN, 'medium', 'high', '2026-02-19', AFTER_THE_DAY + 23),
  pos(BILL.wiAb131, KAREN, 'Support', '2026-02-19', AFTER_THE_DAY + 24),
  // WI SB56: law since July, so the work is getting utilities to the money.
  prio(BILL.wiSb56, VARSHA, null, 'medium', '2025-12-23', 3),
  pos(BILL.wiSb56, VARSHA, 'Support', '2025-12-23', 4),
  field(BILL.wiSb56, VARSHA, FISCAL, 'Significant (>$100K)', '2025-12-23', 5),
  field(BILL.wiSb56, VARSHA, GROUP, 'Infrastructure', '2025-12-23', 6),
  // WI SB628: Low while in committee, Medium once it was out.
  prio(BILL.wiSb628, VARSHA, null, 'low', '2025-12-23', 43),
  field(BILL.wiSb628, VARSHA, GROUP, 'Contaminants', '2025-12-23', 44),
  pos(BILL.wiSb628, VARSHA, 'Support', '2026-01-06', 3),
  prio(BILL.wiSb628, VARSHA, 'low', 'medium', '2026-02-20', 33),
  // IL HB1175: High when we started, Medium after two and a half weeks on the second reading calendar with no floor date.
  prio(BILL.ilHb1175, VARSHA, null, 'high', '2025-12-15', 3),
  pos(BILL.ilHb1175, VARSHA, 'Support', '2025-12-15', 4),
  field(BILL.ilHb1175, VARSHA, FISCAL, 'Unknown', '2025-12-15', 5),
  field(BILL.ilHb1175, VARSHA, GROUP, 'Habitat', '2025-12-15', 6),
  prio(BILL.ilHb1175, VARSHA, 'high', 'medium', '2026-03-02', 3),
  // IL HB2516: in effect since August.
  prio(BILL.ilHb2516, VARSHA, null, 'medium', '2025-12-15', 33),
  pos(BILL.ilHb2516, VARSHA, 'Support', '2025-12-15', 34),
  field(BILL.ilHb2516, VARSHA, FISCAL, 'Moderate ($10K-$100K)', '2025-12-15', 35),
  field(BILL.ilHb2516, VARSHA, GROUP, 'Contaminants', '2025-12-15', 36),
  // IL HB5268: a month old, and nobody has taken a position.
  prio(BILL.ilHb5268, VARSHA, null, 'medium', '2026-02-06', 3),
  field(BILL.ilHb5268, VARSHA, GROUP, 'Infrastructure', '2026-02-06', 4),
  // IL SB4025: High from the day we saw it, Amend when it got its first committee: the lead line funds should reach disadvantaged communities first.
  prio(BILL.ilSb4025, VARSHA, null, 'high', '2026-02-09', 3),
  field(BILL.ilSb4025, VARSHA, GROUP, 'Infrastructure', '2026-02-09', 4),
  pos(BILL.ilSb4025, VARSHA, 'Amend', '2026-02-24', AFTER_THE_DAY + 3),
  field(BILL.ilSb4025, VARSHA, FISCAL, 'Significant (>$100K)', '2026-02-24', AFTER_THE_DAY + 4),
  // IN HB1124: High in January, down to Medium after eight weeks without a hearing.
  prio(BILL.inHb1124, JOSH, null, 'high', '2026-01-13', 3),
  pos(BILL.inHb1124, JOSH, 'Support', '2026-01-13', 4),
  field(BILL.inHb1124, JOSH, FISCAL, 'Minimal (<$10K)', '2026-01-13', 5),
  prio(BILL.inHb1124, JOSH, 'high', 'medium', '2026-02-27', 3),
  // IN SB0006
  prio(BILL.inSb0006, KAREN, null, 'medium', '2025-12-09', 3),
  pos(BILL.inSb0006, KAREN, 'Support', '2026-01-14', AFTER_THE_DAY + 3),
  // IN SB0188
  prio(BILL.inSb0188, JOSH, null, 'low', '2026-01-07', 3),
  // US HB284, HB583, HB6668
  prio(BILL.usHb284, 'lm-user-fed', null, 'high', '2026-01-06', 3),
  pos(BILL.usHb284, KAREN, 'Support', '2026-01-07', 3),
  prio(BILL.usHb583, 'lm-user-fed', null, 'medium', '2026-01-06', 33),
  prio(BILL.usHb6668, 'lm-user-wq', null, 'medium', '2026-01-12', 3),
  field(BILL.usHb6668, 'lm-user-wq', GROUP, 'Contaminants', '2026-01-12', 4),
  pos(BILL.usHb6668, VARSHA, 'Monitor', '2026-03-03', 28),
  // US SB1523: on the Senate calendar since October. Low, no position, no working group.
  prio(BILL.usSb1523, 'lm-user-fed', null, 'low', '2026-01-06', 63),
]

export const LM26_TEAM_FIELD_CHANGES: DemoSeedFieldChange[] =
  LM26_FIELD_CHANGE_ROWS.map((c, i) => ({ id: `lm26-tfc-${i + 1}`, ...c }))

/** The newest change of each kind per bill (and per field), which is the value the team holds. */
const newest = (rows: DemoSeedFieldChange[]): DemoSeedFieldChange[] => {
  const byKey = new Map<string, DemoSeedFieldChange>()
  for (const c of rows) byKey.set(`${c.externalId}|${c.fieldId ?? ''}`, c)
  return [...byKey.values()]
}
const changesTo = (kind: DemoSeedFieldChange['field']) => LM26_TEAM_FIELD_CHANGES.filter(c => c.field === kind)
const billId = (externalId: string) => externalId.replace('legiscan:', '')

export const LM26_PRIORITIES: DemoSeed['priorities'] = newest(changesTo('priority'))
  .map(c => ({ externalId: c.externalId, priority: c.new as Priority }))

// Official positions are set only by one of the three org admins (Wade Rivers, Karen Waters, Varsha Raman).
export const LM26_POSITIONS: DemoSeed['positions'] = newest(changesTo('position')).map(c => ({
  id: `lm26-pos-${billId(c.externalId)}`, externalId: c.externalId, position: c.new!, setBy: c.userId,
  daysAgo: c.daysAgo, ...(c.minutesLater !== undefined ? { minutesLater: c.minutesLater } : {}),
}))

// The text, date, and yes-or-no fields, which have no activity line of their own.
const LM26_OTHER_FIELD_VALUES: DemoSeed['customFieldValues'] = [
  // Policy Concerns (pinned): two or three plain sentences, true of the bill on the date.
  // WI AB131 has none: it opens the feed, and its page is the one a visitor most likely sees first.
  { externalId: BILL.miHb4427, fieldId: POLICY, setBy: JOSH, daysAgo: daysBefore('2025-12-08'),
    value: '<p>Supports the brown alert requirement as a straightforward extension of existing county emergency-notice duties. Our only outstanding question is which county department bears the cost of maintaining the E. coli monitoring equipment the alert threshold depends on.</p>' },
  { externalId: BILL.miSb0771, fieldId: POLICY, setBy: JOSH, daysAgo: daysBefore('2026-02-05'),
    value: '<p>Assessments and evaluations of onsite wastewater systems would be a meaningful step for septic oversight in the basin. We are watching how the evaluation cost would be split between property owners and counties, and stay at Monitor until that is answered.</p>' },
  { externalId: BILL.ilSb4025, fieldId: POLICY, setBy: VARSHA, daysAgo: daysBefore('2026-03-05'),
    value: '<p>Lead service line replacement, re-assigned from Appropriations to Senate Local Government on March 4. Our concerns are whether disadvantaged communities get first access to replacement funds, and how quickly utilities can staff up to do the work.</p>' },

  // WI AB131's working group and fiscal impact, on the days the team set them, with no activity line: the bill's
  // history keeps to its priority and position (see its field changes above).
  { externalId: BILL.wiAb131, fieldId: GROUP, value: 'Contaminants', setBy: VARSHA, daysAgo: daysBefore('2026-01-22') },
  { externalId: BILL.wiAb131, fieldId: FISCAL, value: 'Significant (>$100K)', setBy: KAREN, daysAgo: daysBefore('2026-02-20') },

  // Compliance Deadline: the one enacted bill whose history states its effective date.
  { externalId: BILL.ilHb2516, fieldId: DEADLINE, value: '2025-08-15', setBy: VARSHA, daysAgo: daysBefore('2025-12-15') },

  // Testimony Submitted: the House hearings on MI HB4427 last fall, and the Senate hearing on MI SB0771 on March 3.
  // A field value has no time of day, so the second is dated the morning after the afternoon hearing.
  { externalId: BILL.miHb4427, fieldId: TESTIMONY, value: '1', setBy: JOSH, daysAgo: daysBefore('2025-12-08') },
  { externalId: BILL.miSb0771, fieldId: TESTIMONY, value: '1', setBy: JOSH, daysAgo: daysBefore('2026-03-04') },
]

export const LM26_CUSTOM_FIELD_VALUES: DemoSeed['customFieldValues'] = [
  ...newest(changesTo('customField')).map(c => ({
    externalId: c.externalId, fieldId: c.fieldId!, value: c.new!, setBy: c.userId, daysAgo: c.daysAgo,
  })),
  ...LM26_OTHER_FIELD_VALUES,
]

/** The feed event the app writes with each priority and position change. */
export const LM26_ENGAGEMENT_EVENTS: DemoSeedFeedEvent[] = LM26_TEAM_FIELD_CHANGES
  .filter(c => c.field !== 'customField')
  .map(c => ({
    id: `lm26-fe-${c.field === 'priority' ? 'p' : 'o'}-${c.id.replace('lm26-tfc-', '')}`,
    type: c.field === 'priority' ? 'priority_set' as const : 'position_set' as const,
    externalId: c.externalId,
    userId: c.userId,
    metadata: c.field === 'priority' ? { priority: c.new } : { position: c.new },
    daysAgo: c.daysAgo,
    ...(c.minutesLater !== undefined ? { minutesLater: c.minutesLater } : {}),
  }))
