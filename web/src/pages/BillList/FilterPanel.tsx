import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { color, radius, fontSize, fontWeight, shadow } from '../../styles/tokens'
import { COUNT_BADGE } from '../../lib/chipStyles'
import { SR_ONLY } from '../../lib/textStyles'
import { useStickyGroupedVirtualList, getRowWrapperStyle } from '../../components/stickyGroupedVirtualList'
import { StickyGroupHeader } from '../../components/ui/StickyGroupHeader'
import { filterDimensionLabel } from '../../lib/filterDimensions'
import { useMenuAlign } from '../../hooks/useMenuAlign'
import { isSubjectCapReached, subjectCapHint } from '../../lib/subjectCap'
import { useLoadingOnOpen } from '../../hooks/useLoadingOnOpen'
import { useGroupsOrderedAtOpen } from '../../hooks/useGroupsOrderedAtOpen'
import type { SortColumn, SortDir } from './types'
import { FILTER_ANY } from '../../../../shared/billFilter'
import { stageCheckState, toggleStageSelection, type StatusStageGroup } from '../../lib/statusGroups'
import { HoverTooltip } from '../../components/HoverTooltip'
import { TriStateCheckbox } from '../../components/TriStateCheckbox'

/** What a heading of the grouped Status control says on hover: it selects the whole stage. */
export const STAGE_HEADING_HINT = 'All statuses in this stage.'

/** A control the menu's arrow keys visit: an option's input, which a stage heading has too. */
const MENU_ITEM = 'input[type="radio"], input[type="checkbox"]'
const isChosen = (el: HTMLElement) => (el as HTMLInputElement).checked === true

/**
 * The Session label's hover text. It describes the default order unless the Session column is sorted the other way
 * (`reversed`), when past sessions come first, oldest first. Drafts sort as current, so it says so where there are any.
 */
export function sessionSortHint(hasDrafts: boolean, reversed = false): string {
  const hint = reversed
    ? 'Bills from past sessions are listed first, oldest first, then current sessions.'
    : 'Bills from current sessions are listed first, then past sessions, most recent first.'
  return hasDrafts ? `${hint} Draft bills are listed with current ones.` : hint
}

export function sortDescription(col: SortColumn, posLabel: string, relLabel: string, hasDrafts = false, dir: SortDir = 'desc'): ReactNode {
  // The Session column and the session tier are one slot in the API hierarchy.
  const HIERARCHY_LABELS: Array<{ key: string; label: string }> = [
    { key: 'year',       label: 'Session' },
    { key: 'priority',   label: 'Priority' },
    { key: 'position',   label: posLabel },
    { key: 'relevance',  label: relLabel },
    { key: 'lastAction', label: 'Last action' },
  ]
  const EXTRA_LABELS: Record<string, string> = {
    status: 'Status',
    bill:   'Bill',
  }

  // Build display order: active column first (if not default), rest follow
  const activeKey = col === 'session' ? 'year' : col
  let ordered = [...HIERARCHY_LABELS]

  if (col !== 'default') {
    const inHierarchy = ordered.findIndex(h => h.key === activeKey)
    if (inHierarchy >= 0) {
      // Move clicked slot to front
      ordered = [ordered[inHierarchy], ...ordered.filter((_, i) => i !== inHierarchy)]
    } else {
      // Prepend extra column
      const extraLabel = EXTRA_LABELS[col] ?? col
      ordered = [{ key: col, label: extraLabel }, ...ordered]
    }
  }

  return (
    <span>
      {'Sorted by: '}
      {ordered.map((item, i) => {
        const isActive = col !== 'default' && item.key === activeKey
        const label = item.key === 'year'
          ? <HoverTooltip describe text={sessionSortHint(hasDrafts, isActive && dir === 'asc')}>Session</HoverTooltip>
          : item.label
        return (
          <React.Fragment key={item.key}>
            {i > 0 && ' → '}
            {isActive
              ? <span style={{ color: color.linkBlue }}>{label}</span>
              : label}
          </React.Fragment>
        )
      })}
    </span>
  )
}

/** Small muted capitals: the label style of every sortable table header. */
export const SORT_HEADER_TEXT: React.CSSProperties = {
  fontSize: fontSize.sm, fontWeight: fontWeight.semibold,
  letterSpacing: '0.05em', textTransform: 'uppercase',
}

