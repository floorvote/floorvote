import { color, radius, fontSize, fontWeight } from '../styles/tokens'

export interface MemberNameCellProps {
  name: string
  email: string
  title?: string | null
  isSelf?: boolean
  /**
   * Hands the email's wrapping to a stylesheet: the link gets this class, loses
   * its inline `word-break`, and shows the full address in its tooltip. The
   * admin table uses it to cut a long address to one line at table width and
   * wrap it again in card mode, which an inline rule could not undo.
   */
  emailClassName?: string
}

// The shared name-cell body for both member surfaces: the admin Members table
// and the sidebar members popup. Order is always name → title → email.
//
// The email is a blue-link on both surfaces. The admin table used to render it
// as muted gray with four inline handlers toggling text-decoration; that was
// the only thing keeping the two cells from being identical, and .blue-link
// already does colour + hover underline in CSS.
//
// break-all lives on the email alone, never on the cell: an address has no
// break opportunities and must wrap inside a fixed-width column, but the same
// rule on the cell would also split the member's name mid-word.
//
// A member with no name (never set, or cleared) shows by email: the email link
// takes the name's place on the first line, and isn't repeated below.
export function MemberNameCell({ name, email, title, isSelf = false, emailClassName }: MemberNameCellProps) {
  const emailLink = (style: React.CSSProperties) => (
    <a
      href={`mailto:${email}`}
      className={emailClassName ? `blue-link ${emailClassName}` : 'blue-link'}
      title={emailClassName ? email : undefined}
      style={emailClassName ? style : { wordBreak: 'break-all', ...style }}
    >
      {email}
    </a>
  )
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {name
          ? <span style={{ fontWeight: isSelf ? fontWeight.bold : fontWeight.medium, color: color.textPrimary }}>{name}</span>
          : emailLink({ fontWeight: isSelf ? fontWeight.bold : fontWeight.medium, minWidth: 0 })}
        {isSelf && (
          <span style={{
            fontSize: fontSize.xs, fontWeight: fontWeight.bold, color: color.countChipText,
            background: color.countChipBg, borderRadius: radius.sm, padding: '1px 5px',
            letterSpacing: '0.05em', flexShrink: 0,
          }}>ME</span>
        )}
      </div>
      {title && (
        <div style={{ fontSize: fontSize.sm, color: color.textSlate500, marginTop: 1 }}>{title}</div>
      )}
      {name && emailLink({ fontSize: fontSize.sm, display: 'block' })}
    </>
  )
}
