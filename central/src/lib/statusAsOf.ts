import type { Provider } from '../providers'

/**
 * The status a bill held on a calendar day, from what central stores, or null
 * when that can't be read. Never a guess: a caller that gets null must not
 * show a status for that day.
 *
 * Two readings, and nothing else:
 * - The bill's status hasn't changed since the day (`status_date` is on or
 *   before it), so the status it holds now is the one it held then. This holds
 *   for every provider.
 * - The provider publishes dated progress and says which of its events are
 *   statuses (`Provider.statusProgress`): the status on the day is the last
 *   such event on or before it. The progress is trusted only when its last
 *   status event is the status the bill holds now, so a bill whose progress
 *   and status disagree gets null.
 *
 * A provider with no dated progress (GovInfo derives a status from action
 * codes central doesn't keep) gets null for any bill whose status changed
 * after the day. The route then asks the provider's stored record, where one
 * holds dated progress (`Provider.asOfRecord`, a demo's loaded stubs).
 */
export function statusAsOf(
  provider: Provider,
  bill: { status: number; statusDate: string | null; progressJson: string | null },
  date: string,
): { status: number; statusDate: string } | null {
  if (bill.statusDate && bill.statusDate <= date) return { status: bill.status, statusDate: bill.statusDate }

  const codes = provider.statusProgress
  if (!codes) return null
  const events = statusEvents(bill.progressJson, codes)
  const last = events[events.length - 1]
  if (!last || last.event !== bill.status) return null
  const held = events.filter(e => e.date <= date).pop()
  return held ? { status: held.event, statusDate: held.date } : null
}

/** The progress events that are statuses, oldest first, keeping the provider's order within a day. */
function statusEvents(progressJson: string | null, codes: readonly number[]): { date: string; event: number }[] {
  if (!progressJson) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(progressJson)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter((e): e is { date: string; event: number } =>
      !!e && typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && typeof e.event === 'number' && codes.includes(e.event))
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.date.localeCompare(b.e.date) || a.i - b.i)
    .map(({ e }) => e)
}
