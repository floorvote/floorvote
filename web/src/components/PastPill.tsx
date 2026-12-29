import { color, fontSize, fontWeight, radius } from '../styles/tokens'

/**
 * The small "Past" label of a past session (#1331): a rounded rect of the card surface, no dashed or dotted line. The session
 * chip draws it inside its gray chip, and the Session menu and sheet draw it (`menu`, with a border so it shows on a white or highlighted row) beside a past session's name (#1332).
 */
export function PastPill({ menu = false }: { menu?: boolean }) {
  return (
    <span
      data-past-pill=""
      style={{
        background: menu ? color.surfaceSubtle : color.white, ...(menu ? { border: `1px solid ${color.borderDefault}` } : {}), color: color.textSecondary, fontSize: fontSize.xs, fontWeight: fontWeight.medium,
        lineHeight: '15px', padding: '0 6px', borderRadius: radius.xs, whiteSpace: 'nowrap',
      }}
    >
      Past
    </span>
  )
}
