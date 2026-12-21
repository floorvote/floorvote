import { createContext, useContext, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { TourAnchor } from '../../../shared/demoGuide'

// Which anchor the demo tour's current stop points at (#1284), for a page that lays itself out a little differently
// while the tour shows it: the agenda lands today SCROLL_MARGIN below its header during the calendar stop, where the
// tour lands it, instead of its usual 12px. The tour sets it (DemoTour) and clears it when it ends. Outside a demo,
// or with no provider, nothing is set.

type Value = { anchor: TourAnchor | null; setAnchor: (anchor: TourAnchor | null) => void }
const DemoTourStopContext = createContext<Value>({ anchor: null, setAnchor: () => {} })

export function DemoTourStopProvider({ children }: { children: ReactNode }) {
  const [anchor, setAnchor] = useState<TourAnchor | null>(null)
  const value = useMemo(() => ({ anchor, setAnchor }), [anchor])
  return <DemoTourStopContext.Provider value={value}>{children}</DemoTourStopContext.Provider>
}

/** The anchor of the tour's current stop, or null when no tour is running. */
export function useDemoTourStop(): TourAnchor | null {
  return useContext(DemoTourStopContext).anchor
}

/** For the tour: says which anchor its current stop points at (null when it ends). Stable across renders. */
export function useSetDemoTourStop(): (anchor: TourAnchor | null) => void {
  return useContext(DemoTourStopContext).setAnchor
}
