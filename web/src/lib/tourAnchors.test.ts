import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { TOUR_ANCHORS } from '../../../shared/demoGuide'

// A seed names an anchor and the app finds it by its `data-tour` attribute (#1284), so an anchor
// with no attribute in the app is a stop that is always skipped. Each component's own test checks
// that its anchor renders; this one keeps the list and the app from drifting.
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : []
  })
}
const all = sources(resolve(__dirname, '..')).map((f) => readFileSync(f, 'utf8')).join('\n')

describe('tour anchors', () => {
  it.each(TOUR_ANCHORS)('%s is a data-tour attribute (or the tourAnchor prop that sets it) in the app', (anchor) => {
    expect(all).toMatch(new RegExp(`(data-tour|tourAnchor)="${anchor}"`))
  })
  it('has no data-tour attribute that the shared list does not name', () => {
    const used = [...all.matchAll(/(?:data-tour|tourAnchor)="([a-z-]+)"/g)].map((m) => m[1])
    for (const name of used) expect(TOUR_ANCHORS).toContain(name)
  })
})
