import { env } from 'cloudflare:test'
import { app } from '../src/index'
import { getDb } from '../src/db/client'
import { associationConfig } from '../src/db/schema'
import { DASHBOARD_URL_KEY } from '../src/lib/bodyEvents'
import { signSuperadminJwt } from '../../shared/superadminJwt'

// Signs a superadmin in to the test instance the way a browser does it: start a
// handoff at the instance, get a token from "central" for that instance and that
// browser's state, and bring it back to the callback.

// Throwaway ES256 test keypair (no production value). Its public half is
// SUPERADMIN_JWT_PUBLIC_KEY in vitest.config.mts, so tokens signed here verify.
export const TEST_SUPERADMIN_PRIV = '{"key_ops":["sign"],"ext":true,"kty":"EC","x":"jMeKJ1Tf0sgE37Rzg02ARwUKvJ2hF6Zy2gI3mluSjpg","y":"vJ0-S0RvpYh3Z87ti61CrBjprBhpmiA4WujS6_Yb_lQ","crv":"P-256","d":"goMnWG7NT0ErjBM6BH8a_rf1hUjMvLB3o3h4f5sE-aY"}'

/** Where the test instance believes central's dashboard lives. */
export const TEST_DASHBOARD_URL = 'https://admin.example.test'

/** The test instance's own origin, from APP_URL in vitest.config.mts. */
export const instanceOrigin = (bindings: { APP_URL?: string } = env) => new URL(bindings.APP_URL!).origin

/** Store the dashboard address the way the hourly body-events sync does. */
export async function seedDashboardUrl(url = TEST_DASHBOARD_URL): Promise<void> {
  await getDb(env.DB).insert(associationConfig).values({ key: DASHBOARD_URL_KEY, value: url })
    .onConflictDoUpdate({ target: associationConfig.key, set: { value: url } })
}

/** The `name=value` of one Set-Cookie on a response, or null. */
export function cookieFrom(res: Response, name: string): string | null {
  for (const line of res.headers.getSetCookie()) {
    const m = new RegExp(`^${name.replace(/[-]/g, '\\-')}=([^;]*)`).exec(line)
    if (m) return m[1]
  }
  return null
}

/**
 * Start a handoff, as a click on the instance's own sign-in page does (on the
 * instance's host, `Sec-Fetch-Site: same-origin`) unless `headers` says
 * otherwise. Returns the secret the instance put in its cookie and the state it
 * sent to the dashboard.
 */
export async function startHandoff(
  bindings: object = env,
  headers: Record<string, string> = { 'Sec-Fetch-Site': 'same-origin' },
  url = `${instanceOrigin(bindings as { APP_URL?: string })}/api/auth/operator/start`,
): Promise<{ res: Response; state: string | null; cookie: string | null }> {
  const res = await app.request(url, { headers }, bindings)
  const to = res.headers.get('location')
  const state = to ? new URL(to).searchParams.get('state') : null
  return { res, state, cookie: cookieFrom(res, '__Host-operator_state') }
}

/** Bring a token back to the callback with the given handoff cookie. */
export function callback(token: string, cookie: string | null, bindings: object = env): Promise<Response> {
  return Promise.resolve(app.request(
    `/api/auth/operator/callback?token=${encodeURIComponent(token)}`,
    { headers: cookie === null ? {} : { Cookie: `__Host-operator_state=${cookie}` } },
    bindings,
  ))
}

/**
 * The whole handoff for `email`. Returns the callback's response and the
 * session token it set (null when the sign-in was refused). `title` set means
 * the token carries the central profile, as central sends it.
 */
export async function operatorSignIn(
  email: string,
  opts: { name?: string; title?: string; bindings?: object } = {},
): Promise<{ res: Response; session: string | null }> {
  const bindings = opts.bindings ?? env
  await seedDashboardUrl()
  const { state, cookie } = await startHandoff(bindings)
  if (!state) throw new Error('the instance did not start a handoff')
  const token = await signSuperadminJwt(email, opts.name ?? 'Super Admin', TEST_SUPERADMIN_PRIV, {
    aud: instanceOrigin(bindings as { APP_URL?: string }),
    state,
    ...(opts.title === undefined ? {} : { title: opts.title }),
  })
  const res = await callback(token, cookie, bindings)
  return { res, session: cookieFrom(res, 'session') || null }
}