/** Hover and focus handlers for a sort button, and whether either is on it now. */
export function useSortReveal() {
  // Tracked apart, so a blur while the pointer is still over the header doesn't hide the arrow.
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  return {
    revealed: hovered || focused,
    handlers: {
      onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false),
      onFocus: () => setFocused(true), onBlur: () => setFocused(false),
    },
  }
}

/**
 * A sort header's one arrow. It hangs off the right of its label and takes no
 * width, so it sits in the cell's padding. Full strength on the sorted column,
 * half strength on hover or focus of another, otherwise hidden. Its parent
 * must be `position: relative` and wrap only the label: a grid cell stretches
 * the button, which would carry the arrow to the cell's far edge.
 */
export function SortArrow({ glyph, active, revealed }: { glyph: '▼' | '▲'; active: boolean; revealed: boolean }) {
  return (
    <span aria-hidden="true" style={{
      position: 'absolute', left: '100%', top: '50%', transform: 'translateY(-50%)', marginLeft: 3,
      fontSize: fontSize.xs, opacity: active ? 1 : revealed ? 0.5 : 0,
    }}>{glyph}</span>
  )
}

export function SortHeader<C extends string = SortColumn>({
  col, label, current, dir, onSort, naturalDir = 'desc', srState = true,
}: {
  col: C; label: string; current: C; dir: SortDir; onSort: (col: C) => void; naturalDir?: SortDir
  /** Say ", sorted ascending" or ", sorted descending" in hidden text on the active column. Off where the header's cell carries aria-sort. */
  srState?: boolean
}) {
  const active = current === col
  const { revealed, handlers } = useSortReveal()
  return (
    <button
      onClick={() => onSort(col)}
      {...handlers}
      style={{
        background: 'none', border: 'none', cursor: 'pointer', padding: 0,
        ...SORT_HEADER_TEXT, color: active ? color.linkBlue : color.textMuted,
        display: 'flex', alignItems: 'center', textAlign: 'left', whiteSpace: 'nowrap',
      }}
    >
      <span style={{ position: 'relative' }}>
        {label}
        {active && srState && <span style={SR_ONLY}>{dir === 'asc' ? ', sorted ascending' : ', sorted descending'}</span>}
        <SortArrow glyph={active && dir !== naturalDir ? '▲' : '▼'} active={active} revealed={revealed} />
      </span>
    </button>
  )
}

export function CountBadge({ count }: { count: number }) {
  return (
    // flexShrink: 0 keeps the badge fully visible when it shares a flex row
    // with a label that truncates (SubjectFilterDropdown) — the label is what
    // gives up space, never the count.
    <span style={{ ...COUNT_BADGE, marginLeft: 'auto', flexShrink: 0 }}>
      {count.toLocaleString()}
    </span>
  )
}

