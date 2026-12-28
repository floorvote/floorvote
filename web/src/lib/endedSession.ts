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

/** The text of the confirm shown before a priority is set on a bill from a past session (#1331). */
export function endedSessionConfirm(label: string): string {
  // `earlier` is the label of a bill that has neither years nor a session name: nothing to put in the parentheses.
  return label === 'earlier'
    ? 'This bill is from a past session. Set its priority anyway?'
    : `This bill is from a past session (${label}). Set its priority anyway?`
}

/** The bulk bar's confirm: how many of the selected bills are from past sessions. */
export function bulkEndedSessionConfirm(ended: number, total: number): string {
  const n = (x: number) => x.toLocaleString()
  if (total === 1) return 'This bill is from a past session. Set its priority anyway?'
  if (ended === 1) return `1 of these ${n(total)} bills is from a past session. Set its priority anyway?`
  return `${n(ended)} of these ${n(total)} bills are from past sessions. Set their priority anyway?`
}

/**
 * Whether a bill carries the Past mark (#1331): its session is known not to be current. A current bill, a draft
 * (which counts as current), and a bill whose currentness is unknown are never marked.
 */
export function isPastBill(b: { sessionCurrent?: boolean | null; isDraft?: boolean }): boolean {
  return !b.isDraft && b.sessionCurrent === false
}

