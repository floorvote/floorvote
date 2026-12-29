import { useId, useState } from 'react'
import { CHIP_BASE, chipOutline } from '../lib/chipStyles'
import { color, fontSize, fontWeight, radius } from '../styles/tokens'
import { HoverTooltip } from './HoverTooltip'

/** What a past session chip explains on hover (#1331). */
export const PAST_SESSION_HINT = 'This bill is from a past session: its legislature has since started a newer one.'

interface SessionChipProps {
  /** The year or year range, or null where the bill has none. */
  session: string | null
  onClick?: () => void
  isActive?: boolean
  /**
   * The bill's session is past (#1331). The chip then reads "Past" beside the year and
   * explains itself. Past is a small pill of the card surface inside the gray chip. With no year it reads "Past" alone, as on a feed card.
   */
  past?: boolean
}

export function SessionChip({ session, onClick, isActive, past = false }: SessionChipProps) {
  const [hovered, setHovered] = useState(false)
  const hintId = useId()
  if (!session && !past) return null

  const chipStyle = {
    ...CHIP_BASE,
    minWidth: 0,
    // "Past" wraps under the year inside the chip when the column is too narrow for both on one line.
    flexWrap: 'wrap' as const,
    columnGap: 5,
    rowGap: 2,
    // A past chip keeps the normal fill; the Past pill sits nearer its right edge than the year sits to the left.
    ...(past ? { padding: session ? '3px 4px 3px 10px' : '3px 4px' } : {}),
  }

  const chip = (
    <span data-session-chip="" style={chipStyle}>
      {session && (
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
          {session}
        </span>
      )}
      {past && (
        // Past is a small rounded rect of the card surface inside the gray chip: no dashed or dotted line.
        <span
          data-past-pill=""
          style={{
            background: color.white, color: color.textSecondary, fontSize: fontSize.xs, fontWeight: fontWeight.medium,
            lineHeight: '15px', padding: '0 6px', borderRadius: radius.xs, whiteSpace: 'nowrap',
          }}
        >
          Past
        </span>
      )}
    </span>
  )

  if (!onClick) {
    // No click of its own. The chip sits inside a row link (the split pane) or a clickable card (the feed), so it
    // adds no button there: the explanation previews on hover, and a click still opens the row. "Past" is in the
    // link's own text, so a screen reader hears it with the row.
    return past ? <HoverTooltip text={PAST_SESSION_HINT}>{chip}</HoverTooltip> : chip
  }

  const button = (
    <button
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onClick() }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-describedby={past ? hintId : undefined}
      style={{
        background: 'none', border: 'none', padding: 0, cursor: 'pointer',
        display: 'inline-flex', maxWidth: '100%', minWidth: 0,
        borderRadius: CHIP_BASE.borderRadius,
        ...chipOutline(!!isActive, hovered, true),
      }}
    >
      {chip}
    </button>
  )
  // The chip already filters on click, so the explanation previews on hover and focus and the click stays its own.
  return past ? <HoverTooltip describe={{ id: hintId, interactive: true }} text={PAST_SESSION_HINT}>{button}</HoverTooltip> : button
}
