import type { ProviderVocabulary } from '../sdk'

/**
 * North Dakota's statuses, bill types, event types, and extras.
 *
 * The Legislative Assembly's own status says how a bill ended and little of
 * where it is before that, so ndStatus (map.ts) reads one from the actions,
 * and the labels are plain names for those steps. The codes are ours:
 * NDLEG_STATUS_BASE (1300) plus a place on the path.
 *
 * FloorVote writes no text explaining what a status or bill type means:
 * legislative procedure is for a procedure expert to explain, and ours could
 * be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const NDLEG_STATUS_BASE = 1300

export const vocabulary: ProviderVocabulary = {
  statuses: {
    1301: { label: 'Prefiled', stage: 'introduced', rank: 101, terminal: false },
    1302: { label: 'Introduced', stage: 'introduced', rank: 102, terminal: false },
    1303: { label: 'In First Chamber Committee', stage: 'in_committee', rank: 201, terminal: false },
    1304: { label: 'On First Chamber Calendar', stage: 'in_committee', rank: 202, terminal: false },
    1305: { label: 'Passed First Chamber', stage: 'passed_one_chamber', rank: 301, terminal: false },
    1306: { label: 'In Second Chamber Committee', stage: 'passed_one_chamber', rank: 302, terminal: false },
    1307: { label: 'On Second Chamber Calendar', stage: 'passed_one_chamber', rank: 303, terminal: false },
    1308: { label: 'Returned to First Chamber', stage: 'passed_one_chamber', rank: 304, terminal: false },
    1309: { label: 'In Conference Committee', stage: 'passed_one_chamber', rank: 305, terminal: false },
    1310: { label: 'Passed Both Chambers', stage: 'passed', rank: 401, terminal: false },
    1311: { label: 'Sent to Governor', stage: 'passed', rank: 402, terminal: false },
    1312: { label: 'Failed in House', stage: 'failed', rank: 501, terminal: false },
    1313: { label: 'Failed in Senate', stage: 'failed', rank: 502, terminal: false },
    1314: { label: 'Withdrawn', stage: 'failed', rank: 503, terminal: true },
    1315: { label: 'Vetoed by Governor', stage: 'vetoed', rank: 601, terminal: false },
    1316: { label: 'Veto Sustained', stage: 'vetoed', rank: 602, terminal: true },
    1317: { label: 'Adopted', stage: 'enacted', rank: 701, terminal: true },
    1318: { label: 'Signed by Governor', stage: 'enacted', rank: 702, terminal: true },
    1319: { label: 'Signed by Governor, Item Veto', stage: 'enacted', rank: 703, terminal: true },
    1320: { label: 'Passed Over Veto', stage: 'enacted', rank: 704, terminal: true },
    1321: { label: 'Filed with Secretary of State', stage: 'enacted', rank: 705, terminal: true },
    1322: { label: 'Voided by Judicial Action', stage: 'failed', rank: 504, terminal: true },
  },

  billTypes: {
    B: { label: 'Bill' },
    R: { label: 'Resolution' },
    CR: { label: 'Concurrent Resolution' },
    MR: { label: 'Memorial Resolution' },
  },

  eventTypes: {
    1: { label: 'Bill Hearing', kind: 'hearing' },
    2: { label: 'Committee Work', kind: 'markup' },
    3: { label: 'Conference Committee', kind: 'meeting' },
    4: { label: 'Committee Meeting', kind: 'meeting' },
  },

  extras: {
    agency: { label: 'Requested by', display: 'text', placement: 'detail' },
    testimony: { label: 'Public testimony', display: 'link', placement: 'detail' },
    video: { label: 'Committee and floor video', display: 'link', placement: 'detail' },
  },
}
