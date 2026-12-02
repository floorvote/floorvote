import type { ProviderVocabulary } from '../sdk'

/**
 * Maryland's statuses (the codes `mgaStatus` derives in map.ts), bill types,
 * calendar event types, and extras.
 *
 * The session file has no status codes of its own: its Status field is the
 * last action as free text. So the codes are Maryland's own, MGA_STATUS_BASE
 * (200) plus the step's place on Maryland's path, and never LegiScan's 0–12.
 * Instances store the label, stage, and rank central sends, not the code, so
 * the two ranges couldn't collide there. Keeping them apart still matters in
 * central: a code read with the wrong provider's vocabulary goes out as its
 * bare number with rank 0, where a borrowed LegiScan code would pass as a
 * LegiScan status (an instance reads a bare "5" as Vetoed).
 *
 * FloorVote writes no text explaining what a status, bill type, or event type
 * means: legislative procedure is for a procedure expert to explain, and ours
 * could be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const MGA_STATUS_BASE = 200

export const vocabulary: ProviderVocabulary = {
  statuses: {
    201: {
      label: 'Pre-filed', stage: 'introduced', rank: 101, terminal: false,
    },
    202: {
      label: 'In committee', stage: 'in_committee', rank: 201, terminal: false,
    },
    203: {
      label: 'Reported favorably', stage: 'in_committee', rank: 202, terminal: false,
    },
    204: {
      label: 'Passed the House', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    205: {
      label: 'Passed the Senate', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    206: {
      label: 'Passed the General Assembly', stage: 'passed', rank: 401, terminal: false,
    },
    207: {
      label: 'Unfavorable report', stage: 'failed', rank: 501, terminal: true,
    },
    208: {
      label: 'Failed', stage: 'failed', rank: 502, terminal: true,
    },
    209: {
      label: 'Postponed indefinitely', stage: 'failed', rank: 503, terminal: true,
    },
    210: {
      label: 'Withdrawn', stage: 'failed', rank: 504, terminal: true,
    },
    211: {
      label: 'Vetoed by the Governor', stage: 'vetoed', rank: 601, terminal: false,
    },
    212: {
      label: 'Adopted', stage: 'enacted', rank: 701, terminal: true,
    },
    213: {
      label: 'Approved by the Governor', stage: 'enacted', rank: 702, terminal: true,
    },
    214: {
      label: 'Enacted without the Governor\'s signature', stage: 'enacted', rank: 703, terminal: true,
    },
    215: {
      label: 'Enacted over the Governor\'s veto', stage: 'enacted', rank: 704, terminal: true,
    },
    216: {
      label: 'Enacted, subject to referendum', stage: 'enacted', rank: 705, terminal: false,
    },
  },

  billTypes: {
    B: { label: 'Bill' },
    R: { label: 'Resolution' },
    JR: { label: 'Joint Resolution' },
  },

  eventTypes: {
    1: { label: 'Hearing', kind: 'hearing' },
  },

  extras: {
    chapter: {
      label: 'Chapter', display: 'identifier', placement: 'meta',
    },
    statutes: {
      label: 'Statutes affected', display: 'text', placement: 'detail',
    },
    emergency: {
      label: 'Emergency bill', display: 'text', placement: 'flag',
    },
    constitutionalAmendment: {
      label: 'Constitutional amendment', display: 'text', placement: 'flag',
    },
    chamberInteraction: {
      label: 'Between the chambers', display: 'text', placement: 'meta',
    },
  },

  // Maryland's own feed names one relationship: the cross-file, the same bill
  // in the other chamber.
  relationships: {
    default: { 'Cross-filed': 'identical' },
    identicalStates: ['MD'],
  },
}
