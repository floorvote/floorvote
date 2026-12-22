import type { ProviderVocabulary } from '../sdk'

/**
 * Montana's statuses, bill types, and extras.
 *
 * Most status labels are the Legislature's own "bill progress categories",
 * which it files each of a bill's statuses under. Three are named for the
 * step, since the Legislature files them under no category or under one of
 * another step: Transmitted to Second Chamber, Second Chamber Amendments, and
 * Adopted (a resolution filed with the Secretary of State, which it calls
 * "Became Law"). The codes are ours: MTLEG_STATUS_BASE (800) plus a place on
 * the path.
 *
 * FloorVote writes no text explaining what a status or bill type means:
 * legislative procedure is for a procedure expert to explain, and ours could
 * be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const MTLEG_STATUS_BASE = 800

export const vocabulary: ProviderVocabulary = {
  statuses: {
    801: {
      label: 'Introduced', stage: 'introduced', rank: 101, terminal: false,
    },
    802: {
      label: 'First Chamber Committee Process', stage: 'in_committee', rank: 201, terminal: false,
    },
    803: {
      label: 'First Chamber 2nd Reading Process', stage: 'in_committee', rank: 202, terminal: false,
    },
    804: {
      label: 'First Chamber 3rd Reading Process', stage: 'in_committee', rank: 203, terminal: false,
    },
    805: {
      label: 'Transmitted to Second Chamber', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    806: {
      label: 'Second Chamber Committee Process', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    807: {
      label: 'Second Chamber 2nd Reading Process', stage: 'passed_one_chamber', rank: 303, terminal: false,
    },
    808: {
      label: 'Second Chamber 3rd Reading Process', stage: 'passed_one_chamber', rank: 304, terminal: false,
    },
    809: {
      label: 'Second Chamber Amendments', stage: 'passed_one_chamber', rank: 305, terminal: false,
    },
    810: {
      label: 'Conference or Free Conference Committee Process', stage: 'passed_one_chamber', rank: 306, terminal: false,
    },
    811: {
      label: 'Law Finalization Process', stage: 'passed', rank: 401, terminal: false,
    },
    812: {
      label: 'Governor\'s Amendment Process', stage: 'passed', rank: 402, terminal: false,
    },
    813: {
      label: 'Progress Stopped', stage: 'failed', rank: 501, terminal: false,
    },
    814: {
      label: 'Bill or Draft Died', stage: 'failed', rank: 502, terminal: false,
    },
    815: {
      label: 'Governor\'s Veto Process', stage: 'vetoed', rank: 601, terminal: false,
    },
    816: {
      label: 'Adopted', stage: 'enacted', rank: 701, terminal: true,
    },
    817: {
      label: 'Became Law', stage: 'enacted', rank: 702, terminal: true,
    },
  },

  billTypes: {
    B: { label: 'Bill' },
    R: { label: 'Resolution' },
    JR: { label: 'Joint Resolution' },
  },

  eventTypes: { 1: { label: 'Hearing', kind: 'hearing' } },

  extras: {
    chapter: {
      label: 'Chapter', display: 'identifier', placement: 'meta',
    },
    draft: {
      label: 'Draft', display: 'identifier', placement: 'panel',
    },
  },
}
