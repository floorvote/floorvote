import { Fragment, useLayoutEffect, useRef } from 'react'
import { color, radius, fontSize, fontWeight } from '../styles/tokens'
import { DropIndicator, REORDER_KEY_HINT, ReorderLiveRegion, useDragReorder } from './dragReorder'
import { SR_ONLY } from '../lib/textStyles'
import { TABLE_FRAME, TABLE_HEADER_ROW } from '../styles/tableChrome'
import { SORT_HEADER_TEXT, SortArrow, useSortReveal } from '../pages/BillList/FilterPanel'
import {
  deriveSortDirectionBy, isBlankRow, moveRow, sortRowsBy, withTrailingBlank,
  type EditableRow, type SortDirection,
} from './editableRows'

/** One editable column. The first column is the primary one: it carries the row's problem and the sort. */
export type EditableColumn<R extends EditableRow> = {
  key: keyof R & string
  header: string
  /** Accessible name of this column's field in the row numbered `n` (1-based). */
  ariaLabel: (n: number) => string
  /** Placeholder on every row. */
  placeholder?: string
  /** Placeholder on the trailing blank row only, in place of `placeholder`. */
  trailingPlaceholder?: string
  /** CSS grid track for the column. Default `1fr`. */
  width?: string
}

type Props<R extends EditableRow> = {
  columns: EditableColumn<R>[]
  rows: R[]
  onChange: (rows: R[]) => void
  idPrefix: string
  /** Singular noun for a row, used in announcements and the reorder hint ("tag"). */
  itemLabel: string
  /** Turns pasted text into rows. A paste with line breaks or tabs goes through it; any other paste is left to the browser. */
  parsePaste: (text: string) => R[]
  /**
   * Decides whether a paste goes through `parsePaste`. Default: the text has a
   * line break or a tab. A table whose single-line pastes also carry rows (a
   * mail To line) passes its own test.
   */
  shouldInterceptPaste?: (text: string) => boolean
  /** Problems named on their row, keyed by row index. They never block anything here. */
  rowProblems?: (rows: R[]) => Record<number, string>
  /** Show a grip on each row, and let Alt+Arrow and dragging reorder rows. */
  reorderable?: boolean
  /** Make the first column's header a button that sorts the rows by it. */
  sortable?: boolean
  /**
   * Called instead of onChange when the reorder came from clicking the sort
   * header. A caller that treats a manual edit as clearing its undo value can
   * use this to keep that value across a sort. Falls back to onChange.
   */
  onSort?: (rows: R[]) => void
  /**
   * Read-only: cells cannot be edited or pasted into, there is no trailing
   * blank row or grip, and the sort header and delete buttons do nothing.
   */
  disabled?: boolean
  /**
   * The tallest the table may grow, in px. Past it the rows scroll inside the
   * frame and the header row stays pinned at the top. Omit to show every row.
   */
  maxHeight?: number
}

/** Which editable column an interaction came from, so a move can return to it. */
type ColumnKey = string

/**
 * An editable table: one row per item, a trailing blank row to type into,
 * pasting text into rows, and (each turned on by a prop) drag reorder and
 * sorting from the header.
 *
 * Fully controlled: the caller owns the rows. Problems are named in the first
 * cell of the row that has them and never block saving; there is deliberately
 * no summary count elsewhere, because it is a second thing to keep in step and
 * says a problem exists without saying where.
 *
 * Class names keep the `tag-table` prefix because mobile.css scopes the
 * narrow-screen collapse on them. Each column cell (header and body) carries
 * `tag-table-first`, `tag-table-mid`, or `tag-table-last` (the first of several,
 * one between, the last of several), and the grip cell is simply absent when
 * reorder is off, so the collapse works for any column count.
 */
/** Position class for column `c` of `n`, for the narrow-screen collapse in mobile.css. */
function columnClass(c: number, n: number): string | undefined {
  if (n < 2) return undefined
  return c === 0 ? 'tag-table-first' : c === n - 1 ? 'tag-table-last' : 'tag-table-mid'
}

