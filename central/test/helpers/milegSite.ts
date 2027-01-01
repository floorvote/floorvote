import { parseXml, type XmlNode } from '../../src/providers/sdk'
import { readMiStatusFile, type MiRecord } from '../../src/providers/mileg/map'

/**
 * Status files of Michigan's 2025-2026 session and the web service's answers
 * for HB 4002, as https://legislature.mi.gov gave them in December 2026. To
 * keep them short, a file has at most three sponsors. HJR C and SCR 4 are in
 * the shape a few files written before March 2025 still have.
 */
const files = import.meta.glob('../fixtures/mileg/*.xml', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const byName = Object.fromEntries(Object.entries(files).map(([path, xml]) => [path.split('/').pop()!.slice(0, -4), xml]))

export const statusFiles = (): Record<string, string> => Object.fromEntries(Object.entries(byName).filter(([name]) => /^\d/.test(name)))
export const documentsAnswer = byName['documents-2025-HB-4002']
export const analysesAnswer = byName['analyses-2025-HB-4002']

/** The rows of a web service answer, which is XML inside a `<string>`. */
export const rowsOf = (answer: string): XmlNode[] => parseXml(parseXml(answer).root.text.trim()).root.children

export const record = (name: string, xml = byName[name]): MiRecord => readMiStatusFile('2025-2026', name, xml)

export interface Listed { xml: string; written: string }

/** A folder of status files, as the site lists it. */
export function listing(chamber: string, listed: Record<string, Listed>): string {
  const path = `/documents/2025-2026/status/${chamber}/xml/`
  const rows = Object.entries(listed).map(([name, f]) => ` ${f.written} ${String(f.xml.length).padStart(12)} <A HREF="${path}${name}.xml">${name}.xml</A><br>`)
  return `<html><head><title>legislature.mi.gov - ${path}</title></head><body><H1>legislature.mi.gov - ${path}</H1><hr>\n\n<pre><A HREF="/documents/2025-2026/status/${chamber}/">[To Parent Directory]</A><br><br>${rows.join('')}</pre><hr></body></html>`
}
