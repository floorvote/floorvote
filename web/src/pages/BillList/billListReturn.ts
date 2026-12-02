import { PAGE_SIZE } from './constants'

/**
 * What the list leaves in its history entry when the user opens a bill, so Back can put the list where it was.
 * `billsScroll` is the pixel offset; the rest names the bill, which survives a remount that the pixel offset doesn't
 * (the new virtualizer has measured none of the rows above, so the same offset lands on other bills).
 */
export interface BillListAnchor {
  id: string
  /** Where the bill's top sat relative to the scroll position, in px (negative when partly scrolled out). */
  offset: number
  /** The page of results the bill was on. Bounds the search for it on return. */
  page?: number
  /** The bill listed after it, to land on when the opened one is gone (acting on it can remove it from the filter). */
  nextId?: string
}
export interface BillListReturn { pixel: number; anchor?: BillListAnchor }

/** How many pages to load looking for the bill when the entry doesn't say which page it was on. */
const DEFAULT_PAGE_CAP = 3

export function pageOfIndex(index: number): number {
  return Math.floor(index / PAGE_SIZE) + 1
}

/** The last page to load while looking for the anchor: one past its own, in case a re-sort moved it later. */
export function lastPageToSearch(anchor: BillListAnchor): number {
  return typeof anchor.page === 'number' ? anchor.page + 1 : DEFAULT_PAGE_CAP
}

/** Reads what `history.replaceState` left, tolerating the older shape (pixel only) and anything malformed. */
export function readListReturn(state: unknown): BillListReturn | null {
  const st = state as { billsScroll?: unknown; billsAnchor?: Record<string, unknown> } | null
  if (typeof st?.billsScroll !== 'number') return null
  const a = st.billsAnchor
  if (typeof a?.id !== 'string' || typeof a.offset !== 'number') return { pixel: st.billsScroll }
  return {
    pixel: st.billsScroll,
    anchor: {
      id: a.id,
      offset: a.offset,
      page: typeof a.page === 'number' ? a.page : undefined,
      nextId: typeof a.nextId === 'string' ? a.nextId : undefined,
    },
  }
}