export function FilterDropdown({
  placeholder,
  options,
  selected,
  onChange,
  multi = false,
  counts,
  anyIsFilter = false,
  anyLabel = 'Any',
  groups,
  selectedGroups = [],
  onGroupsChange,
}: {
  placeholder: string
  options: { value: string; label?: string }[]
  selected: string[]
  onChange: (v: string[]) => void
  multi?: boolean
  counts?: Record<string, number>
  /** The options under stage headings, in place of `options` (the Status control grouped by stage). A heading is a
   *  button that selects its whole stage through `onGroupsChange`, and a status under it a checkbox that selects
   *  through `onChange`, so the two are written as the stage and the status. A group with no stage (Other) is a label. */
  groups?: StatusStageGroup[]
  /** The stages chosen, by key. */
  selectedGroups?: string[]
  onGroupsChange?: (v: string[]) => void
  /** When true, the top "Any" row is a real "has any value" filter (sparse dimensions)
   *  with its own honest count. When false, it's an unchecked "clear" affordance. */
  anyIsFilter?: boolean
  anyLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  // Flips the menu to right-align when the trigger is near the right edge of
  // the viewport — see useMenuAlign for why this is shared with
  // SubjectFilterDropdown rather than duplicated here.
  const menuAlign = useMenuAlign(open, triggerRef, menuRef)

  useEffect(() => {
    if (!open) return
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  // Move focus into the menu as soon as it opens, regardless of how it was
  // opened. A mouse click on the trigger leaves focus on the trigger button,
  // so arrow keys never reach handleMenuKeyDown below and instead scroll the
  // surrounding bills table (R4 follow-up bug report — the earlier fix mistakenly
  // targeted Picker.tsx instead of this component). Focusing the checked option
  // (or the first option when nothing is selected) as soon as the menu mounts
  // means arrow-key navigation works immediately no matter how it was opened.
  // Mirrors the same pattern in components/Picker.tsx.
  useEffect(() => {
    if (!open) return
    const menu = menuRef.current
    if (!menu) return
    const items = Array.from(menu.querySelectorAll<HTMLElement>(MENU_ITEM))
    if (items.length === 0) return
    const checked = items.find(isChosen)
    ;(checked ?? items[0]).focus()
  }, [open])

  // Moves focus back to the trigger button after Escape closes the menu.
  function focusTrigger() {
    triggerRef.current?.focus()
  }

  function getOptionEls(): HTMLElement[] {
    const menu = menuRef.current
    if (!menu) return []
    return Array.from(menu.querySelectorAll<HTMLElement>(MENU_ITEM))
  }

  function handleMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
      focusTrigger()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    const items = getOptionEls()
    if (items.length === 0) return
    const activeIndex = items.indexOf(document.activeElement as HTMLElement)
    e.preventDefault()
    let nextIndex: number
    if (e.key === 'Home') nextIndex = 0
    else if (e.key === 'End') nextIndex = items.length - 1
    // Wrap around at the ends, matching Picker's radiogroup/menu convention.
    else if (e.key === 'ArrowDown') nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % items.length
    else nextIndex = activeIndex < 0 ? items.length - 1 : (activeIndex - 1 + items.length) % items.length
    items[nextIndex].focus()
  }

  const anyActive = selected.includes(FILTER_ANY)
  // Under stage headings the stages chosen count beside the statuses, one control with one number.
  const chosenCount = selected.length + (groups ? selectedGroups.length : 0)
  const buttonLabel = chosenCount === 0
    ? placeholder
    : anyActive
      ? `${placeholder}: ${anyLabel}`
      : multi
        ? `${placeholder} (${chosenCount})`
        : (options.find(o => o.value === selected[0])?.label ?? selected[0])

  const hasSelection = chosenCount > 0

  // "Any" = "has any value in this dimension" — shown only for sparse dimensions
  // (position, priority, tag, custom-field dropdowns). Always-present dimensions have
  // no top row at all; an empty selection is the implicit "no filter" / show-all.
  function chooseAny() {
    // Toggle: checking selects the has-value filter; unchecking clears it (back to no filter).
    onChange(anyActive ? selected.filter(v => v !== FILTER_ANY) : [FILTER_ANY])
  }
  function toggle(value: string) {
    const base = selected.filter(v => v !== FILTER_ANY) // picking a specific value clears "Any"
    if (multi) {
      onChange(base.includes(value) ? base.filter(v => v !== value) : [...base, value])
    } else {
      onChange(base.includes(value) ? [] : [value])
    }
  }
  // A heading's checkbox toggles its whole stage. It writes the stage, and also the statuses when unchecking has to
  // clear ones chosen one by one, so each callback runs only for the part that changed.
  function toggleGroup(group: StatusStageGroup) {
    const next = toggleStageSelection(group, selected, selectedGroups)
    if (next.stage.length !== selectedGroups.length) onGroupsChange?.(next.stage)
    if (next.status.length !== selected.length) onChange(next.status)
  }

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        ref={triggerRef}
        onClick={() => setOpen(o => !o)}
        style={{
          fontSize: fontSize.sm, padding: '6px 10px', borderRadius: radius.md, cursor: 'pointer',
          display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
          background: hasSelection ? color.bgInfo : color.white,
          color: hasSelection ? color.linkBlue : color.textSlate,
          border: `1px solid ${hasSelection ? color.tagBorderBlue : color.borderDefault}`,
          fontWeight: hasSelection ? fontWeight.medium : fontWeight.normal,
        }}
      >
        {buttonLabel}
        <svg width="10" height="6" viewBox="0 0 10 6" fill="none">
          <path d={open ? 'M1 5l4-4 4 4' : 'M1 1l4 4 4-4'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          ref={menuRef}
          role={multi ? 'group' : 'radiogroup'}
          aria-label={placeholder}
          onKeyDown={handleMenuKeyDown}
          style={{
            position: 'absolute', top: 'calc(100% + 4px)', zIndex: 300,
            ...(menuAlign === 'right' ? { right: 0 } : { left: 0 }),
            background: color.white, border: `1px solid ${color.borderDefault}`, borderRadius: radius.lg,
            padding: '4px 0', minWidth: 180, maxHeight: 300, overflowY: 'auto',
            ...(groups ? { maxWidth: 'min(360px, 90vw)' } : {}),
            boxShadow: shadow.md,
          }}
        >
          {anyIsFilter && (
            <label style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px',
              cursor: 'pointer', fontSize: fontSize.sm,
              color: anyActive ? color.linkBlue : color.textSlate,
              background: anyActive ? color.bgInfo : 'transparent',
            }}>
              <input
                type={multi ? 'checkbox' : 'radio'}
                checked={anyActive}
                onChange={chooseAny}
                style={{ margin: 0, accentColor: color.accentBlue }}
              />
              {anyLabel}
              {counts && <CountBadge count={counts[FILTER_ANY] ?? 0} />}
            </label>
          )}
          {groups ? groups.map(group => {
            const check = stageCheckState(group, selected, selectedGroups)
            const lit = check !== 'off'
            return (
              <div key={group.stage ?? 'other'}>
                {group.stage !== null ? (
                  <label
                    title={STAGE_HEADING_HINT}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '7px 12px', boxSizing: 'border-box',
                      cursor: 'pointer', textAlign: 'left', fontSize: fontSize.sm, fontWeight: fontWeight.semibold,
                      color: lit ? color.linkBlue : color.textPrimary,
                      background: check === 'on' ? color.bgInfo : color.surfaceMuted,
                    }}
                  >
                    <TriStateCheckbox state={check} onToggle={() => toggleGroup(group)} />
                    {group.label}
                    {group.count !== null && <CountBadge count={group.count} />}
                  </label>
                ) : (
                  <div style={{ padding: '7px 12px', fontSize: fontSize.sm, fontWeight: fontWeight.semibold, color: color.textMuted, background: color.surfaceMuted }}>
                    {group.label}
                  </div>
                )}
                {group.options.map(opt => {
                  const checked = selected.includes(opt.value)
                  return (
                    <label key={opt.value} style={{
                      display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px 7px 24px', minWidth: 0,
                      cursor: 'pointer', fontSize: fontSize.sm, overflowWrap: 'anywhere',
                      color: checked ? color.linkBlue : color.textSlate,
                      background: checked ? color.bgInfo : 'transparent',
                    }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(opt.value)}
                        style={{ margin: 0, accentColor: color.accentBlue, flexShrink: 0 }}
                      />
                      {opt.label ?? opt.value}
                      {counts && <CountBadge count={counts[opt.value] ?? 0} />}
                    </label>
                  )
                })}
              </div>
            )
          }) : options.map(opt => {
            const checked = selected.includes(opt.value)
            return (
              <label key={opt.value} style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px',
                cursor: 'pointer', fontSize: fontSize.sm,
                color: checked ? color.linkBlue : color.textSlate,
                background: checked ? color.bgInfo : 'transparent',
              }}>
                <input
                  type={multi ? 'checkbox' : 'radio'}
                  checked={checked}
                  onChange={() => toggle(opt.value)}
                  style={{ margin: 0, accentColor: color.accentBlue }}
                />
                {opt.label ?? opt.value}
                {counts && <CountBadge count={counts[opt.value] ?? 0} />}
              </label>
            )
          })}
        </div>
      )}
    </div>
  )
}

