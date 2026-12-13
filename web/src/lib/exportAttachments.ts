// The attached files in the admin export (#1205): the size gate, the names the
// files get in the zip, and the README. Kept apart from exportData.ts so the
// settings page can show the same message without pulling in the zip builder.

/** At or under this many bytes of attachments, the export fetches the files. Above it, it leaves them out. */
export const ATTACHMENT_EXPORT_LIMIT_BYTES = 500 * 1024 * 1024

export const ATTACHMENTS_TOO_LARGE_MESSAGE =
  'Attached files were left out of the export because their total size is over 500 MB. Every table and the list of files are included. Ask your operator for a full copy of the files.'

/** What the export did with attached files: off for the instance, included, or left out for size. `missing` lists files that failed to download. */
export type AttachmentExportOutcome = {
  attachments: 'off' | 'included' | 'too-large' | 'unchecked'
  missing: { commentId: string; name: string }[]
}

export const ATTACHMENTS_UNCHECKED_MESSAGE =
  'The size of your attached files could not be checked, so the files could not be included in the export. Every table and the list of files are included. Try again, or ask your operator for a full copy of the files.'

export const missingFilesMessage = (count: number): string =>
  `${count} attached ${count === 1 ? 'file' : 'files'} could not be downloaded (${count === 1 ? 'it' : 'they'} may be on a hidden comment) and ${count === 1 ? 'is' : 'are'} listed in attachments/README.txt.`

/** The longest file name kept in the zip, in UTF-8 bytes (extension included): most file systems cap a name at 255 bytes. */
export const MAX_NAME_BYTES = 200

const byteLength = (t: string): number => new TextEncoder().encode(t).length

/** The longest start of `t` within `max` UTF-8 bytes, cut on whole code points so no surrogate pair splits. */
function truncateBytes(t: string, max: number): string {
  let out = ''
  let used = 0
  for (const ch of t) {
    const n = byteLength(ch)
    if (used + n > max) break
    out += ch
    used += n
  }
  return out
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i

/** Text for the README on one line: control characters, newlines included, collapse to one space. */
export const oneLine = (raw: string): string => raw.replace(CONTROL, ' ').trim()

/**
 * One path segment that cannot leave its folder and opens on Windows and macOS:
 * NFC, no separators or control characters, no trailing dots or spaces, a
 * Windows device name (CON, NUL.pdf) prefixed, never empty, `.`, or `..`, and at
 * most MAX_NAME_BYTES UTF-8 bytes with the extension kept.
 */
export function safeSegment(raw: string, fallback: string): string {
  let s = raw.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_').trim().replace(/[. ]+$/, '')
  if (s === '') s = fallback
  if (WINDOWS_RESERVED.test(s)) s = `_${s}`
  return capLength(s)
}

function capLength(name: string, max = MAX_NAME_BYTES): string {
  if (byteLength(name) <= max) return name
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 && byteLength(name.slice(dot)) <= 16 ? name.slice(dot) : ''
  return truncateBytes(name.slice(0, ext ? dot : undefined), max - byteLength(ext)).replace(/[. ]+$/, '') + ext
}

/**
 * Names for one comment's files, in order: each made safe, and distinct from the
 * others ignoring case, so a case-insensitive disk keeps every file. A clash
 * becomes `name (2).ext`, `name (3).ext`, skipping any name a real file holds.
 */
export function uniqueFileNames(names: string[]): string[] {
  const safe = names.map(n => safeSegment(n, 'file'))
  const taken = new Set<string>()
  // Reserve a clash-free first claim for each distinct name, in order, so a generated
  // "(2)" name never takes a name a later file really has.
  const out: string[] = []
  const reserved = new Set(safe.map(n => n.toLowerCase()))
  const firstSeen = new Set<string>()
  const nextSuffix = new Map<string, number>()
  for (const name of safe) {
    const lower = name.toLowerCase()
    if (!firstSeen.has(lower)) {
      firstSeen.add(lower)
      taken.add(lower)
      out.push(name)
      continue
    }
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    // The suffix goes on after the cap, so a long name stays distinct and within the limit.
    const make = (n: number) => {
      const suffix = ` (${n})`
      const room = Math.max(1, MAX_NAME_BYTES - byteLength(suffix) - byteLength(ext))
      return truncateBytes(stem, room).replace(/[. ]+$/, '') + suffix + ext
    }
    // Resume where the last clash on this name left off, so a thousand copies stay linear.
    let n = nextSuffix.get(lower) ?? 2
    let candidate = make(n)
    while (taken.has(candidate.toLowerCase()) || reserved.has(candidate.toLowerCase())) {
      n++
      candidate = make(n)
    }
    nextSuffix.set(lower, n + 1)
    taken.add(candidate.toLowerCase())
    out.push(candidate)
  }
  return out
}

export function tooLargeReadme(): string {
  return `${ATTACHMENTS_TOO_LARGE_MESSAGE}\n`
}

export function uncheckedReadme(): string {
  return `${ATTACHMENTS_UNCHECKED_MESSAGE}\n`
}

export function missingReadme(missing: { commentId: string; name: string }[]): string {
  const lines = missing.map(m => `- ${oneLine(m.name)} (comment ${oneLine(m.commentId)})`)
  return [
    'Some attached files could not be downloaded and are not in this export. A file that cannot be downloaded may be on a hidden comment, such as a deleted comment or a deactivated member\'s.',
    'Ask your operator for a copy of these files if you need them:',
    '',
    ...lines,
    '',
  ].join('\n')
}
