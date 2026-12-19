/** The longest a member's title may be. PATCH /users/me refuses more, and bulk invite cuts to it. */
export const MEMBER_TITLE_MAX = 200

/** The longest a member's name may be. */
export const MEMBER_NAME_MAX = 100

type Profile = { name?: string; title?: string | null }

/**
 * Read the `name` and `title` keys of a request body by the rules a member's own
 * update and an admin's share. Each changes only when its key is present. A blank
 * (or null) name clears to an empty string and a blank title to null. Returns the
 * values to store, or the message to refuse with.
 */
export function readMemberProfile(raw: Record<string, unknown>): { profile: Profile } | { error: string } {
  const profile: Profile = {}
  if ('name' in raw) {
    if (raw.name !== null && typeof raw.name !== 'string') return { error: 'Name must be a string' }
    const name = (raw.name ?? '').trim()
    if (name.length > MEMBER_NAME_MAX) return { error: `Name too long (max ${MEMBER_NAME_MAX} characters)` }
    profile.name = name
  }
  if ('title' in raw) {
    if (raw.title !== null && typeof raw.title !== 'string') return { error: 'Title must be a string' }
    const title = (raw.title ?? '').trim() || null
    if (title && title.length > MEMBER_TITLE_MAX) return { error: `Title too long (max ${MEMBER_TITLE_MAX} characters)` }
    profile.title = title
  }
  return { profile }
}
