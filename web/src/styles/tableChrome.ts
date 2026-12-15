import type { CSSProperties } from 'react'
import { color, radius } from './tokens'

/** The 1px line around a table and under its header row. */
export const TABLE_BORDER = `1px solid ${color.borderDefault}`

/** A table's outer frame: the Bills list, the tag table, and the members table share it. */
export const TABLE_FRAME: CSSProperties = {
  border: TABLE_BORDER,
  borderRadius: radius.lg,
}

/** A table's gray header row, with its line below. */
export const TABLE_HEADER_ROW: CSSProperties = {
  background: color.surfaceSubtle,
  borderBottom: TABLE_BORDER,
}
