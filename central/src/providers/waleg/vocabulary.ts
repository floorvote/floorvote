import type { ProviderVocabulary } from '../sdk'

/**
 * Washington's statuses, bill types, event types, and extras.
 *
 * The Legislature gives a bill a short status of its own ("H Approps", "C 209
 * L 25") that names where it is, so the statuses here are the steps those
 * report (map.ts, waStatus). The codes are ours: WALEG_STATUS_BASE (1100) plus
 * a place on the path.
 *
 * FloorVote writes no text explaining what a status or bill type means:
 * legislative procedure is for a procedure expert to explain, and ours could
 * be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const WALEG_STATUS_BASE = 1100

export const vocabulary: ProviderVocabulary = {
  calendarName: 'Washington State Legislature calendar',
  statuses: {
    1101: { label: 'Prefiled', stage: 'introduced', rank: 101, terminal: false },
    1102: { label: 'Introduced', stage: 'introduced', rank: 102, terminal: false },
    1103: { label: 'In First Chamber Committee', stage: 'in_committee', rank: 201, terminal: false },
    1104: { label: 'In First Chamber Rules Committee', stage: 'in_committee', rank: 202, terminal: false },
    1105: { label: 'On First Chamber Floor', stage: 'in_committee', rank: 203, terminal: false },
    1106: { label: 'Passed First Chamber', stage: 'passed_one_chamber', rank: 301, terminal: false },
    1107: { label: 'In Second Chamber Committee', stage: 'passed_one_chamber', rank: 302, terminal: false },
    1108: { label: 'In Second Chamber Rules Committee', stage: 'passed_one_chamber', rank: 303, terminal: false },
    1109: { label: 'On Second Chamber Floor', stage: 'passed_one_chamber', rank: 304, terminal: false },
    1110: { label: 'Amended by Second Chamber', stage: 'passed_one_chamber', rank: 305, terminal: false },
    1111: { label: 'In Conference', stage: 'passed_one_chamber', rank: 306, terminal: false },
    1112: { label: 'Passed Legislature', stage: 'passed', rank: 401, terminal: false },
    1113: { label: 'Delivered to Governor', stage: 'passed', rank: 402, terminal: false },
    1114: { label: 'Appointment Ended', stage: 'failed', rank: 501, terminal: false },
    1115: { label: 'Returned to Governor', stage: 'failed', rank: 502, terminal: false },
    1116: { label: 'Defeated', stage: 'failed', rank: 503, terminal: false },
    1117: { label: 'Vetoed', stage: 'vetoed', rank: 601, terminal: false },
    1118: { label: 'Adopted', stage: 'enacted', rank: 701, terminal: true },
    1119: { label: 'Confirmed', stage: 'enacted', rank: 702, terminal: true },
    1120: { label: 'Filed with Secretary of State', stage: 'enacted', rank: 703, terminal: true },
    1121: { label: 'Signed by Governor', stage: 'enacted', rank: 704, terminal: false },
    1122: { label: 'Became Law', stage: 'enacted', rank: 705, terminal: true },
  },

  billTypes: {
    B: { label: 'Bill' },
    R: { label: 'Resolution' },
    CR: { label: 'Concurrent Resolution' },
    JR: { label: 'Joint Resolution' },
    JM: { label: 'Joint Memorial' },
    I: { label: 'Initiative' },
    GA: { label: 'Gubernatorial Appointment' },
  },

  eventTypes: {
    1: { label: 'Public Hearing', kind: 'hearing' },
    2: { label: 'Executive Session', kind: 'markup' },
    3: { label: 'Work Session', kind: 'meeting' },
    4: { label: 'Committee Meeting', kind: 'meeting' },
  },

  extras: {
    act: { label: 'Law', display: 'identifier', placement: 'meta' },
    effective: { label: 'Effective', display: 'date', placement: 'meta' },
    requestedBy: { label: 'Requested by', display: 'text', placement: 'detail' },
    fiscalNote: { label: 'Fiscal note', display: 'text', placement: 'detail' },
  },

  relationships: { default: { Companion: 'identical' }, identicalStates: ['WA'] },
}
