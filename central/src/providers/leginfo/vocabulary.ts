import type { ProviderVocabulary } from '../sdk'

/**
 * California's statuses (the codes `caStatus` derives in map.ts), bill types,
 * and extras.
 *
 * The Legislature publishes a status with every action ("In Committee
 * Process", "Enrolled", "Chaptered"), but its "Passed" doesn't say by which
 * house, so the codes are ours: LEGINFO_STATUS_BASE (600) plus the step's place
 * on California's path.
 *
 * FloorVote writes no text explaining what a status or bill type means:
 * legislative procedure is for a procedure expert to explain, and ours could
 * be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const LEGINFO_STATUS_BASE = 600

export const vocabulary: ProviderVocabulary = {
  statuses: {
    601: {
      label: 'Introduced', stage: 'introduced', rank: 101, terminal: false,
    },
    602: {
      label: 'In committee', stage: 'in_committee', rank: 201, terminal: false,
    },
    603: {
      label: 'On the floor', stage: 'in_committee', rank: 202, terminal: false,
    },
    604: {
      label: 'Passed the Assembly', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    605: {
      label: 'Passed the Senate', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    606: {
      label: 'Awaiting concurrence', stage: 'passed_one_chamber', rank: 303, terminal: false,
    },
    607: {
      label: 'Passed both houses', stage: 'passed', rank: 401, terminal: false,
    },
    608: {
      label: 'Presented to the Governor', stage: 'passed', rank: 402, terminal: false,
    },
    609: {
      label: 'Filed with the Secretary of State', stage: 'passed', rank: 403, terminal: false,
    },
    610: {
      label: 'Failed passage in committee', stage: 'failed', rank: 501, terminal: false,
    },
    611: {
      label: 'Failed passage', stage: 'failed', rank: 502, terminal: false,
    },
    612: {
      label: 'Died', stage: 'failed', rank: 503, terminal: false,
    },
    613: {
      label: 'Vetoed by the Governor', stage: 'vetoed', rank: 601, terminal: false,
    },
    614: {
      label: 'Adopted', stage: 'enacted', rank: 701, terminal: true,
    },
    615: {
      label: 'Signed by the Governor', stage: 'enacted', rank: 702, terminal: false,
    },
    616: {
      label: 'Chaptered', stage: 'enacted', rank: 703, terminal: true,
    },
  },

  billTypes: {
    AB: { label: 'Assembly Bill' },
    SB: { label: 'Senate Bill' },
    ACA: { label: 'Assembly Constitutional Amendment' },
    SCA: { label: 'Senate Constitutional Amendment' },
    ACR: { label: 'Assembly Concurrent Resolution' },
    SCR: { label: 'Senate Concurrent Resolution' },
    AJR: { label: 'Assembly Joint Resolution' },
    SJR: { label: 'Senate Joint Resolution' },
    HR: { label: 'House Resolution' },
    SR: { label: 'Senate Resolution' },
  },

  eventTypes: {
    1: { label: 'Hearing', kind: 'hearing' },
  },

  extras: {
    chapter: {
      label: 'Chapter', display: 'identifier', placement: 'meta',
    },
    voteRequired: {
      label: 'Vote required', display: 'text', placement: 'detail',
    },
    urgency: {
      label: 'Urgency clause', display: 'text', placement: 'flag',
    },
    taxLevy: {
      label: 'Tax levy', display: 'text', placement: 'flag',
    },
    appropriation: {
      label: 'Appropriation', display: 'text', placement: 'flag',
    },
    localProgram: {
      label: 'State-mandated local program', display: 'text', placement: 'flag',
    },
    fiscalCommittee: {
      label: 'Fiscal committee', display: 'text', placement: 'panel',
    },
  },
}
