import { displayName } from '../../lib/chipStyles'
import { feedTsToEpoch } from '../../lib/time'

export type SortableMember = {
  id: string
  email: string
  name: string
  role: 'admin' | 'member' | 'owner'
  lastActive: string
  hasLoggedIn: boolean
  deactivatedAt: string | null
  invitedBy: { id: string; name: string | null; email: string } | null
  canVote: boolean
  /** Set when this pending invite's latest invite or sign-in email bounced. */
  emailBounce?: { reason: string | null } | null
}

export type MemberSortColumn = 'name' | 'role' | 'invitedBy' | 'lastActive' | 'status' | 'canVote'
/** `asc` is a column's first-click direction, whatever that column's natural order; `desc` reverses it. */
export type MemberSortDir = 'asc' | 'desc'

/** The order the table opens in: Role, with the signed-in person pinned on top. */
export const DEFAULT_MEMBER_SORT: { col: MemberSortColumn; dir: MemberSortDir } = { col: 'role', dir: 'asc' }

// A pending invite, as the server defines it: someone invited them, and they
// have never signed in and aren't deactivated. A member with no inviter
// joined another way. Gates the "Invite pending" and "Email bounced" labels
// and the invite actions alike.
export function isPendingInvite(m: Pick<SortableMember, 'invitedBy' | 'hasLoggedIn' | 'deactivatedAt'>): boolean {
  return m.invitedBy !== null && !m.hasLoggedIn && !m.deactivatedAt
}

const ROLE_RANK = { owner: 0, admin: 1, member: 2 } as const

// Active, Invite pending, Email bounced, Deactivated: the order the Status cell's labels are chosen in.
function statusRank(m: SortableMember): number {
  if (m.deactivatedAt) return 3
  if (isPendingInvite(m)) return m.emailBounce ? 2 : 1
  return 0
}

/**
 * The members in table order. `asc` is the column's first-click direction (see
 * the ticket for each), `desc` its reverse. Ties always fall back to display
 * name, A to Z, in either direction. A member with no value in Invited by or
 * Last active sorts last in both directions. `pinSelfId` puts that member on
 * top, but only in the default sort (Role, first-click direction): a caller
 * passes null while a search or filter is active.
 */
export function sortMembers<T extends SortableMember>(
  members: T[],
  col: MemberSortColumn,
  dir: MemberSortDir,
  pinSelfId: string | null,
): T[] {
  const sign = dir === 'asc' ? 1 : -1
  const pin = pinSelfId !== null && col === DEFAULT_MEMBER_SORT.col && dir === DEFAULT_MEMBER_SORT.dir ? pinSelfId : null
  const byName = (a: T, b: T) => displayName(a).localeCompare(displayName(b))

  // The column's own comparison; 0 means a tie. Missing values sort last whichever way `dir` runs.
  function compare(a: T, b: T): number {
    switch (col) {
      case 'name': return byName(a, b) * sign
      case 'role': return (ROLE_RANK[a.role] - ROLE_RANK[b.role]) * sign
      case 'status': return (statusRank(a) - statusRank(b)) * sign
      case 'canVote': return (Number(b.canVote) - Number(a.canVote)) * sign
      case 'invitedBy': {
        if (!a.invitedBy || !b.invitedBy) return Number(!a.invitedBy) - Number(!b.invitedBy)
        return displayName(a.invitedBy).localeCompare(displayName(b.invitedBy)) * sign
      }
      case 'lastActive': {
        if (!a.hasLoggedIn || !b.hasLoggedIn) return Number(!a.hasLoggedIn) - Number(!b.hasLoggedIn)
        return (feedTsToEpoch(b.lastActive) - feedTsToEpoch(a.lastActive)) * sign
      }
    }
  }

  return [...members].sort((a, b) => {
    if (pin !== null) {
      if (a.id === pin) return -1
      if (b.id === pin) return 1
    }
    return compare(a, b) || byName(a, b)
  })
}
