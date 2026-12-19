import { isValidEmail } from '../../../../shared/email'
import { parseInvitees } from '../../lib/parseInvitees'
import type { EditableRow } from '../../components/editableRows'

/** One row of the invite table. */
export type InviteRow = { name: string; title: string; email: string } & EditableRow

const norm = (email: string) => email.trim().toLowerCase()

/** Pasted text as rows, through the invite parser (mail To lines, spreadsheet rows, CSV). */
export function parseInvitePaste(text: string): InviteRow[] {
  return parseInvitees(text.replace(/^\uFEFF/, '')).map(p => ({ name: p.name ?? '', title: p.title ?? '', email: p.email }))
}

/**
 * Whether a paste fills rows. Line breaks and tabs always do. A single-line
 * paste does when it holds more than one address, or one in angle brackets
 * (an Outlook, Gmail, or Apple Mail To line); a lone bare address is typed
 * into the cell as usual.
 */
export function shouldInterceptInvitePaste(text: string): boolean {
  if (text.includes('\n') || text.includes('\t')) return true
  return /<[^<>]*@[^<>]*>/.test(text) || parseInvitees(text).length > 1
}

export type InviteProblem = 'Needs an email' | 'Not a valid email' | 'Duplicate email'

/** Per-row problems: no email, an invalid one, or the same email on another row. Blank rows have none. */
export function inviteProblems(rows: InviteRow[]): Record<number, InviteProblem> {
  const out: Record<number, InviteProblem> = {}
  const seen = new Map<string, number[]>()
  rows.forEach((r, i) => {
    const email = r.email.trim()
    if (!email) {
      if (r.name.trim() || r.title.trim()) out[i] = 'Needs an email'
      return
    }
    if (!isValidEmail(email)) { out[i] = 'Not a valid email'; return }
    seen.set(norm(email), [...(seen.get(norm(email)) ?? []), i])
  })
  for (const idx of seen.values()) {
    if (idx.length > 1) for (const i of idx) out[i] = 'Duplicate email'
  }
  return out
}

/** The rows that will be sent: those with a nonblank row and no problem. */
export function validInvitees(rows: InviteRow[]): { name: string; title: string; email: string }[] {
  const problems = inviteProblems(rows)
  return rows
    .filter((r, i) => r.email.trim() && !problems[i])
    .map(r => ({ name: r.name.trim(), title: r.title.trim(), email: r.email.trim() }))
}

const TEMPLATE_CSV =
  'Name,Title,Email\n' +
  'Jane Doe,Policy Director,jane.doe@example.org\n' +
  'Sam Ortiz,Legislative Analyst,sam.ortiz@example.org\n'

/** Saves the invite template as a CSV file: Name, Title, and Email headers and two example rows. */
export function downloadInviteTemplate() {
  const blob = new Blob(['\uFEFF', TEMPLATE_CSV], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'member-invite-template.csv'
  a.click()
  URL.revokeObjectURL(url)
}
