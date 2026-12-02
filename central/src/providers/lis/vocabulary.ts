import type { ProviderVocabulary } from '../sdk'

/** Virginia's status codes start here (map.ts, LIS_STATUS). */
export const LIS_STATUS_BASE = 300

/**
 * Virginia's statuses (the codes `lisStatus` derives in map.ts), bill types,
 * calendar event types, and extras.
 *
 * The data files have no status codes of their own: BILLS.CSV carries flags
 * (passed each chamber, failed, carried over, approved, vetoed) and a chapter
 * number. So the codes are Virginia's own, LIS_STATUS_BASE (300) plus the
 * step's place on Virginia's path, never LegiScan's 0–12 or Maryland's 200s.
 * Instances store the label, stage, and rank central sends, not the code, but
 * in central a code read with the wrong provider's vocabulary then goes out
 * as an unknown number with rank 0, rather than passing as another
 * provider's status.
 *
 * FloorVote writes no text explaining what a status, bill type, or event type
 * means: legislative procedure is for a procedure expert to explain, and ours
 * could be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const vocabulary: ProviderVocabulary = {
  statuses: {
    [LIS_STATUS_BASE + 1]: {
      label: 'Introduced', stage: 'introduced', rank: 101, terminal: false,
    },
    [LIS_STATUS_BASE + 2]: {
      label: 'In committee', stage: 'in_committee', rank: 201, terminal: false,
    },
    [LIS_STATUS_BASE + 3]: {
      label: 'Continued from last session', stage: 'in_committee', rank: 202, terminal: false,
    },
    [LIS_STATUS_BASE + 4]: {
      label: 'Continued to next session', stage: 'in_committee', rank: 203, terminal: false,
    },
    [LIS_STATUS_BASE + 5]: {
      label: 'Passed the House', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    [LIS_STATUS_BASE + 6]: {
      label: 'Passed the Senate', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    [LIS_STATUS_BASE + 7]: {
      label: 'Passed the General Assembly', stage: 'passed', rank: 401, terminal: false,
    },
    [LIS_STATUS_BASE + 8]: {
      label: 'Failed', stage: 'failed', rank: 501, terminal: true,
    },
    [LIS_STATUS_BASE + 9]: {
      label: 'Vetoed by the Governor', stage: 'vetoed', rank: 601, terminal: false,
    },
    [LIS_STATUS_BASE + 10]: {
      label: 'Agreed to', stage: 'enacted', rank: 701, terminal: true,
    },
    [LIS_STATUS_BASE + 11]: {
      label: 'Approved by the Governor', stage: 'enacted', rank: 702, terminal: true,
    },
    [LIS_STATUS_BASE + 12]: {
      label: 'Enacted', stage: 'enacted', rank: 703, terminal: true,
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

  // Declared in the order the bill page shows them. The summaries run latest
  // stage first, since the fold-out holds them in this order.
  extras: {
    chapter: {
      label: 'Chapter', display: 'identifier', placement: 'meta',
    },
    emergency: {
      label: 'Emergency bill', display: 'text', placement: 'flag',
    },
    summaryPassed: {
      label: 'Summary as passed the General Assembly', display: 'text', placement: 'panel',
      explainer: 'The summary of the bill as both chambers passed it, before the Governor\'s amendments.',
    },
    summaryPassedSenate: {
      label: 'Summary as passed the Senate', display: 'text', placement: 'panel',
      explainer: 'The summary of the bill as the Senate passed it.',
    },
    summaryPassedHouse: {
      label: 'Summary as passed the House', display: 'text', placement: 'panel',
      explainer: 'The summary of the bill as the House of Delegates passed it.',
    },
    summaryIntroduced: {
      label: 'Summary as introduced', display: 'text', placement: 'panel',
      explainer: 'The Division of Legislative Services\' summary of the bill as it was introduced. The bill\'s description is its latest summary.',
    },
  },
}
