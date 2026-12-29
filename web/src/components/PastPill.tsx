import { color, fontSize, fontWeight, radius } from '../styles/tokens'

/**
 * The small "Past" label of a past session (#1331): a rounded rect of the card surface, no dashed or dotted line. The session
 * chip draws it inside its gray chip, and the Session menu draws it beside a past session's name (#1332).
 */
export function PastPill() {
  return (
    <span
      data-past-pill=""
      style={{
        background: color.white, color: color.textSecondary, fontSize: fontSize.xs, fontWeight: fontWeight.medium,
        lineHeight: '15px', padding: '0 6px', borderRadius: radius.xs, whiteSpace: 'nowrap',
      }}
    >
      Past
    </span>
  )
}
