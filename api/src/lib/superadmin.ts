// The parent-domain scope for a cookie shared across one registrable domain's
// subdomains (e.g. `.example.com`): the instance reminder cookie, and the expiry
// logout sends for the superadmin cookie operator sign-in used before handoffs. The domain set is supplied by the caller (parsed
// from APP_DOMAINS). An empty list — or a host matching none of the configured
// domains (e.g. a bare *.workers.dev URL) — yields a host-only cookie.
export function getSuperAdminCookieDomain(appUrl: string, appDomains: string[]): string | undefined {
  try {
    const { hostname } = new URL(appUrl)
    for (const apex of appDomains) {
      if (hostname === apex || hostname.endsWith(`.${apex}`)) return `.${apex}`
    }
  } catch {
    // ignore malformed URL
  }
  return undefined
}
