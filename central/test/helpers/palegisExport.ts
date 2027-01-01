import sampleXml from '../fixtures/palegis/2025_0-sample.xml?raw'
import { parsePaExport, type PaRecord } from '../../src/providers/palegis/client'
import { buildZip } from './govinfoZip'

/**
 * Nine real bills from Pennsylvania's bill history export of December 22, 2026
 * (https://www.palegis.us/data), with longer sponsor lists cut to four.
 */
export const sample = sampleXml

/** The sample with some bills changed or left out (null), and the file's own count kept right. */
export function exportOf(edits: Record<string, ((bill: string) => string) | null> = {}): string {
  const [head, ...rest] = sample.split(/(?=\t\t<bill )/)
  const last = rest.pop()!
  const end = last.indexOf('</bill>\n') + '</bill>\n'.length
  const bills = [...rest, last.slice(0, end)].flatMap(bill => {
    const number = /id="\d{5}(\w+)"/.exec(bill)![1]
    const edit = edits[number]
    if (edit === null) return []
    return [edit ? edit(bill) : bill]
  })
  return head.replace(/totalDocuments="\d+"/, `totalDocuments="${bills.length}"`) + bills.join('') + last.slice(end)
}

export function zipOf(xml: string): Uint8Array {
  return buildZip([{ name: 'PA-Bill-History-2025-RegularSession.xml', data: xml }])
}

export function recordsOf(xml = sample): Map<string, PaRecord> {
  return new Map(parsePaExport('2025_0', new TextEncoder().encode(xml)).map(r => [`${r.body}${r.type}${Number(r.number)}`, r]))
}
