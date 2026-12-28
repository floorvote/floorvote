import { CHIP_BASE } from '../lib/chipStyles'
import { color } from '../styles/tokens'

/**
 * The dashed "Past" mark a past session carries (#1331): beside a bill's session chip in the Bills list and on a feed
 * card, and on each past session in the Session menu. Dashed, unfilled, and inert, as DraftChip is: the dashed border
 * is the visual half and the word is the text half, so it means something without color or outline.
 * The border uses textSecondary, which clears the 3:1 non-text contrast floor where borderStrong does not.
 */
export function PastMark() {
  return (
    <span
      data-past-mark=""
      style={{
        ...CHIP_BASE,
        padding: '1px 6px',
        background: 'transparent',
        border: `1px dashed ${color.textSecondary}`,
        color: color.textSecondary,
        flexShrink: 0,
      }}
    >
      Past
    </span>
  )
}
