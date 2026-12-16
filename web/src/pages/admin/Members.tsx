import { useEffect, useState, useRef, Fragment } from 'react'
import { useSearchParams } from 'react-router-dom'
import { apiFetch, ApiError } from '../../lib/api'
import { parseInvitees } from '../../lib/parseInvitees'
import { useAuth } from '../../hooks/useAuth'
import { SettingsNav } from '../../components/SettingsNav'
import { InfoTooltip } from '../../components/InfoTooltip'
import { HoverTooltip } from '../../components/HoverTooltip'
import { HintText } from '../../components/HintText'
import { CARD } from '../../lib/cardStyle'
import { CARD_TITLE, FORM_LABEL, HELPER_TEXT } from '../../lib/textStyles'
import { relativeTime, absoluteTime } from '../../lib/time'
import { displayName, accountRoleChip, accountRoleLabel, ROLE_CHIP, ROLE_CHIP_X, sortRoles } from '../../lib/chipStyles'
import { SortHeader } from '../BillList/FilterPanel'
import { sortMembers, isPendingInvite, DEFAULT_MEMBER_SORT, type MemberSortColumn, type MemberSortDir } from './membersSort'
import { MemberNameCell } from '../../components/MemberNameCell'
import { usePageTitle } from '../../hooks/usePageTitle'
import { useDelayedReset } from '../../hooks/useDelayedReset'
import { useDemo } from '../../context/DemoContext'
import { color, radius, fontSize, fontWeight, shadow } from '../../styles/tokens'
import { primaryButtonColors } from '../../styles/primaryButton'
import { orgRolesLabel } from '../../lib/orgNoun'
import { MissingRequiredReason, useRequiredSubmit } from '../../components/RequiredField'
import { inlineEditCancelStyle, inlineEditSaveStyle } from '../../lib/inlineEditStyles'
import { MemberEmailEditor } from '../../components/MemberEmailEditor'
import { emailChangedLabel, memberEmailChangeLabel, type EmailChangeStepFields } from '../../lib/emailChangedLabel'
import { emailChangeReducer, IDLE as EMAIL_CHANGE_IDLE, type EmailChangeAction, type EmailChangeState } from '../../lib/emailChangeState'
import { EmailChangePill } from '../../components/EmailChangePill'

type Role = { id: string; name: string }

type Member = {
  id: string
  email: string
  name: string
  role: 'admin' | 'member' | 'owner'
  title: string | null
  createdAt: string
  lastActive: string
  deactivatedAt: string | null
  hasLoggedIn: boolean
  invitedBy: { id: string; name: string | null; email: string } | null
  roles: Role[]
  canVote: boolean
  voteCount: number
  loginTrouble?: boolean
  /** Set when this pending invite's latest invite or sign-in email bounced. */
  emailBounce?: { reason: string | null } | null
}

