import { isValidEmail, trimEmailPunctuation } from '../../../shared/email'

export type ParsedInvitee = { name?: string; title?: string; email: string; raw: string }

// An email token after edge cleanup: punctuation stuck to the address by the
// source sheet (`jane@x.gov;`) is stripped, so the preview shows — and the
// server receives — the address that will actually be invited. Same check
// as the api, so what the preview accepts the server accepts.
const asEmail = (t: string): string | null => {
  const cleaned = trimEmailPunctuation(t)
  return isValidEmail(cleaned) ? cleaned.toLowerCase() : null
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

// Header names a spreadsheet paste or CSV may use, matched the way the
// calendar import matches its columns (normalized, exact).
const HEADERS = {
  name: ['name', 'full name'],
  first: ['first', 'first name'],
  last: ['last', 'last name'],
  title: ['title', 'job title', 'position'],
  email: ['email', 'e-mail', 'email address'],
}
type Field = keyof typeof HEADERS

const fieldOf = (cell: string): Field | null => {
  const n = norm(cell)
  return (Object.keys(HEADERS) as Field[]).find(f => HEADERS[f].includes(n)) ?? null
}

/** Split on any of `seps`, except inside double quotes or angle brackets. Quotes stay in the cells. */
function splitOutside(line: string, seps: string): string[] {
  const cells: string[] = []
  let cur = ''
  let quoted = false
  let angled = false
  for (const ch of line) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === '<') angled = true
    else if (!quoted && ch === '>') angled = false
    if (!quoted && !angled && seps.includes(ch)) { cells.push(cur); cur = '' } else cur += ch
  }
  cells.push(cur)
  return cells
}

const unquote = (cell: string) => cell.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"').trim()

/**
 * A first row of header names (tab-separated, or comma for a CSV file) with an
 * Email column and at least one other recognized one. Unknown columns (a phone
 * number, say) are allowed and ignored. A data row never qualifies: it would
 * need a cell reading exactly "email" and another reading exactly a field name.
 */
function readHeader(line: string): { delim: string; fields: (Field | null)[] } | null {
  for (const delim of ['\t', ',']) {
    const cells = splitOutside(line, delim).map(unquote)
    if (cells.length < 1 || (delim === ',' && cells.length < 2)) continue
    const fields = cells.map(fieldOf)
    const allKnown = cells.every((c, i) => !c || fields[i] !== null)
    if (fields.includes('email') && (allKnown || fields.some(f => f !== null && f !== 'email'))) return { delim, fields }
  }
  return null
}

function parseTableRow(line: string, delim: string, fields: (Field | null)[]): ParsedInvitee | null {
  const cells = splitOutside(line, delim).map(unquote)
  const get = (f: Field) => cells[fields.indexOf(f)]?.trim() ?? ''
  const name = (get('name') || [get('first'), get('last')].filter(Boolean).join(' ')).trim()
  const title = get('title')
  const emailCell = get('email')
  // The email cell may hold "Name <email>" as copied from a mail app.
  const cell = readSegment(emailCell)
  const email = cell.emails.length === 1 ? cell.emails[0] : ''
  const fullName = name || (email ? cell.name : '')
  if (!emailCell && !fullName && !title) return null
  const invitee: ParsedInvitee = { email, raw: line }
  invitee.name = fullName || undefined
  if (title) invitee.title = title
  return invitee
}

