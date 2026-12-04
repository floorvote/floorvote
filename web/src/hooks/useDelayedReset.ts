import { useCallback, useEffect, useRef } from 'react'

/**
 * Schedules the delayed clear of a transient "Saved" flag or result line. Returns `schedule(key, fn, ms)`: a later
 * call with the same key replaces the pending one (a repeat save restarts its own countdown instead of being cut
 * short by the first), and every pending timer is cancelled on unmount so nothing sets state on a gone page.
 */
export function useDelayedReset(): (key: string, fn: () => void, ms: number) => void {
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const pending = timers.current
    return () => {
      pending.forEach(clearTimeout)
      pending.clear()
    }
  }, [])
  return useCallback((key, fn, ms) => {
    clearTimeout(timers.current.get(key))
    timers.current.set(key, setTimeout(() => { timers.current.delete(key); fn() }, ms))
  }, [])
}
