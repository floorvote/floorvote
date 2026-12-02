import type { ProviderVocabulary } from '../sdk'

/** The GovInfo provider's status codes start here (status.ts, GOVINFO_STATUS). */
export const GOVINFO_STATUS_BASE = 400

/**
 * Congress's statuses (the codes `deriveStatus` writes in status.ts), bill
 * types, relationship labels, and extras.
 *
 * Bill Status files carry no status of their own: a bill is a list of actions,
 * each with an action code and a type. So the codes are the provider's own,
 * GOVINFO_STATUS_BASE (400) plus the step's place on a bill's path, never
 * LegiScan's 0–12 or another provider's block. Instances store the label,
 * stage, and rank central sends, not the code, but in central a code read with
 * the wrong provider's vocabulary goes out as a bare number with rank 0.
 *
 * FloorVote writes no text explaining what a status, bill type, or event type
 * means: legislative procedure is for a procedure expert to explain, and ours
 * could be wrong. An extra's hover may only say where its data comes from
 * (central/test/providers/no-procedural-explainers.test.ts).
 */
export const vocabulary: ProviderVocabulary = {
  statuses: {
    [GOVINFO_STATUS_BASE + 1]: {
      label: 'Introduced', stage: 'introduced', rank: 101, terminal: false,
    },
    [GOVINFO_STATUS_BASE + 2]: {
      label: 'In committee', stage: 'in_committee', rank: 201, terminal: false,
    },
    [GOVINFO_STATUS_BASE + 3]: {
      label: 'Reported', stage: 'in_committee', rank: 202, terminal: false,
    },
    [GOVINFO_STATUS_BASE + 4]: {
      label: 'Passed House', stage: 'passed_one_chamber', rank: 301, terminal: false,
    },
    [GOVINFO_STATUS_BASE + 5]: {
      label: 'Passed Senate', stage: 'passed_one_chamber', rank: 302, terminal: false,
    },
    [GOVINFO_STATUS_BASE + 6]: {
      label: 'Passed both chambers', stage: 'passed', rank: 401, terminal: false,
    },
    [GOVINFO_STATUS_BASE + 7]: {
      label: 'Presented to the President', stage: 'passed', rank: 402, terminal: false,
    },
    [GOVINFO_STATUS_BASE + 8]: {
      label: 'Failed', stage: 'failed', rank: 501, terminal: false,
    },
    [GOVINFO_STATUS_BASE + 9]: {
      label: 'Vetoed', stage: 'vetoed', rank: 601, terminal: false,
    },
    [GOVINFO_STATUS_BASE + 10]: {
      label: 'Became law', stage: 'enacted', rank: 701, terminal: true,
    },
    [GOVINFO_STATUS_BASE + 11]: {
      label: 'Agreed to', stage: 'enacted', rank: 702, terminal: true,
    },
  },

  billTypes: {
    B: { label: 'Bill' },
    R: { label: 'Resolution' },
    JR: { label: 'Joint Resolution' },
    CR: { label: 'Concurrent Resolution' },
  },

  // The kinds of a committee meeting (meetings.ts, meetingType). The Congress.gov API's own type is
  // wordier than these ("Open Hearing", "Closed Markup Session", "Open Business Meeting"), and
  // the Senate types most of its hearings "Meeting". Each entry and body event keeps the API's own
  // word as its type and takes its kind from the words in it: a markup, else a hearing, else a meeting.
  eventTypes: {
    1: {
      label: 'Hearing', kind: 'hearing',
    },
    2: {
      label: 'Markup', kind: 'markup',
    },
    3: {
      label: 'Meeting', kind: 'meeting',
    },
  },

  // The name of the calendar the committee meetings make, when the provider has a key to read them.
  calendarName: 'Congress committee meetings',

  // The fields Congress publishes that no other provider does. A later ticket
  // (the bill detail ingest) fills them; the keys are fixed here.
  extras: {
    summary: {
      label: 'Summary', display: 'text',
      explainer: 'The latest summary written by the Congressional Research Service of the Library of Congress. It describes the bill\'s most significant provisions, and the label says which version of the bill it covers.',
    },
    publicLaw: {
      label: 'Public law', display: 'identifier',
    },
    policyArea: {
      label: 'Policy area', display: 'text',
      explainer: 'The one broad subject the Congressional Research Service files the measure under.',
    },
    costEstimate: {
      label: 'Cost estimate', display: 'link',
      explainer: 'The Congressional Budget Office\'s estimate of what the measure would cost.',
    },
  },

  // The labels the Library of Congress gives a related bill. Only "Identical
  // bill" names the same text filed in both chambers, which companion grouping
  // uses. Everything else is related, and is listed so each label is a
  // decision, not a default.
  relationships: {
    default: {
      'Identical bill': 'identical',
      'Related bill': 'related',
      'Procedurally related': 'related',
      'Cross-Congress related bill': 'related',
      'Contained in public law': 'related',
      'Public law contains the text': 'related',
      'PrimaryCompanionBillBecameLaw': 'related',
      'SecondaryCompanionBillBecameLaw': 'related',
    },
    identicalStates: ['US'],
  },
}
