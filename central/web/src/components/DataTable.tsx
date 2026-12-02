import { Fragment, ReactNode } from 'react'

export type Column<T> = {
  key: string
  header: ReactNode
  cell: (row: T) => ReactNode
  width?: string | number
  /** Header tooltip. */
  title?: string
  /** Let this row's cell span this many columns (this one and the next n-1). */
  colSpan?: (row: T) => number
  /** Extra props for this row's cell, such as a color. */
  cellStyle?: (row: T) => React.CSSProperties | undefined
}

/** Expandable rows. The page owns the open state so it can load details on demand. */
export type Expand<T> = {
  isOpen: (row: T) => boolean
  onToggle: (row: T) => void
  /** Content shown under an open row, spanning the table. */
  render: (row: T) => ReactNode
  /** 'enabled' (default) shows a toggle, 'disabled' a greyed one, 'none' leaves the cell empty. */
  toggle?: (row: T) => 'enabled' | 'disabled' | 'none'
  /** What the row is called, so the toggle reads "Expand <label>" instead of a bare "Expand". */
  label?: (row: T) => string
}

export function DataTable<T>({ rows, columns, rowKey, empty, rowClassName, expand, compact }: {
  rows: T[]
  columns: Column<T>[]
  rowKey: (row: T, index: number) => string | number
  empty?: ReactNode
  rowClassName?: (row: T) => string | undefined
  expand?: Expand<T>
  /** Tighter padding, for tables nested inside an expanded row. */
  compact?: boolean
}) {
  if (rows.length === 0) {
    return <div className="data-table-empty">{empty ?? 'No rows.'}</div>
  }
  const total = columns.length + (expand ? 1 : 0)
  return (
    <table className={compact ? 'data-table data-table-compact' : 'data-table'}>
      <thead>
        <tr>
          {expand && <th className="data-table-toggle-col" />}
          {columns.map(col => (
            <th key={col.key} title={col.title} style={col.width !== undefined ? { width: col.width } : undefined}>
              {col.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => {
          const open = expand ? expand.isOpen(row) : false
          const mode = expand ? (expand.toggle?.(row) ?? 'enabled') : 'none'
          const cells: ReactNode[] = []
          for (let i = 0; i < columns.length; i++) {
            const col = columns[i]
            const span = Math.max(1, Math.min(col.colSpan?.(row) ?? 1, columns.length - i))
            cells.push(
              <td key={col.key} colSpan={span > 1 ? span : undefined} style={col.cellStyle?.(row)}>
                {col.cell(row)}
              </td>,
            )
            i += span - 1
          }
          return (
            <Fragment key={rowKey(row, index)}>
              <tr className={rowClassName?.(row)}>
                {expand && (
                  <td className="data-table-toggle-col">
                    {mode !== 'none' && (
                      <button
                        type="button"
                        className="data-table-toggle"
                        onClick={() => expand.onToggle(row)}
                        disabled={mode === 'disabled'}
                        aria-label={`${open ? 'Collapse' : 'Expand'}${expand.label ? ` ${expand.label(row)}` : ''}`}
                        aria-expanded={open}
                      >
                        {open ? '▾' : '▸'}
                      </button>
                    )}
                  </td>
                )}
                {cells}
              </tr>
              {expand && open && (
                <tr className="data-table-detail">
                  <td />
                  <td colSpan={total - 1}>{expand.render(row)}</td>
                </tr>
              )}
            </Fragment>
          )
        })}
      </tbody>
    </table>
  )
}
