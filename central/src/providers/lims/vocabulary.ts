import type { ProviderVocabulary } from '../sdk'

/**
 * DC's statuses, legislation types, and calendar event types, as LIMS names
 * them.
 *
 * A status code is LIMS_STATUS_BASE (100) plus the LIMS status id (GET
 * LegislationStatus), and its label is the LIMS name, which map.ts reads
 * statuses by. 100 is a measure with no status: "Not Applicable", or blank.
 * DC's own stages (Mayoral and Congressional review, enacted versus official
 * law, deemed approved) are what advocates act on, and LegiScan's codes would
 * flatten them.
 *
 * FloorVote writes no text explaining what a status, bill type, or event type
 * means: legislative procedure is for a procedure expert to explain, and ours
 * could be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const vocabulary: ProviderVocabulary = {
  statuses: {
    // No stage: a hearing notice isn't on the legislative path, so a stage
    // filter leaves it out. Terminal, since a notice's changes reach its
    // BulkData record, which the sync compares, and its details never move.
    100: {
      label: 'Not Applicable', stage: null, rank: 0, terminal: true,
    },
    101: {
      label: 'New', stage: 'introduced', rank: 101, terminal: false,
    },
    114: {
      label: 'Under Council Review', stage: 'in_committee', rank: 201, terminal: false,
    },
    110: {
      label: 'Under Mayoral Review', stage: 'passed', rank: 401, terminal: false,
    },
    113: {
      label: 'Tabled', stage: 'failed', rank: 501, terminal: false,
    },
    119: {
      label: 'Postponed Indefinitely', stage: 'failed', rank: 502, terminal: false,
    },
    107: {
      label: 'Withdrawn', stage: 'failed', rank: 503, terminal: true,
    },
    111: {
      label: 'Failed', stage: 'failed', rank: 504, terminal: true,
    },
    112: {
      label: 'Disapproved', stage: 'failed', rank: 505, terminal: true,
    },
    118: {
      label: 'Deemed Disapproved', stage: 'failed', rank: 506, terminal: true,
    },
    109: {
      label: 'Vetoed', stage: 'vetoed', rank: 601, terminal: false,
    },
    // Not terminal (#283): a measure's record can still change after it is
    // approved, so the details refresh keeps checking it.
    115: {
      label: 'Approved', stage: 'enacted', rank: 701, terminal: false,
    },
    117: {
      label: 'Deemed Approved', stage: 'enacted', rank: 702, terminal: false,
    },
    108: {
      label: 'Enacted', stage: 'enacted', rank: 703, terminal: false,
    },
    106: {
      label: 'Under Congressional Review', stage: 'enacted', rank: 704, terminal: false,
    },
    105: {
      label: 'Official Law', stage: 'enacted', rank: 705, terminal: true,
    },
    // Enacted, not failed: what expires is mostly emergency and temporary
    // acts, which were law until their term ran out. LegiScan keeps such an
    // act "Passed", so DC sorts and filters like every other state.
    121: {
      label: 'Expired', stage: 'enacted', rank: 706, terminal: true,
    },
  },

  // By legislationSubCategory, or legislationCategory when that is blank.
  billTypes: {
    'Bill': { label: 'Bill' },
    'Resolution': { label: 'Resolution' },
    'Emergency Bill': {
      label: 'Emergency Bill',
    },
    'Temporary Bill': {
      label: 'Temporary Bill',
    },
    'Permanent Bill': {
      label: 'Permanent Bill',
    },
    'Congressional Review Emergency Bill': {
      label: 'Congressional Review Emergency Bill',
    },
    'Emergency Declaration Resolution': {
      label: 'Emergency Declaration Resolution',
    },
    'Congressional Review Emer. Decl. Resolution': {
      label: 'Congressional Review Emer. Decl. Resolution',
    },
    'Proposed Resolution': {
      label: 'Proposed Resolution',
    },
    'Ceremonial Resolution': {
      label: 'Ceremonial Resolution',
    },
    'Emergency Approval Resolution': {
      label: 'Emergency Approval Resolution',
    },
    'Disapproval Resolution': {
      label: 'Disapproval Resolution',
    },
    'Oversight Hearing/Roundtable Notice': {
      label: 'Oversight Hearing/Roundtable Notice',
    },
    'Reprogramming': {
      label: 'Reprogramming',
    },
    'Grant Budget Modification': {
      label: 'Grant Budget Modification',
    },
  },

  eventTypes: {
    1: { label: 'Hearing', kind: 'hearing' },
    3: { label: 'Markup Session', kind: 'markup' },
    // map.ts: Mayor's response due, Congressional review ends, and an act or law expiring.
    10: { label: 'Deadline', kind: 'deadline' },
  },

  calendarName: 'DC Council calendar',

  // Each says where the bill page shows it (`placement`). The review dates that
  // repeat the timeline (the Mayor's and Congress's, an act's or law's expiry,
  // a withdrawal date) aren't extras: each is a history action on the same
  // day, or a calendar deadline from limsDeadlines. map.ts fills these, and
  // inventory.ts says which feed field each comes from.
  extras: {
    lawNumber: {
      label: 'D.C. Law number', display: 'identifier', placement: 'meta',
    },
    actNumber: {
      label: 'Act number', display: 'identifier', placement: 'meta',
    },
    resolutionNumber: {
      label: 'Resolution number', display: 'identifier', placement: 'meta',
    },
    requestedBy: {
      label: 'Introduced at the request of', display: 'text', placement: 'meta',
    },
    commentCommittees: {
      label: 'Committees asked for comments', display: 'text', placement: 'detail',
    },
    lawEffective: { label: 'Law effective', display: 'date', placement: 'meta' },
    withdrawnBy: { label: 'Withdrawn by', display: 'text', placement: 'meta' },
  },
}