// The count line: members and pending invites, counted apart the way the
// sidebar's member count does; deactivated members are in neither.
// PROTOTYPE (members table width, throwaway): ?variant=A current, B compact headers + cards when narrow, C fewer columns.
const PROTO_VARIANTS = [['A', 'Today'], ['B', 'Wider page, sentence case'], ['C', 'Fewer columns'], ['D', 'One arrow in the padding'], ['E', 'One arrow + fewer columns'], ['F', 'Proposed: Bills chrome, one arrow, fewer columns']] as const
const COMPACT_HEADER_CELL: React.CSSProperties = {
  padding: '8px 12px', color: color.textSecondary, fontSize: fontSize.sm, fontWeight: fontWeight.semibold, whiteSpace: 'nowrap',
}
const PROTO_CSS = `
.proto-compact .members-table-wrap { container-type: inline-size; }
.proto-compact .members-name-cell { min-width: 200px; }
.proto-compact .members-name-cell a[href^="mailto"] { display: block; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; word-break: normal !important; }
.proto-sort-arrow { opacity: 0; }
.proto-sort-arrow[data-active="true"] { opacity: 1; }
button:hover > .proto-sort-arrow, button:focus-visible > .proto-sort-arrow { opacity: 0.4; }
button:hover > .proto-sort-arrow[data-active="true"] { opacity: 1; }
.proto-sort-bar { display: none; }
.proto-compact .members-table-cq, .proto-f .members-table-cq { container-type: inline-size; }
.proto-f .members-table-wrap { container-type: normal !important; }
.proto-c .proto-sort-bar { display: flex; }
.proto-f .members-table-wrap { border: 1px solid var(--fv-border-default); border-radius: 10px; overflow: hidden !important; margin: 0 !important; padding: 0 !important; }
.proto-f .members-table thead tr { background: var(--fv-surface-subtle); border-bottom: 1px solid var(--fv-border-default) !important; }
.proto-f .members-table tbody tr:last-child { border-bottom: none !important; }
@container (max-width: 919px) {
  .proto-b .proto-sort-bar { display: flex; }
  .proto-b .members-table, .proto-b .members-table tbody, .proto-b .members-table tr, .proto-b .members-table td { display: block !important; width: 100% !important; }
  .proto-b .members-table thead { display: none !important; }
  .proto-b .members-table tr { border: 1px solid var(--fv-border-default) !important; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; }
  .proto-b .members-table td { display: flex !important; justify-content: space-between; align-items: center; gap: 12px; padding: 4px 0 !important; border: none !important; text-align: left !important; }
  .proto-b .members-table td[data-label]::before { content: attr(data-label); font-weight: 600; color: var(--fv-text-secondary); font-size: 12px; flex-shrink: 0; }
  .proto-b .members-table td.members-name-cell { display: block !important; padding: 0 0 8px !important; margin-bottom: 6px; border-bottom: 1px solid var(--fv-surface-muted) !important; }
  .proto-b .members-name-cell a[href^="mailto"] { max-width: none; }
}
@container (max-width: 699px) {
  .proto-c .proto-sort-bar { display: flex; }
.proto-f .members-table-wrap { border: 1px solid var(--fv-border-default); border-radius: 10px; overflow: hidden !important; margin: 0 !important; padding: 0 !important; }
.proto-f .members-table thead tr { background: var(--fv-surface-subtle); border-bottom: 1px solid var(--fv-border-default) !important; }
.proto-f .members-table tbody tr:last-child { border-bottom: none !important; }
  .proto-c .members-table, .proto-c .members-table tbody, .proto-c .members-table tr, .proto-c .members-table td { display: block !important; width: 100% !important; }
  .proto-c .members-table thead { display: none !important; }
  .proto-c .members-table tr { border: 1px solid var(--fv-border-default) !important; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; }
  .proto-c .members-table td { display: flex !important; justify-content: space-between; align-items: center; gap: 12px; padding: 4px 0 !important; border: none !important; text-align: left !important; }
  .proto-c .members-table td[data-label]::before { content: attr(data-label); font-weight: 600; color: var(--fv-text-secondary); font-size: 12px; flex-shrink: 0; }
  .proto-c .members-table td.members-name-cell { display: block !important; padding: 0 0 8px !important; margin-bottom: 6px; border-bottom: 1px solid var(--fv-surface-muted) !important; }
  .proto-c .members-name-cell a[href^="mailto"] { max-width: none; }
}
@container (max-width: 759px) {
  .proto-f .members-table-wrap { border: none; border-radius: 0; overflow: visible !important; }
  .proto-f .proto-sort-bar { display: flex; }
  .proto-f .members-table, .proto-f .members-table tbody, .proto-f .members-table tr, .proto-f .members-table td { display: block !important; width: 100% !important; }
  .proto-f .members-table thead { display: none !important; }
  .proto-f .members-table tr { border: 1px solid var(--fv-border-default) !important; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; }
  .proto-f .members-table td { display: flex !important; justify-content: space-between; align-items: center; gap: 12px; padding: 4px 0 !important; border: none !important; text-align: left !important; }
  .proto-f .members-table td[data-label]::before { content: attr(data-label); font-weight: 600; color: var(--fv-text-secondary); font-size: 12px; flex-shrink: 0; }
  .proto-f .members-table td.members-name-cell { display: block !important; padding: 0 0 8px !important; margin-bottom: 6px; border-bottom: 1px solid var(--fv-surface-muted) !important; }
  .proto-f .members-name-cell a[href^="mailto"] { max-width: none; }
}
`
function PrototypeSwitcher({ current }: { current: string }) {
  const [, setParams] = useSearchParams()
  const i = PROTO_VARIANTS.findIndex(v => v[0] === current)
  const go = (d: number) => {
    const next = PROTO_VARIANTS[(i + d + PROTO_VARIANTS.length) % PROTO_VARIANTS.length][0]
    setParams(prev => { const n = new URLSearchParams(prev); n.set('variant', next); return n }, { replace: true })
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable]')) return
      if (e.key === 'ArrowLeft') go(-1)
      if (e.key === 'ArrowRight') go(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  if (!import.meta.env.DEV) return null
  const btn: React.CSSProperties = { background: 'none', border: 'none', color: color.textOnFill, fontSize: fontSize.lg, cursor: 'pointer', padding: '0 8px' }
  return (
    <div data-proto-switcher style={{ position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 9999, background: color.textPrimary, color: color.textOnFill, borderRadius: radius.pill, padding: '6px 10px', display: 'flex', alignItems: 'center', gap: 6, boxShadow: shadow.md, fontSize: fontSize.sm }}>
      <button style={btn} onClick={() => go(-1)} aria-label="Previous variant">←</button>
      <span>{PROTO_VARIANTS[i]?.[0]} ({PROTO_VARIANTS[i]?.[1]})</span>
      <button style={btn} onClick={() => go(1)} aria-label="Next variant">→</button>
    </div>
  )
}

// Every header cell of the members table, sortable or not, matching SortHeader's button text.
const HEADER_CELL: React.CSSProperties = {
  padding: '8px 12px',
  color: color.textMuted,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  fontSize: fontSize.sm,
  fontWeight: fontWeight.semibold,
}

function memberCountLine(all: Member[]): string {
  const active = all.filter(m => !m.deactivatedAt)
  const pending = active.filter(isPendingInvite).length
  const joined = active.length - pending
  const line = `${joined} ${joined === 1 ? 'member' : 'members'}`
  return pending === 0 ? line : `${line}, ${pending} pending ${pending === 1 ? 'invite' : 'invites'}`
}

interface AuthEvent extends EmailChangeStepFields {
  id: string
  event: string
  linkType: string | null
  provider: string | null
  ipCountry: string | null
  createdAt: string
  messageId?: string | null
}

interface DeliveryEntry {
  status: string
  isSpam: boolean
  errorCause?: string
  datetime?: string
}

interface AuthEventsResponse {
  events: AuthEvent[]
  suppression: { suppressed: boolean | null; reason?: string; createdAt?: string }
  delivery: Record<string, DeliveryEntry>
}

type UnknownAttempt = { id: string; email: string; ipCountry: string | null; userAgent: string | null; createdAt: string }

function authEventLabel(event: AuthEvent, memberId: string): string {
  const step = memberEmailChangeLabel(event, memberId)
  if (step) return step
  switch (event.event) {
    case 'link_requested':
      return event.linkType === 'invite' ? 'Invite sent' : 'Login link requested'
    case 'email_sent':
      return event.linkType === 'invite' ? 'Invite email sent' : 'Email sent'
    case 'email_bounced':
      return 'Email bounced'
    case 'email_send_failed':
      return event.reason ? `Email send failed (${event.reason})` : 'Email send failed'
    case 'verify_success':
      return 'Signed in'
    case 'verify_failed':
      return event.reason ? `Link failed (${event.reason})` : 'Link failed'
    case 'logout':
      return 'Logged out'
    case 'rate_limited':
      return 'Rate-limited (too many active links)'
    case 'email_delivered':
      return 'Email delivered'
    case 'email_complained':
      return 'Spam complaint'
    case 'email_changed':
      return emailChangedLabel(event)
    default:
      return event.event
  }
}

function deliveryPillStyle(variant: 'spam' | 'bounced' | 'delivered' | 'neutral'): React.CSSProperties {
  const base: React.CSSProperties = {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
    padding: '1px 6px',
    borderRadius: radius.sm,
    marginLeft: 6,
    display: 'inline-block',
    whiteSpace: 'nowrap',
  }
  if (variant === 'spam') return { ...base, background: color.bgWarnSoft, color: color.textAmberDark }
  if (variant === 'bounced') return { ...base, background: color.bgDangerSoft, color: color.textDanger }
  if (variant === 'delivered') return { ...base, background: color.bgSuccess, color: color.textSuccess }
  return { ...base, background: color.surfaceMuted, color: color.textSlate500 }
}

function DeliveryPill({ entry }: { entry: DeliveryEntry }): React.ReactElement<any> | null {
  if (entry.isSpam) {
    return <span style={deliveryPillStyle('spam')}>spam folder</span>
  }
  const statusLower = entry.status.toLowerCase()
  if (statusLower.includes('fail') || statusLower.includes('bounce') || entry.errorCause) {
    const label = 'bounced' + (entry.errorCause ? ` (${entry.errorCause})` : '')
    return <span style={deliveryPillStyle('bounced')}>{label}</span>
  }
  if (entry.status === 'delivered') {
    return <span style={deliveryPillStyle('delivered')}>delivered</span>
  }
  return <span style={deliveryPillStyle('neutral')}>{entry.status}</span>
}

// How long the count line's copy feedback stays up before clearing itself.
const COPIED_FEEDBACK_MS = 2000
const COPY_ERROR_FEEDBACK_MS = 4000

// Emails the copy button writes: shown members who aren't deactivated
// (invitees who never logged in are included), each address once, compared
// case-insensitively, in the order given.
// `"Name" <address>`, or the bare address when there's no name. The name is
// always quoted so commas and periods in it can't split or break the
// recipient when pasted into a mail client's To/CC/BCC field.
function formatRecipient(m: Member, email: string): string {
  const name = (m.name ?? '').replace(/[\r\n]+/g, ' ').trim()
  if (!name) return email
  return `"${name.replace(/[\\"]/g, '\\$&')}" <${email}>`
}

function uniqueActiveRecipients(shown: Member[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of shown) {
    if (m.deactivatedAt) continue
    const email = m.email.trim()
    const key = email.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(formatRecipient(m, email))
  }
  return out
}

export function Members() {
  usePageTitle('Members')
  const { user } = useAuth()
  const { demoLocked } = useDemo()
  const isOwner = user?.role === 'owner'
  // The members card is the clamp boundary for the actions-menu hover bubbles.
  const cardRef = useRef<HTMLDivElement>(null)
  // Trigger buttons for each row's "Add role" / "···" popups, keyed by member
  // id — used to return focus to the trigger when its popup closes via
  // Escape (mirrors Picker.tsx's focusTrigger()).
  const roleTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const actionsTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  // The two popups themselves, so the focus-on-open effects below can find
  // their first menu item without querying the whole document.
  const roleDropdownPanelRef = useRef<HTMLDivElement>(null)
  const actionsMenuPanelRef = useRef<HTMLDivElement>(null)

  // Invite form state
  const [inviteText, setInviteText] = useState('')
  const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member')
  const [inviteLoading, setInviteLoading] = useState(false)
  const [inviteError, setInviteError] = useState<string | null>(null)
  type BulkResult = { email: string; status: 'invited' | 'exists' | 'duplicate' | 'invalid' | 'bounced'; userId?: string }
  // `bounced` is optional: an older API leaves it out.
  type BulkSummary = { invited: number; exists: number; duplicate: number; invalid: number; bounced?: number }
  const [inviteResult, setInviteResult] = useState<{ summary: BulkSummary; results: BulkResult[] } | null>(null)

  // Members list state
  const [members, setMembers] = useState<Member[]>([])
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  // ?search= pre-fills the box: the bounced-invite email links here with the
  // address when exactly one bounced, so the admin lands on that row.
  const [searchParams] = useSearchParams()
  const protoVariant = (['A', 'B', 'C', 'D', 'E', 'F'] as const).find(v => v === searchParams.get('variant')) ?? 'F'
  const H = protoVariant === 'A' || protoVariant === 'D' || protoVariant === 'E' || protoVariant === 'F' ? HEADER_CELL : COMPACT_HEADER_CELL
  const fewer = protoVariant === 'C' || protoVariant === 'E' || protoVariant === 'F'
  // Held in state, not the URL or settings: it resets when the admin leaves the page.
  const [sort, setSort] = useState<{ col: MemberSortColumn; dir: MemberSortDir }>(DEFAULT_MEMBER_SORT)
  const [memberSearch, setMemberSearch] = useState(() => searchParams.get('search') ?? '')
  const [troubleFilter, setTroubleFilter] = useState(false)
  // Feedback for the count line's "Copy N emails" button.
  const [copyEmailsStatus, setCopyEmailsStatus] = useState<'copied' | 'error' | null>(null)
  const copyEmailsTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Bumped on every click and on unmount; a clipboard write that settles
  // after a newer click, or after the page is gone, sees a different value
  // and leaves the feedback alone.
  const copyEmailsRequest = useRef(0)
  useEffect(() => () => {
    copyEmailsRequest.current++
    if (copyEmailsTimer.current) clearTimeout(copyEmailsTimer.current)
  }, [])

  // Role management state
  const [orgRoles, setOrgRoles] = useState<Role[]>([])
  const [newRoleName, setNewRoleName] = useState('')
  const [addingRole, setAddingRole] = useState(false)
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null)
  const [editingRoleName, setEditingRoleName] = useState('')
  // A blank rename is gated (RequiredField.tsx): Save looks disabled and
  // explains itself on hover, focus, click, or Enter, and the editor stays open
  // rather than closing and silently putting the old name back. Opening and
  // cancelling reset the gate, since Save unmounts without a leave or blur.
  const roleRenameGate = useRequiredSubmit({ missingRequired: !editingRoleName.trim() })
  const [openRoleDropdown, setOpenRoleDropdown] = useState<string | null>(null)
  const [dropdownAnchor, setDropdownAnchor] = useState<{ top: number; left: number; openUp: boolean } | null>(null)
  const [rolesLabel, setRolesLabel] = useState('Team roles')

  // Actions dropdown state
  const [openActionsMenu, setOpenActionsMenu] = useState<string | null>(null)
  const [actionsAnchor, setActionsAnchor] = useState<{ top: number; left: number; openUp: boolean } | null>(null)

  // Login activity panel state
  const [activityMember, setActivityMember] = useState<Member | null>(null)
  const [activityData, setActivityData] = useState<AuthEventsResponse | null>(null)
  const [activityLoading, setActivityLoading] = useState(false)
  const [activityError, setActivityError] = useState<string | null>(null)

  // Unknown login attempts panel state
  const [unknownAttempts, setUnknownAttempts] = useState<UnknownAttempt[]>([])
  const [unknownOpen, setUnknownOpen] = useState(false)
  const [unknownLoading, setUnknownLoading] = useState(false)

  // Toast state
  const [toast, setToast] = useState<string | null>(null)
  const later = useDelayedReset()

  // Where each member's email change stands, shown as a pill in their row
  // (lib/emailChangeState), editing included: the address is edited in the row.
  const [emailChanges, setEmailChanges] = useState<Record<string, EmailChangeState>>({})
  const resendButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  function dispatchEmailChange(id: string, action: EmailChangeAction) {
    setEmailChanges(prev => ({ ...prev, [id]: emailChangeReducer(prev[id] ?? EMAIL_CHANGE_IDLE, action) }))
  }

  // Owner-only account-deletion policy toggle
  const [accountDeletionEnabled, setAccountDeletionEnabled] = useState(false)
  const [deletionPolicySaving, setDeletionPolicySaving] = useState(false)

  useEffect(() => {
    Promise.all([
      apiFetch<Member[]>('/admin/members'),
      apiFetch<Role[]>('/admin/roles'),
      apiFetch<{ org_noun?: string; accountDeletionEnabled?: boolean }>('/admin/config'),
    ])
      .then(([memberData, roleData, configData]) => {
        setMembers(memberData)
        setOrgRoles(roleData)
        const noun = configData.org_noun ?? 'team'
        setRolesLabel(orgRolesLabel(noun))
        setAccountDeletionEnabled(configData.accountDeletionEnabled ?? false)
      })
      .catch(() => setListError('Failed to load members.'))
      .finally(() => setListLoading(false))
  }, [])

  // Move focus to the first item as soon as a popup opens, regardless of
  // whether it was opened by mouse or keyboard — mirrors Picker.tsx's
  // focus-on-open effect so arrow keys work immediately.
  useEffect(() => {
    if (!openRoleDropdown) return
    roleDropdownPanelRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [openRoleDropdown])

  useEffect(() => {
    if (!openActionsMenu) return
    actionsMenuPanelRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus()
  }, [openActionsMenu])

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault()
    setInviteLoading(true)
    setInviteError(null)
    setInviteResult(null)

    const parsed = parseInvitees(inviteText)
    if (parsed.length === 0) {
      setInviteError('Enter at least one email address.')
      setInviteLoading(false)
      return
    }

    try {
      const res = await apiFetch<{ summary: BulkSummary; results: BulkResult[] }>(
        '/admin/members/bulk-invite',
        {
          method: 'POST',
          body: JSON.stringify({
            role: inviteRole,
            invitees: parsed.map(p => ({ name: p.name, email: p.email })),
          }),
        },
      )
      setInviteResult(res)
      if (res.summary.invited > 0) {
        setInviteText('')
        setInviteRole('member')
        // Refresh the list, but don't let a refresh failure mask the success summary.
        try {
          const updated = await apiFetch<Member[]>('/admin/members')
          setMembers(updated)
        } catch {
          /* invites were created; the stale list refreshes on next load */
        }
      }
    } catch (err) {
      setInviteError(err instanceof ApiError ? err.message : 'Failed to send invites.')
    } finally {
      setInviteLoading(false)
    }
  }

  async function handleRoleChange(member: Member, newRole: 'member' | 'admin' | 'owner') {
    const isSelf = member.id === user?.id
    if (isSelf && (newRole === 'member' || (newRole === 'admin' && member.role === 'owner'))) {
      const action = newRole === 'member' ? 'Demote yourself to Member' : 'Demote yourself to Admin'
      if (!window.confirm(`${action}?\n\nYou may lose access to some features immediately.`)) return
    }
    try {
      await apiFetch(`/admin/members/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: newRole }),
      })
      if (isSelf && newRole === 'member') {
        window.location.href = '/'
        return
      }
      setMembers((prev) =>
        prev.map((m) => (m.id === member.id ? { ...m, role: newRole } : m)),
      )
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to update role.')
    }
  }

  async function handleDeactivateToggle(member: Member) {
    const isSelf = member.id === user?.id
    const deactivated = !member.deactivatedAt
    if (isSelf && deactivated) {
      if (!window.confirm('Deactivate your own account?\n\nYou will be logged out immediately. An admin can reactivate your account later.')) return
    }
    try {
      await apiFetch(`/admin/members/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ deactivated }),
      })
      if (isSelf && deactivated) {
        window.location.href = '/'
        return
      }
      setMembers((prev) =>
        prev.map((m) =>
          m.id === member.id
            ? { ...m, deactivatedAt: deactivated ? new Date().toISOString() : null }
            : m,
        ),
      )
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to update status.')
    }
  }

  async function handleCanVoteToggle(member: Member) {
    const canVote = !member.canVote
    if (!canVote && member.voteCount > 0) {
      const plural = member.voteCount === 1 ? 'vote' : 'votes'
      const name = displayName(member)
      const confirmed = window.confirm(
        `${name} has cast ${member.voteCount} ${plural}. Their votes will be removed from tallies if you uncheck "Can vote" but will be re-added if you recheck it.\n\nUncheck "Can vote" for ${name}?`
      )
      if (!confirmed) return
    }
    try {
      await apiFetch(`/admin/members/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ canVote }),
      })
      setMembers((prev) =>
        prev.map((m) =>
          m.id === member.id ? { ...m, canVote } : m,
        ),
      )
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to update voting status.')
    }
  }

  async function handleDelete(member: Member) {
    if (!window.confirm(
      `Delete ${displayName(member)}?\n\nThis permanently removes their account, votes, comments, notes, and activity. This cannot be undone.`
    )) return
    try {
      await apiFetch(`/admin/members/${member.id}`, { method: 'DELETE' })
      setMembers((prev) => prev.filter((m) => m.id !== member.id))
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to delete member.')
    }
  }

  async function handleDeletionPolicyToggle() {
    if (demoLocked || deletionPolicySaving || !isOwner) return
    const next = !accountDeletionEnabled
    setAccountDeletionEnabled(next)
    setDeletionPolicySaving(true)
    try {
      await apiFetch('/admin/deletion-policy', {
        method: 'PUT',
        body: JSON.stringify({ enabled: next }),
      })
    } catch (err) {
      setAccountDeletionEnabled(!next)
      alert(err instanceof ApiError ? err.message : 'Failed to update account-deletion setting.')
    } finally {
      setDeletionPolicySaving(false)
    }
  }

  async function handleResendInvite(member: Member) {
    try {
      await apiFetch(`/admin/members/${member.id}/resend-invite`, { method: 'POST' })
      alert(`Invite resent to ${member.email}.`)
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to resend invite.')
    }
  }

  const addRoleGate = useRequiredSubmit({ missingRequired: !newRoleName.trim(), blocked: addingRole || demoLocked })

  async function handleAddRole() {
    const name = newRoleName.trim()
    if (!name || addingRole || demoLocked) return
    setAddingRole(true)
    try {
      const created = await apiFetch<Role>('/admin/roles', {
        method: 'POST',
        body: JSON.stringify({ name }),
      })
      setOrgRoles(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)))
      setNewRoleName('')
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to create role.')
    } finally {
      setAddingRole(false)
    }
  }

  function cancelRoleRename() {
    setEditingRoleId(null)
    roleRenameGate.reset()
  }

  async function handleRenameRole(roleId: string, newName: string) {
    const name = newName.trim()
    const original = orgRoles.find(r => r.id === roleId)?.name
    setEditingRoleId(null)
    if (name === original) return
    try {
      const updated = await apiFetch<Role>(`/admin/roles/${roleId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      })
      setOrgRoles(prev =>
        prev.map(r => r.id === roleId ? updated : r).sort((a, b) => a.name.localeCompare(b.name))
      )
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to rename role.')
    }
  }

  async function handleDeleteRole(roleId: string) {
    if (!window.confirm('Delete this role? It will be removed from all members.')) return
    try {
      await apiFetch(`/admin/roles/${roleId}`, { method: 'DELETE' })
      setOrgRoles(prev => prev.filter(r => r.id !== roleId))
      setMembers(prev => prev.map(m => ({ ...m, roles: m.roles.filter(r => r.id !== roleId) })))
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to delete role.')
    }
  }

  async function openActivity(member: Member) {
    setActivityMember(member)
    setActivityData(null)
    setActivityError(null)
    setActivityLoading(true)
    try {
      const data = await apiFetch<AuthEventsResponse>(`/admin/members/${member.id}/auth-events`)
      setActivityData(data)
    } catch (err) {
      setActivityError(err instanceof ApiError ? err.message : 'Failed to load login activity.')
    } finally {
      setActivityLoading(false)
    }
  }

  async function loadUnknownAttempts() {
    setUnknownLoading(true)
    try {
      const data = await apiFetch<{ attempts: UnknownAttempt[] }>('/admin/unknown-login-attempts')
      setUnknownAttempts(data.attempts)
    } catch { /* silent */ }
    setUnknownLoading(false)
  }

  async function resendLogin(member: Member) {
    // Use the authenticated admin endpoint, NOT the public POST /auth/magic-link:
    // that public route is Turnstile-gated, and an admin has no widget to produce a
    // token, so a tokenless POST 403s ("Verification required.") on any tenant with
    // TURNSTILE_SECRET_KEY set. The admin is already authenticated here.
    try {
      await apiFetch(`/admin/members/${member.id}/resend-login`, { method: 'POST' })
      setToast(`Login link sent to ${member.email}.`)
      later('toast', () => setToast(null), 4000)
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to send login link.')
    }
  }

  function handleEmailChanged(member: Member, email: string, pending: boolean) {
    if (pending) {
      // An active member's address changes only when they confirm it from the new one.
      dispatchEmailChange(member.id, { type: 'sent', to: email, announce: `Link sent to ${email}. The address changes once they confirm it.` })
      setToast(`Confirmation sent to ${email}. The change takes effect once it is confirmed.`)
      later('toast', () => setToast(null), 4000)
      requestAnimationFrame(() => resendButtonRefs.current[member.id]?.focus())
      return
    }
    // The new invite is now the latest email, with no outcome yet, so the
    // row is a plain pending invite again (as the next members fetch says).
    setMembers(prev => prev.map(m => (m.id === member.id ? { ...m, email, emailBounce: null } : m)))
    dispatchEmailChange(member.id, { type: 'confirmed', email })
    setToast(`New invite sent to ${email}.`)
    later('toast', () => setToast(null), 4000)
    actionsTriggerRefs.current[member.id]?.focus()
  }

  async function handleResendEmailChange(member: Member, to: string) {
    dispatchEmailChange(member.id, { type: 'resend' })
    try {
      await apiFetch(`/admin/members/${member.id}/change-email`, { method: 'POST', body: JSON.stringify({ email: to }) })
      dispatchEmailChange(member.id, { type: 'resent', announce: `Link sent again to ${to}.` })
    } catch (err) {
      dispatchEmailChange(member.id, {
        type: 'resendFailed',
        message: err instanceof ApiError ? err.message : "Couldn't send the link again. Try again.",
      })
    }
    // The button was disabled while sending, which drops focus.
    requestAnimationFrame(() => resendButtonRefs.current[member.id]?.focus())
  }

  function handleCancelEmailChange(member: Member) {
    dispatchEmailChange(member.id, { type: 'cancel' })
    actionsTriggerRefs.current[member.id]?.focus()
  }

  // A members fetch that already shows the new address means they confirmed it.
  useEffect(() => {
    for (const m of members) {
      const state = emailChanges[m.id]
      if (state?.kind === 'pending' && state.to.toLowerCase() === m.email.toLowerCase()) {
        dispatchEmailChange(m.id, { type: 'confirmed', email: m.email })
      }
    }
  }, [members, emailChanges])

  async function handleSetMemberRoles(memberId: string, roleIds: string[]) {
    try {
      await apiFetch(`/admin/members/${memberId}/roles`, {
        method: 'PUT',
        body: JSON.stringify({ roleIds }),
      })
      const roleMap = new Map(orgRoles.map(r => [r.id, r]))
      setMembers(prev => prev.map(m =>
        m.id === memberId
          ? { ...m, roles: roleIds.map(id => roleMap.get(id)!).filter(Boolean) }
          : m
      ))
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to update roles.')
    }
  }

  function memberMatchesFilters(m: Member): boolean {
    if (troubleFilter && !m.loginTrouble) return false
    const q = memberSearch.trim().toLowerCase()
    if (!q) return true
    // Name, email, any Role name, or the permission label as displayed. An
    // Owner is an Admin with extra powers, so Owners also match queries inside
    // "admin"; "owner" still matches only Owners. Title deliberately never
    // matches, to keep Role searches from pulling in Members outside the Role.
    const fields = [displayName(m), m.email, accountRoleLabel(m.role), ...m.roles.map(r => r.name)]
    if (fields.some(f => f.toLowerCase().includes(q))) return true
    return m.role === 'owner' && accountRoleLabel('admin').toLowerCase().includes(q)
  }

  type MenuItem = { kind: 'action'; label: string; danger?: boolean; disabled?: boolean; onClick: () => void; tooltip?: string; warn?: boolean }

  function buildMenuItems(member: Member): MenuItem[] {
    const isSelf = member.id === user?.id
    if (isSelf) return []
    const isDeactivated = !!member.deactivatedAt
    const currentUserIsOwner = user?.role === 'owner'
    const ownerCount = members.filter(m => m.role === 'owner' && !m.deactivatedAt).length
    const isLastOwner = member.role === 'owner' && ownerCount <= 1
    const canManageThisMember = currentUserIsOwner || member.role !== 'owner'
    const close = () => { setOpenActionsMenu(null); setActionsAnchor(null) }

    const items: MenuItem[] = []

    items.push({
      kind: 'action',
      label: 'Login activity',
      warn: member.loginTrouble,
      onClick: () => { close(); openActivity(member) },
    })

    if (!isSelf && isPendingInvite(member)) {
      items.push({ kind: 'action', label: 'Resend invite', disabled: demoLocked, onClick: () => { close(); handleResendInvite(member) } })
      // Only an Owner may change a pending Owner's address (the server refuses it too).
      if (canManageThisMember) {
        items.push({ kind: 'action', label: 'Change email…', disabled: demoLocked, onClick: () => { close(); dispatchEmailChange(member.id, { type: 'open', value: member.email }) } })
      }
    }

    // An active member's change is asked for, and confirmed from the new
    // address. Owners may ask for anyone and admins for Standard members (the
    // server refuses the rest, and every superadmin account).
    if (!isSelf && !isDeactivated && !isPendingInvite(member) && (currentUserIsOwner || member.role === 'member')) {
      items.push({ kind: 'action', label: 'Change email…', disabled: demoLocked, onClick: () => { close(); dispatchEmailChange(member.id, { type: 'open', value: member.email }) } })
    }

    if (!isSelf && member.hasLoggedIn && !isDeactivated) {
      items.push({ kind: 'action', label: 'Resend login link', disabled: demoLocked, onClick: () => { close(); resendLogin(member) } })
    }

    if (isDeactivated) {
      if (canManageThisMember) {
        items.push({ kind: 'action', label: 'Reactivate', disabled: demoLocked, onClick: () => { close(); handleDeactivateToggle(member) } })
      }
    } else {
      if (member.role === 'owner') {
        if (currentUserIsOwner && !isLastOwner) {
          items.push({ kind: 'action', label: 'Demote to Admin', disabled: demoLocked, onClick: () => { close(); handleRoleChange(member, 'admin') } })
        }
      } else if (member.role === 'admin') {
        items.push({ kind: 'action', label: 'Demote to Member', disabled: demoLocked, onClick: () => { close(); handleRoleChange(member, 'member') } })
        if (currentUserIsOwner) {
          items.push({ kind: 'action', label: 'Promote to Owner', disabled: demoLocked, onClick: () => { close(); handleRoleChange(member, 'owner') } })
        }
      } else {
        if (!isSelf) items.push({ kind: 'action', label: 'Promote to Admin', disabled: demoLocked, onClick: () => { close(); handleRoleChange(member, 'admin') } })
      }
      if (canManageThisMember && !(isSelf && isLastOwner)) {
        items.push({
          kind: 'action',
          label: 'Deactivate',
          danger: true,
          disabled: demoLocked,
          onClick: () => { close(); handleDeactivateToggle(member) },
          tooltip: 'The account is logged out immediately and its activity (votes, comments, and notes) is hidden. An admin can reactivate it later.',
        })
      }
    }

    if (canManageThisMember && !isLastOwner && accountDeletionEnabled) {
      items.push({
        kind: 'action',
        label: 'Permanently delete',
        danger: true,
        disabled: demoLocked,
        onClick: () => { close(); handleDelete(member) },
        tooltip: 'Permanently removes the account and all its activity (votes, comments, and notes). This cannot be undone.',
      })
    }

    return items
  }

  const inputStyle: React.CSSProperties = {
    width: '100%',
    fontSize: fontSize.sm,
    padding: '8px 10px',
    border: `1px solid ${color.borderDefault}`,
    borderRadius: radius.md,
    boxSizing: 'border-box',
    fontFamily: 'inherit',
  }
  const btnPrimary: React.CSSProperties = {
    ...primaryButtonColors(false),
    border: 'none',
    borderRadius: radius.md,
    padding: '8px 20px',
    cursor: 'pointer',
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  }
  const btnSmall: React.CSSProperties = {
    fontSize: fontSize.sm,
    padding: '4px 10px',
    borderRadius: radius.sm,
    border: `1px solid ${color.borderDefault}`,
    background: color.white,
    cursor: 'pointer',
    color: color.textSlate,
  }
  const chipAddRole: React.CSSProperties = {
    fontSize: fontSize.xs, fontWeight: fontWeight.medium, color: color.tagTextBlue,
    background: 'transparent', border: `1.5px dashed ${color.borderBlueDash}`,
    borderRadius: radius.pill, padding: '2px 9px',
    display: 'inline-flex', alignItems: 'center',
    whiteSpace: 'nowrap', cursor: 'pointer',
  }
  // The members currently shown in the table, in table order: filtered by
  // search and the login-trouble toggle, then sorted.
  const filtering = memberSearch.trim() !== '' || troubleFilter
  // A click on the sorted column reverses it. A click on another column sorts by
  // it in its own first-click direction.
  function handleSort(col: MemberSortColumn) {
    setSort(prev => prev.col === col
      ? { col, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      : { col, dir: 'asc' })
  }
  function ariaSort(col: MemberSortColumn): 'ascending' | 'descending' | undefined {
    return sort.col === col ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined
  }
  function sortHeader(col: MemberSortColumn, label: string) {
    return <SortHeader col={col} label={label} current={sort.col} dir={sort.dir} onSort={handleSort} naturalDir="asc" compact={protoVariant === 'B' || protoVariant === 'C'} padArrow={protoVariant === 'D' || protoVariant === 'E' || protoVariant === 'F' ? true : protoVariant === 'A' ? false : undefined} />
  }
  // The signed-in user is pinned to the top only in the default sort and only
  // in the unfiltered list: a search for someone else must not staple self on top.
  const shownMembers = sortMembers(
    members.filter(memberMatchesFilters),
    sort.col,
    sort.dir,
    filtering ? null : user?.id ?? null,
  )
  const copyableEmails = uniqueActiveRecipients(shownMembers)

  async function handleCopyEmails() {
    if (copyableEmails.length === 0) return
    const request = ++copyEmailsRequest.current
    if (copyEmailsTimer.current) clearTimeout(copyEmailsTimer.current)
    let status: 'copied' | 'error'
    try {
      await navigator.clipboard.writeText(copyableEmails.join(', '))
      status = 'copied'
    } catch {
      status = 'error'
    }
    if (request !== copyEmailsRequest.current) return
    setCopyEmailsStatus(status)
    copyEmailsTimer.current = setTimeout(
      () => setCopyEmailsStatus(null),
      status === 'copied' ? COPIED_FEEDBACK_MS : COPY_ERROR_FEEDBACK_MS,
    )
  }

  return (
    <div className={protoVariant === 'A' || protoVariant === 'D' ? undefined : `proto-compact proto-${protoVariant === 'E' ? 'c' : protoVariant.toLowerCase()}`} style={{ padding: '24px 32px', maxWidth: protoVariant === 'B' ? 1140 : 900, margin: '0 auto' }}>
      <style>{PROTO_CSS}</style>
      <PrototypeSwitcher current={protoVariant} />
      <SettingsNav />
      {demoLocked && (
        <div style={{ fontSize: fontSize.sm, color: color.textSecondary, marginBottom: 16, padding: '8px 12px', background: color.surfaceSubtle, borderRadius: radius.md, border: `1px solid ${color.borderDefault}` }}>
          Member management is locked in demo mode.
        </div>
      )}
      {/* Invite form card */}
      <div style={{ ...CARD, padding: 24, marginBottom: 24 }}>
        <div style={CARD_TITLE}>Invite new members</div>
        <form onSubmit={demoLocked ? (e) => e.preventDefault() : handleInvite}>
          <div style={{ marginBottom: 16 }}>
            <label htmlFor="invite-text" style={FORM_LABEL}>Invitees</label>
            <textarea
              id="invite-text"
              value={inviteText}
              onChange={(e) => { setInviteText(e.target.value); setInviteResult(null) }}
              placeholder={'Jane Doe, jane@example.com'}
              rows={5}
              style={{ ...inputStyle, resize: 'vertical', fontFamily: 'monospace', lineHeight: 1.5 }}
            />
            <div style={{ ...HELPER_TEXT, marginTop: 6 }}>
              <HintText text={'One invitee per line. Lines can be:\n`jane@example.com`\n`Jane Doe jane@example.com`\n`Jane Doe, jane@example.com`\n`Jane Doe <jane@example.com>`\nYou can also copy and paste names and emails from a two-column spreadsheet.'} />
            </div>
          </div>
          <div style={{ marginBottom: 16 }}>
            <label htmlFor="invite-role" style={FORM_LABEL}>Role</label>
            <select
              id="invite-role"
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as 'member' | 'admin')}
              style={{ ...inputStyle, width: 200 }}
            >
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <button type="submit" disabled={inviteLoading || demoLocked} style={{ ...btnPrimary, ...primaryButtonColors(inviteLoading || demoLocked), cursor: inviteLoading || demoLocked ? 'not-allowed' : 'pointer' }}>
              {inviteLoading ? 'Sending…' : 'Send invites'}
            </button>
            {inviteError && <span style={{ fontSize: fontSize.sm, color: color.textErrorRed }}>{inviteError}</span>}
          </div>
          {inviteResult && (
            <div style={{ marginTop: 16, fontSize: fontSize.sm }}>
              <div style={{ color: color.textSecondary }}>
                {[
                  `${inviteResult.summary.invited} invited`,
                  inviteResult.summary.exists ? `${inviteResult.summary.exists} ${inviteResult.summary.exists === 1 ? 'already a member' : 'already members'}` : null,
                  inviteResult.summary.duplicate ? `${inviteResult.summary.duplicate} ${inviteResult.summary.duplicate === 1 ? 'duplicate' : 'duplicates'}` : null,
                  inviteResult.summary.invalid ? `${inviteResult.summary.invalid} invalid` : null,
                  inviteResult.summary.bounced ? `${inviteResult.summary.bounced} previously bounced` : null,
                ].filter(Boolean).join(' · ')}
              </div>
              {inviteResult.results.some(r => r.status !== 'invited') && (
                <ul style={{ margin: '8px 0 0', paddingLeft: 18, color: color.textMuted }}>
                  {inviteResult.results.filter(r => r.status !== 'invited').map((r, i) => (
                    <li key={i}>{r.email || '(no email)'} — {r.status === 'bounced' ? 'previously bounced, not invited' : r.status}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </form>
      </div>
      {/* Roles management card */}
      <div style={{ ...CARD, padding: 24, marginBottom: 24 }}>
        <div style={CARD_TITLE}>{rolesLabel}</div>
        <div style={{ ...HELPER_TEXT, marginTop: 4, marginBottom: 14 }}>
          Assign roles to members (e.g., by committee, office, or region). In comments, any member can @-mention a role to notify everyone with that particular role. Role labels also appear as badges when you hover a commenter's name.
        </div>
        <div style={{ marginBottom: 14 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {orgRoles.map(role => (
            <Fragment key={role.id}>
              <span className="role-chip" style={ROLE_CHIP}>
                {editingRoleId === role.id ? (
                  <input
                    // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing: focus follows the user's own click/Enter into rename mode, out of scope for this task's focus-management redesign
                    autoFocus
                    aria-label="Role name"
                    aria-required="true"
                    {...roleRenameGate.fieldProps}
                    value={editingRoleName}
                    onChange={e => setEditingRoleName(e.target.value.replace(/@/g, ''))}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !roleRenameGate.refuse()) void handleRenameRole(role.id, editingRoleName)
                      if (e.key === 'Escape') cancelRoleRename()
                    }}
                    style={{
                      fontSize: fontSize.sm, border: 'none', background: 'transparent', outline: 'none',
                      width: Math.max(60, editingRoleName.length * 8),
                      fontFamily: 'inherit', color: 'inherit', fontWeight: 'inherit',
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    disabled={demoLocked}
                    aria-label={`Rename role ${role.name}`}
                    onClick={demoLocked ? undefined : () => { setEditingRoleId(role.id); setEditingRoleName(role.name); roleRenameGate.reset() }}
                    title={demoLocked ? undefined : 'Click to rename'}
                    style={{
                      margin: 0,
                      padding: 0,
                      background: 'none',
                      border: 'none',
                      font: 'inherit',
                      color: 'inherit',
                      cursor: demoLocked ? 'default' : 'text',
                    }}
                  >
                    {role.name}
                  </button>
                )}
                <button
                  type="button"
                  disabled={demoLocked}
                  aria-label={`Delete role ${role.name}`}
                  onClick={demoLocked ? undefined : () => handleDeleteRole(role.id)}
                  title={demoLocked ? undefined : `Delete role "${role.name}"`}
                  style={{
                    ...(demoLocked ? { ...ROLE_CHIP_X, color: color.borderBlueDash, cursor: 'not-allowed' } : ROLE_CHIP_X),
                    padding: 0,
                    margin: 0,
                    marginLeft: 1,
                    background: 'none',
                    border: 'none',
                    font: 'inherit',
                    fontSize: fontSize.sm,
                    lineHeight: '1',
                  }}
                >✕</button>
              </span>
              {/* Beside the chip, not in it: a chip is too small to hold them. */}
              {editingRoleId === role.id && (
                <>
                  <button
                    type="button"
                    aria-label="Save role name"
                    {...roleRenameGate.buttonProps(() => { void handleRenameRole(role.id, editingRoleName) })}
                    style={inlineEditSaveStyle(roleRenameGate.disabled)}
                  >
                    Save
                  </button>
                  <button type="button" aria-label="Cancel renaming role" onClick={cancelRoleRename} style={inlineEditCancelStyle()}>Cancel</button>
                </>
              )}
            </Fragment>
          ))}
          {orgRoles.length === 0 && (
            <span style={{ fontSize: fontSize.sm, color: color.textMuted }}>No roles yet.</span>
          )}
        </div>
        {/* Its own line under the chips, outside their wrapping row: revealing
            it must not reflow the chips and move Save. */}
        {editingRoleId !== null && (
          <MissingRequiredReason {...roleRenameGate.reasonProps} />
        )}
        </div>
        <div role="group" aria-label="Add role">
          <label htmlFor="new-role-name" style={FORM_LABEL}>New role name</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <input
              id="new-role-name"
              type="text"
              value={newRoleName}
              onChange={e => setNewRoleName(e.target.value.replace(/@/g, ''))}
              onKeyDown={e => e.key === 'Enter' && !demoLocked && handleAddRole()}
              placeholder="e.g. Finance Committee"
              aria-required="true"
              style={{ fontSize: fontSize.sm, padding: '5px 10px', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, width: 200, fontFamily: 'inherit', color: color.textSlate }}
            />
            <button
              {...addRoleGate.buttonProps(handleAddRole)}
              style={{ fontSize: fontSize.sm, padding: '5px 14px', borderRadius: radius.md, border: 'none', ...primaryButtonColors(addRoleGate.disabled), cursor: !addRoleGate.disabled ? 'pointer' : 'not-allowed', fontWeight: fontWeight.medium }}
            >
              {addingRole ? 'Adding…' : 'Add'}
            </button>
          </div>
          {/* Below the input-and-button row, never in it: revealing it must not move Add. */}
          <MissingRequiredReason {...addRoleGate.reasonProps} />
        </div>
      </div>
      {/* Members table card */}
      <div ref={cardRef} style={{ ...CARD, padding: 24 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={CARD_TITLE}>All members</div>
          <button
            onClick={() => { setUnknownOpen(true); loadUnknownAttempts() }}
            style={{
              fontSize: fontSize.sm,
              color: color.linkBlue,
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              padding: '4px 8px',
            }}
          >
            Unknown login attempts
          </button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginTop: 12 }}>
          <input
            type="text"
            value={memberSearch}
            onChange={(e) => setMemberSearch(e.target.value)}
            placeholder="Search by name, email, role, or permission level…"
            style={{ ...inputStyle, maxWidth: 320 }}
          />
          {!listLoading && !listError && members.some(m => m.loginTrouble) && (() => {
            const loginTroubleCount = members.filter(m => m.loginTrouble).length
            return (
              <button
                onClick={() => setTroubleFilter(v => !v)}
                aria-pressed={troubleFilter}
                title="These members have requested several login links without a recent successful sign-in. The warning clears on its own once they sign in."
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  flexShrink: 0,
                  padding: '6px 12px',
                  borderRadius: radius.md,
                  border: `1px solid ${color.textAmberDark}`,
                  background: troubleFilter ? color.textAmberDark : color.bgWarnSoft,
                  color: troubleFilter ? color.textOnFill : color.textAmberDark,
                  fontSize: fontSize.sm,
                  fontWeight: fontWeight.semibold,
                  cursor: 'pointer',
                }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: fontSize.base }}>warning</span>
                {loginTroubleCount} {loginTroubleCount === 1 ? 'member' : 'members'} with login trouble
              </button>
            )
          })()}
        </div>
        {!listLoading && !listError && (
          <div style={{ ...HELPER_TEXT, marginTop: 14, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span>
              {filtering ? `Showing ${shownMembers.length} of ${members.length}` : memberCountLine(members)}
            </span>
            <button
              type="button"
              onClick={handleCopyEmails}
              disabled={copyableEmails.length === 0}
              title="Copy these members' emails, separated by commas, to paste into your email's BCC field. Deactivated members are left out."
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: fontSize.sm,
                color: copyableEmails.length === 0 ? color.textMuted : color.linkBlue,
                background: 'none',
                border: 'none',
                cursor: copyableEmails.length === 0 ? 'not-allowed' : 'pointer',
                padding: '2px 4px',
              }}
            >
              Copy {copyableEmails.length} {copyableEmails.length === 1 ? 'email' : 'emails'}
            </button>
            {/* Rendered unconditionally, with only its text changing, so assistive
                tech has registered the live region before "Copied" appears. */}
            <span role="status" style={{ color: color.textSuccess, fontWeight: fontWeight.medium }}>
              {copyEmailsStatus === 'copied' ? 'Copied' : ''}
            </span>
            {copyEmailsStatus === 'error' && (
              <span role="alert" style={{ color: color.textErrorRed }}>Couldn't copy — select the emails from the table instead.</span>
            )}
          </div>
        )}
        {listLoading && <div style={{ color: color.textMuted, fontSize: fontSize.sm }}>Loading…</div>}
        {listError && <div style={{ color: color.textErrorRed, fontSize: fontSize.sm }}>{listError}</div>}
        {!listLoading && !listError && (
          <div className="members-table-cq">
          <div className="proto-sort-bar" style={{ alignItems: 'center', gap: 8, marginBottom: 12, fontSize: fontSize.sm, color: color.textSecondary }}>
            <label htmlFor="proto-sort">Sort by</label>
            <select id="proto-sort" value={sort.col} onChange={e => handleSort(e.target.value as MemberSortColumn)} style={{ fontSize: fontSize.sm, height: 30, padding: '0 8px', borderRadius: radius.md, border: `1px solid ${color.borderDefault}`, background: color.white, color: color.textPrimary }}>
              {(protoVariant === 'F' ? [['name', 'Name'], ['role', 'Role'], ['lastActive', 'Last active'], ['canVote', 'Can vote']] as const : [['name', 'Name'], ['role', 'Role'], ['invitedBy', 'Invited by'], ['lastActive', 'Last active'], ['status', 'Status'], ['canVote', 'Can vote']] as const).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <button type="button" onClick={() => handleSort(sort.col)} aria-label="Reverse order" style={{ background: 'none', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, height: 30, width: 30, padding: 0, cursor: 'pointer', color: color.textSecondary, fontSize: fontSize.sm }}>{sort.dir === 'asc' ? '▼' : '▲'}</button>
          </div>
          <div className="members-table-wrap" style={{ overflowX: 'auto', margin: '0 -24px', padding: '0 24px' }}>
          <table className="members-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: fontSize.sm }}>
            <thead>
              <tr style={{ borderBottom: protoVariant === 'F' ? undefined : `2px solid ${color.borderDefault}`, textAlign: 'left' }}>
                <th aria-sort={ariaSort('name')} style={protoVariant === 'A' || protoVariant === 'D' ? { ...HEADER_CELL, width: '30%' } : H}>{sortHeader('name', 'Name')}</th>
                <th aria-sort={ariaSort('role')} style={H}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: protoVariant === 'D' || protoVariant === 'E' || protoVariant === 'F' ? 14 : 4 }}>
                    {sortHeader('role', 'Role')}
                    {/* The tooltip text is not a header: keep it out of the uppercase header style. */}
                    <span style={{ display: 'inline-flex', textTransform: 'none', letterSpacing: 'normal' }}>
                    <InfoTooltip
                      align="center"
                      maxWidth={320}
                      text={<>All members can comment, leave personal notes, view and subscribe to the shared calendar, and vote (unless “Can vote” is unchecked below). <strong>Admins</strong> can also set bill positions, add bills manually, set priorities, see how each member voted, manage custom fields, manage members, manage the calendar, and download all data. <strong>Owners</strong> can also promote and demote other owners and delete all member interactions.</>}
                    />
                    </span>
                  </span>
                </th>
                <th style={H}>{rolesLabel}</th>
                {!fewer && <th aria-sort={ariaSort('invitedBy')} style={H}>{sortHeader('invitedBy', 'Invited by')}</th>}
                <th aria-sort={ariaSort('lastActive')} style={H}>{sortHeader('lastActive', 'Last active')}</th>
                {!fewer && <th aria-sort={ariaSort('status')} style={H}>{sortHeader('status', 'Status')}</th>}
                <th aria-sort={ariaSort('canVote')} style={H}>{sortHeader('canVote', protoVariant === 'F' ? 'Can vote' : fewer ? 'Votes' : 'Can vote')}</th>
                <th style={H}>{fewer ? '' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody>
              {shownMembers
                .map((member) => {
                const isSelf = member.id === user?.id
                const isDeactivated = !!member.deactivatedAt
                const hasAnyAction = buildMenuItems(member).some(i => i.kind === 'action')
                return (
                  <tr key={member.id} style={{ borderBottom: `1px solid ${color.surfaceMuted}`, opacity: isDeactivated ? 0.6 : 1 }}>
                    <td className="members-name-cell" style={{ padding: '10px 12px' }}>
                      <MemberNameCell
                        name={member.name}
                        email={member.email}
                        title={member.title}
                        isSelf={isSelf}
                      />
                      {fewer && (isDeactivated || isPendingInvite(member)) && (
                        <span style={{ display: 'inline-block', marginTop: 4, fontSize: fontSize.xs, padding: '1px 6px', borderRadius: radius.sm, fontWeight: fontWeight.semibold,
                          background: isDeactivated || member.emailBounce ? color.bgDangerSoft : color.bgWarnSoft,
                          color: isDeactivated || member.emailBounce ? color.textDanger : color.textAmberDark }}>
                          {isDeactivated ? 'Deactivated' : member.emailBounce ? 'Email bounced' : 'Invite pending'}
                        </span>
                      )}
                      {emailChanges[member.id]?.kind === 'editing' && (
                        <MemberEmailEditor
                          member={member}
                          pendingInvite={isPendingInvite(member)}
                          state={emailChanges[member.id] as Extract<EmailChangeState, { kind: 'editing' }>}
                          dispatch={(action) => dispatchEmailChange(member.id, action)}
                          onCancel={() => handleCancelEmailChange(member)}
                          onChanged={(email, pending) => handleEmailChanged(member, email, pending)}
                        />
                      )}
                      <EmailChangePill
                        state={emailChanges[member.id] ?? EMAIL_CHANGE_IDLE}
                        onResend={() => {
                          const state = emailChanges[member.id]
                          if (state?.kind === 'pending') void handleResendEmailChange(member, state.to)
                        }}
                        onCancel={() => handleCancelEmailChange(member)}
                        resendRef={(el) => { resendButtonRefs.current[member.id] = el }}
                        confirmedAnnounce={isPendingInvite(member)
                          ? `Invite address changed to ${member.email}, and a new invite was sent.`
                          : `Address changed to ${member.email}.`}
                      />
                    </td>
                    <td data-label="Role" style={{ padding: '10px 12px', color: color.textSlate500 }}>
                      <span style={accountRoleChip(member.role)}>
                        {accountRoleLabel(member.role)}
                      </span>
                    </td>
                    <td data-label={rolesLabel} style={{ padding: '10px 12px' }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                        {sortRoles(member.roles).map(role => (
                          <span key={role.id} style={ROLE_CHIP}>
                            {role.name}
                            <button
                              type="button"
                              disabled={demoLocked}
                              aria-label={`Remove ${role.name}`}
                              onClick={demoLocked ? undefined : () => handleSetMemberRoles(member.id, member.roles.filter(r => r.id !== role.id).map(r => r.id))}
                              title={demoLocked ? undefined : `Remove ${role.name}`}
                              style={{
                                ...(demoLocked ? { ...ROLE_CHIP_X, color: color.borderBlueDash, cursor: 'not-allowed' } : ROLE_CHIP_X),
                                padding: 0,
                                margin: 0,
                                marginLeft: 1,
                                background: 'none',
                                border: 'none',
                                font: 'inherit',
                                fontSize: fontSize.sm,
                                lineHeight: '1',
                              }}
                            >✕</button>
                          </span>
                        ))}
                        <button
                          type="button"
                          ref={(el) => { roleTriggerRefs.current[member.id] = el }}
                          disabled={demoLocked}
                          aria-haspopup="menu"
                          aria-expanded={openRoleDropdown === member.id}
                          style={{
                            ...(demoLocked ? { ...chipAddRole, opacity: 0.4, cursor: 'not-allowed' } : chipAddRole),
                            margin: 0,
                            fontFamily: 'inherit',
                          }}
                          onClick={demoLocked ? undefined : (e) => {
                            if (openRoleDropdown === member.id) {
                              setOpenRoleDropdown(null)
                              setDropdownAnchor(null)
                            } else {
                              setOpenActionsMenu(null)
                              setActionsAnchor(null)
                              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                              const openUp = rect.bottom + 200 > window.innerHeight
                              setDropdownAnchor({ top: openUp ? rect.top : rect.bottom, left: rect.left, openUp })
                              setOpenRoleDropdown(member.id)
                            }
                          }}
                        >
                          Add role
                        </button>
                      </div>
                    </td>
                    {!fewer && <td data-label="Invited by" style={{ padding: '10px 12px', color: color.textSecondary }}>
                      {member.invitedBy
                        ? <span title={member.invitedBy.email} style={{ fontSize: fontSize.sm }}>{displayName(member.invitedBy)}</span>
                        : <span style={{ color: color.borderStrong }}>—</span>
                      }
                    </td>}
                    <td data-label="Last active" style={{ padding: '10px 12px', color: color.textMuted }}>
                      {member.hasLoggedIn ? <span title={absoluteTime(member.lastActive)}>{relativeTime(member.lastActive)}</span> : '—'}                    </td>
                    {!fewer && <td data-label="Status" style={{ padding: '10px 12px' }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                        {isDeactivated ? (
                          <span style={{
                            fontSize: fontSize.sm,
                            padding: '2px 8px',
                            borderRadius: radius.sm,
                            fontWeight: fontWeight.semibold,
                            background: color.bgDangerSoft,
                            color: color.textDanger,
                          }}>
                            Deactivated
                          </span>
                        ) : isPendingInvite(member) && member.emailBounce ? (
                          // A toggletip, not a `title`, so the reason opens on tap
                          // (touch screens) and keyboard focus as well as hover.
                          <HoverTooltip
                            toggletip
                            maxWidth={280}
                            text={member.emailBounce.reason ?? "The email couldn't be delivered"}
                          >
                            <span style={{
                              fontSize: fontSize.sm,
                              padding: '2px 8px',
                              borderRadius: radius.sm,
                              fontWeight: fontWeight.semibold,
                              background: color.bgDangerSoft,
                              color: color.textDanger,
                            }}>
                              Email bounced
                            </span>
                          </HoverTooltip>
                        ) : isPendingInvite(member) ? (
                          <span style={{
                            fontSize: fontSize.sm,
                            padding: '2px 8px',
                            borderRadius: radius.sm,
                            fontWeight: fontWeight.semibold,
                            background: color.bgWarnSoft,
                            color: color.textAmberDark,
                          }}>
                            Invite pending
                          </span>
                        ) : (
                          <span style={{
                            fontSize: fontSize.sm,
                            padding: '2px 8px',
                            borderRadius: radius.sm,
                            fontWeight: fontWeight.semibold,
                            background: color.bgSuccess,
                            color: color.textSuccess,
                          }}>
                            Active
                          </span>
                        )}
                      </div>
                    </td>}
                    <td data-label="Can vote" style={{ padding: '10px 12px', textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={member.canVote}
                        onChange={demoLocked ? undefined : () => handleCanVoteToggle(member)}
                        disabled={demoLocked}
                        title={demoLocked ? 'Locked in demo mode' : member.canVote ? 'Click to remove voting rights' : 'Click to grant voting rights'}
                        style={{ cursor: demoLocked ? 'not-allowed' : 'pointer', width: 16, height: 16 }}
                      />
                    </td>
                    <td data-label="Actions" style={{ padding: '10px 12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                        {hasAnyAction ? (
                          <button
                            ref={(el) => { actionsTriggerRefs.current[member.id] = el }}
                            aria-haspopup="menu"
                            aria-expanded={openActionsMenu === member.id}
                            onClick={(e) => {
                              if (openActionsMenu === member.id) {
                                setOpenActionsMenu(null)
                                setActionsAnchor(null)
                              } else {
                                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                                const openUp = rect.bottom + 240 > window.innerHeight
                                setActionsAnchor({ top: openUp ? rect.top : rect.bottom, left: rect.right, openUp })
                                setOpenActionsMenu(member.id)
                              }
                            }}
                            style={{ ...btnSmall, fontWeight: fontWeight.semibold, letterSpacing: '0.1em', padding: '4px 8px' }}
                            title="Actions"
                          >···</button>
                        ) : (
                          <span style={{ fontWeight: fontWeight.semibold, letterSpacing: '0.1em', padding: '4px 8px', color: color.borderStrong, fontSize: fontSize.sm }}>···</span>
                        )}
                        {member.loginTrouble && (
                          <button
                            onClick={() => openActivity(member)}
                            title="Login trouble — several login-link requests with no recent successful sign-in. Clears on its own once they sign in. Click to view login activity."
                            aria-label="Login trouble — click to view login activity"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              background: 'none',
                              border: 'none',
                              padding: 4,
                              margin: 0,
                              cursor: 'pointer',
                              color: color.textAmberDark,
                            }}
                          >
                            <span className="material-symbols-outlined" style={{ fontSize: fontSize.base }}>warning</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
          </div>
        )}
        {/* Account-deletion policy switch — visible to admins, editable only by owners */}
        {(user?.role === 'owner' || user?.role === 'admin') && (
          <div
            style={{
              marginTop: 24,
              padding: '12px 14px',
              border: `1px solid ${color.borderDefault}`,
              borderRadius: radius.lg,
              background: color.white,
              // Grayed out whole-block for non-owners (view-only), matching the
              // dimmed cards on the Notifications page when email to members is off.
              opacity: (demoLocked || !isOwner) ? 0.55 : 1,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
              <div style={{ fontSize: fontSize.sm, color: color.textSlate, lineHeight: 1.5 }}>
                <div style={{ fontWeight: fontWeight.bold, color: color.textErrorRed }}>
                  Allow accounts to be permanently deleted.
                </div>
                <div>
                  When on, owners and admins can delete accounts and members can delete their own accounts — permanently removing the account and all its activity (votes, comments, and notes). When off, an account can only be deactivated — hiding its activity unless the account is reactivated. <strong>Only owners can adjust this setting.</strong>
                </div>
              </div>
              <label
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  width: 38,
                  height: 22,
                  flexShrink: 0,
                  cursor: (demoLocked || !isOwner) ? 'not-allowed' : 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="Toggle account deletion"
                  checked={accountDeletionEnabled}
                  disabled={deletionPolicySaving || demoLocked || !isOwner}
                  onChange={handleDeletionPolicyToggle}
                  style={{ opacity: 0, width: 0, height: 0, position: 'absolute' }}
                />
                <span
                  style={{
                    position: 'absolute',
                    inset: 0,
                    background: accountDeletionEnabled ? color.textErrorRed : color.borderStrong,
                    borderRadius: radius.pill,
                    transition: 'background 0.18s ease',
                  }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: 2,
                    left: accountDeletionEnabled ? 18 : 2,
                    width: 18,
                    height: 18,
                    background: color.white,
                    borderRadius: '50%',
                    transition: 'left 0.18s ease',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
                  }}
                />
              </label>
            </div>
          </div>
        )}
      </div>
      {/* Actions dropdown — rendered fixed so it's never clipped by table overflow */}
      {openActionsMenu && actionsAnchor && (() => {
        const member = members.find(m => m.id === openActionsMenu)
        if (!member) return null
        const items = buildMenuItems(member)
        const closeMenu = () => { setOpenActionsMenu(null); setActionsAnchor(null) }
        const closeMenuAndRestoreFocus = () => { closeMenu(); actionsTriggerRefs.current[member.id]?.focus() }

        // Arrow-key nav + Escape, mirroring Picker.tsx's handleMenuKeyDown —
        // Escape also returns focus to the trigger button (Picker's focusTrigger()).
        function handleMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
          if (e.key === 'Escape') {
            e.preventDefault()
            closeMenuAndRestoreFocus()
            return
          }
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          const menuItems = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'))
          if (menuItems.length === 0) return
          const activeIndex = menuItems.indexOf(document.activeElement as HTMLElement)
          const nextIndex = e.key === 'ArrowDown'
            ? (activeIndex < 0 ? 0 : (activeIndex + 1) % menuItems.length)
            : (activeIndex < 0 ? menuItems.length - 1 : (activeIndex - 1 + menuItems.length) % menuItems.length)
          menuItems[nextIndex].focus()
        }

        return (
          <>
            <div role="presentation" onClick={closeMenu} style={{ position: 'fixed', inset: 0, zIndex: 100 }} />
            <div
              role="menu"
              aria-label={`Actions for ${displayName(member)}`}
              tabIndex={-1}
              onKeyDown={handleMenuKeyDown}
              ref={actionsMenuPanelRef}
              style={{
                position: 'fixed',
                top: actionsAnchor.openUp ? 'auto' : actionsAnchor.top + 4,
                bottom: actionsAnchor.openUp ? window.innerHeight - actionsAnchor.top + 4 : 'auto',
                left: actionsAnchor.left,
                transform: 'translateX(-100%)',
                background: color.white, border: `1px solid ${color.borderDefault}`, borderRadius: radius.md,
                boxShadow: shadow.md, zIndex: 101,
                minWidth: 200, padding: '4px 0',
              }}>
              {/* Who invited this member: a caption, not a menuitem, so arrow
                  keys skip it. Padding matches the rows; text matches the old
                  under-Last-active line; the rule matches the menu's border. */}
              {fewer && member.invitedBy && (
                <div style={{ padding: '7px 14px', marginBottom: 4, borderBottom: `1px solid ${color.borderDefault}`, fontSize: fontSize.xs, color: color.textMuted, whiteSpace: 'nowrap' }}>
                  Invited by {displayName(member.invitedBy)}
                </div>
              )}
              {items.map((item, i) => {
                const itemColor = item.disabled ? color.borderStrong : item.danger ? color.textErrorRed : color.textSlate
                const row = (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    onClick={item.disabled ? undefined : item.onClick}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      width: '100%',
                      textAlign: 'left',
                      background: 'none',
                      border: 'none',
                      margin: 0,
                      padding: '7px 14px', font: 'inherit', fontSize: fontSize.sm,
                      cursor: item.disabled ? 'not-allowed' : 'pointer',
                      color: itemColor,
                    }}
                    onMouseOver={item.disabled ? undefined : e => (e.currentTarget.style.background = item.danger ? color.bgDangerSoft : color.surfaceSubtle)}
                    onMouseOut={item.disabled ? undefined : e => (e.currentTarget.style.background = 'transparent')}
                    onFocus={item.disabled ? undefined : e => (e.currentTarget.style.background = item.danger ? color.bgDangerSoft : color.surfaceSubtle)}
                    onBlur={item.disabled ? undefined : e => (e.currentTarget.style.background = 'transparent')}
                  >
                    <span>{item.label}</span>
                    {item.warn && (
                      <span
                        className="material-symbols-outlined"
                        aria-hidden="true"
                        title="Login trouble — several login-link requests with no recent successful sign-in. Clears on its own once they sign in."
                        style={{ fontSize: fontSize.base, color: color.textAmberDark, flexShrink: 0 }}
                      >warning</span>
                    )}
                  </button>
                )
                // The dropdown is position: fixed and overflow-clipped, which
                // the default portal escapes. `block` makes the whole row the
                // hover target (not just the label); 'top' centers the bubble on
                // the menu, and boundaryRef clamps its right edge to the members
                // card so it can't spill past the card's right edge.
                return (
                  <Fragment key={i}>
                    {item.tooltip
                      ? (
                        <HoverTooltip text={item.tooltip} block placement="top" maxWidth={280} boundaryRef={cardRef}>
                          {row}
                        </HoverTooltip>
                      )
                      : row}
                  </Fragment>
                )
              })}
            </div>
          </>
        )
      })()}
      {/* Login activity panel — modal overlay */}
      {activityMember && (
        <>
          <div
            role="presentation"
            onClick={() => { setActivityMember(null); setActivityData(null) }}
            style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(0,0,0,0.25)' }}
          />
          <div style={{
            position: 'fixed', top: '50%', left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 201,
            background: color.white,
            border: `1px solid ${color.borderDefault}`,
            borderRadius: radius.lg,
            boxShadow: shadow.lg,
            width: 520,
            maxWidth: 'calc(100vw - 32px)',
            maxHeight: 'calc(100vh - 80px)',
            display: 'flex', flexDirection: 'column',
          }}>
            {/* Panel header */}
            <div style={{
              padding: '16px 20px 12px',
              borderBottom: `1px solid ${color.borderDefault}`,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <div>
                <div style={{ fontWeight: fontWeight.semibold, fontSize: fontSize.base, color: color.textPrimary }}>
                  Login activity
                </div>
                <div style={{ fontSize: fontSize.sm, color: color.textMuted, marginTop: 2 }}>
                  {activityMember.name?.trim() ? `${activityMember.name.trim()} · ${activityMember.email}` : activityMember.email}
                </div>
              </div>
              <button
                onClick={() => { setActivityMember(null); setActivityData(null) }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, color: color.textMuted, fontSize: fontSize.xl, lineHeight: 1 }}
                aria-label="Close"
              >✕</button>
            </div>

            {/* Panel body */}
            <div style={{ overflowY: 'auto', padding: '16px 20px', flex: 1 }}>
              {activityLoading && (
                <div style={{ fontSize: fontSize.sm, color: color.textMuted }}>Loading…</div>
              )}
              {activityError && (
                <div style={{ fontSize: fontSize.sm, color: color.textErrorRed }}>{activityError}</div>
              )}
              {activityData && (
                <>
                  {/* Suppression banner */}
                  {activityData.suppression.suppressed === true && (
                    <div style={{
                      background: color.bgWarnSoft,
                      border: `1px solid ${color.textAmberDark}`,
                      borderRadius: radius.md,
                      padding: '10px 14px',
                      marginBottom: 16,
                      fontSize: fontSize.sm,
                      color: color.textAmberDark,
                    }}>
                      ⚠️ This address is on the mail provider's suppression list
                      {activityData.suppression.reason ? ` (reason: ${activityData.suppression.reason})` : ''}
                      {' '}— it won't receive email until removed. Remove it in the Cloudflare dashboard (Email Service → Suppressions).
                    </div>
                  )}

                  {/* Events list */}
                  {activityData.events.length === 0 ? (
                    <div style={{ fontSize: fontSize.sm, color: color.textMuted }}>No login activity recorded.</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      {activityData.events.map((event, index) => {
                        const deliveryEntry =
                          event.event === 'email_sent' && event.messageId
                            ? activityData.delivery[event.messageId]
                            : undefined
                        return (
                          <div key={event.id} style={{
                            display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
                            padding: '8px 0',
                            borderBottom: index === activityData.events.length - 1 ? 'none' : `1px solid ${color.surfaceMuted}`,
                          }}>
                            <div style={{ fontSize: fontSize.sm, color: color.textSlate, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0 }}>
                              {authEventLabel(event, activityMember.id)}
                              {deliveryEntry && <DeliveryPill entry={deliveryEntry} />}
                            </div>
                            <div
                              title={absoluteTime(event.createdAt)}
                              style={{ fontSize: fontSize.sm, color: color.textMuted, whiteSpace: 'nowrap', marginLeft: 16, flexShrink: 0 }}
                            >
                              {relativeTime(event.createdAt)}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {activityData.events.length >= 50 && (
                    <div style={{ fontSize: fontSize.xs, color: color.textMuted, paddingTop: 8 }}>
                      Showing the 50 most recent events.
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
      {unknownOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div role="presentation" style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.3)' }} onClick={() => setUnknownOpen(false)} />
          <div style={{ position: 'relative', background: color.white, borderRadius: radius.lg, boxShadow: shadow.lg, width: 560, maxHeight: '80vh', overflow: 'auto', padding: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h2 style={{ fontSize: fontSize.lg, fontWeight: fontWeight.bold, margin: 0 }}>Unknown login attempts</h2>
              <button onClick={() => setUnknownOpen(false)} style={{ background: 'none', border: 'none', fontSize: fontSize.xl, cursor: 'pointer', color: color.textMuted }}>×</button>
            </div>
            <p style={{ fontSize: fontSize.sm, color: color.textMuted, marginBottom: 16 }}>
              Login attempts from email addresses that don’t belong to a member.
            </p>
            {unknownLoading ? (
              <div style={{ fontSize: fontSize.sm, color: color.textMuted }}>Loading…</div>
            ) : unknownAttempts.length === 0 ? (
              <div style={{ fontSize: fontSize.sm, color: color.textMuted }}>No unknown login attempts recorded.</div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: fontSize.sm }}>
                <thead>
                  <tr style={{ borderBottom: protoVariant === 'F' ? undefined : `2px solid ${color.borderDefault}`, textAlign: 'left' }}>
                    <th style={{ padding: '8px 12px', color: color.textSecondary, fontWeight: fontWeight.semibold }}>Email</th>
                    <th style={{ padding: '8px 12px', color: color.textSecondary, fontWeight: fontWeight.semibold }}>Country</th>
                    <th style={{ padding: '8px 12px', color: color.textSecondary, fontWeight: fontWeight.semibold }}>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {unknownAttempts.map(a => (
                    <tr key={a.id} style={{ borderBottom: `1px solid ${color.surfaceMuted}` }}>
                      <td style={{ padding: '8px 12px', color: color.textPrimary }}>{a.email}</td>
                      <td style={{ padding: '8px 12px', color: color.textMuted }}>{a.ipCountry ?? '—'}</td>
                      <td style={{ padding: '8px 12px', color: color.textMuted }} title={absoluteTime(a.createdAt)}>{relativeTime(a.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
      {/* Toast notification */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)',
          zIndex: 300,
          background: color.textSlate,
          color: color.textOnFill,
          padding: '10px 20px',
          borderRadius: radius.md,
          fontSize: fontSize.sm,
          boxShadow: shadow.md,
          pointerEvents: 'none',
        }}>
          {toast}
        </div>
      )}
      {/* Role dropdown — rendered fixed so it's never clipped by table overflow */}
      {openRoleDropdown && dropdownAnchor && (() => {
        const member = members.find(m => m.id === openRoleDropdown)
        if (!member) return null
        const available = orgRoles.filter(r => !member.roles.some(mr => mr.id === r.id))
        const closeDropdown = () => { setOpenRoleDropdown(null); setDropdownAnchor(null) }
        const closeDropdownAndRestoreFocus = () => { closeDropdown(); roleTriggerRefs.current[member.id]?.focus() }

        // Arrow-key nav + Escape, mirroring Picker.tsx's handleMenuKeyDown —
        // Escape also returns focus to the trigger button (Picker's focusTrigger()).
        function handleMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
          if (e.key === 'Escape') {
            e.preventDefault()
            closeDropdownAndRestoreFocus()
            return
          }
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          const menuItems = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'))
          if (menuItems.length === 0) return
          const activeIndex = menuItems.indexOf(document.activeElement as HTMLElement)
          const nextIndex = e.key === 'ArrowDown'
            ? (activeIndex < 0 ? 0 : (activeIndex + 1) % menuItems.length)
            : (activeIndex < 0 ? menuItems.length - 1 : (activeIndex - 1 + menuItems.length) % menuItems.length)
          menuItems[nextIndex].focus()
        }

        return (
          <>
            <div role="presentation" onClick={closeDropdown} style={{ position: 'fixed', inset: 0, zIndex: 100 }} />
            <div
              role="menu"
              aria-label={`Add role to ${displayName(member)}`}
              tabIndex={-1}
              onKeyDown={handleMenuKeyDown}
              ref={roleDropdownPanelRef}
              style={{
                position: 'fixed',
                top: dropdownAnchor.openUp ? 'auto' : dropdownAnchor.top + 4,
                bottom: dropdownAnchor.openUp ? window.innerHeight - dropdownAnchor.top + 4 : 'auto',
                left: dropdownAnchor.left,
                background: color.white, border: `1px solid ${color.borderDefault}`, borderRadius: radius.md,
                boxShadow: shadow.md, zIndex: 101,
                minWidth: 160, padding: '4px 0',
              }}>
              {available.map(role => (
                <button
                  key={role.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    handleSetMemberRoles(member.id, [...member.roles.map(r => r.id), role.id])
                    closeDropdown()
                  }}
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    background: 'none',
                    border: 'none',
                    margin: 0,
                    padding: '6px 12px', font: 'inherit', fontSize: fontSize.sm,
                    cursor: 'pointer', color: color.textSlate,
                  }}
                  onMouseOver={e => (e.currentTarget.style.background = color.surfaceSubtle)}
                  onMouseOut={e => (e.currentTarget.style.background = 'transparent')}
                  onFocus={e => (e.currentTarget.style.background = color.surfaceSubtle)}
                  onBlur={e => (e.currentTarget.style.background = 'transparent')}
                >
                  {role.name}
                </button>
              ))}
              {available.length === 0 && (
                <div style={{ padding: '6px 12px', fontSize: fontSize.sm, color: color.textMuted }}>All roles assigned</div>
              )}
            </div>
          </>
        )
      })()}
    </div>
  );
}