export type SubjectGroup = {
  state: string
  options: Array<{ value: string; label: string; count: number }>
}

// Fixed, explicit row heights (rather than dynamic measurement) so the
// virtualizer's estimateSize always matches real layout exactly — no gaps or
// overlaps, and no dependency on ResizeObserver/measureElement in tests.
//
// A row's rendered height is set from this SAME constant below
// (`height: SUBJECT_OPTION_ROW_HEIGHT` on the option <label>) rather than a
// second hard-coded number, so the virtualizer's layout math and the actual
// DOM can never drift apart — that drift (a row taller than the height the
// virtualizer allotted it, because a long label wrapped to two lines) was the
// original bug. Labels are now forced to a single line with an ellipsis (see
// the option row below), so this height only ever needs to fit one line —
// smaller than before now that wrapping is no longer a possibility.
const SUBJECT_OPTION_ROW_HEIGHT = 28
const SUBJECT_HEADER_ROW_HEIGHT = 24
const SUBJECT_PANEL_LIST_HEIGHT = 280

const SUBJECT_PANEL_MIN_WIDTH = 220
const SUBJECT_PANEL_MAX_WIDTH = 480
const SUBJECT_PANEL_DEFAULT_WIDTH = SUBJECT_PANEL_MIN_WIDTH
// Keyboard resize step: coarse enough that a handful of presses covers the
// whole 220–480px range (26 presses end to end), fine enough not to overshoot
// a comfortable reading width in one keystroke.
const SUBJECT_PANEL_RESIZE_STEP = 10

