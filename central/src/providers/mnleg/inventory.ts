import type { FieldInventory } from '../sdk'

const author = (chamber: string): FieldInventory => ({
  [`AUTHORS.${chamber}.AUTHOR[].MEMBER_NAME`]: 'mapped',
  [`AUTHORS.${chamber}.AUTHOR[].LEGISLATOR_KEY`]: { ignored: 'The Revisor says its keys have been removed, so one that is still here may go.' },
  [`AUTHORS.${chamber}.AUTHOR[].AUTHOR_KEY`]: { ignored: 'Always empty. The Revisor removed its keys.' },
  [`AUTHORS.${chamber}.AUTHOR[].COMMITTEE_KEY`]: { ignored: 'Always empty in the records seen.' },
  [`AUTHORS.${chamber}.AUTHOR[].COMMITTEE_ID`]: { ignored: 'Always empty in the records seen.' },
  [`AUTHORS.${chamber}.AUTHOR[].COMMITTEE_NAME`]: { ignored: 'Always empty in the records seen.' },
})
const action = (chamber: string): FieldInventory => ({
  [`ACTIONS.${chamber}.ACTION[].ACTION_TEXT`]: 'mapped',
  [`ACTIONS.${chamber}.ACTION[].ACTION_DATE`]: 'mapped',
  [`ACTIONS.${chamber}.ACTION[].ACTION_DESCRIPTION`]: { extra: 'effective' },
  [`ACTIONS.${chamber}.ACTION[].COMMITTEE_NAME`]: 'mapped',
  [`ACTIONS.${chamber}.ACTION[].ROLL_CALL`]: 'mapped',
  [`ACTIONS.${chamber}.ACTION[].ACTION_NUMBER`]: { ignored: 'Its place in the journal\'s list, which is the order they come in.' },
  [`ACTIONS.${chamber}.ACTION[].ACTION_GROUP`]: { ignored: 'Always "Action".' },
  [`ACTIONS.${chamber}.ACTION[].ACTION_TYPE`]: { ignored: 'Always empty. The Revisor removed it.' },
  [`ACTIONS.${chamber}.ACTION[].ACTION_LIST_KEY`]: { ignored: 'Always empty. The Revisor removed its keys.' },
  [`ACTIONS.${chamber}.ACTION[].COMMITTEE_KEY`]: { ignored: 'Always empty. The Revisor removed its keys.' },
  [`ACTIONS.${chamber}.ACTION[].COMMITTEE_ID`]: { ignored: 'The committee\'s number in that session. Its name is mapped.' },
  [`ACTIONS.${chamber}.ACTION[].ENGROSSMENT`]: { ignored: 'The version the action made. The list of versions has it with its date.' },
  [`ACTIONS.${chamber}.ACTION[].JOURNAL_PAGE`]: { ignored: 'The page of the printed journal, with no link to it.' },
})

/**
 * Every field of a status record, and what the provider does with it. The
 * mapping test checks recorded ones against it, so a field the Revisor adds
 * fails the test until someone decides what to do with it.
 */
export const statusInventory: FieldInventory = {
  FILE_TYPE: 'mapped',
  FILE_NUMBER: 'mapped',
  DESCRIPTION: 'mapped',
  COMPANION_TYPE: 'mapped',
  COMPANION_NUMBER: 'mapped',
  SUBSTITUTION_TYPE: 'mapped',
  SUBSTITUTION_NUMBER: 'mapped',
  SESSION_YEAR: 'mapped',
  SESSION_TYPE: 'mapped',
  SESSION_NUMBER: 'mapped',
  LAW_TYPE: { extra: 'act' },
  LAW_NUMBER: { extra: 'act' },
  REVISOR_NUMBER: { ignored: 'The drafting office\'s number for it.' },
  SESSION_TEXT: { ignored: 'The session\'s name, which the search form has.' },
  SESSION_YEAR_START: { ignored: 'The session\'s first year, which its tag has.' },
  SESSION_YEAR_CLOSE: { ignored: 'The session\'s last year.' },
  STATUS_KEY: { ignored: 'Always empty. The Revisor removed its keys.' },
  LAW_KEY: { ignored: 'Always empty. The Revisor removed its keys.' },
  DOCUMENT_KEY: { ignored: 'Always empty. The Revisor removed its keys.' },
  TEXT_VERSION_LIST: { ignored: 'Empty, for a measure with no versions.' },
  'TEXT_VERSION_LIST.DOCUMENT[].HTML_URI': 'mapped',
  'TEXT_VERSION_LIST.DOCUMENT[].DATE_INSERT': 'mapped',
  'TEXT_VERSION_LIST.DOCUMENT[].DOCUMENT_TYPE': 'mapped',
  'TEXT_VERSION_LIST.DOCUMENT[].DOCUMENT_ENGROSSMENT': 'mapped',
  'TEXT_VERSION_LIST.DOCUMENT[].DOCUMENT_NAME': { ignored: 'The version\'s file name. Its address names it.' },
  ...author('HOUSE'),
  ...author('SENATE'),
  ...action('HOUSE'),
  ...action('SENATE'),
}
