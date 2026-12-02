import { fetchWithRetry } from './retry'
import { BillXmlError, MAX_XML_BYTES, checkTextPreserved, renderBillXml } from './render'

/**
 * A GovInfo text version as HTML rendered from its XML (#1101), or null when it can't be: the version has no XML, the
 * XML won't render, or what rendered fails the text-preservation check. A null is logged, with the package and the
 * reason, and the caller stores the PDF as it always has.
 *
 * `stateLink` is the version's PDF, which is how the package is named: `.../content/pkg/BILLS-119hr72ih/pdf/BILLS-119hr72ih.pdf`.
 * The XML is beside it, at `.../xml/BILLS-119hr72ih.xml`.
 */
const PACKAGE_PDF = /^https:\/\/www\.govinfo\.gov\/content\/pkg\/((?:BILLS|PLAW)-[A-Za-z0-9]+)\/pdf\/\1\.pdf$/

/** Paced like the other GovInfo reads: the host documents no limit. */
const GOVINFO_RATE_PER_SEC = 2

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

export async function fetchRenderedText(stateLink: string, onRequest?: () => void): Promise<{ html: string } | null> {
  const m = PACKAGE_PDF.exec(stateLink)
  if (!m) return null
  const pkg = m[1]
  const skip = (why: string): null => {
    console.warn(`[govinfo] ${pkg}: the XML isn't used (${why}); the PDF is stored`)
    return null
  }
  const url = `https://www.govinfo.gov/content/pkg/${pkg}/xml/${pkg}.xml`
  let xml: string
  try {
    // A package with no XML answers with a redirect to GovInfo's error page, which is never followed.
    const res = await fetchWithRetry(url, { headers: { Accept: 'application/xml' }, redirect: 'manual' },
      { ratePerSec: GOVINFO_RATE_PER_SEC, bucketKey: 'govinfo', onRequest })
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {})
      return skip(`no XML: HTTP ${res.status}`)
    }
    const announced = Number(res.headers.get('content-length'))
    if (announced > MAX_XML_BYTES * 4) {
      await res.body?.cancel().catch(() => {})
      return skip(`the XML is too large to render: ${announced} bytes`)
    }
    xml = utf8.decode(await res.arrayBuffer())
  } catch (err) {
    return skip(`the XML couldn't be read: ${err instanceof Error ? err.message : String(err)}`)
  }
  try {
    const html = renderBillXml(xml)
    const problem = checkTextPreserved(xml, html)
    if (problem) return skip(`failed the text-preservation check: ${problem}`)
    return { html }
  } catch (err) {
    if (err instanceof BillXmlError) return skip(err.message)
    throw err
  }
}
