/**
 * Row helpers for EditableTable, generic over any row whose cells are strings.
 * A row is "blank" when every cell is empty, and sorting looks at one cell, the
 * sort key (the table's first column).
 */
export type EditableRow = Record<string, string>

export type SortDirection = 'asc' | 'desc'

/** Whether a row is wholly empty: no cell has text. */
export function isBlankRow(row: EditableRow): boolean {
  return Object.values(row).every(v => !v.trim())
}

/** Always leave one empty row at the end so there is somewhere to type. */
export function withTrailingBlank<R extends EditableRow>(rows: R[], blank: () => R): R[] {
  const last = rows[rows.length - 1]
  if (last && isBlankRow(last)) return rows
  return [...rows, blank()]
}

/**
 * Sort `displayed` (including its trailing blank, if it has one) by the `key`
 * cell, case-insensitively and stably.
 *
 * The last row is pinned out of the sort ONLY when it is actually blank: a real
 * row that happens to be last is sorted like any other. Rows with an empty key
 * cell but text elsewhere sink to just above the pinned blank rather than
 * sorting to the top on an empty string.
 *
 * Returns the SAME array reference when the sort is a no-op, so a caller can
 * skip onChange and dirtying.
 */
export function sortRowsBy<R extends EditableRow>(rows: R[], direction: SortDirection, key: keyof R & string): R[] {
  if (rows.length === 0) return rows
  const lastIndex = rows.length - 1
  const lastRow = rows[lastIndex]
  const pinBlank = isBlankRow(lastRow)
  const blank = pinBlank ? lastRow : null
  const rest = pinBlank ? rows.slice(0, lastIndex) : rows

  const indexed = rest.map((row, i) => ({ row, i }))
  indexed.sort((a, b) => {
    const aKey = a.row[key].trim()
    const bKey = b.row[key].trim()
    if (!aKey && !bKey) return a.i - b.i
    if (!aKey) return 1
    if (!bKey) return -1
    const cmp = aKey.toLowerCase().localeCompare(bKey.toLowerCase())
    if (cmp !== 0) return direction === 'asc' ? cmp : -cmp
    return a.i - b.i
  })

  const sorted = indexed.map(({ row }) => row)
  const next = blank ? [...sorted, blank] : sorted
  const unchanged = next.every((row, i) => row === rows[i])
  return unchanged ? rows : next
}

/**
 * The sort direction the rows are ALREADY in, derived from the rows themselves
 * rather than tracked as state, so it can never go stale after an Undo, a
 * Reset, or rows handed in fresh from a reload. With fewer than two real rows
 * the order is ambiguous, so the result is 'none'.
 */
export function deriveSortDirectionBy<R extends EditableRow>(displayed: R[], key: keyof R & string): 'none' | SortDirection {
  const last = displayed[displayed.length - 1]
  const realRowCount = last && isBlankRow(last) ? displayed.length - 1 : displayed.length
  if (realRowCount < 2) return 'none'
  if (sortRowsBy(displayed, 'asc', key) === displayed) return 'asc'
  if (sortRowsBy(displayed, 'desc', key) === displayed) return 'desc'
  return 'none'
}

/** Move one row; returns the same array when the move is a no-op. */
export function moveRow<R>(rows: R[], from: number, to: number): R[] {
  if (from < 0 || to < 0 || from >= rows.length || to >= rows.length || from === to) return rows
  const next = [...rows]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}
