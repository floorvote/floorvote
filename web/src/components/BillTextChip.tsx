import { safeDate } from '../lib/dates'
import { normalizeVersionNote } from '../lib/billText'
import { color, fontSize, fontWeight, radius } from '../styles/tokens'

type Props = {
  /** Another bill's number, for a version of a companion's text shown beside this bill's (#571). */
  billNumber?: string
  type: string | null | undefined
  date: string | null | undefined
  /** Whether this version is the one shown, for a chip in the Bill texts list. Left out, the chip isn't a toggle (the summary's "based on" chip). */
  selected?: boolean
  onClick?: () => void
  title?: string
}

export function BillTextChip({ billNumber, type, date, selected, onClick, title }: Props) {
  const label = normalizeVersionNote(type)
  // LegiScan also supplies this placeholder for undated document versions.
  // Keep the raw date for version ordering and leave calendar events alone.
  const safe = date === '1969-12-31' ? null : safeDate(date)
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={selected}
      style={{
        fontSize: fontSize.sm,
        padding: '3px 10px',
        borderRadius: radius.xl,
        border: '1px solid',
        cursor: onClick ? 'pointer' : 'default',
        background: selected ? color.linkBlue : color.white,
        color: selected ? color.textOnFill : color.textSlate,
        borderColor: selected ? color.linkBlue : color.borderStrong,
        fontFamily: 'inherit',
      }}
    >
      {billNumber && <span style={{ fontWeight: fontWeight.semibold, marginRight: 4 }}>{billNumber}</span>}
      {label}{safe && <span style={{ opacity: 0.7, marginLeft: 4 }}>{safe}</span>}
    </button>
  )
}
