import { eq } from 'drizzle-orm'
import { users } from '../db/schema'
import type { getDb } from '../db/client'
import { isSuperadminEmailViaCentral } from './superadminCentral'
import { centralFetch } from './centralFetch'
import type { Env } from '../types'

type Db = ReturnType<typeof getDb>
type UserRow = typeof users.$inferSelect

/** Shown when a superadmin tries to edit their name or title on an instance. */
export const SUPERADMIN_PROFILE_MANAGED_ERROR =
  'Your name and title are managed in the admin dashboard. Change them there.'

/** Shown when an admin tries to edit the name or title of a superadmin or a superadmin-provisioned account. */
export const MEMBER_PROFILE_MANAGED_ERROR =
  "This member's name and title are managed centrally, so they can't be changed here."

/**
 * Copy the central profile in an operator handoff token onto the instance's
 * user row, overwriting name and title (central's `title` maps to `users.title`
 * as it is). A token without the profile claims changes nothing. Returns the row
 * as it now stands.
 */
export async function applyTokenProfile<U extends Pick<UserRow, 'id' | 'name' | 'title'>>(
  db: Db,
  user: U,
  token: { name: string; title: string | null },
): Promise<U> {
  if (token.title === null) return user
  const name = token.name.trim()
  const title = token.title.trim() || null
  if (user.name === name && user.title === title) return user
  await db.update(users).set({ name, title }).where(eq(users.id, user.id))
  return { ...user, name, title }
}

/** How long the background refresh waits on central for a superadmin's profile. */
const CENTRAL_PROFILE_TIMEOUT_MS = 2000

/**
 * After an emailed-link sign-in: if the member is a known superadmin, ask central
 * for their profile and refresh the instance's copy. Members not on the cached
 * superadmin list are never looked up. Central answers `{ profile: null }` when it
 * has nothing to give, and that, anything unexpected, an error, or no answer
 * within the timeout leaves the existing name and title. Never throws. The
 * caller runs it in waitUntil, so no sign-in waits on central.
 */
export async function refreshProfileFromCentral(
  env: Env,
  db: Db,
  user: Pick<UserRow, 'id' | 'email' | 'name' | 'title'>,
): Promise<void> {
  const refresh = async () => {
    if (!(await isSuperadminEmailViaCentral(env, user.email))) return
    const res = await centralFetch(env, '/admin/superadmin/profile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: user.email }),
    })
    if (!res.ok) return
    const { profile } = await res.json<{ profile?: { name?: unknown; title?: unknown } | null }>()
    if (typeof profile?.name !== 'string' || typeof profile?.title !== 'string') return
    await applyTokenProfile(db, user, { name: profile.name, title: profile.title })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, CENTRAL_PROFILE_TIMEOUT_MS) })
  try {
    await Promise.race([refresh(), timeout])
  } catch (err) {
    console.error('[auth/verify] superadmin profile refresh failed:', err instanceof Error ? err.message : err)
  } finally {
    clearTimeout(timer)
  }
}
