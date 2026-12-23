import type { FieldInventory } from '../sdk'

const under = (path: string, fields: FieldInventory): FieldInventory => Object.fromEntries(Object.entries(fields).map(([k, use]) => [`${path}.${k}`, use]))
const mapped = (...fields: string[]): FieldInventory => Object.fromEntries(fields.map(f => [f, 'mapped' as const]))
const CONTACT = { ignored: 'How to reach the member. FloorVote has no place for it.' }

const committee: FieldInventory = {
  ...mapped('Name', 'LongName', 'Agency'),
  Id: { ignored: 'The committee\'s number. A bill\'s history names it only in words, so its name is its key.' },
  Acronym: { ignored: 'Its initials, which the history\'s lines open with.' },
  Phone: { ignored: 'Always empty in the rows seen.' },
}
const meeting: FieldInventory = {
  ...mapped('AgendaId', 'Agency', 'Room', 'Building', 'Date', 'Cancelled', 'RevisedDate'),
  ...under('Committees.Committee[]', committee),
  Address: { ignored: 'The Capitol\'s city, after a building there.' },
  City: { ignored: 'The Capitol\'s city.' },
  State: { ignored: 'Washington.' },
  ZipCode: { ignored: 'Always 0 in the rows seen.' },
  ContactInformation: { ignored: 'Always empty in the rows seen.' },
  CommitteeType: { ignored: 'Always "Full Committee" in the rows seen.' },
  Notes: { ignored: 'How to watch or testify, the same on nearly every meeting. The event links to its page.' },
}
const people: FieldInventory = {
  ...mapped('Id', 'Name', 'Agency', 'FirstName', 'LastName'),
  LongName: { ignored: 'The name with "Senator" or "Representative" before it.' },
  Acronym: { ignored: 'Four letters of the name.' },
  Phone: CONTACT,
  Email: CONTACT,
}

/**
 * Every field of the rows the provider reads, by the kind of row, and what it
 * does with it. The mapping test checks recorded ones against it, so a field
 * the Legislature adds fails the test until someone decides what to do with it.
 */
export const rowInventory: FieldInventory = {
  ...under('Legislation', {
    ...mapped(
      'Biennium', 'BillId', 'SubstituteVersion', 'EngrossedVersion', 'ShortLegislationType.ShortLegislationType', 'ShortLegislationType.LongLegislationType', 'Active',
      'ShortDescription', 'LongDescription', 'LegalTitle', 'IntroducedDate', 'PrimeSponsorID', 'CurrentStatus.HistoryLine', 'CurrentStatus.ActionDate',
      'CurrentStatus.AmendedByOppositeBody', 'CurrentStatus.Veto', 'Companions.Companion[].Biennium', 'Companions.Companion[].BillId',
    ),
    'CurrentStatus.Status': { extra: 'act' },
    'CurrentStatus.PartialVeto': { extra: 'act' },
    StateFiscalNote: { extra: 'fiscalNote' },
    LocalFiscalNote: { extra: 'fiscalNote' },
    RequestedByGovernor: { extra: 'requestedBy' },
    RequestedByBudgetCommittee: { extra: 'requestedBy' },
    RequestedByDepartment: { extra: 'requestedBy' },
    RequestedByOther: { extra: 'requestedBy' },
    BillNumber: { ignored: 'The digits of BillId.' },
    OriginalAgency: { ignored: 'The chamber it began in, which BillId opens with.' },
    Appropriations: { ignored: 'Whether it is a budget bill, which its title says.' },
    Request: { ignored: 'The drafting office\'s number for it.' },
    Sponsor: { ignored: 'The first sponsor\'s surname. The list of sponsors has everyone.' },
    Companions: { ignored: 'Empty, for a measure with none.' },
    'CurrentStatus.BillId': { ignored: 'The measure\'s own BillId again.' },
    'CurrentStatus.AmendmentsExist': { ignored: 'Whether it has amendments, which are listed.' },
    'Companions.Companion[].Status': { ignored: 'The companion\'s status, which its own record has.' },
  }),
  ...under('LegislativeStatus', {
    ...mapped('BillId', 'ActionDate'),
    HistoryLine: { extra: 'effective' },
    AmendedByOppositeBody: { ignored: 'Where the measure is now, the same on every line. Its listing has it.' },
    PartialVeto: { ignored: 'Where the measure is now, the same on every line. Its listing has it.' },
    Veto: { ignored: 'Where the measure is now, the same on every line. Its listing has it.' },
    AmendmentsExist: { ignored: 'Where the measure is now, the same on every line. Its listing has it.' },
    Status: { ignored: 'Where the measure is now, the same on every line. Its listing has it.' },
  }),
  ...under('Sponsor', { ...people, ...mapped('Type', 'Order') }),
  ...under('Member', { ...people, ...mapped('Party', 'District') }),
  ...under('RollCall', {
    ...mapped('Agency', 'BillId', 'Motion', 'SequenceNumber', 'VoteDate', 'YeaVotes.Count', 'NayVotes.Count', 'AbsentVotes.Count', 'ExcusedVotes.Count', 'Votes.Vote[].MemberId', 'Votes.Vote[].Name', 'Votes.Vote[].VOte'),
    Biennium: { ignored: 'The one that was asked for.' },
    'YeaVotes.MembersVoting': { ignored: 'Surnames. The votes have each member\'s id.' },
    'NayVotes.MembersVoting': { ignored: 'Surnames. The votes have each member\'s id.' },
    'AbsentVotes.MembersVoting': { ignored: 'Surnames. The votes have each member\'s id.' },
    'ExcusedVotes.MembersVoting': { ignored: 'Surnames. The votes have each member\'s id.' },
  }),
  ...under('Hearing', {
    ...mapped('BillId', 'HearingType'),
    ...under('CommitteeMeeting', meeting),
    Biennium: { ignored: 'The one that was asked for.' },
    HearingTypeDescription: { ignored: 'The bill\'s title here, whatever the field\'s name says.' },
  }),
  ...under('CommitteeMeeting', meeting),
  ...under('CommitteeMeetingItem', {
    ...mapped('HearingType', 'HearingTypeDescription', 'BillId', 'ItemDescription', 'Biennium'),
    AgendaId: { ignored: 'The meeting that was asked for.' },
    Order: { ignored: 'Its place on the agenda, which is the order they come in.' },
    SortOrderString: { ignored: 'Its place on the agenda, which is the order they come in.' },
  }),
  ...under('LegislativeDocument', {
    ...mapped('Name', 'ShortFriendlyName', 'LongFriendlyName', 'Description', 'Type', 'Class', 'HtmUrl', 'HtmCreateDate', 'HtmLastModifiedDate', 'PdfUrl', 'PdfCreateDate', 'PdfLastModifiedDate', 'BillId'),
    Biennium: { ignored: 'The one that was asked for.' },
  }),
}
