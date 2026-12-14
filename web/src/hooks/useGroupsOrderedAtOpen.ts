import { useMemo, useState } from 'react'
import { orderPickedFirst, pickedFirstComparator } from '../lib/pickedFirst'

type Option = { value: string; label: string; count: number }
type Group = { state: string; options: Option[] }
type Frozen = { picked: Set<string>; kept: Map<string, { state: string; option: Option }>; rank: Map<string, number> }

function freeze(groups: readonly Group[], picked: readonly string[]): Frozen {
  const set = new Set(picked)
  const kept = new Map<string, { state: string; option: Option }>()
  for (const g of groups) for (const option of g.options) if (set.has(option.value)) kept.set(option.value, { state: g.state, option })
  const rank = new Map<string, number>()
  for (const g of orderPickedFirst(groups, set)) g.options.forEach((option, i) => rank.set(option.value, i))
  return { picked: set, kept, rank }
}

/**
 * A Subject or Committee list's groups in picked-first order (see `orderPickedFirst`), with the order fixed while the
 * list is `open`: every row keeps the place it had when the list opened, so neither a pick or unpick nor the new counts
 * it brings (under "match any" a pick changes the other rows' counts) move a row. The counts shown stay live, and a
 * pick joins the picked rows the next time the list opens. An option that first appears while the list is open goes
 * after the rows it opened with, in picked-first order. A list that opens before its options load is fixed when they
 * first arrive. A row picked when the list opened that a later change leaves out of `groups`
 * (an unpicked option no bill carries) stays, at zero, so it does not vanish from under the cursor. Closed, the order
 * follows `picked` as it is.
 */
export function useGroupsOrderedAtOpen<G extends Group>(open: boolean, groups: G[], picked: readonly string[]): G[] {
  const [frozen, setFrozen] = useState<Frozen | null>(null)
  // Adjusting state while rendering, React's pattern for state derived from a change in props (as useLoadingOnOpen).
  let current = frozen
  if (!open && frozen) { current = null; setFrozen(null) }
  if (open && !frozen) { current = freeze(groups, picked); setFrozen(current) }
  // A list that opened before its options loaded (Subjects load on open) is fixed when they first arrive, with the picks it opened with.
  else if (open && frozen && frozen.rank.size === 0 && groups.some(g => g.options.length > 0)) {
    current = freeze(groups, [...frozen.picked]); setFrozen(current)
  }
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
    const compare = pickedFirstComparator(current.picked)
    const rank = current.rank
    const placed = (o: Option) => rank.get(o.value) ?? Infinity
    return [...merged]
      .sort((a, b) => a.state.localeCompare(b.state))
      .map(g => ({ ...g, options: [...g.options].sort((x, y) => placed(x) - placed(y) || compare(x, y)) }))
  }, [groups, picked, current])
}