// One pasted segment (between separators) reduced to its emails and the words around them.
// `broken` marks a word that was meant as an address (it has an @) but isn't a valid one.
function readSegment(seg: string): { emails: string[]; name: string; broken: boolean } {
  const words = seg.replace(/[<>"]/g, ' ').split(/\s+/).filter(Boolean)
  const emails = words.map(asEmail).filter((e): e is string => e !== null)
  const name = words.filter(w => asEmail(w) === null).join(' ')
  const broken = words.some(w => w.includes('@') && asEmail(w) === null)
  return { emails, name, broken }
}

// A segment keeps its commas when it was quoted ("Doe, Jane" <j@x.com>).
const keepQuotedName = (seg: string, name: string) => {
  const q = seg.match(/"([^"]*)"/)
  return q && name.replace(/\s+/g, ' ') === q[1].replace(/\s+/g, ' ').trim() ? q[1].trim() : name
}

function parseLine(raw: string): ParsedInvitee[] {
  const cells = splitOutside(raw, '\t,;')
  const segs = cells.map(c => {
    const { emails, name, broken } = readSegment(c)
    return { emails, name: keepQuotedName(c, name), broken: broken && emails.length === 0 }
  }).filter(s => s.emails.length > 0 || s.name)

  const emailCount = segs.reduce((n, s) => n + s.emails.length, 0)
  if (emailCount === 0) return [{ email: '', name: segs.map(s => s.name).join(' ').trim() || undefined, raw }]

  // Three spreadsheet columns ending in the address, the first a full name:
  // the template's Name, Title, Email. A one-word first cell (Jane, Doe) is a
  // first and last name instead, and joins as below.
  const tabCells = raw.split('\t').map(c => c.trim())
  if (emailCount === 1 && tabCells.length === 3 && asEmail(tabCells[2]) && /\s/.test(tabCells[0]) && !asEmail(tabCells[0]) && !asEmail(tabCells[1])) {
    const invitee: ParsedInvitee = { email: asEmail(tabCells[2])!, name: tabCells[0], raw }
    if (tabCells[1]) invitee.title = tabCells[1]
    return [invitee]
  }

  if (emailCount === 1 && !segs.some(s => s.broken)) {
    // One address: every other cell is the name, in either column order.
    // Tab cells (spreadsheet columns) join with a space, comma cells ("Doe, Jane") as written.
    const name = segs.map(s => s.name).filter(Boolean).join(raw.trim().includes('\t') ? ' ' : ', ').trim()
    return [{ email: segs.flatMap(s => s.emails)[0], name: name || undefined, raw }]
  }

  // Several addresses: a name belongs to the address that follows it (or shares its segment).
  // A bare list like "a@x.com, b@x.com" gets no names; a trailing name has no address to pair with.
  // A mistyped address (an @ but not valid) is its own invalid row, never the next person's name.
  const out: ParsedInvitee[] = []
  let pending: string[] = []
  for (const s of segs) {
    if (s.broken) {
      out.push({ email: '', name: [...pending, s.name].filter(Boolean).join(', ') || undefined, raw })
      pending = []
      continue
    }
    if (s.emails.length === 0) { pending.push(s.name); continue }
    if (s.emails.length === 1) {
      out.push({ email: s.emails[0], name: [...pending, s.name].filter(Boolean).join(', ') || undefined, raw })
    } else {
      for (const email of s.emails) out.push({ email, name: undefined, raw })
    }
    pending = []
  }
  return out
}

/**
 * Parse pasted roster text into invitees.
 *
 * - A first row of recognized header names (Name or Full name; First and Last,
 *   combined; Title, Job title, or Position; Email or E-mail) maps each
 *   following row's columns by header, and the header row is skipped.
 * - Otherwise the text is split into addresses, one line at a time, at tabs,
 *   semicolons, and commas, except inside quotes or angle brackets. So an
 *   Outlook, Gmail, or Apple Mail To line keeps each person's name, and
 *   "Doe, Jane" stays as written. The email is whichever token is a valid
 *   email once stray edge punctuation and `mailto:` are trimmed, and the
 *   other cells become the name. No header means no title, except for three
 *   spreadsheet columns in the template's order: a full name, a title, and
 *   the email.
 * - A line holding a name and nothing else, followed by a line holding one
 *   bare address, pairs into one invitee.
 *
 * A line with no email yields { email: '' } so the caller can surface it as
 * an invalid row rather than dropping it silently.
 */
export function parseInvitees(text: string): ParsedInvitee[] {
  const lines = text.replace(/^\uFEFF/, '').replace(/mailto:/gi, '').split(/\r?\n/).map(l => l.replace(/^[ \r]+|[ \r]+$/g, '')).filter(l => l.trim())
  if (lines.length === 0) return []

  const header = readHeader(lines[0])
  if (header) {
    return lines.slice(1)
      .map(l => parseTableRow(l, header.delim, header.fields))
      .filter((r): r is ParsedInvitee => r !== null)
  }

  const out: ParsedInvitee[] = []
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseLine(lines[i])
    const next = lines[i + 1] !== undefined ? parseLine(lines[i + 1]) : null
    if (
      parsed.length === 1 && parsed[0].email === '' && parsed[0].name &&
      next && next.length === 1 && next[0].email !== '' && !next[0].name
    ) {
      out.push({ email: next[0].email, name: parsed[0].name, raw: `${lines[i]}\n${lines[i + 1]}` })
      i++
      continue
    }
    out.push(...parsed)
  }
  return out
}
