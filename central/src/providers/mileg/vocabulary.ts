import type { ProviderVocabulary } from '../sdk'

/**
 * Michigan's statuses, bill types, and extras.
 *
 * The Legislature gives a bill a history and no status of its own, so the
 * statuses are named here for the step the history's wording reports (map.ts,
 * miStatus). The codes are ours: MILEG_STATUS_BASE (900) plus a place on the
 * path.
 *
 * FloorVote writes no text explaining what a status or bill type means:
 * legislative procedure is for a procedure expert to explain, and ours could
 * be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const MILEG_STATUS_BASE = 900

export const vocabulary: ProviderVocabulary = {
  statuses: {
    901: {
      label: 'Introduced', stage: 'introduced', rank: 101, terminal: false,
    },
    902: {
      label: 'In First Chamber Committee', stage: 'in_committee', rank: 201, terminal: false,
    },
    903: {
      label: 'On First Chamber Floor', stage: 'in_committee', rank: 202, terminal: false,
    },
    904: {
      label: 'Passed First Chamber', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    905: {
      label: 'In Second Chamber Committee', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    906: {
      label: 'On Second Chamber Floor', stage: 'passed_one_chamber', rank: 303, terminal: false,
    },
    907: {
      label: 'Returned to First Chamber', stage: 'passed_one_chamber', rank: 304, terminal: false,
    },
    908: {
      label: 'In Conference', stage: 'passed_one_chamber', rank: 305, terminal: false,
    },
    909: {
      label: 'Ordered Enrolled', stage: 'passed', rank: 401, terminal: false,
    },
    910: {
      label: 'Presented to Governor', stage: 'passed', rank: 402, terminal: false,
    },
    911: {
      label: 'Defeated', stage: 'failed', rank: 501, terminal: false,
    },
    912: {
      label: 'Vetoed', stage: 'vetoed', rank: 601, terminal: false,
    },
    913: {
      label: 'Adopted', stage: 'enacted', rank: 701, terminal: true,
    },
    914: {
      label: 'Approved by Governor', stage: 'enacted', rank: 702, terminal: false,
    },
    915: {
      label: 'Became Law', stage: 'enacted', rank: 703, terminal: true,
    },
  },

  billTypes: {
    B: { label: 'Bill' },
    R: { label: 'Resolution' },
    CR: { label: 'Concurrent Resolution' },
    JR: { label: 'Joint Resolution' },
  },

  // The web service's calendar of committee meetings answers nothing, so no bill has an entry.
  eventTypes: {},

  extras: {
    act: {
      label: 'Act', display: 'identifier', placement: 'meta',
    },
    effective: {
      label: 'Effective', display: 'date', placement: 'meta',
    },
  },

  relationships: { default: { 'Tie-barred': 'related' } },
}
