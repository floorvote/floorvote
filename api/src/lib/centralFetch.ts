import { HANDLE_FORM_HEADER, HANDLE_FORM_NEUTRAL } from '../../../shared/billHandle'
import type { Env } from '../types'
import { demoCutoffDate } from './demoCutoff'
import { fetchCentralAsOf } from './centralAsOf'

/**
 * Fetch from central Worker.
 *
 * Production (service binding present): central exposes a named `TenantApi`
 * WorkerEntrypoint that is reachable ONLY over same-account bindings, never the
 * public internet. It injects the admin secret server-side, so we do NOT attach
 * `x-admin-secret` here — this OUTBOUND path no longer transmits the secret.
 * (Inbound — central→tenant calls such as the engagement-stats pull — go over
 * the `CentralApi` RPC binding, which carries no secret. Central no longer calls
 * `/api/internal/*` over HTTP for an un-bound tenant, it skips that tenant. The
 * routes still validate against `CENTRAL_ADMIN_SECRET` for callers that use them,
 * but a deployment where every tenant has the CentralApi binding needs no
 * `CENTRAL_ADMIN_SECRET` on tenants in either direction.)
 *
 * Local dev (no binding): fall back to a plain HTTP fetch against
 * CENTRAL_API_URL, which still requires the shared `x-admin-secret` header
 * (verified by central's route middleware). CENTRAL_ADMIN_SECRET lives in
 * api/.dev.vars for this path too.
 *
 * Cloudflare blocks outbound fetch() to *.workers.dev from within a Worker
 * (error 1042); the CENTRAL binding bypasses that for Worker-to-Worker calls.
 *
 * Central's machine API is mounted under `/api/*` (so its prefixes no longer
 * shadow the dashboard SPA's client routes). Callers still pass the bare path
 * (`/bills/...`, `/tenants/...`, `/admin/...`); this is the single place that
 * prepends `/api`.
 *
 * Every request says this instance reads neutral bill handles
 * (`HANDLE_FORM_HEADER`, #305), so central names bills to it as `bill:<n>` in
 * its answers. An older instance sends no header and gets `legiscan:<n>`.
 *
 * IMPORTANT: the LegiScan central `TenantApi` entrypoint is DENY-BY-DEFAULT
 * (central/src/lib/tenantSurface.ts). A path NOT on that allowlist is 403'd
 * before it reaches the route — silently, on every tenant. When you add a new
 * `centralFetch(...)` path here, you MUST also add it to ALLOW in tenantSurface.ts
 * and to the canonical caller list in tenantSurface.test.ts, and give it a
 * decision in CENTRAL_READS (lib/centralAsOf.ts).
 *
 * A dated demo (one whose seed declares a demo date) shows the record as of
 * that date, so what central answers it is cut to the date here, where every
 * answer comes in (lib/centralAsOf.ts). Every other instance has no demo date
 * and is handed central's answer itself, untouched: the promise the binding or
 * `fetch` returned.
 */
export function centralFetch(env: Env, path: string, init?: RequestInit): Promise<Response> {
  // A rejected promise, not a synchronous throw, so a caller that chains
  // .then/.catch sees the refusal the way it sees any failed request.
  try { assertCentralPath(path) } catch (err) { return Promise.reject(err) }
  const cutoff = demoCutoffDate(env)
  if (cutoff === null) return sendToCentral(env, path, init)
  return fetchCentralAsOf((p, i) => sendToCentral(env, p, i), path, init, cutoff)
}

/**
 * Fails closed on a path that URL parsing could turn into a different route:
 * a `.` or `..` segment, a backslash, an encoded slash or dot, or any control
 * character. Callers put request data into a segment with encodeURIComponent
 * (which leaves none of these); this refuses, before any request, the ones that
 * did not. Dots inside a segment (`acme.v2`) and anything in the query are fine.
 * The message leaves the path out so request text never reaches the logs.
 */
export function assertCentralPath(path: string): void {
  const pathPart = path.split(/[?#]/)[0]
  if (
    /[\u0000-\u001f\u007f]/.test(path)
    || /\\|%2[ef]/i.test(pathPart)
    || pathPart.split('/').some(segment => segment === '.' || segment === '..')
  ) {
    throw new Error('refusing a central path that could leave its route')
  }
}

function sendToCentral(env: Env, path: string, init?: RequestInit): Promise<Response> {
  try { assertCentralPath(path) } catch (err) { return Promise.reject(err) }
  const apiPath = `/api${path}`
  const headers: Record<string, string> = {
    ...Object.fromEntries(new Headers(init?.headers).entries()),
    [HANDLE_FORM_HEADER]: HANDLE_FORM_NEUTRAL,
  }
  if (env.CENTRAL) {
    return env.CENTRAL.fetch(new Request(`https://central${apiPath}`, { ...init, headers }))
  }

  headers['x-admin-secret'] = env.CENTRAL_ADMIN_SECRET ?? ''
  return fetch(`${env.CENTRAL_API_URL}${apiPath}`, { ...init, headers })
}
