import { memo, useEffect, useRef, useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { decodeStatus } from '../../lib/legislativeStatus'
import { Fold } from '../../components/Fold'
import { SummaryFold } from '../../components/SummaryFold'
import { billUrl } from '../../lib/sessionSlug'
import { BillBadge } from '../../components/BillBadge'
import { DraftChip, TitleDraftMarker } from '../../components/DraftChip'
import { PositionBadge } from '../../components/PositionBadge'
import { PriorityBadge } from '../../components/PriorityBadge'
import { StatusChip } from '../../components/StatusChip'
import { RelevanceChip } from '../../components/RelevanceChip'
import { SessionChip } from '../../components/SessionChip'
import { PastMark } from '../../components/PastMark'
import { LastActionChip } from '../../components/LastActionChip'
import { CompactPositionSelect } from '../../components/CompactPositionSelect'
import { CompactPrioritySelect } from '../../components/CompactPrioritySelect'
import { endedSessionLabel, isPastBill } from '../../lib/endedSession'
import { DismissAnnouncement } from '../../components/DismissAnnouncement'
import { isUntriagedNewMatch } from '../../lib/newMatch'
import { NewMatchChip } from '../../components/NewMatchChip'
import { HoverTooltip } from '../../components/HoverTooltip'
import { TAG_CHIP, TAG_CHIP_HOVERED, TAG_CHIP_ACTIVE } from '../../lib/tagChipStyle'
import { TOOLTIP_STYLE, chipOutline } from '../../lib/chipStyles'
import { SECTION_LABEL, CHROME_TEXT, BILL_TITLE_TEXT } from '../../lib/textStyles'
import { color, radius, fontSize, fontWeight } from '../../styles/tokens'
import { billDisplayTitle } from '../../../../shared/billTitle'
import { voteButtonStyle, type VoteKey } from '../../lib/voteButtonStyle'
import { CHIP_GRID, CHIP_GRID_MULTISTATE, CHIP_GAP, OUTER_GRID, ROW_PADDING_LEFT, ROW_PADDING_RIGHT } from './constants'
import { groupPlacement, groupGridStyle, groupItemStyle, subgridCellStyle, GROUP_ROW_GAP } from './groupRows'
import type { Bill, GroupMember } from './types'
import { pageOfIndex, type BillListAnchor } from './billListReturn'

// A companion group's bills stack in the cells the row already has (bill number
// and status), so the pairing reads by position and no column is wider. A group
// larger than two shows the furthest-along bill, one other, and "+N".
const GROUP_SHOWN = 2
// The phone row has no columns to share, so a group's numbers and statuses are
// two columns of one grid, a status on its bill's row (see groupRows.ts).
const PAIRS: CSSProperties = { display: 'inline-grid', gridTemplateColumns: 'auto auto', columnGap: 6, rowGap: GROUP_ROW_GAP, alignItems: 'center' }
const MATCHED: CSSProperties = { ...chipOutline(true, false, false), display: 'inline-flex', borderRadius: radius.sm }

// The summary preview under a row's title.
const SUMMARY_LINE_HEIGHT = 1.4
const SUMMARY_FONT = "'Source Serif 4', serif"

export const memberPath = (m: GroupMember) => billUrl({ id: m.id, state: m.state, sessionSlug: m.sessionSlug, billNumber: m.billNumber })

/**
 * Which of a group's bills a row draws, and how, so every list that shows a
 * group row (this one and the split pane) collapses it the same way: the first
 * bill and one other (the first that met the filter if the first didn't, so a
 * match isn't hidden in "+N"), the rest counted as `hidden`, and the shown
 * bills' identical statuses collapsed to one.
 */
export function groupDisplay(group: GroupMember[]) {
  const [lead, ...rest] = group
  const other = lead?.matched ? rest[0] : (rest.find(m => m.matched) ?? rest[0])
  const shown = [lead, ...(other ? [other] : [])].slice(0, GROUP_SHOWN)
  const hidden = rest.filter(m => m !== other)
  const statuses = [...new Set(shown.map(m => m.status))]
  return { shown, hidden, statuses }
}

export function formatYearChip(yearStart: number | null, yearEnd: number | null): string | null {
  if (!yearStart) return null
  if (yearStart === yearEnd) return String(yearStart)
  return `${yearStart}–${String(yearEnd ?? yearStart).slice(2)}`
}

function MiniBar({ count, total, barColor, label, isActive, onVote }: {
  count: number; total: number; barColor: string; label: string
  isActive?: boolean; onVote?: () => void
}) {
  const [hovered, setHovered] = useState(false)
  const [ready, setReady] = useState(false)
  useEffect(() => { setReady(true) }, [])
  const pct = total > 0 ? (count / total) * 100 : 0
  const tooltip = isActive
    ? `You voted ${label.toLowerCase()} — click to remove your vote`
    : `Vote ${label.toLowerCase()} on this bill`
  return (
    // data-testid: the vote-rollback test needs to scope its count assertion to
    // one vote row. It used to walk parentElement twice from the button, which
    // silently broke the moment the button gained a wrapper. An explicit hook
    // survives markup changes.
    <div data-testid="vote-row" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
      {onVote ? (
        <div style={{ flexShrink: 0 }}>
          {/* Was a hand-rolled absolutely-positioned bubble. It asked for
              zIndex 200 and still lost to the sticky header, because the row
              around it establishes a stacking context — so the inner value was
              only ever ordered against its siblings. HoverTooltip portals to
              body, which escapes that entirely, and brings keyboard focus
              reveal plus the mouse-only pointer guard (a tap can't strand the
              bubble) that the hand-rolled span never had. `hovered` stays: it
              still drives the button's own hover styling. */}
          <HoverTooltip text={tooltip} placement="top">
            <button
              type="button"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); onVote() }}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={() => setHovered(false)}
              style={{
                width: 60, fontSize: fontSize.sm, padding: '3px 6px',
                ...voteButtonStyle(label.toLowerCase() as VoteKey, !!isActive, hovered),
              }}
            >
              {label}
            </button>
          </HoverTooltip>
        </div>
      ) : (
        <span style={{ width: 60, fontSize: fontSize.sm, color: color.textSlate500, flexShrink: 0 }}>{label}</span>
      )}
      <div style={{ flex: 1, height: 8, background: color.white, border: `1px solid ${color.borderDefault}`, borderRadius: radius.sm, overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: barColor, transition: ready ? 'width 0.3s' : 'none' }} />
      </div>
      <span style={{ width: 28, textAlign: 'right', fontSize: fontSize.sm, color: color.textSecondary, flexShrink: 0 }}>{count}</span>
    </div>
  )
}

