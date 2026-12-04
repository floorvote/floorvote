import type { CSSProperties, ReactNode } from 'react'
import { color, fontSize } from '../styles/tokens'

/**
 * Shared 3-column row (4 with a bill badge) used by the Actions, Hearings, and Documents lists on the
 * bill detail page. Column widths are fixed across all three lists so chips and
 * content align both within and across sections.
 */
export const TABULAR_ROW_GRID = '80px 120px 1fr'

/**
 * The same row with a bill badge column between the chip and the content, for a
 * list on a companion group's page that tags each row with its bill (#1154). The
 * badge column's width is fixed so badges align down the list.
 */
export const TABULAR_ROW_GRID_WITH_BADGE = '80px 120px 72px 1fr'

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
  content: ReactNode
  showTopBorder?: boolean
  borderLeftColor?: string
  opacity?: number
}

export function TabularRow({ date, chip, badge, content, showTopBorder, borderLeftColor, opacity }: TabularRowProps) {
  const style: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: badge === undefined ? TABULAR_ROW_GRID : TABULAR_ROW_GRID_WITH_BADGE,
    gap: 12,
    fontSize: fontSize.sm,
    padding: '6px 0 6px 8px',
    borderTop: showTopBorder ? `1px solid ${color.surfaceMuted}` : undefined,
    borderLeft: borderLeftColor ? `3px solid ${borderLeftColor}` : '3px solid transparent',
    opacity: opacity ?? 1,
    alignItems: 'start',
  }
  return (
    <div data-testid="tabular-row" style={style}>
      <div style={{ color: color.textMuted, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
        {date}
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-start', minWidth: 0 }}>
        {chip}
      </div>
      {badge !== undefined && (
        <div data-testid="tabular-row-badge" style={{ display: 'flex', alignItems: 'flex-start', minWidth: 0 }}>
          {badge}
        </div>
      )}
      <div style={{ minWidth: 0 }}>
        {content}
      </div>
    </div>
  )
}
