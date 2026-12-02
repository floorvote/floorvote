import { useEffect, useState } from 'react'

export type Series = {
  tenants: { id: string; name: string; active?: boolean }[]
  dates: string[]
  metrics: Record<string, Record<string, (number | null)[]>>
}

// Metrics the server offers an "internal users excluded" variant for (`<key>__excl`).
const EXCLUDABLE = new Set([
  'total_members', 'active_members_7d', 'active_members_30d',
  'votes_cast', 'comments_written', 'comment_reactions',
])

const EXCLUDE_INTERNAL_KEY = 'adoption.excludeInternal'
const SHOW_INACTIVE_KEY = 'adoption.showInactive'

function usePersistedFlag(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [value, setValue] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw === null ? initial : raw === '1'
    } catch { return initial }
  })
  useEffect(() => {
    try { localStorage.setItem(key, value ? '1' : '0') } catch { /* ignore */ }
  }, [key, value])
  return [value, setValue]
}

/** Overview and Adoption share this choice. On by default. */
export const useExcludeInternal = () => usePersistedFlag(EXCLUDE_INTERNAL_KEY, true)
/** Overview and Adoption share this choice. Off by default. */
export const useShowInactive = () => usePersistedFlag(SHOW_INACTIVE_KEY, false)

/**
 * One tenant's values for a metric, one per date. With exclusion on, the `__excl` variant replaces the
 * raw value on each date that has one; a date without one keeps the raw value (historical rows, or no
 * domains set when it was collected).
 */
export function metricValues(series: Series, key: string, tenantId: string, excludeInternal: boolean): (number | null)[] {
  const base = series.metrics[key]?.[tenantId] ?? series.dates.map(() => null)
  const excl = excludeInternal && EXCLUDABLE.has(key) ? series.metrics[`${key}__excl`]?.[tenantId] : undefined
  return excl ? base.map((v, i) => (excl[i] != null ? excl[i] : v)) : base
}

export function sumDown(arrays: (number | null)[][]): (number | null)[] {
  if (arrays.length === 0) return []
  const len = arrays[0].length
  const out: (number | null)[] = []
  for (let i = 0; i < len; i++) {
    let sum = 0
    let any = false
    for (const a of arrays) {
      const v = a[i]
      if (v !== null && v !== undefined) { sum += v; any = true }
    }
    out.push(any ? sum : null)
  }
  return out
}

export function lastValue(arr: (number | null)[]): number | null {
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i] !== null) return arr[i]
  return null
}

/** The latest total across tenants: each tenant's own latest value, summed, so a tenant that lags a date still counts. Null when none reported. */
export function latestTotal(arrays: (number | null)[][]): number | null {
  let sum = 0
  let any = false
  for (const a of arrays) {
    const v = lastValue(a)
    if (v !== null) { sum += v; any = true }
  }
  return any ? sum : null
}