const hasLineOrColumnBreak = (text: string) => text.includes('\n') || text.includes('\t')

export default function EditableTable<R extends EditableRow>({
  columns, rows, onChange, onSort, idPrefix, itemLabel, parsePaste, shouldInterceptPaste = hasLineOrColumnBreak, rowProblems,
  reorderable: reorderableProp = false, sortable = false, disabled = false, maxHeight,
}: Props<R>) {
  const reorderable = reorderableProp && !disabled
  const primary = columns[0]
  const gridTemplateColumns = [
    reorderable ? '34px' : null,
    ...columns.map((c, i) => `minmax(0,${c.width ?? (i === 0 ? '1fr' : '1.6fr')})`),
    '34px',
  ].filter(Boolean).join(' ')
  const hintId = `${idPrefix}-reorder-hint`
  const makeBlank = () => Object.fromEntries(columns.map(c => [c.key, ''])) as R
  const displayed = disabled ? rows : withTrailingBlank(rows, makeBlank)
  const problems = rowProblems ? rowProblems(displayed) : {}
  const fieldRefs = useRef<Array<Array<HTMLTextAreaElement | null>>>([])
  const refsFor = (col: number) => (fieldRefs.current[col] ??= [])
  // Derived from `displayed` rather than tracked as state, so it can never
  // claim a direction the rows are no longer in (after an Undo, a Reset, or
  // rows handed in fresh from a reload).
  const sortDirection = deriveSortDirectionBy(displayed, primary.key)
  const sortReveal = useSortReveal()
  // False when neither direction would reorder anything (all ties, or all
  // keyless rows), so the header must not claim a sort is available.
  const canReorder = sortRowsBy(displayed, 'asc', primary.key) !== displayed
    || sortRowsBy(displayed, 'desc', primary.key) !== displayed

  function handleHeaderSort() {
    if (disabled) return
    const next: SortDirection = sortDirection === 'asc' ? 'desc' : 'asc'
    const sorted = sortRowsBy(displayed, next, primary.key)
    if (sorted === displayed) return
    if (onSort) onSort(sorted)
    else onChange(sorted)
  }

  // Auto-grow is a function of the rendered value, not of the input event: it
  // runs on mount and on every re-render where a cell changed (typed, pasted
  // programmatically, or handed in fresh), so a textarea is never left clipped
  // at one row. useLayoutEffect commits the height before paint. The key is
  // serialized, not joined, so no two distinct value sets can collide.
  const valuesKey = JSON.stringify(displayed.map(r => columns.map(c => r[c.key])))
  useLayoutEffect(() => {
    fieldRefs.current.forEach(col => col?.forEach(ta => { if (ta) resizeTextarea(ta) }))
  }, [valuesKey])

  function setCell(i: number, key: string, value: string) {
    onChange(displayed.map((r, j) => (j === i ? { ...r, [key]: value } : r)))
  }

  function insertAfter(i: number) {
    const next = [...displayed]
    next.splice(i + 1, 0, makeBlank())
    onChange(next)
    queueMicrotask(() => refsFor(0)[i + 1]?.focus())
  }

  function removeAt(i: number) {
    onChange(displayed.filter((_, j) => j !== i))
    queueMicrotask(() => {
      const prev = refsFor(0)[Math.max(0, i - 1)]
      prev?.focus()
      prev?.setSelectionRange(prev.value.length, prev.value.length)
    })
  }

  // Drag- and keyboard-reorder, shared with custom fields and saved views; see
  // components/dragReorder.tsx. `count` is the number of REAL rows: the trailing
  // blank is a rendering convenience, never a drag source or keyboard target. It
  // serves as the primitive's append-at-end zone, and because `count` excludes
  // it, it is also left out of the announced total. `to` arrives already
  // adjusted for the splice-out shift.
  const dnd = useDragReorder<ColumnKey>({
    count: Math.max(0, displayed.length - 1),
    onReorder: (from, to) => onChange(moveRow(displayed, from, to)),
    label: i => displayed[i][primary.key] || `Untitled ${itemLabel}`,
    // Return to the column the move came from, so reordering while editing a
    // later column does not cost a Tab after every keystroke. A move started
    // from the grip has no column and focuses the moved row's own grip.
    focusAfterMove: (to, column) => {
      if (!column) return false
      const col = columns.findIndex(c => c.key === column)
      refsFor(col)[to]?.focus()
      return true
    },
    // Every row is already one tab stop per column, and each carries Alt+Arrow,
    // so a grip stop per row would only add to the cost of tabbing through.
    gripTabStop: false,
  })

  function onFieldPaste(e: React.ClipboardEvent, i: number) {
    if (disabled) return
    const text = e.clipboardData.getData('text')
    // A paste with no line or column separator is an ordinary one: let the
    // browser insert it at the caret rather than replacing the row.
    if (!text || !shouldInterceptPaste(text)) return
    const parsed = parsePaste(text)
    if (!parsed.length) return
    e.preventDefault()
    const blank = isBlankRow(displayed[i])
    const next = [...displayed]
    next.splice(blank ? i : i + 1, blank ? 1 : 0, ...parsed)
    onChange(next)
  }

  function onFieldKeyDown(e: React.KeyboardEvent, i: number, column: ColumnKey) {
    if (disabled) return
    // Alt+Arrow reorders from inside the fields as well as from the grip, and is
    // the only route at narrow widths, where mobile.css hides the grip. The
    // primitive owns the binding, the bounds, and the announcement; it consumes
    // the press whether or not a move was possible.
    if (reorderable && dnd.moveByKey(e, i, column)) return
    const empty = isBlankRow(displayed[i])
    if (e.key === 'Enter') {
      e.preventDefault()
      // Return in a row that is already wholly empty must not insert another
      // blank: indices that are no longer last would sprout grips and
      // ordinals and become reorderable. Land in a further empty row if one
      // exists; otherwise do nothing.
      if (empty) {
        const target = displayed.findIndex((r, j) => j > i && isBlankRow(r))
        if (target !== -1) refsFor(0)[target]?.focus()
        return
      }
      insertAfter(i)
      return
    }
    if (e.key === 'Backspace' && empty && displayed.length > 1) {
      e.preventDefault()
      removeAt(i)
    }
  }

  return (
    // Positioned so it is the containing block for the absolutely positioned
    // SR_ONLY elements below (the sort button's hidden span and the live
    // region). Do not remove this as redundant.
    <div style={{ position: 'relative' }}>
      {/* The shortcut, once, for aria-describedby to point at, immediately
          before the table it describes. Not a live region and not per row. */}
      {reorderable && <span id={hintId} style={SR_ONLY}>{`To reorder this ${itemLabel}: ${REORDER_KEY_HINT}`}</span>}

      <div
        className="tag-table"
        data-reorderable={reorderable ? 'true' : 'false'}
        style={maxHeight === undefined
          ? { ...TABLE_FRAME, overflow: 'hidden' }
          : { ...TABLE_FRAME, overflowX: 'hidden', overflowY: 'auto', maxHeight }}
      >
        {/* Sticky only inside a capped frame, which is then the scroll box it pins to. */}
        <div className="tag-table-row" style={{ display: 'grid', gridTemplateColumns, ...TABLE_HEADER_ROW, ...(maxHeight === undefined ? undefined : { position: 'sticky', top: 0, zIndex: 1 }) }}>
          {/* Shares the grip cell's class hook so the narrow-width rule removes
              this placeholder from grid placement too. */}
          {reorderable && <span className="tag-table-reorder" style={headStyle} />}
          {columns.map((col, c) => (
            <span key={col.key} className={columnClass(c, columns.length)} style={c === 0 ? headStyle : { ...headStyle, borderLeft: `1px solid ${color.borderDefault}` }}>
              {c === 0 && sortable ? (
                // aria-sort is not used: this grid is div/span throughout with no
                // columnheader role to carry it. The button's accessible name
                // carries the current state and what the next click will do.
                <button
                  type="button"
                  onClick={handleHeaderSort}
                  // Not the native `disabled`: that would drop the button from
                  // the tab order for a state handleHeaderSort already guards.
                  aria-disabled={canReorder && !disabled ? undefined : true}
                  {...sortReveal.handlers}
                  style={{ ...sortHeaderBtnStyle, cursor: canReorder && !disabled ? 'pointer' : 'default' }}
                >
                  {/* The arrow hangs off the label (see SortArrow), so it sits in the cell's padding. */}
                  <span style={{ position: 'relative' }}>
                    {col.header}
                    <SortArrow glyph={sortDirection === 'desc' ? '▲' : '▼'} active={sortDirection !== 'none'} revealed={sortReveal.revealed} />
                  </span>
                  {/* Real content inside the button rather than an aria-label,
                      which would replace the header text in the accessible name
                      (a Label in Name failure for voice control). */}
                  <span style={SR_ONLY}>
                    {!canReorder
                      ? ', rows cannot be reordered by name.'
                      : sortDirection === 'none'
                        ? ', unsorted. Click to sort A to Z.'
                        : sortDirection === 'asc'
                          ? ', sorted A to Z. Click to sort Z to A.'
                          : ', sorted Z to A. Click to sort A to Z.'}
                  </span>
                </button>
              ) : col.header}
            </span>
          ))}
          <span style={headStyle} />
        </div>

        {displayed.map((row, i) => {
          const problem = problems[i]
          const msgId = `${idPrefix}-problem-${i}`
          const isTrailingBlank = !disabled && i === displayed.length - 1
          // The prose hint is recited once, on the first real row: every real
          // row's fields carry aria-keyshortcuts, and repeating the hint on all
          // of them made tabbing a long list speak it on every focus.
          const hintFor = !reorderable || isTrailingBlank || i !== 0 ? undefined : hintId
          // aria-keyshortcuts costs no speech in readers that ignore it. It goes
          // on every REAL row's fields so the shortcut is discoverable from any
          // row. The trailing blank can't be reordered, so it gets none.
          const shortcutsFor = !reorderable || isTrailingBlank ? undefined : 'Alt+ArrowUp Alt+ArrowDown'
          // The trailing blank is the primitive's append-at-end slot, not an item.
          const showIndicator = reorderable && (isTrailingBlank ? dnd.indicatorAtEnd() : dnd.indicatorBefore(i))
          return (
            <Fragment key={i}>
              {showIndicator && <DropIndicator className="tag-table-drop-indicator" />}
              <div
                className="tag-table-row"
                style={{
                  display: 'grid',
                  gridTemplateColumns,
                  borderTop: i === 0 ? undefined : `1px solid ${color.borderNeutralFaint}`,
                  background: problem ? color.bgDangerSoft : undefined,
                  ...(reorderable ? dnd.sourceStyle(i) : undefined),
                }}
                // The drop target is the WHOLE row, not the 34px grip, so the
                // browser does not show "no drop allowed" over the fields.
                // `draggable` stays on the grip, the only thing that starts a
                // drag. The primitive's handlers bail out when no reorder is in
                // progress, so a drag of selected text into a field still gets
                // the browser's native drop.
                {...(reorderable ? (isTrailingBlank ? dnd.tailDropProps() : dnd.dropProps(i)) : undefined)}
              >
                {reorderable && (isTrailingBlank ? (
                  // The trailing blank is not an item: no grip, not draggable.
                  // It keeps the class hook so the narrow-width rule removes it
                  // from grid placement like the real grip cell.
                  <div className="tag-table-reorder" />
                ) : (
                  <div
                    className="tag-table-reorder"
                    style={{ display: 'flex', alignItems: 'baseline', padding: '9px 4px 0 8px', gap: 4 }}
                    {...dnd.gripProps(i)}
                  >
                    <span aria-hidden="true" style={{ cursor: 'grab', color: color.textMuted, fontSize: fontSize.sm, userSelect: 'none' }}>⠿</span>
                    <span aria-hidden="true" style={{ fontSize: fontSize.xs, color: color.textMuted, fontVariantNumeric: 'tabular-nums' }}>{i + 1}</span>
                  </div>
                ))}

                {columns.map((col, c) => {
                  const first = c === 0
                  return (
                    <div
                      key={col.key}
                      className={columnClass(c, columns.length)}
                      style={first
                        ? { display: 'flex', flexDirection: 'column', minWidth: 0 }
                        : { display: 'flex', minWidth: 0, borderLeft: `1px solid ${color.borderNeutralFaint}` }}
                    >
                      <textarea
                        ref={el => { refsFor(c)[i] = el }}
                        rows={1}
                        value={row[col.key]}
                        readOnly={disabled}
                        aria-label={col.ariaLabel(i + 1)}
                        aria-invalid={first && problem ? true : undefined}
                        aria-describedby={(first ? [problem ? msgId : undefined, hintFor] : [hintFor]).filter(Boolean).join(' ') || undefined}
                        aria-keyshortcuts={shortcutsFor}
                        placeholder={isTrailingBlank && col.trailingPlaceholder !== undefined ? col.trailingPlaceholder : col.placeholder}
                        onChange={e => setCell(i, col.key, e.target.value)}
                        onKeyDown={e => onFieldKeyDown(e, i, col.key)}
                        onPaste={e => onFieldPaste(e, i)}
                        onInput={e => resizeTextarea(e.currentTarget)}
                        style={first
                          ? { ...fieldStyle, fontWeight: fontWeight.medium, resize: 'none', overflow: 'hidden', color: problem ? color.textDanger : color.textPrimary }
                          : { ...fieldStyle, color: color.textSecondary, resize: 'none', overflow: 'hidden' }}
                      />
                      {first && problem && <div id={msgId} style={msgStyle}>{problem}</div>}
                    </div>
                  )
                })}

                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '5px 4px' }}>
                  <button
                    type="button"
                    aria-label={`Delete row ${i + 1}`}
                    onClick={() => removeAt(i)}
                    disabled={disabled}
                    style={{ ...delStyle, ...(disabled ? { cursor: 'not-allowed', opacity: 0.4 } : undefined) }}
                  >
                    ×
                  </button>
                </div>
              </div>
            </Fragment>
          )
        })}
      </div>

      {/* The polite live region for reorder announcements, absolutely
          positioned (SR_ONLY), which is why the wrapper above is relative. */}
      {reorderable && <ReorderLiveRegion announcement={dnd.announcement} />}
    </div>
  )
}

