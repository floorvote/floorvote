import type { CSSProperties, ReactNode } from 'react'
import { color, fontSize } from '../styles/tokens'

/**
 * Shared 3-column row (4 with a bill badge, which sits right after the date) used by the Actions, Hearings, and Documents lists on the
 * bill detail page. Column widths are fixed across all three lists so chips and
 * content align both within and across sections.
 *
 * At phone width the columns leave the content no room, so `mobile.css` stacks
 * the row by its class names: date, badge, and chip on one line, content below.
 */
export const TABULAR_ROW_GRID = '80px 120px 1fr'

/**
 * The mini bill badge's horizontal padding (6px) and border (1px), both sides,
 * is 14px: two `ch` at the row's 12px font. Kept in `ch` because jsdom drops a
 * `calc()` inside a grid template, and a browser needs none.
 */
const BADGE_CHROME_CH = 2

/** A multi-state badge shows the two-letter state and a space before the number ("WI SB929"). */
const STATE_PREFIX_CH = 3

/**
 * The badge column's width for a list on a companion group's page (#1154): the
 * group's longest bill number in `ch` (one `ch` is a little wider than a badge
 * character, so the text always fits), plus two for the badge's padding and border. The
 * caller computes it once from the group's bill numbers and passes it to every
 * row of every list on the page, so badges line up down a list and across the
 * Actions, Hearings, and Documents lists, with only the grid gap after each one.
 * Pass `withState` on a multi-state instance, where the badge also shows the state.
 */
export function badgeColumnWidth(billNumbers: readonly string[], withState = false): string {
  const longest = billNumbers.reduce((n, b) => Math.max(n, b.length), 0)
  return `${longest + (withState ? STATE_PREFIX_CH : 0) + BADGE_CHROME_CH}ch`
}

/**
 * The same row with a bill badge column right after the date, before the chip
 * and the content, for a list on a companion group's page that tags each row
 * with its bill (#1154). The date and chip columns keep their widths.
 */
export const tabularRowGrid = (badgeWidth: string) => `80px ${badgeWidth} 120px 1fr`

/** The badge column's width when a caller passes none: room for a six-character number. */
const DEFAULT_BADGE_WIDTH = badgeColumnWidth(['AB 123'])

interface TabularRowProps {
  date: ReactNode
  chip: ReactNode
  /**
   * The bill a row belongs to, for lists that read across a companion group.
   * Leave it out (undefined) for a bill in no group: the row then has no badge
   * column. Pass null for a row with no badge in a list that has the column, so
   * its cells still line up.
   */
  badge?: ReactNode
  /** The badge column's width, from `badgeColumnWidth` over the group's bill numbers. Ignored without a badge. */
  badgeWidth?: string
  content: ReactNode
  showTopBorder?: boolean
  borderLeftColor?: string
  opacity?: number
}

export function TabularRow({ date, chip, badge, badgeWidth, content, showTopBorder, borderLeftColor, opacity }: TabularRowProps) {
  const style: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: badge === undefined ? TABULAR_ROW_GRID : tabularRowGrid(badgeWidth ?? DEFAULT_BADGE_WIDTH),
    gap: 12,
    fontSize: fontSize.sm,
    padding: '6px 0 6px 8px',
    borderTop: showTopBorder ? `1px solid ${color.surfaceMuted}` : undefined,
    borderLeft: borderLeftColor ? `3px solid ${borderLeftColor}` : '3px solid transparent',
    opacity: opacity ?? 1,
    alignItems: 'start',
  }
  return (
    <div data-testid="tabular-row" className="tabular-row" style={style}>
      <div className="tabular-row-date" style={{ color: color.textMuted, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
        {date}
      </div>
      {badge !== undefined && (
        <div data-testid="tabular-row-badge" className="tabular-row-badge" style={{ display: 'flex', alignItems: 'flex-start', minWidth: 0 }}>
          {badge}
        </div>
      )}
      <div className="tabular-row-chip" style={{ display: 'flex', alignItems: 'flex-start', minWidth: 0 }}>
        {chip}
      </div>
      <div className="tabular-row-content" style={{ minWidth: 0 }}>
        {content}
      </div>
    </div>
  )
}
