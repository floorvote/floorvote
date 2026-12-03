// When a dated demo's welcome (#1139) was last closed in this browser, so it
// stays away for a week and comes back for a new snapshot.
//
// The record is { snapshot, closedAt }. `snapshot` names what the visitor was
// welcomed to: the demo date and the organization, the two things in config
// that identify a seed's snapshot. A demo that moves to a new date, or to
// another organization, no longer matches, so everyone sees the welcome again.
// The reset epoch (demoResetAt) is deliberately not part of it: the demo resets
// every few hours and the welcome must not come back each time.
//
// `closedAt` is the REAL clock (Date.now()), never the display clock. On a
// dated demo the display clock is held on the demo date: its offset grows by a
// day every day, so seven days never pass on it and the welcome would never
// return. How long ago a visitor was here is a fact about the visitor's own
// week, not about the snapshot.
import type { AppConfig } from '../context/ConfigContext'

const KEY = 'floorvote:demo:welcomeSeen'

/** How long a closed welcome stays away. */
export const WELCOME_REST_MS = 7 * 24 * 60 * 60 * 1000

export function demoSnapshotKey(demoDate: string, config: Pick<AppConfig, 'associationName'> | null): string {
  return `${demoDate}|${config?.associationName ?? ''}`
}

/**
 * True when this browser closed the welcome for this snapshot less than seven
 * days before `now`. Anything else stored there reads as not seen: the first
 * version's bare "true", broken JSON, another snapshot, a close time that is
 * missing, not a number, or in the future. Never throws.
 */
export function welcomeSeenRecently(snapshot: string, now: number): boolean {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (typeof stored !== 'object' || stored === null) return false
    const { snapshot: seenSnapshot, closedAt } = stored as { snapshot?: unknown; closedAt?: unknown }
    if (seenSnapshot !== snapshot) return false
    if (typeof closedAt !== 'number' || !Number.isFinite(closedAt)) return false
    const age = now - closedAt
    return age >= 0 && age < WELCOME_REST_MS
  } catch {
    return false
  }
}

export function rememberWelcomeClosed(snapshot: string, now: number): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ snapshot, closedAt: now }))
  } catch {
    // Storage is off (private browsing): the welcome shows again next visit.
  }
}