/** What a row needs of the list's filter: the values it marks on its own chips. A year is a number, as the row holds it. */
export type RowFilter = {
  status: readonly string[]
  priority: readonly string[]
  position: readonly string[]
  year: readonly number[]
  minRelevance: number
  tag: readonly string[]
}

export const BillRow = memo(function BillRow({
  bill, index, onTagClick,
  isAdmin, positionVocabulary,
  onStatusClick, onPriorityClick, onPositionClick, onYearClick, onRelevanceClick,
  onPriorityChange, onPositionChange, onTriageDismiss, onVote,
  discussionOn = true,
  filter,
  sortedPaths, nextId, isMultiState, onNavigate,
  isSelectionMode, isSelected, onToggleSelect,
}: {
  bill: Bill; index: number
  onTagClick: (tag: string) => void
  isAdmin: boolean
  positionVocabulary: string[]
  onStatusClick: (s: string) => void
  onPriorityClick: (p: string) => void
  onPositionClick: (p: string) => void
  onYearClick?: (year: number) => void
  onRelevanceClick: (score: number) => void
  onPriorityChange: (billId: string, priority: 'high' | 'medium' | 'low' | null) => void
  onPositionChange: (billId: string, position: string | null) => void
  onTriageDismiss?: (billId: string) => void
  onVote: ((billId: string, pos: 'support' | 'neutral' | 'oppose') => void) | undefined
  /**
   * Whether the instance shows team discussion (#1172), passed by the list, which reads it once: a row that read the
   * setting itself would subscribe each of them to ConfigContext. Omitted means on.
   */
  discussionOn?: boolean
  /** The list's filter, by each filter's one name, for highlighting the chips that match it. */
  filter: RowFilter
  sortedPaths: string[]
  /** The bill listed after this one, saved with the scroll position (see billListReturn). */
  nextId?: string
  isMultiState: boolean
  onNavigate?: (billId: string, path: string, state: { billPaths: string[]; currentIndex: number }) => void
  isSelectionMode: boolean
  isSelected: boolean
  onToggleSelect: ((shiftKey: boolean) => void) | undefined
}) {
  const navigate = useNavigate()
  const [hovered, setHovered] = useState(false)
  const [hoveredChip, setHoveredChip] = useState<string | null>(null)
  const checkboxShiftRef = useRef(false)
  // The row's own element: its parent is the virtualizer's positioned wrapper, whose `top` is the row's start.
  const rowRef = useRef<HTMLDivElement>(null)
  const [chipTooltipPos, setChipTooltipPos] = useState<{ x: number; y: number } | null>(null)
  const { support, oppose, neutral } = bill.voteCounts
  const totalVotes = support + oppose + neutral
  // No vote bars while the operator has comments and member votes off (#1172): `discussionOn` comes from the list.

  // An un-triaged keyword match is an amber state of the priority dropdown: an
  // admin picks a priority or Dismiss from it, a member sees the same state
  // read-only. Once resolved (priority set or dismissed), this predicate flips
  // false and the row shows the plain priority control.
  const isNewMatch = isUntriagedNewMatch(bill)
  const [announcement, setAnnouncement] = useState('')
  const renderPriorityControl = () => (
    <CompactPrioritySelect
      billId={bill.id}
      current={bill.priority}
      onChange={(p) => onPriorityChange(bill.id, p)}
      newMatch={isNewMatch}
      onDismiss={() => { setAnnouncement('Dismissed'); onTriageDismiss?.(bill.id) }}
      isFiltered={bill.priority != null && filter.priority.includes(bill.priority)}
      endedSession={endedSessionLabel(bill)}
    />
  )
  const billPath = billUrl({ id: bill.id, state: bill.state, sessionSlug: bill.sessionSlug, billNumber: bill.billNumber })

  // Navigate to the bill detail page (optionally to a #section-* anchor).
  // Honors ⌘/Ctrl open-in-new-tab and routes through the prefetch path when
  // available, mirroring the row-click behavior.
  const goTo = (e: { metaKey: boolean; ctrlKey: boolean }, target: string) => {
    if (e.metaKey || e.ctrlKey) { window.open(target, '_blank'); return }
    const main = document.querySelector('main')
    if (main) {
      // The pixel offset is only right while every row above keeps the height it has now. A list that remounts has
      // measured none of them, so also save which bill this is and how far its top sat from the scroll position
      // (negative when it was partly scrolled out), and the list scrolls back to the bill itself.
      const rowTop = parseFloat(rowRef.current?.parentElement?.style.top ?? '')
      const billsAnchor: BillListAnchor | undefined = Number.isFinite(rowTop)
        ? { id: bill.id, offset: rowTop - main.scrollTop, page: pageOfIndex(index), nextId }
        : undefined
      history.replaceState({ ...history.state, billsScroll: main.scrollTop, billsAnchor }, '')
    }
    const navState = { billPaths: sortedPaths, currentIndex: index }
    if (onNavigate) {
      onNavigate(bill.id, target, navState)
    } else {
      navigate(target, { state: navState })
    }
  }
  const goToBill = (e: { metaKey: boolean; ctrlKey: boolean }, hash = '') => goTo(e, `${billPath}${hash}`)

  // A group's bills, each number a link to its own bill. Only a bill that met
  // the filter is emphasized, and only where another bill in the group didn't:
  // when every bill matched, an outline on each says nothing.
  const group = bill.group
  const { shown, hidden, statuses: shownStatuses } = group ? groupDisplay(group) : { shown: [], hidden: [], statuses: [] }
  const emphasize = !!group && group.some(m => m.matched === true) && group.some(m => m.matched === false)
  const placement = group ? groupPlacement({ shown, hidden, statuses: shownStatuses }) : null
  // A group's pieces are placed on rows of a shared grid (groupRows.ts): `column`
  // is given only where the grid has two columns (the phone row).
  const renderGroupNumbers = (column?: number) => placement && [
    ...shown.map((m, i) => {
      const path = memberPath(m)
      const number = (
        <BillBadge
          billNumber={m.billNumber} state={m.state} to={path}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); goTo(e, path) }}
        />
      )
      return (
        <div key={m.id} data-group-item="number" style={groupItemStyle(placement.numberRows[i], column)}>
          {emphasize && m.matched
            ? <HoverTooltip text="Matches your filters"><span data-matched="true" style={MATCHED}>{number}</span></HoverTooltip>
            : <span style={{ display: 'inline-flex' }}>{number}</span>}
        </div>
      )
    }),
    ...(placement.moreRow !== null ? [(
      <div key="more" data-group-item="more" style={groupItemStyle(placement.moreRow, column)}>
        <HoverTooltip text={`Also ${hidden.map(m => m.billNumber).join(', ')}`} describe>
          <span style={{ ...CHROME_TEXT, fontWeight: fontWeight.semibold }}>+{hidden.length}</span>
        </HoverTooltip>
      </div>
    )] : []),
  ]
  // The status column's chips filter by their status when clicked. The phone row's don't.
  const renderGroupStatuses = (interactive: boolean, column?: number) => placement && shownStatuses.map((status, i) => (
    <div key={status} data-group-item="status" style={groupItemStyle(placement.statusRows[i], column)}>
      <StatusChip
        capWidth
        status={decodeStatus(status)}
        onClick={interactive ? () => onStatusClick(status) : undefined}
        isActive={interactive ? filter.status.includes(status) : undefined}
      />
    </div>
  ))
  const renderLoneNumber = () => <BillBadge billNumber={bill.billNumber} state={bill.state} isDraft={bill.isDraft} />
  const renderLoneStatus = (interactive: boolean) => bill.isDraft
    ? <DraftChip />
    : <StatusChip
        capWidth
        status={decodeStatus(bill.status)}
        onClick={interactive ? () => onStatusClick(bill.status) : undefined}
        isActive={interactive ? filter.status.includes(bill.status) : undefined}
      />

  // The chips shown under the summary: the priority is its own chip, so it isn't one of these.
  const visibleTags = bill.tags.filter(tag => tag.toLowerCase() !== bill.priority?.toLowerCase())
  const summaryGap = visibleTags.length > 0 ? 10 : 5

  return (
    <div
      ref={rowRef}
      onClick={(e) => {
        const t = e.target as HTMLElement
        if (t.closest('select, button, a')) return
        if (isSelectionMode) {
          onToggleSelect?.(e.shiftKey)
          return
        }
        goToBill(e)
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return
        const t = e.target as HTMLElement
        if (t.closest('select, button, a')) return
        window.open(billPath, '_blank')
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`bill-row bill-row-grid${isMultiState ? ' bill-list-ms' : ''}`}
      style={{
        display: 'grid',
        gridTemplateColumns: `12px ${OUTER_GRID}`,
        gap: 8,
        alignItems: 'start',
        // Hover = elevation, not a tint: the row stays white and lifts with a
        // shadow, so borderless chips never melt into a hover fill. Selected
        // still tints (bgBlueChip). The divider stays put on hover (keeping the
        // borderBottom) so the row lifts without the list "opening a gap"; a
        // paired top+bottom shadow reads as a lift from both edges.
        background: isSelected ? color.bgBlueChip : color.white,
        borderBottom: `1px solid ${color.borderDefault}`,
        boxShadow: hovered && !isSelected ? '0 7px 16px -3px rgba(15,23,42,0.20), 0 -3px 9px -3px rgba(15,23,42,0.15)' : 'none',
        position: 'relative',
        zIndex: hovered && !isSelected ? 2 : 1,
        padding: `12px ${ROW_PADDING_RIGHT}px 12px ${ROW_PADDING_LEFT}px`,
        cursor: 'pointer',
        color: 'inherit',
      }}
    >
      <DismissAnnouncement message={announcement} />
      {isAdmin && (isSelectionMode || hovered) ? (
        <div className="bill-row-checkbox" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <input
            type="checkbox"
            checked={isSelected}
            onClick={e => e.stopPropagation()}
            onMouseDown={e => { checkboxShiftRef.current = e.shiftKey }}
            onChange={e => { e.stopPropagation(); onToggleSelect?.(checkboxShiftRef.current) }}
            style={{ width: 15, height: 15, cursor: 'pointer', accentColor: color.accentBlue }}
          />
        </div>
      ) : <div className="bill-row-checkbox" />}
      {/* Left: chip strip + title + summary + tags */}
      <div>
        <div
          className="bill-row-chips-cell"
          data-group-rows={placement?.rows}
          style={{
            display: 'grid', gridTemplateColumns: isMultiState ? CHIP_GRID_MULTISTATE : CHIP_GRID, ['--bill-col-w' as string]: isMultiState ? '105px' : '70px',
            // A group's chips sit on a grid of rows, closer together than the columns (groupRows.ts).
            ...(placement ? { columnGap: CHIP_GAP, ...groupGridStyle(placement.rows) } : { gap: CHIP_GAP }),
            marginBottom: 8, alignItems: 'center', minWidth: 0, overflow: 'visible',
          } as React.CSSProperties}
        >
          {placement
            ? <div data-group-stack style={subgridCellStyle}>{renderGroupNumbers()}</div>
            : <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{renderLoneNumber()}</div>}
          <span className="bill-col-status" style={placement ? subgridCellStyle : { display: 'flex', alignItems: 'center' }}>
            {placement ? renderGroupStatuses(true) : renderLoneStatus(true)}
          </span>
          <span className="bill-col-year" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, minWidth: 0 }}>
            {(() => {
              const chip = formatYearChip(bill.yearStart, bill.yearEnd)
              if (!chip) return null
              return (
                <>
                  <SessionChip
                    session={chip}
                    onClick={onYearClick ? () => onYearClick(bill.yearStart!) : undefined}
                    isActive={bill.yearStart != null && filter.year.includes(bill.yearStart)}
                  />
                  {isPastBill(bill) && <PastMark />}
                </>
              )
            })()}
          </span>
          <LastActionChip className="bill-col-lastaction" date={bill.lastActionDate} />
          <RelevanceChip
            score={bill.relevanceScore}
            onClick={bill.relevanceScore != null ? () => onRelevanceClick(bill.relevanceScore!) : undefined}
            isActive={bill.relevanceScore != null && filter.minRelevance > 0 && bill.relevanceScore >= filter.minRelevance}
          />
        </div>
        {/* Mobile-only: bill number, status, relevance — priority pinned to right edge */}
        <div className="bill-row-mobile-meta">
          {placement
            ? <div data-group-pairs style={PAIRS}>{renderGroupNumbers(1)}{renderGroupStatuses(false, 2)}</div>
            : <>{renderLoneNumber()}{renderLoneStatus(false)}</>}
          {bill.relevanceScore != null && (
            <RelevanceChip
              score={bill.relevanceScore}
              onClick={() => onRelevanceClick(bill.relevanceScore!)}
              isActive={filter.minRelevance > 0 && bill.relevanceScore >= filter.minRelevance}
            />
          )}
          <span style={{ flex: 1 }} />
          {isAdmin
            ? renderPriorityControl()
            : bill.priority
              ? (
                <button
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); onPriorityClick(bill.priority!) }}
                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'inline-flex' }}
                >
                  <PriorityBadge priority={bill.priority} />
                </button>
              )
              : isNewMatch ? <NewMatchChip /> : null
          }
        </div>
        <div style={{ ...BILL_TITLE_TEXT, fontSize: fontSize.base, color: color.textPrimary, marginBottom: 3, lineHeight: 1.35, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' as const, overflow: 'hidden' }}>
          {/* Mid-width fallback for the Draft marker — hidden by default (see
              mobile.css .bill-title-draft-marker). The title's own box is the
              full-width flexible column (unlike the fixed-pixel chip-grid
              tracks), so a marker here costs no column width and can't
              misalign Year/Last action/Relevance in that column. It only
              appears where .bill-col-status is hidden and the mobile row
              hasn't taken over — same @container-block pairing as before. */}
          {bill.isDraft && <TitleDraftMarker className="bill-title-draft-marker" />}
          {billDisplayTitle(bill) || bill.abstract}
        </div>
        {/* The toggle hugs the text (1px), so the gap before the tag chips is twice the usual 5px: spacing alone groups it with the summary. With no chip after it (no tags, or only the priority, which the chip row leaves out), nothing follows and the gap stays 5px. */}
        {/* The summary renders as markdown, folded to 4 lines; with none, a distinct abstract folds the same way as plain text. */}
        {bill.tenantSummary?.trim() ? (
          <SummaryFold
            markdown={bill.tenantSummary}
            lines={4}
            lineHeight={SUMMARY_LINE_HEIGHT}
            fontFamily={SUMMARY_FONT}
            fontSize={fontSize.sm}
            color={color.textSecondary}
            wrapperStyle={{ marginBottom: summaryGap }}
          />
        ) : (bill.title && bill.abstract && bill.abstract.trim().toLowerCase() !== bill.title.trim().toLowerCase()) ? (
          <Fold
            collapsed={{ lines: 4 }}
            style={{ fontSize: fontSize.sm, color: color.textSecondary, lineHeight: SUMMARY_LINE_HEIGHT, fontFamily: SUMMARY_FONT }}
            wrapperStyle={{ marginBottom: summaryGap }}
          >
            {bill.abstract}
          </Fold>
        ) : null}
        {visibleTags.length > 0 && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {visibleTags.map((tag) => (
              <button
                key={tag}
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); onTagClick(tag) }}
                onMouseEnter={() => setHoveredChip(`tag-${tag}`)}
                onMouseLeave={() => setHoveredChip(null)}
                style={filter.tag.includes(tag) ? TAG_CHIP_ACTIVE : hoveredChip === `tag-${tag}` ? TAG_CHIP_HOVERED : TAG_CHIP}
              >
                {tag}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Assoc. Pos. column */}
      <div className="bill-col-position">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 16 }}>
          <span style={{ ...SECTION_LABEL, flexShrink: 0 }}>Position</span>
          {isAdmin
            ? (
              <CompactPositionSelect
                billId={bill.id}
                current={bill.position}
                options={positionVocabulary}
                onChange={(p) => onPositionChange(bill.id, p)}
                isFiltered={bill.position != null && filter.position.includes(bill.position)}
                size="lg"
              />
            )
            : bill.position
              ? (
                <button
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); onPositionClick(bill.position!) }}
                  onMouseEnter={() => setHoveredChip('position')}
                  onMouseLeave={() => setHoveredChip(null)}
                  style={{
                    background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'inline-flex',
                    outline: filter.position.includes(bill.position!) ? `2px solid ${color.accentBlue}` : hoveredChip === 'position' ? `2px solid ${color.accentBlueMuted}` : 'none',
                    outlineOffset: 3, borderRadius: radius.sm,
                  }}
                >
                  <PositionBadge position={bill.position} />
                </button>
              )
              : <span style={{ fontSize: fontSize.sm, color: color.borderStrong }}>— Not set</span>
          }
        </div>
        {discussionOn && <div>
          <span style={{ ...SECTION_LABEL, display: 'block', marginBottom: 4 }}>Member votes</span>
          <MiniBar count={support} total={totalVotes} barColor={color.voteSupport} label="Support" isActive={bill.myVote === 'support'} onVote={onVote ? () => onVote(bill.id, 'support') : undefined} />
          <MiniBar count={neutral} total={totalVotes} barColor={color.textMuted} label="Neutral" isActive={bill.myVote === 'neutral'} onVote={onVote ? () => onVote(bill.id, 'neutral') : undefined} />
          <MiniBar count={oppose} total={totalVotes} barColor={color.textErrorRed} label="Oppose" isActive={bill.myVote === 'oppose'} onVote={onVote ? () => onVote(bill.id, 'oppose') : undefined} />
        </div>}
        {(bill.commentCount > 0 || bill.hasNote) && (
          <div style={{ display: 'flex', alignItems: 'center', marginTop: 6 }}>
            {bill.commentCount > 0 && (
              <div
                style={{ display: 'inline-flex' }}
                onMouseEnter={(e) => {
                  setHoveredChip('comments')
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  setChipTooltipPos({ x: r.left, y: r.top })
                }}
                onMouseLeave={() => { setHoveredChip(null); setChipTooltipPos(null) }}
              >
                <button
                  type="button"
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); goToBill(e, '#section-comments') }}
                  style={{ font: 'inherit', ...CHROME_TEXT, background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3 }}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: fontSize.sm }}>chat</span>
                  {bill.commentCount} {bill.commentCount === 1 ? 'comment' : 'comments'}
                </button>
                {hoveredChip === 'comments' && chipTooltipPos && (
                  <div style={{
                    position: 'fixed', left: chipTooltipPos.x, top: chipTooltipPos.y,
                    transform: 'translateY(calc(-100% - 6px))',
                    ...TOOLTIP_STYLE,
                  }}>
                    {bill.commentCount} comment{bill.commentCount !== 1 ? 's' : ''} on this bill
                  </div>
                )}
              </div>
            )}
            {bill.hasNote && (
              <div style={{ marginLeft: 'auto' }}
                onMouseEnter={(e) => {
                  setHoveredChip('note')
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  setChipTooltipPos({ x: r.right, y: r.top })
                }}
                onMouseLeave={() => { setHoveredChip(null); setChipTooltipPos(null) }}
              >
                <button
                  type="button"
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); goToBill(e, '#section-note') }}
                  style={{ font: 'inherit', ...CHROME_TEXT, background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3 }}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: fontSize.sm }}>sticky_note_2</span>
                  Personal note
                </button>
                {hoveredChip === 'note' && chipTooltipPos && (
                  <div style={{
                    position: 'fixed', left: chipTooltipPos.x, top: chipTooltipPos.y,
                    transform: 'translateX(-100%) translateY(calc(-100% - 6px))',
                    ...TOOLTIP_STYLE,
                  }}>
                    You have a personal note on this bill
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Priority column — hidden on mobile (shown in mobile-meta instead) */}
      <div className="bill-col-priority">
        {isAdmin
          ? (
            // Only a new match's control needs a word: its label alone does not say what to do.
            isNewMatch
              ? <HoverTooltip text="New keyword match — set a priority or dismiss">{renderPriorityControl()}</HoverTooltip>
              : renderPriorityControl()
          )
          : bill.priority
            ? (
              <button
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); onPriorityClick(bill.priority!) }}
                onMouseEnter={() => setHoveredChip('priority')}
                onMouseLeave={() => setHoveredChip(null)}
                style={{
                  background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'inline-flex',
                  outline: filter.priority.includes(bill.priority!) ? `2px solid ${color.accentBlue}` : hoveredChip === 'priority' ? `2px solid ${color.accentBlueMuted}` : 'none',
                  outlineOffset: 2, borderRadius: radius.sm,
                }}
              >
                <PriorityBadge priority={bill.priority} />
              </button>
            )
            : isNewMatch
              ? <NewMatchChip />
              : <span style={{ fontSize: fontSize.sm, color: color.borderStrong }}>—</span>
        }
      </div>
    </div>
  )
})
