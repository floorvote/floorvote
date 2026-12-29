import type { BillFilter } from '../../../shared/billFilter'
import type { FacetCounts } from '../pages/BillList/types'

/**
 * The Session menu's rows and picks (#1332). The Session filter is three URL keys (`sessionStatus`, `year`, `sessionName`),
 * and the menu, the phone sheet, and the filter bar all hold it as one list of picks, each a value that says which key it
 * is: `status:current`, `year:2026`, `name:CA:2025-2026 Regular Session`.
 */

/** One row of the menu: its pick value, the label shown, its count, and whether it is a past session (drawn with the Past pill). */
export type SessionOption = { value: string; label: string; count: number; past?: boolean; years?: { start: number; end: number } }

/**
 * A block of rows under one heading, or under none (`heading` null: the rows above the headings, or every row of a flat list).
 * `state` is the block's key, and what `useGroupsOrderedAtOpen` calls a group's state.
 */
export type SessionMenuGroup = { state: string; heading: string | null; options: SessionOption[] }

/** The counts the menu is built from: the facets' Session counts. An API older than the Session filter sends none. */
export type SessionCounts = Partial<Pick<FacetCounts, 'sessionStatus' | 'year' | 'sessionName' | 'sessionInfo'>>

const STATUS = 'status:'
const YEAR = 'year:'
const NAME = 'name:'

/** A session's `STATE:name` value, as the facets key it, split. A value with no state names it in every state. */
function splitName(value: string): { state: string; name: string } {
  const m = /^([A-Z]{2}):(.+)$/s.exec(value)
  return m ? { state: m[1], name: m[2] } : { state: '', name: value }
}

type Picks = Pick<BillFilter, 'sessionStatus' | 'year' | 'sessionName'>

/** The Session filter's three keys as one list of picks: the status, then the years, then the named sessions. */
export function sessionPicksOf(f: { sessionStatus: readonly string[]; year: readonly string[]; sessionName: readonly string[] }): string[] {
  return [
    ...f.sessionStatus.map(v => STATUS + v),
    ...f.year.map(v => YEAR + v),
    ...f.sessionName.map(v => NAME + v),
  ]
}

/** A list of picks written as the filter's three keys. */
export function sessionPatchOf(picks: readonly string[]): { sessionStatus: Picks['sessionStatus']; year: string[]; sessionName: string[] } {
  const of = (prefix: string) => picks.filter(p => p.startsWith(prefix)).map(p => p.slice(prefix.length))
  return {
    sessionStatus: of(STATUS) as unknown as Picks['sessionStatus'],
    year: of(YEAR),
    sessionName: of(NAME),
  }
}

/** A pick's label on a chip or the menu's trigger: Current, Past, "Met in 2026", or the session's name (after its state on an instance that spans several). */
export function sessionChipLabel(pick: string, isMultiState: boolean): string {
  if (pick.startsWith(STATUS)) return pick.slice(STATUS.length) === 'current' ? 'Current' : 'Past'
  if (pick.startsWith(YEAR)) return `Met in ${pick.slice(YEAR.length)}`
  const { state, name } = splitName(pick.slice(NAME.length))
  return isMultiState && state ? `${state}: ${name}` : name
}

/** The latest year in a session's name, which orders a session the copy lists no years for ("2025-2026 Regular Session"). */
function nameYear(name: string): number {
  const years = [...name.matchAll(/\b(19|20)\d{2}\b/g)].map(m => Number(m[0]))
  return years.length > 0 ? Math.max(...years) : 0
}

/**
 * The menu's rows in order: Current sessions and Past sessions, the years sessions met in under a "Met in" heading, then each
 * jurisdiction's named sessions under its heading, newest first. `flat` (one jurisdiction in view) drops the headings and the
 * years, leaving the status rows and the named sessions in one list. A pick the counts leave out stays at zero, so it can be
 * unchecked (an old link's year stays even in a flat list, as "Met in 2026").
 */
export function sessionMenuGroups({ counts, picked, flat }: { counts: SessionCounts; picked: readonly string[]; flat: boolean }): SessionMenuGroup[] {
  const status = counts.sessionStatus ?? {}
  const pickedYears = picked.filter(p => p.startsWith(YEAR)).map(p => p.slice(YEAR.length))
  const years = new Set([...(flat ? [] : Object.keys(counts.year ?? {})), ...pickedYears])
  const names = new Map<string, number>(Object.entries(counts.sessionName ?? {}))
  for (const p of picked) if (p.startsWith(NAME)) names.set(p.slice(NAME.length), names.get(p.slice(NAME.length)) ?? 0)

  const top: SessionOption[] = [
    { value: `${STATUS}current`, label: 'Current sessions', count: status.current ?? 0 },
    { value: `${STATUS}past`, label: 'Past sessions', count: status.past ?? 0 },
  ]
  const yearRows = [...years].filter(y => y !== '' && !isNaN(Number(y))).sort((a, b) => Number(b) - Number(a))
    .map(y => ({ value: YEAR + y, label: flat ? `Met in ${y}` : y, count: counts.year?.[y] ?? 0 }))

  const byState = new Map<string, SessionOption[]>()
  for (const [key, count] of names) {
    const info = counts.sessionInfo?.[key]
    const { state, name } = info ? { state: info.state, name: info.name } : splitName(key)
    const rows = byState.get(state) ?? []
    const years = info?.yearEnd != null ? { start: info.yearStart ?? info.yearEnd, end: info.yearEnd } : null
    rows.push({ value: NAME + key, label: name, count, ...(info?.current === false ? { past: true } : {}), ...(years ? { years } : {}) })
    byState.set(state, rows)
  }
  // Newest first by the session copy's years (end year, then start year), or by the year in the name where the copy has none.
  const endOf = (o: SessionOption) => o.years?.end ?? nameYear(o.label)
  const startOf = (o: SessionOption) => o.years?.start ?? endOf(o)
  const ranked = (rows: SessionOption[]) => rows.sort((a, b) =>
    endOf(b) - endOf(a) || startOf(b) - startOf(a) || Number(!!a.past) - Number(!!b.past) || a.label.localeCompare(b.label))

  if (flat) {
    const all = ranked([...byState.values()].flat())
    return [{ state: 'sessions', heading: null, options: [...top, ...yearRows, ...all] }]
  }
  return [
    { state: 'status', heading: null, options: top },
    ...(yearRows.length > 0 ? [{ state: 'years', heading: 'Met in', options: yearRows }] : []),
    ...[...byState.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([state, rows]) => ({ state: `state:${state}`, heading: state || 'Any state', options: ranked(rows) })),
  ]
}
