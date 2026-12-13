import { useMemo, useState } from 'react'
import { orderPickedFirst } from '../lib/pickedFirst'

type Option = { value: string; label: string; count: number }
type Group = { state: string; options: Option[] }
type Frozen = { picked: Set<string>; kept: Map<string, { state: string; option: Option }> }

function freeze(groups: readonly Group[], picked: readonly string[]): Frozen {
  const set = new Set(picked)
  const kept = new Map<string, { state: string; option: Option }>()
  for (const g of groups) for (const option of g.options) if (set.has(option.value)) kept.set(option.value, { state: g.state, option })
  return { picked: set, kept }
}

/**
 * A Subject or Committee list's groups in picked-first order (see `orderPickedFirst`), with the order fixed while the
 * list is `open`: the picked set is read when it opens, so a pick or unpick made in the open list moves no row, and
 * takes effect the next time it opens. A row picked when the list opened that a later change leaves out of `groups`
 * (an unpicked option no bill carries) stays, at zero, so it does not vanish from under the cursor. Closed, the order
 * follows `picked` as it is.
 */
export function useGroupsOrderedAtOpen<G extends Group>(open: boolean, groups: G[], picked: readonly string[]): G[] {
  const [frozen, setFrozen] = useState<Frozen | null>(null)
  // Adjusting state while rendering, React's pattern for state derived from a change in props (as useLoadingOnOpen).
  let current = frozen
  if (!open && frozen) { current = null; setFrozen(null) }
  if (open && !frozen) { current = freeze(groups, picked); setFrozen(current) }
  return useMemo(() => {
    if (!current) return orderPickedFirst(groups, new Set(picked))
    const have = new Set(groups.flatMap(g => g.options.map(o => o.value)))
    const missing = [...current.kept.entries()].filter(([value]) => !have.has(value))
    const merged: G[] = groups.map(g => ({ ...g, options: [...g.options] }))
    for (const [, { state, option }] of missing) {
      let group = merged.find(g => g.state === state)
      if (!group) merged.push(group = { state, options: [] } as unknown as G)
      group.options.push({ ...option, count: 0 })
    }
    return orderPickedFirst(merged, current.picked)
  }, [groups, picked, current])
}