function resizeTextarea(ta: HTMLTextAreaElement) {
  ta.style.height = 'auto'
  ta.style.height = `${Math.max(ta.scrollHeight, 34)}px`
}

const sortHeaderBtnStyle: React.CSSProperties = {
  font: 'inherit', fontSize: 'inherit', fontWeight: 'inherit', letterSpacing: 'inherit',
  textTransform: 'inherit', color: 'inherit', background: 'none', border: 'none',
  padding: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center',
}

const headStyle: React.CSSProperties = {
  padding: '7px 10px', ...SORT_HEADER_TEXT, color: color.textMuted,
}

// The fields fill their cells edge to edge inside the table's overflow:hidden
// box, so the global focus ring is drawn inside the field, not outside it.
const fieldStyle: React.CSSProperties = {
  width: '100%', border: 'none', background: 'none', font: 'inherit',
  fontSize: fontSize.sm, padding: '8px 10px', margin: 0, outlineOffset: -2, lineHeight: 1.5,
}

const msgStyle: React.CSSProperties = {
  fontSize: fontSize.xs, fontWeight: fontWeight.medium,
  color: color.textDanger, padding: '0 10px 6px',
}

const delStyle: React.CSSProperties = {
  border: 'none', background: 'none', cursor: 'pointer', color: color.textMuted,
  fontSize: fontSize.lg, lineHeight: 1, width: 24, height: 24, borderRadius: radius.sm,
}
