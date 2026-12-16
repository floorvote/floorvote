import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../db/schema'
import { isSuperAdmin } from './adminAuth'
import { signSuperadminJwt } from './superadminJwt'
import { getSuperadminProfile } from './superadminProfile'
import type { Env } from '../types'

export function isSuperadminEmail(env: Env, email: string): boolean {
  return isSuperAdmin((email ?? '').toLowerCase().trim(), env.SUPERADMIN_EMAILS)
}

/**
 * Mint the one-minute token that signs `email` in to the instance at `aud` (its
 * origin), in the browser that holds `state`. Carries the superadmin's saved
 * name and title; without a saved profile the token has no title claim, and the
 * instance leaves its copy alone. Null when `email` isn't a superadmin or no
 * private key is set.
 */
export async function mintHandoffToken(
  env: Env,
  email: string,
  aud: string,
  state: string,
): Promise<string | null> {
  const e = (email ?? '').toLowerCase().trim()
  if (!e || !env.SUPERADMIN_JWT_PRIVATE_KEY || !isSuperadminEmail(env, e)) return null
  const profile = await getSuperadminProfile(drizzle(env.DB, { schema }), e)
  return signSuperadminJwt(e, profile?.name ?? '', env.SUPERADMIN_JWT_PRIVATE_KEY, { aud, state, title: profile?.title })
}