/**
 * Subject filter — state-qualified because subject vocabularies aren't
 * comparable across states (see useBillFilters' subjectGroups). The page
 * offers it only where the instance has subjects (its `subjectStates`) or one
 * is picked: absence must read as "this state does not do that," never as an
 * empty control. Its counts load on demand (`onIntent` says someone is about
 * to use it, `loading` that they are still out), so it draws its trigger with
 * none loaded. Group headings appear only with more than one state present; a
 * single state gets a flat list since the heading would be noise.
 *
 * The option list is virtualized (@tanstack/react-virtual, same convention as
 * BillList/index.tsx) because a state's subject vocabulary can run into the
 * thousands of terms — opening the panel must stay instant regardless of
 * option count. A persistent search field narrows options by label; state
 * headings stay sticky while scrolling, following the same
 * pinned-then-pushed-by-the-next-header pattern as DateDivider in the feed
 * (there implemented with plain CSS `position: sticky` on in-flow siblings;
 * here the rows are virtualized/absolutely-positioned, so the "push" is
 * reproduced by hand — see stickyGroupedVirtualList.ts, shared with
 * FilterSheetVirtualList's mobile equivalent of this same control).
 */
export function SubjectFilterDropdown({
  subjectGroups,
  selectedSubjects,
  onSubjectChange,
  loading = false,
  loadFailed = false,
  onIntent,
}: {
  subjectGroups: SubjectGroup[]
  selectedSubjects: string[]
  onSubjectChange: (next: string[]) => void
  /** The counts for the current filter have yet to land. */
  loading?: boolean
  /** The request for the counts failed, so there are none to offer: the list says so, not that there are no subjects. */
  loadFailed?: boolean
  /** Someone is about to use the control (a hover, a focus, or opening it), so its counts should load. */
  onIntent?: () => void
}) {
  const [open, setOpen] = useState(false)
  const showLoading = useLoadingOnOpen(open, loading, loadFailed)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  // Panel width is user-adjustable (drag the handle on the right edge) so
  // long subject names can be read in full instead of relying on truncation.
  // Lives on the always-mounted wrapper component (not the conditionally
  // rendered menu below), so a drag survives the panel closing and reopening
  // for as long as SubjectFilterDropdown itself stays mounted.
  const [panelWidth, setPanelWidth] = useState(SUBJECT_PANEL_DEFAULT_WIDTH)
  const resizeStateRef = useRef<{ startX: number; startWidth: number } | null>(null)
  // Flips the menu to right-align when the trigger is near the right edge of
  // the viewport (shared with FilterDropdown — see useMenuAlign). panelWidth
  // is passed directly rather than measured from the DOM, since it's already
  // a tracked, controlled value here — that also means a drag-resize (which
  // changes panelWidth) re-derives the alignment rather than leaving a stale
  // decision from when the panel first opened.
  const menuAlign = useMenuAlign(open, triggerRef, undefined, panelWidth)

  useEffect(() => {
    if (!open) return
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  function handleResizeMouseDown(e: React.MouseEvent) {
    e.preventDefault()
    resizeStateRef.current = { startX: e.clientX, startWidth: panelWidth }
    function onMove(ev: MouseEvent) {
      const state = resizeStateRef.current
      if (!state) return
      // If no button is held, terminate the drag (mouse released outside window)
      if (ev.buttons === 0) {
        cleanup()
        return
      }
      const next = state.startWidth + (ev.clientX - state.startX)
      setPanelWidth(Math.min(SUBJECT_PANEL_MAX_WIDTH, Math.max(SUBJECT_PANEL_MIN_WIDTH, next)))
    }
    function onUp() {
      cleanup()
    }
    function onBlur() {
      cleanup()
    }
    function cleanup() {
      resizeStateRef.current = null
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onBlur)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onBlur)
  }

  // Keyboard equivalent of the mouse drag above, per the WAI-ARIA APG
  // "Window Splitter" pattern: ArrowLeft/ArrowRight move a vertical
  // separator (a divider whose long axis runs top-to-bottom, orthogonal to
  // the direction it moves) in the direction that shrinks/grows the region
  // it borders. Left = narrower, right = wider, matching the panel edge
  // this handle sits on. Home/End jump to the documented min/max bounds,
  // same as the drag clamp.
  function handleResizeKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      setPanelWidth(w => Math.max(SUBJECT_PANEL_MIN_WIDTH, w - SUBJECT_PANEL_RESIZE_STEP))
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      setPanelWidth(w => Math.min(SUBJECT_PANEL_MAX_WIDTH, w + SUBJECT_PANEL_RESIZE_STEP))
    } else if (e.key === 'Home') {
      e.preventDefault()
      setPanelWidth(SUBJECT_PANEL_MIN_WIDTH)
    } else if (e.key === 'End') {
      e.preventDefault()
      setPanelWidth(SUBJECT_PANEL_MAX_WIDTH)
    }
  }

  // Picked subjects first, in the order they had when the menu opened (see useGroupsOrderedAtOpen).
  const orderedSubjectGroups = useGroupsOrderedAtOpen(open, subjectGroups, selectedSubjects)
  const groups = useMemo(
    () => orderedSubjectGroups.map(g => ({ key: g.state, heading: g.state, options: g.options })),
    [orderedSubjectGroups],
  )

  const { search, setSearch, rows, virtualizer, activeStickyIndex, pushOffset, stuck } = useStickyGroupedVirtualList({
    groups,
    headerHeight: SUBJECT_HEADER_ROW_HEIGHT,
    optionHeight: SUBJECT_OPTION_ROW_HEIGHT,
    getScrollElement: () => scrollRef.current,
  })

  // At the cap the unchecked options are disabled, so a 41st subject (which the
  // API would answer with a 400) cannot be picked. Unchecking one re-enables them.
  const capReached = isSubjectCapReached(selectedSubjects.length)

  function toggle(value: string) {
    if (selectedSubjects.includes(value)) {
      onSubjectChange(selectedSubjects.filter(v => v !== value))
    } else if (!capReached) {
      onSubjectChange([...selectedSubjects, value])
    }
  }

  const hasSelection = selectedSubjects.length > 0
  const subjectLabel = filterDimensionLabel('subject')
  const buttonLabel = hasSelection ? `${subjectLabel} (${selectedSubjects.length})` : subjectLabel

  return (
    <div ref={ref} style={{ position: 'relative' }} onPointerEnter={onIntent} onFocus={onIntent}>
        <button
          ref={triggerRef}
          onClick={() => { onIntent?.(); setOpen(o => !o) }}
          style={{
            fontSize: fontSize.sm, padding: '6px 10px', borderRadius: radius.md, cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
            background: hasSelection ? color.bgInfo : color.white,
            color: hasSelection ? color.linkBlue : color.textSlate,
            border: `1px solid ${hasSelection ? color.tagBorderBlue : color.borderDefault}`,
            fontWeight: hasSelection ? fontWeight.medium : fontWeight.normal,
          }}
        >
          {buttonLabel}
          <svg width="10" height="6" viewBox="0 0 10 6" fill="none">
            <path d={open ? 'M1 5l4-4 4 4' : 'M1 1l4 4 4-4'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {open && (
          <div
            role="group"
            aria-label={subjectLabel}
            style={{
              position: 'absolute', top: 'calc(100% + 4px)', zIndex: 300,
              ...(menuAlign === 'right' ? { right: 0 } : { left: 0 }),
              background: color.white, border: `1px solid ${color.borderDefault}`, borderRadius: radius.lg,
              width: panelWidth, minWidth: SUBJECT_PANEL_MIN_WIDTH, maxWidth: SUBJECT_PANEL_MAX_WIDTH,
              maxHeight: SUBJECT_PANEL_LIST_HEIGHT + 48, boxShadow: shadow.md,
              display: 'flex', flexDirection: 'column',
            }}
          >
            {/* Drag handle: widens the panel horizontally so long subject
                names can be read in full instead of relying on truncation.
                Exploratory per the operator's request — kept desktop-only
                since it's a mouse-drag affordance; the mobile sheet is
                full-width already and has no equivalent edge to grab.

                Also keyboard-operable, following the WAI-ARIA APG "Window
                Splitter" pattern: a focusable divider exposing the current
                extent via aria-valuenow/min/max, adjustable with the arrow
                keys along the axis it moves. The APG's literal example role
                is a focusable `separator`, but aria-query (and therefore
                eslint-plugin-jsx-a11y, which drives this repo's a11y lint)
                models `separator` as structure-only with no interactive/
                widget variant, so a focusable one is flagged as a
                non-interactive element carrying tabIndex/handlers no matter
                what — a known static-analysis gap, not a real accessibility
                problem (suppressing the check would be, so that's not the
                fix here). `slider` is the APG-recognized widget role for
                "a value adjustable between a min and max via the keyboard,"
                which is exactly this control, and both tools and screen
                readers already understand it as interactive — so it's used
                here instead of fighting the linter's role model.
                aria-orientation matches the panel's own resize axis
                (horizontal) as slider's convention requires (unlike
                separator, where orientation describes the divider's own
                axis rather than the direction it moves). The visible grip
                (three short ticks) and the :focus-visible ring both reuse
                existing tokens — see the <style> block below — rather than
                introducing new ones. */}
            <div
              data-testid="subject-panel-resize-handle"
              className="subject-panel-resize-handle"
              role="slider"
              aria-orientation="horizontal"
              aria-label="Resize subject filter panel"
              aria-valuenow={panelWidth}
              aria-valuemin={SUBJECT_PANEL_MIN_WIDTH}
              aria-valuemax={SUBJECT_PANEL_MAX_WIDTH}
              tabIndex={0}
              onMouseDown={handleResizeMouseDown}
              onKeyDown={handleResizeKeyDown}
              style={{
                position: 'absolute', top: 0, right: -3, width: 6, height: '100%',
                cursor: 'ew-resize', zIndex: 301,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}
            >
              {/* Quiet grip affordance — a hairline of three short ticks,
                  restrained on purpose since this is a small internal
                  filter control, not a prominent feature. */}
              <div aria-hidden="true" style={{
                display: 'flex', flexDirection: 'column', gap: 2,
                width: 2, alignItems: 'center',
              }}>
                {[0, 1, 2].map(i => (
                  <span key={i} style={{ width: 2, height: 2, borderRadius: '50%', background: color.borderStrong }} />
                ))}
              </div>
            </div>
            <style>{`
              .subject-panel-resize-handle:focus-visible {
                outline: 2px solid ${color.focusRing};
                outline-offset: 2px;
              }
            `}</style>
            <div style={{ padding: '8px 10px', borderBottom: `1px solid ${color.borderDefault}`, flex: '0 0 auto' }}>
              <input
                type="text"
                placeholder="Search subjects…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{
                  width: '100%', boxSizing: 'border-box', fontSize: fontSize.sm, padding: '6px 10px',
                  border: `1px solid ${color.borderDefault}`, borderRadius: radius.md,
                }}
              />
              {capReached && (
                <div style={{ paddingTop: 6, fontSize: fontSize.sm, color: color.textMuted }}>
                  {subjectCapHint(selectedSubjects.length)}
                </div>
              )}
            </div>
            {loadFailed && !showLoading && rows.length > 0 && (
              <div style={{ padding: '8px 12px', fontSize: fontSize.sm, color: color.textMuted, flex: '0 0 auto' }}>
                Couldn’t load subjects.
              </div>
            )}
            {showLoading ? (
              <div style={{ padding: '16px 12px', fontSize: fontSize.sm, color: color.textMuted }}>
                Loading…
              </div>
            ) : rows.length === 0 ? (
              <div style={{ padding: '16px 12px', fontSize: fontSize.sm, color: color.textMuted }}>
                {loadFailed ? 'Couldn’t load subjects.' : search.trim() ? <>No subjects match &ldquo;{search.trim()}&rdquo;.</> : 'No subjects.'}
              </div>
            ) : (
              <div
                ref={scrollRef}
                style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', position: 'relative' }}
              >
                <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
                  {virtualizer.getVirtualItems().map(virtualRow => {
                    const row = rows[virtualRow.index]
                    const sticky = activeStickyIndex === virtualRow.index
                    return (
                      <div key={virtualRow.key} data-index={virtualRow.index} style={getRowWrapperStyle(virtualRow.start, sticky, pushOffset)}>
                        {row.type === 'header' ? (
                          <StickyGroupHeader label={row.label} height={SUBJECT_HEADER_ROW_HEIGHT} stuck={sticky && stuck} pushOffset={pushOffset} />
                        ) : (
                          <label style={{
                            height: SUBJECT_OPTION_ROW_HEIGHT, boxSizing: 'border-box',
                            display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px',
                            cursor: capReached && !selectedSubjects.includes(row.value) ? 'not-allowed' : 'pointer',
                            fontSize: fontSize.sm,
                            opacity: capReached && !selectedSubjects.includes(row.value) ? 0.5 : 1,
                            color: selectedSubjects.includes(row.value) ? color.linkBlue : color.textSlate,
                            background: selectedSubjects.includes(row.value) ? color.bgInfo : color.white,
                          }}>
                            <input
                              type="checkbox"
                              checked={selectedSubjects.includes(row.value)}
                              disabled={capReached && !selectedSubjects.includes(row.value)}
                              onChange={() => toggle(row.value)}
                              style={{ margin: 0, accentColor: color.accentBlue, flexShrink: 0 }}
                            />
                            {/* One line, truncated with an ellipsis rather than wrapping — a
                                wrapped label would need more height than the virtualizer's
                                fixed SUBJECT_OPTION_ROW_HEIGHT allots this row, overflowing
                                into the row below. `title` surfaces the full name via the
                                browser's own hover tooltip; minWidth: 0 is required for a
                                flex child to shrink below its content's natural width, or
                                the ellipsis never kicks in. */}
                            <span
                              title={row.label}
                              style={{
                                flex: '1 1 auto', minWidth: 0, overflow: 'hidden',
                                whiteSpace: 'nowrap', textOverflow: 'ellipsis',
                              }}
                            >
                              {row.label}
                            </span>
                            <CountBadge count={row.count ?? 0} />
                          </label>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
  )
}

export type ChipColor = 'gray' | 'blue' | 'red' | 'green' | 'purple'

export function ActiveChip({ label, onRemove, color: chipColor }: { label: string; onRemove: () => void; color: ChipColor }) {
  const styles: Record<ChipColor, { bg: string; text: string; border: string }> = {
    gray:   { bg: color.surfaceSubtle, text: color.textSecondary, border: color.borderDefault },
    blue:   { bg: color.bgInfo, text: color.tagTextBlue, border: color.tagBorderBlue },
    red:    { bg: color.bgRedPriority, text: color.textDanger, border: color.borderRedChip },
    green:  { bg: color.bgSuccessChip, text: color.textSuccessDark, border: color.borderGreenChip },
    purple: { bg: color.bgVioletChip, text: color.textVioletChip, border: color.borderPurpleChip },
  }
  const s = styles[chipColor]
  return (
    <span style={{
      fontSize: fontSize.sm, padding: '2px 4px 2px 8px', borderRadius: radius.sm,
      background: s.bg, color: s.text, border: `1px solid ${s.border}`,
      display: 'inline-flex', alignItems: 'center', gap: 3,
    }}>
      {label}
      <button
        onClick={onRemove}
        style={{
          background: 'none', border: 'none', padding: '0 2px', cursor: 'pointer',
          color: s.text, lineHeight: 1, fontSize: fontSize.base, display: 'flex', alignItems: 'center',
        }}
      >
        ×
      </button>
    </span>
  )
}
