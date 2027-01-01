import type { FieldInventory } from '../sdk'

/**
 * Every field of a status file, and what the provider does with it. The
 * mapping test checks recorded files against it, so a field the Legislature
 * adds fails the test until someone decides what to do with it. The record
 * central stores holds only the mapped fields (map.ts).
 */
export const statusInventory: FieldInventory = {
  'objectname': 'mapped',
  'session': 'mapped',
  'digesttitle': 'mapped',
  'amends': 'mapped',
  'identifier': { ignored: 'The bill\'s number, which its name (objectname) has.' },
  'year': { ignored: 'The year in its name.' },
  'prefix': { ignored: 'The type in its name.' },
  'type': { ignored: 'Always "bill".' },
  'chamber': { ignored: 'The chamber its type names.' },
  'version': { ignored: 'The newest printed version. The web service lists them all.' },
  'APN': { ignored: 'The newest version\'s path in the drafting system.' },
  'fromfile': { ignored: 'The drafting system\'s file.' },
  'requestnumber': { ignored: 'The drafting request.' },
  'initials': { ignored: 'The drafter.' },
  'document_name': { ignored: 'The newest version\'s name in the drafting system.' },
  'lsb_request_id': { ignored: 'A drafting system id.' },
  'lsb_document_id': { ignored: 'A drafting system id.' },
  'lsb_attorney_id': { ignored: 'A drafting system id.' },
  'lsb_requestor_id': { ignored: 'A drafting system id.' },
  'created': { ignored: 'When the file was made.' },
  'lastupdated': { ignored: 'When the file was written, in a few files.' },
  'lastaction': { ignored: 'The newest line of the history, in a few files.' },
  'current_oob': { ignored: 'Always empty in the files seen.' },
  'sections': { ignored: 'Always empty in the files seen.' },
  'introduced_by': { ignored: 'The sponsor, who is first in the list.' },
  'introduced_date': { ignored: 'The day of the first line of the history.' },
  'sponsors.Sponsor.sequence': 'mapped',
  'sponsors.Sponsor.sponsorid': 'mapped',
  'sponsors.Sponsor.name': 'mapped',
  'publicact.payear': { extra: 'act' },
  'publicact.panumber': { extra: 'act' },
  'publicact.effective': { extra: 'effective' },
  'tiebars.TieBar.objectname': 'mapped',
  'tiebars.TieBar': { ignored: 'The parts of the other bill\'s name.' },
  'categories.Category.maincategory': 'mapped',
  'categories.Category.subcategory': 'mapped',
  'historyitems.HistoryItem.sequence': 'mapped',
  'historyitems.HistoryItem.historydate': 'mapped',
  'historyitems.HistoryItem.historyaction': 'mapped',
  'historyitems.HistoryItem.journal.chamber': 'mapped',
  'historyitems.HistoryItem.journal': { ignored: 'The journal\'s number, page, and date, which is the line\'s own.' },
  'historyitems.HistoryItem.statuscode': { ignored: 'A code for the kind of line. The Legislature publishes no list of them, and the words say the same.' },
  'historyitems.HistoryItem.cvfilename': { ignored: 'A substitute\'s path in the drafting system.' },
  'historyitems.HistoryItem.cvtemplate': { ignored: 'Part of the same path.' },
  'historyitems.HistoryItem.cvlinktemplate': { ignored: 'Part of the same path.' },
}

/** A document, as the web service lists it (GetDocumentsForBill). */
export const documentInventory: FieldInventory = {
  documenturl: 'mapped',
  Version: 'mapped',
  ObjectName: 'mapped',
  ActionDate: { ignored: 'Always 1/1/1900.' },
  Expr1: { ignored: 'The version again, in other words.' },
  BillVersionValue: { ignored: 'A number for the kind of version, which isn\'t the order they were printed in.' },
}

/** An analysis, as the web service lists it (ListAnalysesForBillAsXml). */
export const analysisInventory: FieldInventory = {
  analysisobjectname: 'mapped',
  objecttype: 'mapped',
  objectsubject: 'mapped',
  pdfurl: 'mapped',
  htmurl: { ignored: 'The same analysis as a web page.' },
  objectname: { ignored: 'The bill, which the request names.' },
  links: { ignored: 'The other bills the analysis covers.' },
  chamber: { ignored: 'The chamber whose staff wrote it, which its type says.' },
  SortNumber: { ignored: 'Its place in the list.' },
}
