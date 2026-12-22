import type { FieldInventory } from '../sdk'

/**
 * Every column of every LIS data file a pass reads, and what the mapping
 * (map.ts) does with it, by file: `bills[].Bill_id` is BILLS.CSV's Bill_id
 * column. Core stores each bill's joined record whole (`provider_records`),
 * with every BILLS.CSV column, so an ignored one can be mapped later without
 * reading the files again. The mapping test checks the recorded fixtures
 * against this, so a column the LIS adds fails it until someone decides what
 * to do with it.
 *
 * VOTE.CSV has no header. Its first line is `count`, and each row after it is
 * a vote's `id` and then `member` and `vote` pairs.
 */

const TEXT_VERSIONS = { ignored: 'A text version\'s document code and date. With an optional LIS_API_KEY, the API\'s text list gives each version\'s id, code, and draft date, which the record keeps as `texts` and the ingest turns into PDF texts (the API\'s terms allow non-commercial use). These columns name no id to fetch it by.' }
// A chamber's, the conference committee's, or the Governor's latest action is added to the history when the
// history file lacks it, which lags this file (`addLatestActions` in map.ts). Their ids only break a tie on one day.
const LATEST_ACTION = 'mapped'
const ACTION_ID = 'mapped'

export const inventory: FieldInventory = {
  'bills[].Bill_id': 'mapped',
  'bills[].Bill_description': 'mapped',
  'bills[].Patron_id': { ignored: 'The chief patron, whom Sponsors.csv lists with every other patron.' },
  'bills[].Patron_name': { ignored: 'The chief patron, whom Sponsors.csv lists with every other patron.' },
  'bills[].Last_house_committee_id': { ignored: 'The House committee the bill was last in. The history\'s referrals name every committee.' },
  'bills[].Last_house_action': LATEST_ACTION,
  'bills[].Last_house_action_date': LATEST_ACTION,
  'bills[].Last_senate_committee_id': { ignored: 'The Senate committee the bill was last in. The history\'s referrals name every committee.' },
  'bills[].Last_senate_action': LATEST_ACTION,
  'bills[].Last_senate_action_date': LATEST_ACTION,
  'bills[].Last_conference_action': LATEST_ACTION,
  'bills[].Last_conference_action_date': LATEST_ACTION,
  'bills[].Last_governor_action': LATEST_ACTION,
  'bills[].Last_governor_action_date': LATEST_ACTION,
  'bills[].Emergency': { extra: 'emergency' },
  'bills[].Passed_house': 'mapped',
  'bills[].Passed_senate': 'mapped',
  'bills[].Passed': 'mapped',
  'bills[].Failed': 'mapped',
  'bills[].Carried_over': 'mapped',
  'bills[].Approved': 'mapped',
  'bills[].Vetoed': 'mapped',
  'bills[].Full_text_doc1': TEXT_VERSIONS,
  'bills[].Full_text_date1': TEXT_VERSIONS,
  'bills[].Full_text_doc2': TEXT_VERSIONS,
  'bills[].Full_text_date2': TEXT_VERSIONS,
  'bills[].Full_text_doc3': TEXT_VERSIONS,
  'bills[].Full_text_date3': TEXT_VERSIONS,
  'bills[].Full_text_doc4': TEXT_VERSIONS,
  'bills[].Full_text_date4': TEXT_VERSIONS,
  'bills[].Full_text_doc5': TEXT_VERSIONS,
  'bills[].Full_text_date5': TEXT_VERSIONS,
  'bills[].Full_text_doc6': TEXT_VERSIONS,
  'bills[].Full_text_date6': TEXT_VERSIONS,
  'bills[].Last_house_actid': ACTION_ID,
  'bills[].Last_senate_actid': ACTION_ID,
  'bills[].Last_conference_actid': ACTION_ID,
  'bills[].Last_governor_actid': ACTION_ID,
  'bills[].Last_actid': ACTION_ID,
  // Also decides the status: a chapter means the bill became law.
  'bills[].Chapter_id': { extra: 'chapter' },
  'bills[].Introduction_date': 'mapped',

  'history[].Bill_id': 'mapped',
  'history[].History_date': 'mapped',
  'history[].History_description': 'mapped',
  'history[].History_refid': 'mapped',

  'votes.count': { ignored: 'A count the LIS writes on the first line. Its meaning isn\'t documented, and it matches neither the votes nor the rows.' },
  'votes.rows[].id': 'mapped',
  'votes.rows[].pairs[].member': 'mapped',
  'votes.rows[].pairs[].vote': 'mapped',

  'sponsors[].MEMBER_NAME': 'mapped',
  'sponsors[].MEMBER_ID': 'mapped',
  'sponsors[].BILL_NUMBER': 'mapped',
  'sponsors[].PATRON_TYPE': 'mapped',

  // The latest summary is the bill's description, and each earlier one an
  // extra by its type (summaryIntroduced, summaryPassedHouse, and so on).
  'summaries[].SUM_BILNO': 'mapped',
  'summaries[].SUMMARY_DOCID': { ignored: 'The summary\'s document id. Nothing links by it.' },
  'summaries[].SUMMARY_TYPE': 'mapped',
  'summaries[].SUMMARY_TEXT': 'mapped',

  'fiscal[].HST_BILNO': 'mapped',
  'fiscal[].HST_REFID': 'mapped',
  'fiscal[].HST_URL': 'mapped',

  'dockets[].Com_no': 'mapped',
  'dockets[].Doc_date': 'mapped',
  'dockets[].Doc_no': 'mapped',
  'dockets[].Bill_no': 'mapped',

  'subdockets[].Com_no': 'mapped',
  'subdockets[].Sub_no': 'mapped',
  'subdockets[].Doc_date': 'mapped',
  'subdockets[].Bill_no': 'mapped',

  'members[].MBR_HOU': 'mapped',
  'members[].MBR_MBRNO': 'mapped',
  'members[].MBR_NAME': 'mapped',

  'committees[].CHAMBER': { ignored: 'The committee number\'s first letter says the same (H01, S01).' },
  'committees[].COM_NAME': 'mapped',
  'committees[].COM_COMNO': 'mapped',
}

