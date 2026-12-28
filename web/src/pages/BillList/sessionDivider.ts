import { isPastBill } from '../../lib/endedSession'
import type { SortColumn, SortDir } from './types'

/**
 * The one divider row between current and past bills (#1331): where it goes in the loaded list, and what it says.
 * Session leads the order in the default order and when the Session column is picked, in either direction, and only
 * then. The label names the block below the divider. The list holds every page loaded so far, so a boundary that
 * falls between pages lands in the page that begins with the new block, and only once. A list wholly on one side, or
 * a list with no bill yet past the boundary, has none. Drafts and unknown sessions count as current.
 */
export function sessionDivider(
  bills: ReadonlyArray<{ sessionCurrent?: boolean | null; isDraft?: boolean }>,
  sortCol: SortColumn,
  sortDir: SortDir,
): { index: number; label: 'Past sessions' | 'Current sessions' } | null {
  if (sortCol !== 'default' && sortCol !== 'year' && sortCol !== 'session') return null
  // The default order is the Session column descending: current first.
  const currentFirst = sortCol === 'default' || sortDir === 'desc'
  for (let i = 1; i < bills.length; i++) {
    const before = isPastBill(bills[i - 1])
    const here = isPastBill(bills[i])
    if (currentFirst && here && !before) return { index: i, label: 'Past sessions' }
    if (!currentFirst && !here && before) return { index: i, label: 'Current sessions' }
  }
  return null
}
