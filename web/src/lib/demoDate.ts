// The dated demo (#1132): a demo whose seed declares a date shows the
// legislative record as of that day. This file is the web app's one read of
// that date from GET /config for the welcome screen and the marker.

/**
 * The demo date as a calendar day ("2026-03-06"), or null when config has not
 * loaded or the instance is not a dated demo. The config route sends the field
 * only on a dated demo, so null is the answer everywhere else.
 */
export function demoDateOf(config: unknown): string | null {
  const value = (config as { demoDate?: unknown } | null)?.demoDate
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null
}

/**
 * A demo's organization name as its people would say it. The demo reset stores
 * the name as "Demo — Lake Michigan Alliance" for the sidebar and the tab title;
 * a sentence that already says the organization is fictional wants it bare.
 */
export function demoOrgName(associationName: string | undefined): string {
  return (associationName ?? '').replace(/^Demo\s+[—–-]\s+/, '')
}
