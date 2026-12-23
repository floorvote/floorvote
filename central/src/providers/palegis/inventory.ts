import type { FieldInventory } from '../sdk'

/**
 * Every field of a `<bill>` in the General Assembly's bill history export, and
 * what the provider does with it. The client (client.ts) reads each bill into
 * a smaller record as it streams the file, and central stores that record, so
 * an ignored field takes a new read of the file to map later. The mapping test
 * checks the recorded bills against this, so an element or attribute the
 * General Assembly adds fails it until someone decides what to do.
 *
 * `@name` is an attribute, and `#text` the text of an element that has
 * attributes too.
 */
export const billInventory: FieldInventory = {
  '@id': 'mapped',
  '@lastUpdate': { ignored: 'When the bill\'s entry last changed. It also moves for journal notes, which aren\'t shown, so the record\'s own hash is the change signal.' },
  sessionYear: { ignored: 'The session, which the file\'s <session> already says.' },
  session: { ignored: 'The special session\'s number, which the file\'s <session> already says.' },
  body: 'mapped',
  'type.#text': 'mapped',
  'type.@description': { ignored: '"House Bill", which the body and type already say.' },
  subType: 'mapped',
  number: 'mapped',
  shortTitle: 'mapped',
  cosponsorshipMemo: { extra: 'memo' },
  'cosponsorshipMemo.#text': { extra: 'memo' },
  'cosponsorshipMemo.@memoUrl': { extra: 'memoLink' },
  'sponsors.sponsor[].#text': 'mapped',
  'sponsors.sponsor[].@party': 'mapped',
  'sponsors.sponsor[].@body': 'mapped',
  'sponsors.sponsor[].@districtNumber': 'mapped',
  'sponsors.sponsor[].@sequenceNumber': { ignored: 'The sponsor\'s place in the list, which is already in order.' },
  'sponsors.sponsor[].@fillSequence': { ignored: '0 or 1, with no meaning given.' },
  'printersNumberHistory.number[].#text': 'mapped',
  'printersNumberHistory.number[].@billTextPdfUrl': 'mapped',
  'printersNumberHistory.number[].@sequence': { ignored: 'The version\'s place in the list, which is already in order, newest first.' },
  'actionHistory.action[].@actionChamber': 'mapped',
  'actionHistory.action[].@sequence': { ignored: 'The action\'s place in the list, which is already in order, oldest first.' },
  'actionHistory.action[].verb': 'mapped',
  'actionHistory.action[].committee': 'mapped',
  'actionHistory.action[].date': 'mapped',
  'actionHistory.action[].printersNumber': 'mapped',
  'actionHistory.action[].rollCallVote': 'mapped',
  'actionHistory.action[].fullAction': 'mapped',
  amendments: 'mapped',
  'amendments.amendment[].#text': 'mapped',
  'amendments.amendment[].@chamber': 'mapped',
  'amendments.amendment[].@date': 'mapped',
  'amendments.amendment[].@number': { ignored: 'The amendment\'s number without its letter ("04418"). The text has it whole ("A04418").' },
  'amendments.amendment[].@amendsPN': 'mapped',
  'amendments.amendment[].@amendmentUrl': 'mapped',
  'amendments.amendment[].@aicUrl': { ignored: 'The amendment shown in the bill\'s text. The amendment links to the amendment itself.' },
  supportingDocuments: 'mapped',
  'supportingDocuments.pnSupportingDocuments[].@relatedPN': 'mapped',
  'supportingDocuments.pnSupportingDocuments[].document[].#text': 'mapped',
  'supportingDocuments.pnSupportingDocuments[].document[].@documentUrl': 'mapped',
}
