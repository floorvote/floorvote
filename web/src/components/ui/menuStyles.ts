import type { CSSProperties } from 'react'
import { color, radius, shadow, fontSize } from '../../styles/tokens'

/** The panel of a short pop-up menu, with the values the app's other short menus (the member role menu, the new-draft state menu) use: a white card with a hairline border. Matched to them, not imported by them. */
export const MENU_PANEL_STYLE: CSSProperties = {
  background: color.white, border: `1px solid ${color.borderDefault}`, borderRadius: radius.lg,
  boxShadow: shadow.md, minWidth: 140, padding: '4px 0', boxSizing: 'border-box',
}

/** One row of such a menu: a full-width left-aligned text button at the small chrome size. */
export const MENU_ITEM_STYLE: CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left', boxSizing: 'border-box',
  fontFamily: 'inherit', fontSize: fontSize.sm, padding: '6px 14px', border: 'none',
  background: 'none', color: color.textPrimary, cursor: 'pointer',
}
