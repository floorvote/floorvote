import type { ProviderVocabulary } from '../sdk'

/**
 * Minnesota's statuses, bill types, and extras.
 *
 * The Revisor gives a bill each chamber's journal actions and no status of
 * its own, so the statuses are named here for the step the actions report
 * (map.ts, mnStatus). The codes are ours: MNLEG_STATUS_BASE (1000) plus a
 * place on the path.
 *
 * FloorVote writes no text explaining what a status or bill type means:
 * legislative procedure is for a procedure expert to explain, and ours could
 * be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const MNLEG_STATUS_BASE = 1000

export const vocabulary: ProviderVocabulary = {
  statuses: {
    1001: {
      label: 'Introduced', stage: 'introduced', rank: 101, terminal: false,
    },
    1002: {
      label: 'In First Chamber Committee', stage: 'in_committee', rank: 201, terminal: false,
    },
    1003: {
      label: 'On First Chamber Floor', stage: 'in_committee', rank: 202, terminal: false,
    },
    1004: {
      label: 'Passed First Chamber', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    1005: {
      label: 'In Second Chamber Committee', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    1006: {
      label: 'On Second Chamber Floor', stage: 'passed_one_chamber', rank: 303, terminal: false,
    },
    1007: {
      label: 'Returned to First Chamber', stage: 'passed_one_chamber', rank: 304, terminal: false,
    },
    1008: {
      label: 'In Conference', stage: 'passed_one_chamber', rank: 305, terminal: false,
    },
    1009: {
      label: 'Passed Both Chambers', stage: 'passed', rank: 401, terminal: false,
    },
    1010: {
      label: 'Presented to Governor', stage: 'passed', rank: 402, terminal: false,
    },
    1011: {
      label: 'Returned to Author', stage: 'failed', rank: 501, terminal: false,
    },
    1012: {
      label: 'Indefinitely Postponed', stage: 'failed', rank: 502, terminal: false,
    },
    1013: {
      label: 'Defeated', stage: 'failed', rank: 503, terminal: false,
    },
    1014: {
      label: 'Vetoed', stage: 'vetoed', rank: 601, terminal: false,
    },
    1015: {
      label: 'Adopted', stage: 'enacted', rank: 701, terminal: true,
    },
    1016: {
      label: 'Approved by Governor', stage: 'enacted', rank: 702, terminal: false,
    },
    1017: {
      label: 'Became Law', stage: 'enacted', rank: 703, terminal: true,
    },
  },

  billTypes: {
    B: { label: 'Bill' },
    R: { label: 'Resolution' },
    CR: { label: 'Concurrent Resolution' },
  },

  // The records have no hearings.
  eventTypes: {},

  extras: {
    act: {
      label: 'Law', display: 'identifier', placement: 'meta',
    },
    effective: {
      label: 'Effective', display: 'date', placement: 'meta',
    },
  },

  relationships: { default: { Companion: 'identical', Substituted: 'related' }, identicalStates: ['MN'] },
}
