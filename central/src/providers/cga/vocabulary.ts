import type { ProviderVocabulary } from '../sdk'

/**
 * Connecticut's statuses, bill types, and extras.
 *
 * The General Assembly's files give no status, so ctStatus (map.ts) reads one
 * from the actions, and the labels are plain names for those steps. The codes
 * are ours: CGA_STATUS_BASE (1200) plus a place on the path.
 *
 * FloorVote writes no text explaining what a status or bill type means:
 * legislative procedure is for a procedure expert to explain, and ours could
 * be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const CGA_STATUS_BASE = 1200

export const vocabulary: ProviderVocabulary = {
  statuses: {
    1201: {
      label: 'Introduced', stage: 'introduced', rank: 101, terminal: false,
    },
    1202: {
      label: 'In committee', stage: 'in_committee', rank: 201, terminal: false,
    },
    1203: {
      label: 'Reported from committee', stage: 'in_committee', rank: 202, terminal: false,
    },
    1204: {
      label: 'Passed the House', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    1205: {
      label: 'Passed the Senate', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    1206: {
      label: 'Awaiting concurrence', stage: 'passed_one_chamber', rank: 303, terminal: false,
    },
    1207: {
      label: 'Passed both chambers', stage: 'passed', rank: 401, terminal: false,
    },
    1208: {
      label: 'Sent to the Governor', stage: 'passed', rank: 402, terminal: false,
    },
    1209: {
      label: 'Rejected', stage: 'failed', rank: 501, terminal: false,
    },
    1210: {
      label: 'Vetoed by the Governor', stage: 'vetoed', rank: 601, terminal: false,
    },
    1211: {
      label: 'Adopted', stage: 'enacted', rank: 701, terminal: true,
    },
    1212: {
      label: 'Signed by the Governor', stage: 'enacted', rank: 702, terminal: true,
    },
    1213: {
      label: 'Became law without signature', stage: 'enacted', rank: 703, terminal: true,
    },
  },

  billTypes: {
    B: { label: 'Bill' },
    JR: { label: 'Joint Resolution' },
    R: { label: 'Resolution' },
  },

  eventTypes: {
    1: { label: 'Public hearing', kind: 'hearing' },
  },

  extras: {
    act: {
      label: 'Act', display: 'identifier', placement: 'meta',
    },
    lco: {
      label: 'LCO number', display: 'identifier', placement: 'panel',
    },
  },
}
