/** An option in a state-grouped filter list (Subject, Committee): its value, the label shown, and its bill count. */
type CountedOption = { value: string; label: string; count: number }
type StateGroup<O extends CountedOption> = { state: string; options: O[] }

/**
 * The one ordering rule for the Subject and Committee lists: within a state, the options in `picked` first, then the
 * rest, each run by count (most first) and then by label. `picked` is a parameter so a list can be ordered by the
 * selection at one moment, not the live one (see `useGroupsOrderedAtOpen`).
 */
export function pickedFirstComparator(picked: ReadonlySet<string>) {
  return (x: CountedOption, y: CountedOption): number =>
    Number(picked.has(y.value)) - Number(picked.has(x.value)) || y.count - x.count || x.label.localeCompare(y.label)
}

/** `groups` in state order, each state's options in the picked-first order for `picked`. A copy: `groups` is left as is. */
export function orderPickedFirst<O extends CountedOption, G extends StateGroup<O>>(groups: readonly G[], picked: ReadonlySet<string>): G[] {
  const compare = pickedFirstComparator(picked)
  return [...groups]
    .sort((a, b) => a.state.localeCompare(b.state))
    .map(g => ({ ...g, options: [...g.options].sort(compare) }))
}
