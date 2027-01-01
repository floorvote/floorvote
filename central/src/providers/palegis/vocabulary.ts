import type { ProviderVocabulary } from '../sdk'

/**
 * Pennsylvania's statuses (the codes `paStatus` derives in map.ts), bill types,
 * and extras.
 *
 * The export has no status of its own, only the actions, so the codes are
 * ours: PALEGIS_STATUS_BASE (500) plus the step's place on Pennsylvania's path.
 *
 * FloorVote writes no text explaining what a status or bill type means:
 * legislative procedure is for a procedure expert to explain, and ours could
 * be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const PALEGIS_STATUS_BASE = 500

export const vocabulary: ProviderVocabulary = {
  statuses: {
    501: {
      label: 'Introduced', stage: 'introduced', rank: 101, terminal: false,
    },
    502: {
      label: 'In committee', stage: 'in_committee', rank: 201, terminal: false,
    },
    503: {
      label: 'Reported from committee', stage: 'in_committee', rank: 202, terminal: false,
    },
    504: {
      label: 'Passed the House', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    505: {
      label: 'Passed the Senate', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    506: {
      label: 'Awaiting concurrence', stage: 'passed_one_chamber', rank: 303, terminal: false,
    },
    507: {
      label: 'Passed both chambers', stage: 'passed', rank: 401, terminal: false,
    },
    508: {
      label: 'Presented to the Governor', stage: 'passed', rank: 402, terminal: false,
    },
    509: {
      label: 'Filed with the Secretary of the Commonwealth', stage: 'passed', rank: 403, terminal: false,
    },
    510: {
      label: 'Defeated', stage: 'failed', rank: 501, terminal: false,
    },
    511: {
      label: 'Vetoed by the Governor', stage: 'vetoed', rank: 601, terminal: false,
    },
    512: {
      label: 'Adopted', stage: 'enacted', rank: 701, terminal: true,
    },
    513: {
      label: 'Approved by the Governor', stage: 'enacted', rank: 702, terminal: true,
    },
    514: {
      label: 'Became law without the Governor\'s signature', stage: 'enacted', rank: 703, terminal: true,
    },
    515: {
      label: 'Enacted over the Governor\'s veto', stage: 'enacted', rank: 704, terminal: true,
    },
    516: {
      label: 'Approved by the electorate', stage: 'enacted', rank: 705, terminal: true,
    },
  },

  billTypes: {
    B: { label: 'Bill' },
    JR: { label: 'Joint Resolution' },
    CR: { label: 'Concurrent Resolution' },
    R: { label: 'Resolution' },
  },

  // The export has no hearings.
  eventTypes: {},

  extras: {
    act: {
      label: 'Act', display: 'identifier', placement: 'meta',
    },
    memo: {
      label: 'Co-sponsorship memo', display: 'text', placement: 'detail',
      explainer: 'The title of the memo the General Assembly publishes with the bill.',
    },
    memoLink: {
      label: 'Read the co-sponsorship memo', display: 'link', placement: 'panel',
    },
  },
}
