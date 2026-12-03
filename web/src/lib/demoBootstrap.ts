// What a dated demo's HTML already says about itself (#1139): the Worker writes the demo date, the
// offset in days, and the organization name into <meta> tags (api/src/lib/demoBootstrap.ts), so the
// first render can show the marker and the welcome without waiting for GET /config. Config stays
// the source of truth: wherever it has answered, its values are read instead of these.
// Every other instance, and a Worker that predates this, has no tags and gets null.
import { demoDateOf } from './demoDate'
import { setDemoOffsetDays } from './time'
import { setDemoDate } from './calendarGrid'

export type DemoBootstrap = { demoDate: string; demoOffsetDays: number; associationName: string }

const meta = (name: string) => document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? null

/** The facts from the page's own HTML, or null when it carries none (or they are not a real day and a whole number of days). */
export function demoBootstrap(): DemoBootstrap | null {
  const demoDate = demoDateOf({ demoDate: meta('fv-demo-date') ?? undefined })
  const offset = meta('fv-demo-offset-days')
  const demoOffsetDays = offset !== null && /^-?\d+$/.test(offset) ? Number(offset) : null
  if (!demoDate || demoOffsetDays === null) return null
  return { demoDate, demoOffsetDays, associationName: meta('fv-demo-org') ?? '' }
}

/** Puts the display clock on the bootstrap offset, before the first render. A no-op without the tags. */
export function applyDemoBootstrap(): void {
  const b = demoBootstrap()
  if (!b) return
  setDemoOffsetDays(b.demoOffsetDays)
  // Integration glue (calendar PR + welcome PR): the calendar's today, too.
  setDemoDate(b.demoDate)
}
