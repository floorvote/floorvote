import { parseCsv, type CtFile, type CtRow } from '../../src/providers/cga/client'

/**
 * Nine measures of the 2026 session from the Connecticut General Assembly's
 * data files, as they were in December 2026, with every committee and the
 * legislators who sponsor them. The legislators' home addresses, phone
 * numbers, and email addresses are left out.
 */
const raw = import.meta.glob('../fixtures/cga/*.csv', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const csv = Object.fromEntries(Object.entries(raw).map(([path, body]) => [path.split('/').pop()!.replace('.csv', ''), body])) as Record<CtFile, string>

export type CtFiles = Record<CtFile, Record<string, string>[]>

/** The files' rows, as a copy to change. */
export const ctFiles = (): CtFiles => Object.fromEntries(Object.entries(csv).map(([file, body]) => {
  const [header, ...rows] = parseCsv(body, file)
  return [file, rows.map(values => Object.fromEntries(header.map((name, i) => [name, values[i]])))]
})) as CtFiles

/** Rows as the General Assembly writes them: every value quoted, a byte order mark first, and Windows line ends. */
export function toCsv(rows: readonly CtRow[]): string {
  const line = (values: readonly string[]) => `${values.map(v => `"${v.replaceAll('"', '""')}"`).join(',')}\r\n`
  return `\uFEFF${line(Object.keys(rows[0]))}${rows.map(r => line(Object.values(r))).join('')}`
}
