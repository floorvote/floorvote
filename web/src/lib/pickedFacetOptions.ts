/** One subject in the Subject filter: its "STATE:label" value, the label shown, and its count. */
export type SubjectOption = { value: string; label: string; count: number }
/** A state's subjects. Grouped by state, since the vocabularies are not comparable across states. */
export type SubjectGroup = { state: string; options: SubjectOption[] }

/**
 * The Subject filter's options (#1206), from the facets' counts: grouped by state, each state's subjects by count and
 * then by name. A subject picked that the counts leave out (the other filters left it no bills) is kept at zero, under
 * its own state, so it can be unpicked, as `committeeGroups` keeps a picked committee. A value with no state is left out.
 */
export function subjectGroupsOf(counts: Record<string, number> | undefined, picked: readonly string[] = []): SubjectGroup[] {
  const byState = new Map<string, SubjectOption[]>()
  const all = { ...Object.fromEntries(picked.map(value => [value, 0])), ...(counts ?? {}) }
  for (const [value, count] of Object.entries(all)) {
    const idx = value.indexOf(':')
    if (idx <= 0) continue
    const state = value.slice(0, idx)
    let options = byState.get(state)
    if (!options) byState.set(state, options = [])
    options.push({ value, label: value.slice(idx + 1), count })
  }
  return [...byState.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([state, options]) => ({
      state,
      options: options.sort((x, y) => y.count - x.count || x.label.localeCompare(y.label)),
    }))
}

/**
 * The Session year filter's years (#1206), most recent first: the facets' years with bills, plus any year picked that the
 * counts leave out, so a picked year can be unpicked.
 */
export function yearKeysOf(counts: Record<string, number> | undefined, picked: readonly number[] = []): string[] {
  return [...new Set([...Object.keys(counts ?? {}).map(Number), ...picked])]
    .filter(n => !isNaN(n) && n > 0)
    .sort((a, b) => b - a)
    .map(String)
}
