import EditableTable, { type EditableColumn } from '../../components/EditableTable'
import { inviteProblems, parseInvitePaste, shouldInterceptInvitePaste, type InviteRow } from './inviteRows'

type Props = {
  rows: InviteRow[]
  onChange: (rows: InviteRow[]) => void
  /** Read-only, as in demo mode. */
  disabled?: boolean
}

const COLUMNS: EditableColumn<InviteRow>[] = [
  { key: 'name', header: 'Name', ariaLabel: n => `Invitee name, row ${n}`, trailingPlaceholder: 'Jane Doe' },
  { key: 'title', header: 'Title', ariaLabel: n => `Invitee title, row ${n}`, trailingPlaceholder: 'Policy Director' },
  { key: 'email', header: 'Email', ariaLabel: n => `Invitee email, row ${n}`, trailingPlaceholder: 'jane@example.org', width: '1.8fr' },
]

/** The invite form's table: Name, Title, and Email, sortable, with problems named on their row. */
export default function InviteTable({ rows, onChange, disabled }: Props) {
  return (
    <EditableTable<InviteRow>
      columns={COLUMNS}
      rows={rows}
      onChange={onChange}
      idPrefix="invite"
      itemLabel="invitee"
      parsePaste={parseInvitePaste}
      shouldInterceptPaste={shouldInterceptInvitePaste}
      rowProblems={inviteProblems}
      sortable
      disabled={disabled}
    />
  )
}
