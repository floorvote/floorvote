import { readMnStatus, type MnBill } from '../../src/providers/mnleg/map'

/**
 * Status records from Minnesota's Bill Status API, and one version's web page,
 * as they were in December 2026. The page has only its text and a stand-in
 * for the menus around it.
 */
const files = import.meta.glob('../fixtures/mnleg/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const byFile = Object.fromEntries(Object.entries(files).map(([path, body]) => [path.split('/').pop()!, body]))

export const textPage = byFile['text-HF-129.html']

/** The records of the 94th Legislature's regular session, by name: "2025/HF/129". */
export const statusRecords = (): Record<string, string> => Object.fromEntries(Object.entries(byFile).flatMap(([file, xml]) => {
  const [, year, type, number] = /^94_(\d+)_0_([A-Z]+)_(\d+)\.xml$/.exec(file) ?? []
  return number ? [[`${year}/${type}/${number}`, xml]] : []
}))

/** Every recorded status record, of any session. */
export const allRecords = (): string[] => Object.entries(byFile).filter(([file]) => file.endsWith('.xml')).map(([, xml]) => xml)

export function record(session: string, name: string): MnBill {
  const [year, type, number] = name.split('/')
  return readMnStatus(session, name, byFile[`${session.slice(1, 3)}_${year}_${session[0]}_${type}_${number}.xml`])
}

/** The bill search's answer that names these measures. */
export const searchAnswer = (names: readonly string[], special = 0): string => `<?xml version="1.0"?>\n<SEARCH_RESULTS><API_INFO>Web service API information: www.revisor.mn.gov/bills/service</API_INFO>${names.map(n => {
  const [year, type, number] = n.split('/')
  return `<BILL_RESULT><FILE_TYPE>${type}</FILE_TYPE><FILE_NUMBER>${number}</FILE_NUMBER><STATUS_XML_URI>api.revisor.mn.gov/bills/v1/94/${year}/${special}/${type}/${number}/</STATUS_XML_URI></BILL_RESULT>`
}).join('')}</SEARCH_RESULTS>`

/** The part of the search form that lists the sessions. */
export const searchForm = (sessions: Record<string, string>): string =>
  `<html><form name="theForm"><select class="form-control" id="session" name="session" size="1">${Object.entries(sessions).map(([tag, name]) => `<option value="${tag}">${name}\n</option>`).join('')}</select></form></html>`
