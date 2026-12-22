import { parseXml, rateLimitedFetch, type XmlNode } from '../sdk'

/**
 * Client for the Michigan Legislature's website, which allows automated
 * collection at one request a second and asks programs to use its web services
 * and to browse its folders:
 * https://legislature.mi.gov/Home/AutomatedDataCollectionPolicy
 *
 * Two parts of it are read. The folder of status files has one XML file per
 * bill and resolution, and lists each with its size and when it was last
 * written. The LIT web service, which the policy names, gives a bill's
 * documents and analyses.
 */
export const MILEG_SITE = 'https://legislature.mi.gov'

/**
 * Requests a second. A pass and an ingest each keep their own pace, so each
 * gets half of the one a second the policy allows. A session's first read has
 * all of it, since no Michigan bill is there to ingest until it is done.
 */
const SHARED_RATE = 0.5
const FIRST_READ_RATE = 1

export type MiChamber = 'House' | 'Senate'
export const MI_CHAMBERS: readonly MiChamber[] = ['House', 'Senate']

async function request(url: string, ratePerSec: number, init: RequestInit = {}): Promise<Response> {
  return rateLimitedFetch(url, init, { ratePerSec, bucketKey: 'mileg', retryTransient: true })
}

/** One status file as its folder lists it. */
export interface MiListed {
  /** "2025-HB-4002" */
  name: string
  chamber: MiChamber
  /** When the file was last written, by the server's clock, and its size: "9/18/2025 8:31 AM 24139". It moves whenever the file does. */
  version: string
}

const folder = (session: string, chamber: MiChamber) => `${MILEG_SITE}/documents/${session}/status/${chamber}/xml/`
const LISTED = /(\d+\/\d+\/\d+)\s+(\d+:\d+ [AP]M)\s+(\d+) <A HREF="[^"]*">([^<]+)\.xml<\/A>/gi

/**
 * The status files of one chamber's bills in a session ("2025-2026"), or null
 * when the session has no folder yet (404). An answer that isn't a folder
 * listing, or that lists a file this can't read a date and size for, throws.
 */
export async function listMiStatusFiles(session: string, chamber: MiChamber): Promise<MiListed[] | null> {
  const url = folder(session, chamber)
  const res = await request(url, SHARED_RATE)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Michigan HTTP ${res.status} for ${url}`)
  const html = await res.text()
  if (!/\[To Parent Directory\]/i.test(html)) throw new Error(`Michigan's ${url} is not a folder listing`)
  const files = [...html.matchAll(LISTED)].map(([, date, time, size, name]): MiListed => ({ name, chamber, version: `${date} ${time} ${size}` }))
  const named = html.match(/\.xml<\/A>/gi)?.length ?? 0
  if (files.length !== named) throw new Error(`Michigan's ${url} lists ${named} files, and only ${files.length} with a date and size`)
  return files
}

/** One status file, as XML. */
export async function getMiStatusFile(session: string, file: MiListed, firstRead: boolean): Promise<string> {
  const url = `${folder(session, file.chamber)}${file.name}.xml`
  const res = await request(url, firstRead ? FIRST_READ_RATE : SHARED_RATE)
  if (!res.ok) throw new Error(`Michigan HTTP ${res.status} for ${url}`)
  return res.text()
}

/** One answer of the LIT web service: a `<string>` whose text is XML of its own, or nothing. */
async function service(operation: string, bill: MiBillName): Promise<XmlNode[]> {
  const res = await request(`${MILEG_SITE}/litwebservices/litwebservices.asmx/${operation}`, SHARED_RATE, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ BillYear: bill.year, BillType: bill.type, BillNumber: bill.number }).toString(),
  })
  if (!res.ok) throw new Error(`Michigan HTTP ${res.status} for ${operation} of ${bill.type} ${bill.number}`)
  const { root } = parseXml(await res.text())
  if (root.name !== 'string') throw new Error(`Michigan's ${operation} of ${bill.type} ${bill.number} answered <${root.name}>`)
  return root.text.trim() === '' ? [] : parseXml(root.text.trim()).root.children
}

/** A bill as the web service takes it: "2025", "SB", "0001". */
export interface MiBillName { year: string; type: string; number: string }

/** The bill's printed versions, as PDFs. */
export const getMiDocuments = (bill: MiBillName): Promise<XmlNode[]> => service('GetDocumentsForBill', bill)
/** The fiscal agencies' analyses of the bill. */
export const getMiAnalyses = (bill: MiBillName): Promise<XmlNode[]> => service('ListAnalysesForBillAsXml', bill)

/** A document's bytes, at the pace of every other request. */
export async function getMiDocument(url: string): Promise<ArrayBuffer> {
  const bytes = await findMiDocument(url)
  if (!bytes) throw new Error(`Michigan HTTP 404 for ${url}`)
  return bytes
}

/** The same, or null when the site has no such document. */
export async function findMiDocument(url: string): Promise<ArrayBuffer | null> {
  if (!url.startsWith(`${MILEG_SITE}/documents/`)) throw new Error(`${url} is not a Michigan document`)
  const res = await request(url, SHARED_RATE)
  if (res.status === 404) {
    await res.body?.cancel()
    return null
  }
  if (!res.ok) throw new Error(`Michigan HTTP ${res.status} for ${url}`)
  return res.arrayBuffer()
}
