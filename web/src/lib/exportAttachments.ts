// The attached files in the admin export (#1205): the size gate, the names the
// files get in the zip, and the README. Kept apart from exportData.ts so the
// settings page can show the same message without pulling in the zip builder.

/** At or under this many bytes of attachments, the export fetches the files. Above it, it leaves them out. */
export const ATTACHMENT_EXPORT_LIMIT_BYTES = 500 * 1024 * 1024

export const ATTACHMENTS_TOO_LARGE_MESSAGE =
  'Attached files were left out of the export because their total size is over 500 MB. Every table and the list of files are included. Ask your operator for a full copy of the files.'

/** What the export did with attached files: off for the instance, included, or left out for size. `missing` lists files that failed to download. */
export type AttachmentExportOutcome = {
  attachments: 'off' | 'included' | 'too-large'
  missing: { commentId: string; name: string }[]
}

export const missingFilesMessage = (count: number): string =>
  `${count} attached ${count === 1 ? 'file' : 'files'} could not be downloaded and ${count === 1 ? 'is' : 'are'} listed in attachments/README.txt.`

/** One path segment that cannot leave its folder: no separators, no NUL or control characters, never empty, `.`, or `..`. */
export function safeSegment(raw: string, fallback: string): string {
  let s = raw.replace(/[\u0000-\u001f\u007f/\\]/g, '_').trim()
  if (s === '' || s === '.' || s === '..') s = fallback
  return s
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
    let n = 2
    let candidate = `${stem} (${n})${ext}`
    while (taken.has(candidate.toLowerCase()) || reserved.has(candidate.toLowerCase())) {
      n++
      candidate = `${stem} (${n})${ext}`
    }
    taken.add(candidate.toLowerCase())
    out.push(candidate)
  }
  return out
}

export function tooLargeReadme(): string {
  return `${ATTACHMENTS_TOO_LARGE_MESSAGE}\n`
}

export function missingReadme(missing: { commentId: string; name: string }[]): string {
  const lines = missing.map(m => `- ${m.name} (comment ${m.commentId})`)
  return [
    'Some attached files could not be downloaded and are not in this export.',
    'Ask your operator for a copy of these files:',
    '',
    ...lines,
    '',
  ].join('\n')
}
