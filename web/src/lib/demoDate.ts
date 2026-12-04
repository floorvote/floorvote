// The dated demo (#1132): a demo whose seed declares a demo date shows the
// legislative record as of that day. This file is the one read of that date
// from GET /config for the welcome screen and the marker.
import type { AppConfig } from '../context/ConfigContext'

/**
 * The demo date as a calendar day ("2026-03-06"), or null when config has not
 * loaded or the instance is not running a dated seed, or the value is not a real day. The config route sends
 * `demoDate` only on a dated demo, so null is the answer everywhere else.
 */
export function demoDateOf(config: Pick<AppConfig, 'demoDate'> | null): string | null {
  const value = config?.demoDate
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  // A real day reads back unchanged: "2026-13-45" does not parse and
  // "2026-02-30" rolls into March. Either falls back to the undated banner.
  const day = new Date(`${value}T00:00:00Z`)
  return !isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value ? value : null
}

/**
 * A demo's organization name as its people would say it. The demo reset stores
 * the name as "Demo — Lake Michigan Alliance" for the sidebar and the tab title;
 * a sentence that already says the organization is fictional wants it bare.
 */
export function demoOrgName(associationName: string | undefined): string {
  return (associationName ?? '').replace(/^Demo\s+[—–-]\s+/, '')
}