/**
 * The event API's answer (client.ts, `getLisEventHistory`), read with an
 * optional LIS_API_KEY at each ingest: a bill's history, merged with the
 * history file's lines (map.ts, `lisWithEvents`). Roll calls still come from
 * VOTE.CSV, and committees from the referral lines' text, as for the files.
 */
const EVENT_LINKS = { ignored: 'Links from the event to its text, committee, or vote on the LIS site. The history line names what it refers to.' }
export const eventInventory: FieldInventory = {
  'Success': 'mapped',
  'FailureMessage': 'mapped',
  'CacheKeyName': { ignored: 'The API\'s cache key.' },
  'LegislationEvents[].EventDate': 'mapped',
  'LegislationEvents[].ChamberCode': 'mapped',
  'LegislationEvents[].Description': 'mapped',
  'LegislationEvents[].SessionCode': 'mapped',
  'LegislationEvents[].Sequence': 'mapped',
  'LegislationEvents[].DeletionDate': 'mapped',
  'LegislationEvents[].IsPublic': 'mapped',
  'LegislationEvents[].LegislationEventID': { ignored: 'The event\'s id. Events are matched to history lines by day and text, which the history file shares.' },
  'LegislationEvents[].LegislationEventTypeID': { ignored: 'The event type\'s id. The description names the action.' },
  'LegislationEvents[].EventCode': { ignored: 'The event type\'s code. The description names the action.' },
  'LegislationEvents[].LegislationID': { ignored: 'The bill\'s id, which the call was made by.' },
  'LegislationEvents[].LegislationNumber': { ignored: 'The bill\'s number, which the record already has.' },
  'LegislationEvents[].VoteTally': { ignored: 'The tally the description already writes. Roll calls come from VOTE.CSV.' },
  'LegislationEvents[].VoteID': { ignored: 'The vote\'s id in the API. Roll calls come from VOTE.CSV, keyed by the history file\'s reference ids.' },
  'LegislationEvents[].ReferenceID': { ignored: 'The API\'s id of the text, committee, or vote the event refers to, unlike the history file\'s reference ids.' },
  'LegislationEvents[].ReferenceNumber': { ignored: 'The document or committee number the event refers to.' },
  'LegislationEvents[].ReferenceType': { ignored: 'What ReferenceID names.' },
  'LegislationEvents[].ReferenceTypeID': { ignored: 'What ReferenceID names.' },
  'LegislationEvents[].Status': { ignored: 'The LIS\'s own status after the event. The status is derived from the history, as for the files.' },
  'LegislationEvents[].CommitteeName': { ignored: 'The committee the event names, which the referral lines\' text gives.' },
  'LegislationEvents[].ParentCommitteeName': { ignored: 'The parent of a subcommittee the event names.' },
  'LegislationEvents[].ActorID': { ignored: 'The API\'s id of who acted.' },
  'LegislationEvents[].ActorType': { ignored: 'House, Senate, or another actor. ChamberCode gives the chamber.' },
  'LegislationEvents[].LegislationTextID': { ignored: 'The text the event refers to. Texts come from the text list.' },
  'LegislationEvents[].ParentLegislationTextID': { ignored: 'The text an amendment the event refers to amends.' },
  'LegislationEvents[].MinutesActivityID': { ignored: 'The committee or floor minutes entry.' },
  'LegislationEvents[].EffectiveType': { ignored: 'Undocumented, and null in the recorded answers.' },
  'LegislationEvents[].IsMapped': { ignored: 'Undocumented, and null in the recorded answers.' },
  'LegislationEvents[].IsPassed': { ignored: 'Undocumented: true on events that passed nothing.' },
  'LegislationEvents[].MissingEventReference': { ignored: 'Whether the LIS lacks the event\'s reference.' },
  'LegislationEvents[].ModificationDate': { ignored: 'When the LIS last edited the event.' },
  'LegislationEvents[].BillHistoryReferences': EVENT_LINKS,
  'LegislationEvents[].EventReferences': EVENT_LINKS,
}

/** The text version lookup's answer (client.ts, `getLisLegislationId`), for a bill whose record has no LegislationID. */
const VERSION_ROW = { ignored: 'A text version. The text list gives the versions, and this answer is read only for the bill\'s LegislationID.' }
export const versionInventory: FieldInventory = {
  'Success': 'mapped',
  'FailureMessage': 'mapped',
  'CacheKeyName': { ignored: 'The API\'s cache key.' },
  'SearchCriteria': { ignored: 'Null in the recorded answer.' },
  'LegislationsVersion[].LegislationID': 'mapped',
  'LegislationsVersion[].LegislationNumber': 'mapped',
  'LegislationsVersion': VERSION_ROW,
}
