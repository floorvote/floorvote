/**
 * The priority warning's wording (#1209). The API sends each bill whether its session is current
 * (`sessionCurrent`: true, false, or null when the instance does not know). The web warns only on false.
 */
export type SessionInfo = {
  sessionCurrent?: boolean | null
  session?: string | null
  yearStart?: number | null
  yearEnd?: number | null
}

/**
 * How the confirm names a bill's ended session, or null when the bill gives no reason to warn. The years
 * when the bill has them ("2026", "2025–2026"), else its session's name without a trailing "session".
 */
export function endedSessionLabel(b: SessionInfo): string | null {
  if (b.sessionCurrent !== false) return null
  if (b.yearStart) return b.yearEnd && b.yearEnd !== b.yearStart ? `${b.yearStart}–${b.yearEnd}` : String(b.yearStart)
  const name = (b.session ?? '').replace(/\s*session\s*$/i, '').trim()
  return name || 'earlier'
}

/** The text of the confirm shown before a priority is set on a bill from an ended session. */
export function endedSessionConfirm(label: string): string {
  return `This bill is from the ${label} session, which has ended. Set its priority anyway?`
}

/** The bulk bar's confirm: how many of the selected bills are from sessions that have ended. */
export function bulkEndedSessionConfirm(ended: number, total: number): string {
  const n = (x: number) => x.toLocaleString()
  if (total === 1) return 'This bill is from a session that has ended. Set its priority anyway?'
  if (ended === 1) return `1 of these ${n(total)} bills is from a session that has ended. Set its priority anyway?`
  return `${n(ended)} of these ${n(total)} bills are from sessions that have ended. Set their priority anyway?`
}

export function isPastBill(_b: { sessionCurrent?: boolean | null; isDraft?: boolean }): boolean { return false }
