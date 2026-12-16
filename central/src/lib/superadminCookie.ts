import type { Context } from 'hono'
import { deleteCookie } from 'hono/cookie'

/**
 * Expire the `superadmin_jwt` cookie that earlier releases set at dashboard
 * sign-in. Central no longer sets it, and neither central nor instances read
 * it, but browsers keep one until it expires: the emailed-link sign-in and
 * logout both clear it, with the same Domain and Path it was set with, so the
 * browser drops it.
 */
export function expireSuperadminCookie(c: Context, adminAppUrl: string | undefined): void {
  const domain = getSuperadminCookieDomain(adminAppUrl)
  deleteCookie(c, 'superadmin_jwt', { path: '/', secure: true, ...(domain ? { domain } : {}) })
}

/**
 * The Domain the `superadmin_jwt` cookie was set with: the parent of central's
 * `ADMIN_APP_URL` host (`admin.example.com` gives `.example.com`), or undefined
 * for a host-only cookie (unset or malformed URL, IP host, `localhost`, or a bare
 * two-label host). Kept only so the expiry above matches it.
 */
export function getSuperadminCookieDomain(adminAppUrl: string | undefined): string | undefined {
  if (!adminAppUrl) return undefined
  let hostname: string
  try {
    hostname = new URL(adminAppUrl).hostname
  } catch {
    return undefined
  }
  if (!hostname) return undefined
  // localhost / IP literals have no usable parent domain.
  if (hostname === 'localhost') return undefined
  if (isIpHost(hostname)) return undefined

  const labels = hostname.split('.').filter(Boolean)
  // Need at least 3 labels to safely drop one and still leave a registrable
  // parent (e.g. admin.example.com → example.com). A 2-label host (example.com)
  // would drop to `.vote` (a TLD), so we refuse and use a host-only cookie.
  if (labels.length < 3) return undefined

  const parent = labels.slice(1).join('.')
  return `.${parent}`
}

function isIpHost(hostname: string): boolean {
  // IPv6 literals arrive bracketed from URL.hostname for `[::1]` → `[::1]`.
  if (hostname.includes(':') || hostname.startsWith('[')) return true
  // IPv4 dotted-quad.
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)
}
