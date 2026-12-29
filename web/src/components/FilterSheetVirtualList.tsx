import { useMemo, useRef } from 'react'
import { color, fontSize, radius } from '../styles/tokens'
import { COUNT_BADGE } from '../lib/chipStyles'
import { useStickyGroupedVirtualList, getRowWrapperStyle } from './stickyGroupedVirtualList'
import { StickyGroupHeader } from './ui/StickyGroupHeader'
import { PastPill } from './PastPill'
import { isSubjectCapReached, subjectCapHint } from '../lib/subjectCap'

// A dimension's options, optionally grouped under a heading. Pass a single
// group with no `heading` for a flat dimension (Tags); pass one group per
// state, each with `heading` set to the state name, for a dimension whose
// vocabulary is state-qualified (Subjects) — headings only render when more
// than one group survives the current search, same rule as the desktop
// SubjectFilterDropdown in FilterPanel.tsx.
export interface FilterSheetVirtualGroup {
  key: string
  /** The heading, or the key when absent. Null draws none: the Session list's rows above its headings, or every row of its flat list. */
  heading?: string | null
  options: Array<{ value: string; label: string; count?: number; past?: boolean }>
}

// The option row's rendered height is set from this SAME constant below
// (`height: OPTION_ROW_HEIGHT` on the option <label>), not a second
// hard-coded number, so the virtualizer's layout math and the actual DOM
// can never drift apart. Labels are forced to a single line with an
// ellipsis (see the option row below) rather than wrapping, so this only
// ever needs to fit one line — smaller than before now that wrapping is no
// longer possible.
const OPTION_ROW_HEIGHT = 36
const HEADER_ROW_HEIGHT = 28
const LIST_HEIGHT = 340

/**
 * Search-filtered, virtualized option list shared by the mobile filter
 * sheet's long dimensions (Subjects, Tags). Extracted from FilterSheet.tsx
 * rather than duplicated between those two sections. The underlying recipe
 * (fixed row heights, TanStack Virtual, a sticky "currently active header"
 * with hand-rolled push-out) lives in stickyGroupedVirtualList.ts, shared
 * with SubjectFilterDropdown (the desktop control in FilterPanel.tsx) — see
 * that module for why virtualized rows need a hand-rolled push-out at all.
 */
export function FilterSheetVirtualList({
  groups, selected, onToggle, searchPlaceholder, ariaLabel, limitSubjects = false, loading = false, emptyText, failedText,
}: {
  groups: FilterSheetVirtualGroup[]
  selected: string[]
  onToggle: (value: string) => void
  /** The search box's placeholder. Absent: no search box (the Session list). */
  searchPlaceholder?: string
  ariaLabel: string
  // Subjects only: at the subject cap the unchecked options are disabled (the
  // API answers 400 past it), and a hint says why. Tags have no such limit.
  limitSubjects?: boolean
  /** The options are still loading (Subjects load on demand): a Loading row stands in for the list. */
  loading?: boolean
  /** What the list says when it has no options at all and nothing is searched for. */
  emptyText?: string
  /** What the list says instead when the request for its options failed, so there are none to offer. */
  failedText?: string
}) {
  const capReached = limitSubjects && isSubjectCapReached(selected.length)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const normalizedGroups = useMemo(
    () => groups.map(g => ({ key: g.key, heading: g.heading === undefined ? g.key : g.heading, options: g.options })),
    [groups],
  )

  const { search, setSearch, rows, virtualizer, activeStickyIndex, pushOffset, stuck } = useStickyGroupedVirtualList({
    groups: normalizedGroups,
    headerHeight: HEADER_ROW_HEIGHT,
    optionHeight: OPTION_ROW_HEIGHT,
    getScrollElement: () => scrollRef.current,
  })

  return (
    <div role="group" aria-label={ariaLabel}>
      {(searchPlaceholder || capReached) && (
        <div style={{ padding: '0 0 10px' }}>
          {searchPlaceholder && (
            <input
              type="text"
              placeholder={searchPlaceholder}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{
                width: '100%', boxSizing: 'border-box', fontSize: fontSize.sm, padding: '8px 12px',
                border: `1px solid ${color.borderDefault}`, borderRadius: radius.md,
              }}
            />
          )}
          {capReached && (
            <div style={{ paddingTop: searchPlaceholder ? 6 : 0, fontSize: fontSize.sm, color: color.textMuted }}>
              {subjectCapHint(selected.length)}
            </div>
          )}
        </div>
      )}
      {loading ? (
        <div style={{ padding: '16px 0', fontSize: fontSize.sm, color: color.textMuted }}>
          Loading…
        </div>
      ) : rows.length === 0 ? (
        <div style={{ padding: '16px 0', fontSize: fontSize.sm, color: color.textMuted }}>
          {failedText ?? (!search.trim() && emptyText ? emptyText : <>No matches for &ldquo;{search.trim()}&rdquo;.</>)}
        </div>
      ) : (
        <div
          ref={scrollRef}
          style={{ height: LIST_HEIGHT, overflowY: 'auto', position: 'relative' }}
        >
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map(virtualRow => {
              const row = rows[virtualRow.index]
              const sticky = activeStickyIndex === virtualRow.index
              return (
                <div key={virtualRow.key} data-index={virtualRow.index} style={getRowWrapperStyle(virtualRow.start, sticky, pushOffset)}>
                  {row.type === 'header' ? (
                    <StickyGroupHeader label={row.label} height={HEADER_ROW_HEIGHT} stuck={sticky && stuck} pushOffset={pushOffset} padding="0" />
                  ) : (
                    <label style={{
                      height: OPTION_ROW_HEIGHT, boxSizing: 'border-box',
                      display: 'flex', alignItems: 'center', gap: 10,
                      cursor: capReached && !selected.includes(row.value) ? 'not-allowed' : 'pointer',
                      opacity: capReached && !selected.includes(row.value) ? 0.5 : 1,
                      fontSize: fontSize.sm,
                      color: selected.includes(row.value) ? color.linkBlue : color.textSlate,
                      background: selected.includes(row.value) ? color.bgInfo : color.white,
                    }}>
                      <input
                        type="checkbox"
                        checked={selected.includes(row.value)}
                        disabled={capReached && !selected.includes(row.value)}
                        onChange={() => onToggle(row.value)}
                        style={{ margin: 0, accentColor: color.accentBlue, flexShrink: 0 }}
                      />
                      {/* One line, truncated with an ellipsis rather than wrapping — see
                          the matching comment on OPTION_ROW_HEIGHT above for why. `title`
                          surfaces the full name via the browser's own hover tooltip;
                          minWidth: 0 lets this flex child shrink below its content's
                          natural width, which is required for the ellipsis to apply. */}
                      <span
                        title={row.label}
                        style={{
                          flex: '1 1 auto', minWidth: 0, overflow: 'hidden',
                          whiteSpace: 'nowrap', textOverflow: 'ellipsis',
                        }}
                      >
                        {row.label}
                      </span>
                      {row.past && <PastPill menu />}
                      {row.count !== undefined && (
                        <span style={{ ...COUNT_BADGE, marginLeft: 'auto', flexShrink: 0 }}>{row.count.toLocaleString()}</span>
                      )}
                    </label>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
