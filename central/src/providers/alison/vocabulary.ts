import type { ProviderVocabulary } from '../sdk'

/**
 * Alabama's statuses, instrument types, and extras.
 *
 * The labels are the Legislature's own `currentStatus` values, except
 * Adopted and Confirmed, which it calls "Passed by House of Origin" for a
 * resolution of one house and a confirmation, and the two "Carried Over"
 * statuses, which it gives without the house. The codes are ours:
 * ALISON_STATUS_BASE (700) plus a place on the path.
 *
 * FloorVote writes no text explaining what a status or bill type means:
 * legislative procedure is for a procedure expert to explain, and ours could
 * be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const ALISON_STATUS_BASE = 700

export const vocabulary: ProviderVocabulary = {
  statuses: {
    701: {
      label: 'Pending', stage: 'introduced', rank: 101, terminal: false,
    },
    702: {
      label: 'Read First Time in House of Origin', stage: 'introduced', rank: 102, terminal: false,
    },
    703: {
      label: 'Pending in Committee', stage: 'in_committee', rank: 201, terminal: false,
    },
    704: {
      label: 'Pending Committee Action in House of Origin', stage: 'in_committee', rank: 202, terminal: false,
    },
    705: {
      label: 'Reported Out of Committee in House of Origin', stage: 'in_committee', rank: 203, terminal: false,
    },
    706: {
      label: 'Read Second Time in House of Origin', stage: 'in_committee', rank: 204, terminal: false,
    },
    707: {
      label: 'On Third Reading in House of Origin', stage: 'in_committee', rank: 205, terminal: false,
    },
    708: {
      label: 'Carried Over in House of Origin', stage: 'in_committee', rank: 206, terminal: false,
    },
    709: {
      label: 'Passed by House of Origin', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    710: {
      label: 'Read First Time in Second House', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    711: {
      label: 'Pending Committee Action in Second House', stage: 'passed_one_chamber', rank: 303, terminal: false,
    },
    712: {
      label: 'Reported Out of Committee in Second House', stage: 'passed_one_chamber', rank: 304, terminal: false,
    },
    713: {
      label: 'Read Second Time in Second House', stage: 'passed_one_chamber', rank: 305, terminal: false,
    },
    714: {
      label: 'On Third Reading in Second House', stage: 'passed_one_chamber', rank: 306, terminal: false,
    },
    715: {
      label: 'Carried Over in Second House', stage: 'passed_one_chamber', rank: 307, terminal: false,
    },
    716: {
      label: 'Passed by Second House', stage: 'passed', rank: 401, terminal: false,
    },
    717: {
      label: 'Ready to Enroll', stage: 'passed', rank: 402, terminal: false,
    },
    718: {
      label: 'Enrolled', stage: 'passed', rank: 403, terminal: false,
    },
    719: {
      label: 'Indefinitely Postponed in House of Origin', stage: 'failed', rank: 501, terminal: false,
    },
    720: {
      label: 'Indefinitely Postponed in Second House', stage: 'failed', rank: 502, terminal: false,
    },
    721: {
      label: 'Vetoed', stage: 'vetoed', rank: 601, terminal: false,
    },
    722: {
      label: 'Pocket Veto', stage: 'vetoed', rank: 602, terminal: false,
    },
    723: {
      label: 'Adopted', stage: 'enacted', rank: 701, terminal: true,
    },
    724: {
      label: 'Confirmed', stage: 'enacted', rank: 702, terminal: true,
    },
    725: {
      label: 'Enacted', stage: 'enacted', rank: 703, terminal: true,
    },
  },

  billTypes: {
    B: { label: 'Bill' },
    R: { label: 'Resolution' },
    JR: { label: 'Joint Resolution' },
    CF: { label: 'Confirmation' },
  },

  eventTypes: {},

  // The Legislature names a bill's companion on both bills, and the two have the same title.
  relationships: { default: { Companion: 'identical' }, identicalStates: ['AL'] },

  extras: {
    act: {
      label: 'Act', display: 'identifier', placement: 'meta',
    },
    effective: {
      label: 'Effective', display: 'date', placement: 'detail',
    },
    effectiveOther: {
      label: 'Takes effect', display: 'text', placement: 'detail',
    },
    board: {
      label: 'Board or commission', display: 'text', placement: 'detail',
    },
    appointedBy: {
      label: 'Appointing authority', display: 'text', placement: 'detail',
    },
    actSummary: {
      label: 'Act summary', display: 'text', placement: 'panel',
    },
    actLink: {
      label: 'Act at the Secretary of State', display: 'link', placement: 'panel',
    },
  },
}
