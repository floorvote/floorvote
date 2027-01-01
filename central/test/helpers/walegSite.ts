import { parseXml, type XmlNode } from '../../src/providers/sdk'

/**
 * Rows from the Washington Legislature's web services, as they were in
 * December 2026. A roll call has only a few of its votes, and a bill only a
 * few of its sponsors, reports, and amendments. The page has the start of a
 * bill's text and one paragraph.
 */
const files = import.meta.glob('../fixtures/waleg/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const byFile = Object.fromEntries(Object.entries(files).map(([path, body]) => [path.split('/').pop()!, body]))

export const textPage = byFile['text-1217-S.htm']

/** The rows of one kind in a file, each as XML. */
const split = (file: string, row: string): string[] => (byFile[file] ?? '').match(new RegExp(`^  <${row}>[\\s\\S]*?^  </${row}>`, 'gm')) ?? []
export const field = (row: string, name: string): string => new RegExp(`<${name}>([^<]*)</${name}>`).exec(row)?.[1] ?? ''

export const siteRows = () => ({
  Legislation: split('legislation.xml', 'Legislation'),
  LegislativeStatus: split('history.xml', 'LegislativeStatus'),
  RollCall: split('roll-calls.xml', 'RollCall'),
  Hearing: split('hearings.xml', 'Hearing'),
  LegislativeDocument: split('documents.xml', 'LegislativeDocument'),
  Member: split('members.xml', 'Member'),
  CommitteeMeeting: split('meetings.xml', 'CommitteeMeeting'),
  CommitteeMeetingItem: split('agendas.xml', 'CommitteeMeetingItem'),
  Sponsor: Object.keys(byFile).filter(f => f.startsWith('sponsors-')).flatMap(f => split(f, 'Sponsor')),
})
export type SiteRows = ReturnType<typeof siteRows>

/** The sponsors of a version, by its name: "HB 1217". */
export const sponsorsOf = (billId: string): string[] => split(`sponsors-${billId.replace(' ', '')}.xml`, 'Sponsor')

export const parsed = <T>(rows: readonly string[], map: (n: XmlNode) => T): T[] => rows.map(r => map(parseXml(r.trim()).root))

const digits = (billId: string) => billId.replace(/ IL/, ' ').replace(/^\D*?\d?\D* /, '').replace(/\D/g, '')
const day = (row: string, name: string) => field(row, name).slice(0, 10)

/** What the services answer to an address, from these rows. Null for an operation they don't have. */
export function answerFrom(rows: SiteRows, url: URL): string | null {
  const q = (name: string) => url.searchParams.get(name) ?? ''
  const bienniumOf = (row: string) => field(row, 'Biennium')
  const nextOnes = new Set(rows.Legislation.filter(r => bienniumOf(r) === '2027-28').map(r => field(r, 'BillId')))
  const lineBiennium = (row: string) => (nextOnes.has(field(row, 'BillId')) ? '2027-28' : '2025-26')
  const prefiled = (row: string) => day(row, 'IntroducedDate') === '0001-01-01'
  const list = (row: string, found: readonly string[]) => (found.length === 0
    ? `<?xml version="1.0" encoding="utf-8"?>\n<ArrayOf${row} xmlns="http://WSLWebServices.leg.wa.gov/" />`
    : `<?xml version="1.0" encoding="utf-8"?>\n<ArrayOf${row} xmlns="http://WSLWebServices.leg.wa.gov/">\n${found.join('\n')}\n</ArrayOf${row}>`)
  const numbered = (r: string) => digits(field(r, 'BillId')) === q('billNumber')
  switch (url.pathname.split('/').slice(1).join('/')) {
    case 'LegislationService.asmx/GetLegislationIntroducedSince':
      return list('Legislation', rows.Legislation.filter(r => bienniumOf(r) === q('biennium') && !prefiled(r) && day(r, 'IntroducedDate') >= q('sinceDate')))
    case 'LegislationService.asmx/GetPrefiledLegislation':
      return list('Legislation', rows.Legislation.filter(prefiled))
    case 'LegislationService.asmx/GetLegislation':
      return list('Legislation', rows.Legislation.filter(r => bienniumOf(r) === q('biennium') && numbered(r)))
    case 'LegislationService.asmx/GetLegislativeStatusChangesByDateRange':
      return list('LegislativeStatus', rows.LegislativeStatus.filter(r => lineBiennium(r) === q('biennium') && day(r, 'ActionDate') >= q('beginDate') && day(r, 'ActionDate') <= q('endDate')))
    case 'LegislationService.asmx/GetLegislativeStatusChangesByBillNumber':
      return list('LegislativeStatus', rows.LegislativeStatus.filter(r => lineBiennium(r) === q('biennium') && numbered(r)))
    case 'LegislationService.asmx/GetSponsors': return list('Sponsor', sponsorsOf(q('billId')))
    case 'LegislationService.asmx/GetRollCalls': return list('RollCall', rows.RollCall.filter(numbered))
    case 'LegislationService.asmx/GetHearings': return list('Hearing', rows.Hearing.filter(numbered))
    case 'LegislativeDocumentService.asmx/GetAllDocumentsByClass':
      return list('LegislativeDocument', rows.LegislativeDocument.filter(r => bienniumOf(r) === q('biennium') && field(r, 'Class') === q('documentClass')))
    case 'LegislativeDocumentService.asmx/GetDocuments':
      return list('LegislativeDocument', rows.LegislativeDocument.filter(r => bienniumOf(r) === q('biennium') && field(r, 'Name').startsWith(q('namedLike'))))
    case 'SponsorService.asmx/GetSponsors': return list('Member', rows.Member)
    case 'CommitteeMeetingService.asmx/GetCommitteeMeetings':
      return list('CommitteeMeeting', rows.CommitteeMeeting.filter(r => day(r, 'Date') >= q('beginDate') && day(r, 'Date') <= q('endDate')))
    case 'CommitteeMeetingService.asmx/GetCommitteeMeetingItems':
      return list('CommitteeMeetingItem', rows.CommitteeMeetingItem.filter(r => field(r, 'AgendaId') === q('agendaId')))
    default: return null
  }
}
