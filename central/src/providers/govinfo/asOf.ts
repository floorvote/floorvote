import type { RecordAsOf } from '../sdk'
import type { GovInfoRecord } from './map'

/**
 * Where a federal bill stood on a calendar day, read from the compact record
 * the full read stores for it (map.ts) and nothing else. A stub no instance
 * tracks has no history and no dated progress in central, only this, so a
 * dated demo's freeze asks central through here (lib/statusAsOf.ts's caller,
 * `POST /bills/status-as-of`). A stub whose detail was fetched since has
 * history, and still no dated progress: the route reads its status on the
 * day from here too, and the rest from its history.
 *
 * Never a guess. The introduced date is always there. The status on the day is
 * the last of the record's progress on or before it, trusted only when the
 * progress ends at the status the record holds, and otherwise it is the
 * record's own status when that has held since the day (a record stored before
 * progress was kept has no more than that). The last action is the newest
 * action on or before the day (by date, not by the feed's order), and is left out of the answer, not guessed,
 * when the record holds no actions and its latest action is after the day.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/

export function govinfoAsOf(raw: unknown, date: string): RecordAsOf | null {
  const r = raw as Partial<GovInfoRecord> | null
  if (!r || typeof r !== 'object' || typeof r.introducedDate !== 'string' || !DATE.test(r.introducedDate)
    || typeof r.status !== 'number' || typeof r.statusDate !== 'string') return null
  // Nothing of a bill introduced after the day: not its status, not its actions.
  if (r.introducedDate > date) return { introducedAfter: true, status: null, lastAction: null }

  const answer: RecordAsOf = { introducedAfter: false, status: statusOn(r as GovInfoRecord, date) }
  const action = lastActionOn(r as GovInfoRecord, date)
  if (action !== undefined) answer.lastAction = action
  return answer
}

function statusOn(r: GovInfoRecord, date: string): RecordAsOf['status'] {
  // The status hasn't changed since the day, so the one it holds is the one it held.
  if (r.statusDate <= date) return { status: r.status, statusDate: r.statusDate }
  const steps = Array.isArray(r.progress) ? r.progress.filter(s => Array.isArray(s) && DATE.test(s[0]) && typeof s[1] === 'number') : []
  const last = steps[steps.length - 1]
  if (!last || last[1] !== r.status) return null
  // The one with the latest date on or before the day, whatever order the feed listed them in; the later one on a tie.
  const held = steps.filter(s => s[0] <= date).reduce<[string, number] | null>((best, s) => (best === null || s[0] >= best[0] ? s : best), null)
  return held ? { status: held[1], statusDate: held[0] } : null
}

/** The newest action on or before the day: null for none, undefined when the record can't say. */
function lastActionOn(r: GovInfoRecord, date: string): RecordAsOf['lastAction'] {
  if (r.latestAction && r.latestAction.date <= date) return { date: r.latestAction.date, text: r.latestAction.text }
  if (!Array.isArray(r.actions)) return undefined
  // The latest date on or before the day, whatever order the feed listed them in; the one listed first on a tie.
  const held = r.actions.reduce<[string, string] | null>(
    (best, a) => (Array.isArray(a) && DATE.test(a[0]) && a[0] <= date && (best === null || a[0] > best[0]) ? a : best), null)
  return held ? { date: held[0], text: held[1] } : null
}
