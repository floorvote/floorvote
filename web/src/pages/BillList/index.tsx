import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import React from 'react'
import { useLocation, useNavigate, useSearchParams, type LoaderFunctionArgs } from 'react-router-dom'
import { useVirtualizer } from '@tanstack/react-virtual'
import { BulkActionBar } from '../../components/BulkActionBar'
import { apiFetch, ApiError } from '../../lib/api'
import { apiFetchForLoader, UNBLOCK_AT_MS } from '../../lib/loaderFetch'
import { decodeStatus } from '../../lib/legislativeStatus'
import { usePageTitle } from '../../hooks/usePageTitle'
import { useAuth } from '../../hooks/useAuth'
import { useScrolledUnder } from '../../hooks/useScrolledUnder'
import { FilterSheet } from '../../components/FilterSheet'
import { HoverTooltip } from '../../components/HoverTooltip'
import { useSidebarRefresh } from '../../context/SidebarRefreshContext'
import { useDemo } from '../../context/DemoContext'
import { useConfig } from '../../context/ConfigContext'
import { useDiscussionOn } from '../../hooks/useDiscussionOn'
import { CARD } from '../../lib/cardStyle'
import { color, radius, fontSize, fontWeight } from '../../styles/tokens'
import { TABLE_BORDER, TABLE_HEADER_ROW } from '../../styles/tableChrome'
import { billUrl } from '../../lib/sessionSlug'
import { orgPositionLabel, DEFAULT_ORG_NOUN } from '../../lib/orgNoun'
import { BillRow } from './BillRow'
import { sessionDivider } from './sessionDivider'
import { FilterDropdown, SessionFilterDropdown, SortHeader, sortDescription, SubjectFilterDropdown } from './FilterPanel'
import { COMMITTEE_FILTER_HINT, CommitteeFilterDropdown } from './CommitteeFilter'
import { overloadDelayMs, useOverloadRetry } from './overloadRetry'
import { PAGE_SIZE, OUTER_GRID, CHIP_GRID, CHIP_GRID_MULTISTATE, CHIP_GAP, ROW_PADDING_LEFT, ROW_PADDING_RIGHT } from './constants'
import type { Bill, CustomFieldDef, FacetCounts, NormalizedSession } from './types'
import type { CommitteeInfo } from '../../lib/committeeGroups'
import { useBillSort } from '../../hooks/useBillSort'
import { SEARCH_DEBOUNCE_MS, useBillFilters } from '../../hooks/useBillFilters'
import { useBulkActions } from '../../hooks/useBulkActions'
import { billsApiParams, billsApiParamsFromSearch, billsFacetParams, searchFromListUrl } from './billsQuery'
import { serializeBillFilter } from '../../../../shared/billFilter'
import { searchWarnings } from '../../../../shared/searchLimits'
import { STAGE_FILTER_LABEL, filterDimensionLabel, isFilterDimensionVisible, isStatusGroupedByStage } from '../../lib/filterDimensions'
import { useStageFilterUseful } from '../../lib/capabilities'
import { filterableCustomFields } from '../../lib/customFieldFilters'
import { ViewSwitcher, type SavedView } from './ViewSwitcher'
import { SaveViewButton } from './SaveViewButton'
import { AddDraftButton } from './AddDraftButton'
import { SearchClearButton } from './SearchClearButton'
import { findActiveView, normalizeViewQuery, matchesUrlIdentifier } from '../../lib/savedViews'
import { readListReturn, lastPageToSearch, type BillListReturn } from './billListReturn'
import { buildActiveFilterGroups, buildScopeChips } from './activeFilterGroups'
import { ActiveFilterBar } from './ActiveFilterBar'
import { FilterToggle } from '../../components/ui/FilterToggle'

// Module-level cache for instant render when returning from BillDetail
type BillsListPage = { bills: Bill[]; total: number; totalPages: number }
let billsListCache: { params: string; page: BillsListPage } | null = null
let cachedCustomFieldDefs: CustomFieldDef[] | null = null
let cachedFacetCounts: FacetCounts | null = null
export const knownStates: Set<string> = new Set()
export const knownSessions: Set<string> = new Set()
export const knownStatuses: Set<string> = new Set()
/** Each status label seen in a facets reply, with the stage and rank it came with, so a status with no bills now still sits under its stage. */
export const knownStatusGroups: Map<string, { stage: string | null; rank: number }> = new Map()
export const knownTagsCache: Set<string> = new Set()

/** Forgets the facet counts and the states seen so far, as a page opened fresh does. For tests, which share one module between pages. */
export function resetFacetCache(): void {
  cachedFacetCounts = null
  knownStates.clear()
}

/** The divider row heading the block of bills below it, current or past (#1331). It scrolls with the rows. */
function SessionDividerRow({ label }: { label: string }) {
  return (
    <div
      data-session-divider=""
      role="separator"
      aria-label={label}
      style={{
        padding: '6px 16px', background: color.surfaceSubtle, color: color.textSecondary,
        borderTop: `1px solid ${color.borderDefault}`, borderBottom: `1px solid ${color.borderDefault}`,
        fontSize: fontSize.sm, fontWeight: fontWeight.semibold, textTransform: 'uppercase', letterSpacing: '0.04em',
      }}
    >
      {label}
    </div>
  )
}

/**
 * The Subject filter's hover text. The caveat about legislatures that assign
 * no subjects appears only when a covered state has none, and never names one.
 * `*` coverage means the states the instance has bills in (`billStates`). A
 * state has subjects if `subjectStates` lists it: every state with any subject,
 * suppressed ones excluded, independent of the active filters, unlike the
 * subject facet, which a state or search filter can empty of a state that does
 * have subjects. Not known yet means no caveat.
 */
function subjectFilterTooltip(coverage: string[], subjectStates?: string[], billStates?: string[]): string {
  const base = 'Filter by legislature-assigned subject.'
  if (!subjectStates) return base
  const covered = coverage.includes('*') ? (billStates ?? []) : coverage
  return covered.some(s => !subjectStates.includes(s)) ? `${base} Not all legislatures assign subjects.` : base
}

/**
 * Read-only peek at the warmed first-page cache. The cache stays module-private
 * on purpose; this exists because "billListLoader's fast path warmed it" has no
 * other observable effect short of rendering the whole list, and that fast path
 * is precisely what the loader's race can lose. Reads only — nothing outside
 * this module writes the cache.
 */
export function peekBillsListCache(): { params: string; page: BillsListPage } | null {
  return billsListCache
}

/**
 * The custom-field definitions the Bills page last loaded ([] before it has).
 * Anything that builds a /bills request from a list URL passes them to
 * billsApiParams so a slug in the URL becomes the field id, matching the cache key.
 */
export function peekCustomFieldDefs(): CustomFieldDef[] {
  return cachedCustomFieldDefs ?? []
}

const LIST_RETRYING = 'The list could not load. Retrying…'
const LIST_COULD_NOT_LOAD = 'The list could not load. Reload the page to try again.'

// Loader-only cache warmer (billListLoader is the sole caller — nothing renders
// through it), so the fetch goes through apiFetchForLoader: a 10s per-attempt
// deadline instead of inheriting the server's own 30s, which is what a stalled
// backend costs a deep link to /bills. `signal` is the loader's, not optional in
// practice: retryFetch retries until it succeeds or aborts, so a run nobody
// cancels outlives its navigation and keeps hitting a struggling API forever.
export async function prefetchBills(targetUrl: string, opts?: { signal?: AbortSignal }): Promise<void> {
  const paramsStr = billsApiParamsFromSearch(searchFromListUrl(targetUrl), 1, cachedCustomFieldDefs ?? [])
  const data = await apiFetchForLoader<{ bills: Bill[]; pagination: { page: number; pageSize: number; total: number; totalPages: number } }>(`/bills?${paramsStr}`, opts)
  billsListCache = { params: paramsStr, page: { bills: data.bills, total: data.pagination.total, totalPages: data.pagination.totalPages } }
}

// Route loader: warm billsListCache for the current URL before the list renders
// (RR7 data router), so the component's hitCache path paints instantly. Same fetch,
// same cache-then-background-refresh behavior. Swallows fetch errors so a transient
// failure degrades to the component's own in-list error state rather than an error
// page. (prefetchBills is the loader's cache-warmer; no longer called from the
// sidebar, which now uses plain router navigation.)
//
// The catch now only sees terminal answers (a 4xx, or the redirect Response
// apiFetchForLoader throws on 401) and cancellation — a 5xx or a stall is
// retried inside prefetchBills rather than reaching here. Swallowing the 401
// redirect keeps this loader's pre-existing behavior: an unauthenticated visit
// falls through to RequireAuth, which redirects at render time.
//
// Bounded, though: prefetchBills now retries without an attempt cap, so awaiting
// it outright means a stalled backend leaves this loader neither resolving nor
// rejecting — a cold deep link sits on the root HydrateFallback forever, and an
// in-app navigation shows the previous page under a progress bar with no
// explanation. So it races the prefetch against UNBLOCK_AT_MS, the same as
// feedLoader. Simpler than feedLoader's version, which had to hand the pending
// promise to a pane wrapper because Feed had no loading or error state of its
// own: BillList already owns both, so on a race loss this just returns null and
// the component fetches for itself. Losing the cache warm is the entire cost.
export async function billListLoader({ request }: LoaderFunctionArgs): Promise<null> {
  // Cancellation has two owners and needs both. `request.signal` is RR7's: it
  // fires for a loader run that never commits (interrupted navigation,
  // superseded revalidation). `controller` covers the mirror case this race
  // creates — once the timer wins, the router treats the navigation as
  // committed and will never fire request.signal, and there is no component
  // holding a handle to the run either. An un-aborted retry loop left there
  // would retry forever, holding visibilitychange/online listeners, for the
  // life of the tab. On race loss the in-flight prefetch is aborted, not
  // abandoned.
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, request.signal])
  let unblockTimer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      prefetchBills(request.url, { signal }),
      new Promise<void>((resolve) => {
        unblockTimer = setTimeout(() => { controller.abort(); resolve() }, UNBLOCK_AT_MS)
      }),
    ])
  } catch {
    // component's fetchBills will retry and surface the error
  } finally {
    // Clear the loser: on the fast path the timer would otherwise sit armed for
    // the rest of its 400ms and then abort a request that already landed.
    clearTimeout(unblockTimer)
  }
  return null
}

// Accumulate known values from every facet response so bounded filters show 0-count options instead of disappearing
export function updateKnownStates(counts: FacetCounts) {
  Object.keys(counts.state).forEach(s => knownStates.add(s))
  Object.keys(counts.sessionName).forEach(s => knownSessions.add(s))
  Object.keys(counts.status).forEach(s => knownStatuses.add(s))
  Object.entries(counts.statusGroups ?? {}).forEach(([label, info]) => knownStatusGroups.set(label, info))
  Object.keys(counts.tag).forEach(t => knownTagsCache.add(t))
}

/**
 * The parts of the facets the page asks for on demand. The Subject and Committee counts are the costly part of a
 * facets reply (on a large instance most of its time and nearly all of its rows) and are used only inside those two
 * filter controls, so the page-load request leaves them out and the page asks for them only when someone is about to
 * use one of those controls (see requestLazyFacets in BillList).
 */
type LazyFacetPart = 'subject' | 'committee'
const LAZY_FACET_PARTS: readonly LazyFacetPart[] = ['subject', 'committee']

/** The filter and parts a settled on-demand request was for, and whether it failed (which leaves those parts empty). */
type LazyFacetsSettled = { key: string; parts: readonly LazyFacetPart[]; failed: boolean }

/** A facets request: the filter's own params, then what to leave out or ask for alone. */
function facetsPath(filterParams: string, extra: string): string {
  return `/bills/facets?${filterParams ? `${filterParams}&` : ''}${extra}`
}

export function BillList() {
  usePageTitle('Bills')
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const [allBills, setAllBills] = useState<Bill[]>([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [facetCounts, setFacetCounts] = useState<FacetCounts>(() => {
    const initial = cachedFacetCounts ?? { status: {}, stage: {}, priority: {}, sessionName: {}, year: {}, state: {}, position: {}, tag: {}, subject: {}, field: {}, myBillsCount: 0, newMatchesCount: 0, unvotedCount: 0, draftCount: 0, hasDrafts: false }
    if (cachedFacetCounts) updateKnownStates(cachedFacetCounts)
    return initial
  })

  // Which filters the applied facet reply was computed for. The bulk dismiss acts
  // on the filters as they stand when clicked, so its count is only shown while
  // this matches them (see filterNewMatchCount below).
  const [facetCountsKey, setFacetCountsKey] = useState<string | null>(null)
  // Whether the last page-load facets request failed, which leaves the Session menu no counts to offer when none had landed.
  const [facetsFailed, setFacetsFailed] = useState(false)

  // The Subject and Committee counts, asked for on demand (LazyFacetPart). They are kept apart from the page-load
  // counts, so a page-load reply (which leaves them out) never wipes them. `lazyFacetsSettled` says which filter they
  // are for: a control shows them as its options only when that is the current filter, and Loading until it is.
  const [lazyFacets, setLazyFacets] = useState<{ subject: Record<string, number>; committee: Record<string, number> }>({ subject: {}, committee: {} })
  const [lazyFacetsSettled, setLazyFacetsSettled] = useState<LazyFacetsSettled | null>(null)
  const lazyFacetsSettledRef = useRef<LazyFacetsSettled | null>(null)
  // Every committee name a reply has carried. A committee's name is the same under any filter, so the chips keep
  // naming a picked committee whatever filter the counts were last asked for.
  const [committeeNames, setCommitteeNames] = useState<CommitteeInfo>({})
  // The page counts, with the on-demand parts merged in, for the controls and chips built from them.
  const mergedFacetCounts = useMemo<FacetCounts>(
    () => ({ ...facetCounts, subject: lazyFacets.subject, committee: lazyFacets.committee, committeeInfo: committeeNames }),
    [facetCounts, lazyFacets, committeeNames],
  )

  const [positionVocabulary, setPositionVocabulary] = useState<string[]>(['Support', 'Oppose', 'Amend', 'Monitor', 'No Position'])
  const [tagTaxonomy, setTagTaxonomy] = useState<string[]>([])
  const [orgNoun, setOrgNoun] = useState<string>(DEFAULT_ORG_NOUN)
  const [loading, setLoading] = useState(true)   // initial mount only
  const [refreshing, setRefreshing] = useState(false) // subsequent fetches
  const [error, setError] = useState<string | null>(null)

  const hasFetchedOnce = useRef(false)
  const [customFieldDefs, setCustomFieldDefs] = useState<CustomFieldDef[]>(cachedCustomFieldDefs ?? [])

  const { user } = useAuth()
  const isAdmin = user?.role === 'admin' || user?.role === 'owner'
  const refreshSidebar = useSidebarRefresh()
  const { demoMode, settled } = useDemo()
  // "Save as view" writes a view, so it must be hidden until we positively
  // know this tenant is not a demo — demoMode === false is ambiguous before
  // `settled` (see DemoContext's header comment), and a naive `!demoMode`
  // would flash the button at a demo visitor before the config request lands.
  const isNotDemo = settled && !demoMode

  // --- sort (hook) ---
  const { sortCol, sortDir, setSortCol, setSortDir, handleSort, handleReset } = useBillSort(searchParams)

  // --- filters + URL sync + derived lists (hook) ---
  const f = useBillFilters({
    searchParams, setSearchParams, location, facetCounts: mergedFacetCounts, customFieldDefs, positionVocabulary, tagTaxonomy,
    sortCol, sortDir, setSortCol, setSortDir,
  })
  const searchWarn = searchWarnings(f.search)

  // Shared with the mobile FilterSheet — see lib/filterDimensions.ts. Both
  // surfaces gate State (multi-state) and New matches (admin-only, or while its filter is on) through
  // this same context so they can't drift on which dimensions appear.
  const stageUseful = useStageFilterUseful()
  const { config } = useConfig()
  // What each row marks on its own chips, as one value that changes only when one of its filters does, so the
  // memoized rows re-render only then.
  const rowFilter = useMemo(
    () => ({ status: f.status, priority: f.priority, position: f.position, year: f.year, minRelevance: f.minRelevance, tag: f.tag }),
    [f.status, f.priority, f.position, f.year, f.minRelevance, f.tag],
  )
  // Comments and member votes, unless the operator turned them off (#1172).
  const discussionOn = useDiscussionOn()
  // A link or saved view from before discussion was turned off can carry Not yet voted. The server ignores it on reads
  // and refuses it on bulk edits, so drop it here: the chips, counts, and a select-all then match what is shown.
  // A saved view keeps its stored filter; only this page's copy changes.
  const { unvoted: unvotedActive, setUnvoted } = f
  useEffect(() => {
    if (!discussionOn && unvotedActive) setUnvoted(false)
  }, [discussionOn, unvotedActive, setUnvoted])
  const filterDimensionCtx = { discussionOn, uniqueStates: f.uniqueStates, isAdmin, isMultiState: f.isMultiState, hasDrafts: facetCounts.hasDrafts, draftsActive: f.drafts, newMatchesActive: f.newMatches, stageUseful, stageActive: f.stage.length > 0 }
  // Where Stage was offered, Status is one control grouped under stage headings (#677). An API that sends no
  // statusGroups cannot say which stage a status is in, so the page keeps the two separate controls it had.
  // Until the first facets reply is applied nothing says which API this is, so it is the grouped control that waits
  // (empty, like the Status list it replaces), and an older API's reply is what turns it back into two.
  const stageOffered = isStatusGroupedByStage(filterDimensionCtx)
  const statusGrouped = stageOffered && (f.statusGroupOptions !== null || facetCountsKey === null)

  // Relevance slider: track the thumb locally so it moves instantly while
  // dragging, but only commit the value (which drives the URL + bill query) on
  // release. This fires exactly one fetch per interaction regardless of drag
  // speed, instead of one per step. Stays in sync when the value changes
  // elsewhere (URL nav, reset).
  const [relevanceDraft, setRelevanceDraft] = useState(f.minRelevance)
  useEffect(() => { setRelevanceDraft(f.minRelevance) }, [f.minRelevance])
  const commitRelevance = () => {
    if (relevanceDraft !== f.minRelevance) f.setMinRelevance(relevanceDraft)
  }

  // Stable ref so handleVote doesn't close over allBills state
  const allBillsRef = useRef<Bill[]>([])
  useEffect(() => { allBillsRef.current = allBills }, [allBills])

  // Scroll container for virtualizer — main element owns page scroll
  const scrollRef = useRef<HTMLElement | null>(null)
  useEffect(() => { scrollRef.current = document.querySelector('main') }, [])
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const sortedRef = useRef<Bill[]>([])
  // Pinned-header drop shadow: shown once the page (`<main>`) has scrolled under it.
  const headerScrolled = useScrolledUnder(() => document.querySelector('main'))

  // --- bulk selection (hook) ---
  const { selection, isSelectionMode, handleToggleSelect, handleSelectAllFilters, handleClearSelection, handleDeselect } = useBulkActions({
    sortedRef,
    // The filter is one immutable value, so a change to any filter (custom
    // fields included, and any filter added later) is a new value and resets the selection.
    resetDeps: [f.filter, sortCol, sortDir],
  })

  // D1 answers an overloaded database with a 503 and the seconds to wait. The list says so and asks again once after
  // that; a second failure is reported as any other.
  // An earlier request that fails late must not arm a retry over what a later one has shown.
  const overloadRetry = useOverloadRetry()

  // The filters and sort of the list on screen, as the key of its first page (see the return-to-bill restore).
  const loadedKeyRef = useRef<string | null>(null)

  // Where to put the list back when the user returns from a bill (see BillRow's goTo). Read once, from the history
  // entry the bill page left behind. The pixel offset alone comes from an entry written before the bill was saved
  // with it, such as a tab opened before a deploy.
  const returnRef = useRef<BillListReturn | null | undefined>(undefined)
  if (returnRef.current === undefined) returnRef.current = readListReturn(history.state)

  // A list for other filters, a sort, or a search starts at the top, when its first page lands (so a search waits for
  // its results, not its keystrokes). Not for the same list fetched again, a further page, or the first list shown.
  // The restore on return from a bill places the list itself (returnRef), so it is not scrolled here.
  // The virtualizer keeps its own copy of the scroll offset, which a write to scrollTop does not update until the
  // browser's scroll event. Left alone it measures the new rows against the old offset and scrolls the list back
  // down, so the reset is flagged here and also made through the virtualizer once the new rows have committed.
  const pendingTopRef = useRef(false)
  const virtualizerRef = useRef<{ scrollToOffset: (offset: number) => void } | null>(null)
  const scrollListToTop = useCallback(() => {
    const main = scrollRef.current
    if (main && main.scrollTop !== 0) {
      main.scrollTop = 0
      pendingTopRef.current = true
    }
  }, [])

  const fetchBills = useCallback(async (nextPage: number, append: boolean, isRetry = false): Promise<void> => {
    const seq = overloadRetry.start()
    const listKey = billsApiParams({ filter: f.filter, sortCol, sortDir }, 1, PAGE_SIZE)
    const paramsStr = billsApiParams({ filter: f.filter, sortCol, sortDir }, nextPage, PAGE_SIZE)
    const hitCache = nextPage === 1 && !append && !hasFetchedOnce.current && billsListCache?.params === paramsStr
    if (hitCache) {
      loadedKeyRef.current = listKey
      setAllBills(billsListCache!.page.bills)
      setTotal(billsListCache!.page.total)
      setHasMore(1 < billsListCache!.page.totalPages)
      setPage(1)
      hasFetchedOnce.current = true
      setLoading(false)
      setRefreshing(true)
    } else if (nextPage === 1 && !append && !hasFetchedOnce.current) {
      setLoading(true)
    } else {
      setRefreshing(true)
    }
    try {
      const data = await apiFetch<{ bills: Bill[]; pagination: { page: number; pageSize: number; total: number; totalPages: number } }>(`/bills?${paramsStr}`)
      // A newer request has started: this answer is for filters no longer showing, so it neither shows nor cancels the newer one's retry.
      if (!overloadRetry.isCurrent(seq)) return
      if (nextPage === 1 && !append) {
        billsListCache = { params: paramsStr, page: { bills: data.bills, total: data.pagination.total, totalPages: data.pagination.totalPages } }
      }
      const shownKey = loadedKeyRef.current
      loadedKeyRef.current = listKey
      if (append) {
        setAllBills(prev => [...prev, ...data.bills])
      } else {
        setAllBills(data.bills)
        if (shownKey !== null && shownKey !== listKey && !returnRef.current) scrollListToTop()
      }
      hasFetchedOnce.current = true
      setError(null)
      overloadRetry.clear()
      setTotal(data.pagination.total)
      setHasMore(nextPage < data.pagination.totalPages)
      setPage(nextPage)
    } catch (err) {
      const retryAfterMs = overloadDelayMs(err)
      if (retryAfterMs != null) {
        if (!overloadRetry.isCurrent(seq)) return
        if (!isRetry) {
          setError(LIST_RETRYING)
          overloadRetry.schedule(seq, retryAfterMs, () => { void fetchBills(nextPage, append, true) })
        } else {
          setError(LIST_COULD_NOT_LOAD)
        }
      } else {
        setError(err instanceof ApiError ? err.message : 'Failed to load bills.')
      }
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [f.filter, sortCol, sortDir, overloadRetry, scrollListToTop])

  const facetSeqRef = useRef(0)
  const filtersKey = serializeBillFilter(f.filter)
  // The server keeps a member's counts for a minute; after the member's own edit apiFetch asks afresh (lib/facetsFreshness.ts).
  const fetchFacets = useCallback(async () => {
    const params = billsFacetParams(f.filter)
    // Only the newest request may write the counts. The dismiss button acts on
    // the filters as they stand now, so a slower reply to an earlier request
    // (a search cleared before its reply returned) must not overwrite them.
    const seq = ++facetSeqRef.current
    try {
      const data = await apiFetch<FacetCounts>(facetsPath(params, `omit=${LAZY_FACET_PARTS.join(',')}`))
      if (seq !== facetSeqRef.current) return
      cachedFacetCounts = data
      updateKnownStates(data)
      setFacetCounts(data)
      setFacetCountsKey(filtersKey)
      setFacetsFailed(false)
    } catch {
      // non-fatal — leave previous counts in place
      if (seq === facetSeqRef.current) setFacetsFailed(true)
    }
  }, [f.filter, filtersKey])

  // The on-demand Subject and Committee counts (LazyFacetPart), asked for under the same filter as the page-load
  // counts, so they mean what they always have. One request at a time per filter: a request already out for this
  // filter that covers the parts asked for is left to land. Only the newest request may write the counts, so a slow
  // reply for an earlier filter never overwrites a newer one.
  const lazyFacetsWantedRef = useRef(false)
  const lazySeqRef = useRef(0)
  const lazyInFlightRef = useRef<{ key: string; parts: readonly LazyFacetPart[] } | null>(null)
  // `force` is for a change to the bills themselves: it asks even while a request for this filter is out, since that one
  // may be answered with counts from before the change, and lazySeqRef lets the newer reply win.
  const fetchLazyFacets = useCallback(async (parts: readonly LazyFacetPart[], force = false) => {
    const key = filtersKey
    const inFlight = lazyInFlightRef.current
    if (!force && inFlight && inFlight.key === key && parts.every(p => inFlight.parts.includes(p))) return
    const seq = ++lazySeqRef.current
    lazyInFlightRef.current = { key, parts }
    const settle = (settled: LazyFacetsSettled | null) => {
      lazyFacetsSettledRef.current = settled
      setLazyFacetsSettled(settled)
    }
    // A failure is forgotten once the page asks again: the controls show Loading, not the failure, while this is out.
    if (lazyFacetsSettledRef.current?.failed) settle(null)
    try {
      const data = await apiFetch<FacetCounts>(facetsPath(billsFacetParams(f.filter), `only=${parts.join(',')}`))
      if (seq !== lazySeqRef.current) return
      setLazyFacets(prev => ({
        subject: parts.includes('subject') ? (data.subject ?? {}) : prev.subject,
        committee: parts.includes('committee') ? (data.committee ?? {}) : prev.committee,
      }))
      if (data.committeeInfo) setCommitteeNames(prev => ({ ...prev, ...data.committeeInfo }))
      settle({ key, parts, failed: false })
    } catch {
      if (seq !== lazySeqRef.current) return
      // The control says the counts could not load (never another filter's counts, and never that there are none),
      // and the next time someone is about to use it the page asks again. Nothing else on the page depends on them.
      setLazyFacets(prev => ({
        subject: parts.includes('subject') ? {} : prev.subject,
        committee: parts.includes('committee') ? {} : prev.committee,
      }))
      settle({ key, parts, failed: true })
    } finally {
      if (seq === lazySeqRef.current) lazyInFlightRef.current = null
    }
  }, [f.filter, filtersKey])

  // Someone is about to use the Subject or Committee control (a hover, a focus, opening it, or opening the phone
  // filter sheet): ask for both parts' counts under the current filter, unless they have landed for it. From then on
  // they are wanted for the page's lifetime, so each filter change asks for them again (refreshLazyFacets).
  const lazyFacetsLandedForFilter = useCallback(() => {
    const settled = lazyFacetsSettledRef.current
    return !!settled && settled.key === filtersKey && !settled.failed && LAZY_FACET_PARTS.every(p => settled.parts.includes(p))
  }, [filtersKey])
  const requestLazyFacets = useCallback(() => {
    lazyFacetsWantedRef.current = true
    if (!lazyFacetsLandedForFilter()) void fetchLazyFacets(LAZY_FACET_PARTS)
  }, [lazyFacetsLandedForFilter, fetchLazyFacets])

  // Beside each page-load facets request: the on-demand counts again once they are wanted, or, before that, just the
  // committee part while a picked committee has no name yet, so its chip can name it. A sort change reruns the
  // page-load request but leaves the filter, so counts that landed for it are kept; `force` is for a change to the
  // bills themselves (drafts deleted, an edit to every bill the filter matches), which can change them.
  const refreshLazyFacets = useCallback((force = false) => {
    if (lazyFacetsWantedRef.current) {
      if (force || !lazyFacetsLandedForFilter()) void fetchLazyFacets(LAZY_FACET_PARTS, force)
    } else if (f.committee.some(id => !committeeNames[id])) {
      void fetchLazyFacets(['committee'])
    }
  }, [fetchLazyFacets, lazyFacetsLandedForFilter, f.committee, committeeNames])
  // Read through refs by the effects below: the fetch effect must run on a filter or sort change only, and the sheet's
  // on its opening only (not on each keystroke of a search, which the fetch effect debounces).
  const refreshLazyFacetsRef = useRef(refreshLazyFacets)
  const requestLazyFacetsRef = useRef(requestLazyFacets)
  useEffect(() => {
    refreshLazyFacetsRef.current = refreshLazyFacets
    requestLazyFacetsRef.current = requestLazyFacets
  }, [refreshLazyFacets, requestLazyFacets])

  // Opening the phone filter sheet is about to use its Subject and Committee rows.
  useEffect(() => {
    if (f.filterSheetOpen) requestLazyFacetsRef.current()
  }, [f.filterSheetOpen])

  const lazyFacetsSettledFor = (part: LazyFacetPart) =>
    lazyFacetsSettled !== null && lazyFacetsSettled.key === filtersKey && lazyFacetsSettled.parts.includes(part)
  const subjectCountsLoading = !lazyFacetsSettledFor('subject')
  const committeeCountsLoading = !lazyFacetsSettledFor('committee')
  const subjectCountsFailed = lazyFacetsSettledFor('subject') && lazyFacetsSettled!.failed
  const committeeCountsFailed = lazyFacetsSettledFor('committee') && lazyFacetsSettled!.failed
  // The two controls are offered from what the instance has, not from the counts, which load on demand: Subject where
  // some state has subjects, Committee where the instance has any committee, and either while one is picked.
  // The Session menu's counts come with the page-load facets, so it asks for nothing more. Until the first reply (or a cached one)
  // lands the menu says Loading, and if that request failed with none to show it says so, as the Subject menu does.
  const haveSessionCounts = facetCountsKey !== null || facetCounts.sessionStatus !== undefined
  const sessionCountsLoading = !haveSessionCounts && !facetsFailed
  const sessionCountsFailed = !haveSessionCounts && facetsFailed
  const subjectOffered = (facetCounts.subjectStates?.length ?? 0) > 0 || f.subject.length > 0 || f.subjectGroups.length > 0
  const committeeOffered = !!facetCounts.hasCommittees || f.committee.length > 0 || f.committeeGroups.length > 0

  // Infinite scroll — fire next page fetch when the sentinel enters the viewport
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !refreshing && !loading) {
          fetchBills(page + 1, true)
        }
      },
      { rootMargin: '1200px' }, // prefetch the next page well before the sentinel is visible
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, refreshing, loading, page, fetchBills])

  const [configLoaded, setConfigLoaded] = useState(false)
  // The row to bring back and the padding that keeps it where it sat. Set once that bill is in the list.
  const [returnTarget, setReturnTarget] = useState<{ index: number; pad: number } | null>(null)

  // Load config and my-bills on mount (once)
  useEffect(() => {
    Promise.all([
      apiFetch<{
        positionVocabulary: string[]
        orgNoun: string
        tagTaxonomy?: string[]
        sessions?: NormalizedSession[]
      }>('/config'),
      apiFetch<{ id: string }[]>('/users/me/bills'),
      apiFetch<CustomFieldDef[]>('/config/custom-fields'),
    ])
      .then(([cfg, _myBillsData, cfDefs]) => {
        setPositionVocabulary(cfg.positionVocabulary)
        setTagTaxonomy(cfg.tagTaxonomy ?? [])
        setOrgNoun(cfg.orgNoun ?? DEFAULT_ORG_NOUN)
        cachedCustomFieldDefs = cfDefs
        setCustomFieldDefs(cfDefs)
        setConfigLoaded(true)
      })
      .catch(() => setError('Failed to load bills.'))
  }, [])

  const [savedViews, setSavedViews] = useState<SavedView[]>([])
  // Distinguishes "no views exist yet" from "the /views fetch hasn't resolved
  // yet". savedViews starts as [] either way, and findActiveView([], ...)
  // always returns null — so without this flag the stale-slug effect below
  // would run during the mount commit, before the fetch resolves, conclude a
  // bookmarked ?view=<id> "doesn't match anything", and clear it permanently
  // (the effect re-runs once the fetch lands, but activeViewSlug is already
  // gone by then, so it never gets a second look). Set on both success and
  // failure so a failed fetch doesn't wedge the slug in "not yet validated"
  // forever.
  const [viewsLoaded, setViewsLoaded] = useState(false)

  const reloadViews = useCallback(async () => {
    try {
      const data = await apiFetch<{ views: SavedView[] }>('/views')
      setSavedViews(data.views ?? [])
    } catch {
      // Non-fatal — the switcher just stays empty/stale until the next reload.
    } finally {
      setViewsLoaded(true)
    }
  }, [])

  useEffect(() => { void reloadViews() }, [reloadViews])

  // Include a view in the member's own digest (#449), or take it out. Optimistic: the envelope fills at once and
  // goes back if the save fails, which also says so, as the admin view actions do.
  const toggleViewDigest = useCallback(async (id: string, subscribed: boolean) => {
    const mark = (to: boolean) => setSavedViews(vs => vs.map(v => v.id === id ? { ...v, subscribed: to } : v))
    mark(subscribed)
    try {
      await apiFetch(`/views/${id}/subscription`, { method: 'PUT', body: JSON.stringify({ subscribed }) })
    } catch {
      mark(!subscribed)
      setError('Failed to update your digest.')
    }
  }, [])

  // Apply a view: sets filter state from its stored query and lets the sync
  // effect in useBillFilters serialize it, writing the short `?view=<id>`
  // bookmark rather than the view's expanded params — that bookmark then
  // follows later edits to the view instead of snapshotting it. "All bills" is
  // view=null, which resets every filter (search included).
  const applyView = f.applyView
  const applyViewFromSwitcher = useCallback((view: Parameters<typeof applyView>[0]) => {
    applyView(view)
    // A view starts at the top even when its filters are the ones already showing. No fetch need follow, so this
    // scrolls now, through the DOM and the virtualizer, and leaves no pending reset behind. A new list that does
    // land finds the page already at the top.
    const main = scrollRef.current
    if (main && main.scrollTop !== 0) {
      main.scrollTop = 0
      virtualizerRef.current?.scrollToOffset(0)
    }
  }, [applyView])

  // The switcher's label already falls back to "Views" via findActiveView, but
  // the URL must follow, so a bookmark taken after diverging captures the real
  // filter state rather than a view it no longer matches.
  //
  // Gated on viewsLoaded: until the /views fetch resolves, savedViews is still
  // [] and findActiveView would always report "no match," wrongly clearing a
  // bookmarked ?view=<id> before it ever gets a chance to validate.
  useEffect(() => {
    if (!viewsLoaded) return
    if (!f.activeViewSlug) return
    if (findActiveView(location.search, savedViews)) return
    f.clearView()
  }, [viewsLoaded, f.activeViewSlug, location.search, savedViews, f])

  // Cold-load hydration: a bookmarked/shared `?view=<slug-or-id>` carries none
  // of the view's filters in the URL by design (that's the point of the short
  // form), so filter state needs to be populated from the view once it's
  // known. Runs once views have loaded and only when the URL is still the
  // bare short form (no expanded filter params) — an already-expanded
  // `?view=<id>&...` is a pre-fix-3 long-form bookmark or a diverged state,
  // and hydrating over it would clobber filters the URL already spells out.
  //
  // The identifier is matched against slug, id, or previousSlug (see
  // matchesUrlIdentifier) so a legacy UUID bookmark from before slugs
  // existed, and a bookmark taken just before a rename, both keep resolving.
  const hydratedViewOnLoad = useRef(false)
  // True once a bookmarked view's filters have been applied (or there was none to apply). The same render that
  // carries the view's filters carries this, which is what the return-to-bill restore waits for.
  const [viewSettled, setViewSettled] = useState(false)
  useEffect(() => {
    if (hydratedViewOnLoad.current) return
    if (!viewsLoaded) return
    hydratedViewOnLoad.current = true
    setViewSettled(true)
    const identifier = new URLSearchParams(location.search).get('view')
    if (!identifier) return
    if (normalizeViewQuery(location.search) !== '') return
    const view = savedViews.find(v => matchesUrlIdentifier(v, identifier))
    if (!view) return
    applyView(view)
  }, [viewsLoaded, savedViews, location.search, applyView])

  // Fetch bills + facets whenever filters/sort change (search debounced). The
  // relevance slider commits its value only on release (see relevanceDraft), so
  // a drag produces a single minRelevance change and one fetch here.
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevSearchRef = useRef(f.search)
  useEffect(() => {
    if (f.search !== prevSearchRef.current) {
      prevSearchRef.current = f.search
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
      searchDebounceRef.current = setTimeout(() => {
        fetchBills(1, false)
        fetchFacets()
        refreshLazyFacetsRef.current()
      }, SEARCH_DEBOUNCE_MS)
      return () => { if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current) }
    }
    fetchBills(1, false)
    fetchFacets()
    refreshLazyFacetsRef.current()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchBills, fetchFacets])

  useEffect(() => {
    function onVoteChanged(e: Event) {
      const { billId, newVote, prevVote } = (e as CustomEvent).detail
      setAllBills(prev => prev.map(b => {
        // A vote on any bill in a companion group is the group's, so the row shows it.
        if (b.id !== billId && !b.group?.some(g => g.id === billId)) return b
        const vc = { ...b.voteCounts }
        if (prevVote) vc[prevVote as keyof typeof vc] = Math.max(0, vc[prevVote as keyof typeof vc] - 1)
        if (newVote) vc[newVote as keyof typeof vc] = vc[newVote as keyof typeof vc] + 1
        return { ...b, myVote: newVote ?? null, voteCounts: vc }
      }))
    }
    window.addEventListener('bill-vote-changed', onVoteChanged)
    return () => window.removeEventListener('bill-vote-changed', onVoteChanged)
  }, [])

  useEffect(() => {
    sessionStorage.setItem('lastBillsUrl', location.pathname + location.search)
  }, [location.pathname, location.search])

  const navigate = useNavigate()

  const handleBillNavigate = useCallback((_billId: string, path: string, navState: { billPaths: string[]; currentIndex: number }) => {
    // The bill route's loader fetches the destination bill and the router holds
    // this list in place until it resolves; `navState` carries prev/next list
    // context (no longer prefetched bill data).
    navigate(path, { state: navState })
  }, [navigate])

  const handlePriorityChange = useCallback((billId: string, priority: 'high' | 'medium' | 'low' | null) => {
    setAllBills(prev => prev.map(b => b.id === billId ? { ...b, priority } : b))
    refreshSidebar()
  }, [refreshSidebar])

  const handleVote = useCallback(async (billId: string, pos: 'support' | 'neutral' | 'oppose') => {
    const bill = allBillsRef.current.find(b => b.id === billId)
    if (!bill) return
    const prevVote = bill.myVote
    const prevCounts = bill.voteCounts
    const isToggle = prevVote === pos
    setAllBills(prev => prev.map(b => {
      if (b.id !== billId) return b
      const vc = { ...b.voteCounts }
      if (isToggle) { vc[pos] = Math.max(0, vc[pos] - 1) }
      else {
        if (prevVote) vc[prevVote as keyof typeof vc] = Math.max(0, vc[prevVote as keyof typeof vc] - 1)
        vc[pos] = vc[pos] + 1
      }
      return { ...b, myVote: isToggle ? null : pos, voteCounts: vc }
    }))
    try {
      if (isToggle) {
        await apiFetch(`/bills/${billId}/votes`, { method: 'DELETE' })
      } else {
        await apiFetch(`/bills/${billId}/votes`, { method: 'POST', body: JSON.stringify({ position: pos }) })
      }
    } catch {
      // Revert the optimistic update so a failed vote doesn't linger as if saved.
      setAllBills(prev => prev.map(b => b.id === billId ? { ...b, myVote: prevVote, voteCounts: prevCounts } : b))
      return
    }
    refreshSidebar()
  }, [refreshSidebar])

  const handlePositionChange = useCallback((billId: string, position: string | null) => {
    setAllBills(prev => prev.map(b => b.id === billId ? { ...b, position } : b))
  }, [])

  // Triage dismiss already hit the API in the priority dropdown. Mark the bill
  // dismissed locally so the row's amber new-match dropdown reverts to a plain
  // "Set priority", and refresh facets and the sidebar so both "new" counts drop.
  const handleTriageDismiss = useCallback((billId: string) => {
    setAllBills(prev => prev.map(b => b.id === billId ? { ...b, triagedAt: new Date().toISOString() } : b))
    fetchFacets()
    refreshSidebar()
  }, [fetchFacets, refreshSidebar])

  const selectedBills = useMemo(() => {
    if (selection.mode !== 'ids') return []
    return allBills.filter(b => selection.ids.has(b.id)).map(b => ({
      id: b.id,
      priority: b.priority ?? null,
      matchType: b.matchType ?? null,
      position: b.position ?? null,
      customFieldValues: b.customFieldValues ?? {},
      newMatchAt: b.newMatchAt ?? null,
      triagedAt: b.triagedAt ?? null,
      isDraft: b.isDraft ?? false,
      sessionCurrent: b.sessionCurrent ?? null,
    }))
  }, [selection, allBills])

  // The bulk bar deleted these drafts (or found them already gone): drop them from the list and
  // the selection, then refetch the counts that include them (the Drafts chip, the sidebar).
  const handleDraftsDeleted = useCallback((ids: string[]) => {
    const gone = new Set(ids)
    setAllBills(prev => prev.filter(b => !gone.has(b.id)))
    setTotal(prev => Math.max(0, prev - ids.length))
    handleDeselect(ids)
    billsListCache = null
    void fetchFacets()
    refreshLazyFacets(true)
    refreshSidebar()
  }, [handleDeselect, fetchFacets, refreshLazyFacets, refreshSidebar])

  const handleBulkApplied = useCallback((
    updatedIds: string[] | 'filter',
    updates: {
      priority?: 'high' | 'medium' | 'low' | null
      position?: string | null
      customFields?: Array<
        | { fieldId: string; value: string | null }
        | { fieldId: string; additions: string[]; removals: string[] }
      >
      triagedAt?: string | null
    },
  ) => {
    if (updatedIds === 'filter') {
      billsListCache = null
      void fetchBills(1, false)
      void fetchFacets()
      refreshLazyFacets(true)
      refreshSidebar()
      return
    }
    const idSet = new Set(updatedIds)
    setAllBills(prev => prev.map(b => {
      if (!idSet.has(b.id)) return b
      const next = { ...b }
      if ('priority' in updates) next.priority = updates.priority ?? null
      if ('position' in updates) next.position = updates.position ?? null
      if (updates.triagedAt !== undefined) next.triagedAt = updates.triagedAt
      if (updates.customFields) {
        const cfv = { ...(b.customFieldValues ?? {}) }
        for (const entry of updates.customFields) {
          const fieldId = entry.fieldId
          if ('additions' in entry || 'removals' in entry) {
            const multiEntry = entry as { fieldId: string; additions?: string[]; removals?: string[] }
            // Multi-select update: union with additions, remove removals
            const current = (() => {
              const raw = cfv[fieldId]
              if (!raw) return [] as string[]
              try {
                const p = JSON.parse(raw)
                return Array.isArray(p) ? (p as string[]) : [raw]
              } catch {
                return [raw]
              }
            })()
            const additions = multiEntry.additions ?? []
            const removals = new Set(multiEntry.removals ?? [])
            const merged: string[] = []
            for (const v of current) if (!removals.has(v) && !merged.includes(v)) merged.push(v)
            for (const v of additions) if (!removals.has(v) && !merged.includes(v)) merged.push(v)
            if (merged.length === 0) delete cfv[fieldId]
            else cfv[fieldId] = JSON.stringify(merged)
          } else {
            const singleEntry = entry as { fieldId: string; value: string | null }
            if (singleEntry.value === null) delete cfv[fieldId]
            else cfv[fieldId] = singleEntry.value
          }
        }
        next.customFieldValues = cfv
      }
      return next
    }))
    refreshSidebar()
  }, [fetchBills, fetchFacets, refreshLazyFacets, refreshSidebar])

  const filterCounts = facetCounts

  // Server handles sorting; use allBills directly as the display list
  const sorted = allBills
  sortedRef.current = sorted
  // Where current sessions end and past ones begin, when session leads the order (#1331).
  const divider = useMemo(() => sessionDivider(sorted, sortCol, sortDir), [sorted, sortCol, sortDir])
  const sortedPaths = useMemo(
    () => sorted.map(b => billUrl({ id: b.id, state: b.state, sessionSlug: b.sessionSlug, billNumber: b.billNumber })),
    [sorted]
  )

  // Key measured row heights by bill id, not by list index. Without this the
  // virtualizer caches each row's measured height under its index, so after a
  // search or filter the bill that lands at index N inherits the height of
  // whatever bill was at index N before — rows overlap or leave a gap.
  const getItemKey = useCallback((index: number) => sorted[index]?.id ?? index, [sorted])

  const virtualizer = useVirtualizer({
    count: sorted.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 150,
    overscan: 5,
    getItemKey,
    // Scrolling to the bill returned to puts it this far from the top, as it sat when the user opened it. The padding
    // stays with the virtualizer's own retries, which re-aim as the rows above it are measured. Any other caller of
    // scrollToIndex must reset returnTarget first, or its scroll is offset by this padding.
    scrollPaddingStart: returnTarget?.pad ?? 0,
  })

  virtualizerRef.current = virtualizer
  useLayoutEffect(() => {
    if (!pendingTopRef.current) return
    pendingTopRef.current = false
    virtualizer.scrollToOffset(0)
    // The virtualizer is a new object each render; it's the new list that asks for the reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sorted])

  // The restore is for the list the user left. A different filter or sort (seen after the config has settled the
  // filter) is another list, so it is dropped, and so is one whose list failed for good.
  const returnListKey = billsApiParams({ filter: f.filter, sortCol, sortDir }, 1, PAGE_SIZE)
  const returnBaselineKey = useRef<string | null>(null)
  useEffect(() => {
    if (!returnRef.current || !configLoaded || !viewSettled) return
    if (returnBaselineKey.current === null) returnBaselineKey.current = returnListKey
    else if (returnBaselineKey.current !== returnListKey) returnRef.current = null
  }, [configLoaded, viewSettled, returnListKey])

  // Coming back from a bill: wait for what lays the page out (config, then a settled first list), find the bill the
  // user opened, loading further pages (a bounded search) while it isn't there, and hand it to the virtualizer. A bill
  // that's gone (filters, or acting on it removed it) falls back to the one that followed it, then to the pixel offset.
  useEffect(() => {
    const pending = returnRef.current
    if (!pending || !configLoaded || !viewSettled) return
    const toPixel = () => {
      returnRef.current = null
      requestAnimationFrame(() => {
        const main = document.querySelector('main')
        if (main) main.scrollTop = pending.pixel
      })
    }
    const anchor = pending.anchor
    if (!anchor) return toPixel()
    if (error) {
      // A retry is coming: wait for it. Otherwise a page that failed while looking for the bill leaves the pixel
      // offset, and a list that never loaded has nothing to restore.
      if (error === LIST_RETRYING) return
      if (sorted.length > 0) return toPixel()
      returnRef.current = null
      return
    }
    // Resolve against the fresh list: a cached first page can revalidate into another order, and the list on screen
    // must be the one for these filters (a bookmarked view's arrive a render after the first list is asked for).
    if (loading || refreshing || loadedKeyRef.current !== returnListKey) return
    let index = sorted.findIndex(b => b.id === anchor.id)
    if (index < 0 && hasMore && page < lastPageToSearch(anchor)) {
      void fetchBills(page + 1, true)
      return
    }
    if (index < 0 && anchor.nextId) index = sorted.findIndex(b => b.id === anchor.nextId)
    if (index < 0) return toPixel()
    returnRef.current = null
    setReturnTarget({ index, pad: anchor.offset })
  }, [configLoaded, viewSettled, returnListKey, loading, error, sorted, hasMore, refreshing, page, fetchBills])
  useEffect(() => {
    if (returnTarget) virtualizer.scrollToIndex(returnTarget.index, { align: 'start' })
    // The virtualizer is a new object each render; it's the target that asks for the scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnTarget])

  if (loading) return <div style={{ padding: 32, color: color.textMuted }}>Loading…</div>

  const activeFilterGroups = buildActiveFilterGroups({
    state: f.state,
    status: f.status,
    stage: f.stage,
    position: f.position,
    priority: f.priority,
    year: f.year,
    sessionStatus: f.sessionStatus,
    sessionName: f.sessionName,
    tag: f.tag,
    subject: f.subject,
    committee: f.committee,
    committeeScope: f.committeeScope,
    committeeLabels: f.committeeLabels,
    field: f.field,
    minRelevance: f.minRelevance,
    positionOptions: f.positionOptions,
    customFieldDefs,
    isMultiState: f.isMultiState,
    active: f.activeFilters,
    onRemoveState: s => f.setState(prev => prev.filter(x => x !== s)),
    onRemoveStatus: s => f.setStatus(prev => prev.filter(x => x !== s)),
    onRemoveStage: s => f.setStage(prev => prev.filter(x => x !== s)),
    onRemovePosition: p => f.setPosition(prev => prev.filter(x => x !== p)),
    onRemovePriority: p => f.setPriority(prev => prev.filter(x => x !== p)),
    onRemoveYear: y => f.setYear(prev => prev.filter(x => x !== y)),
    onRemoveSessionStatus: v => f.setSession(prev => prev.filter(x => x !== `status:${v}`)),
    onRemoveSessionName: v => f.setSession(prev => prev.filter(x => x !== `name:${v}`)),
    onRemoveTag: tag => f.handleTagClick(tag),
    onRemoveSubject: subject => f.handleSubjectsChange(f.subject.filter(s => s !== subject)),
    onRemoveCommittee: c => f.setCommittee(prev => prev.filter(x => x !== c)),
    onRemoveField: (fieldId, v) => f.setField(fieldId, (f.field[fieldId] ?? []).filter(x => x !== v)),
    onRemoveMinRelevance: () => f.setMinRelevance(0),
  })
  // The scope filters that are on, drawn in the bar after the years (#1221). Each has its own ×, and its pill above turns it off too.
  const scopeChips = buildScopeChips(
    { myBills: f.myBills, newMatches: f.newMatches, unvoted: f.unvoted, drafts: f.drafts },
    { myBills: () => f.setMyBills(false), newMatches: () => f.setNewMatches(false), unvoted: () => f.setUnvoted(false), drafts: () => f.setDrafts(false) },
  )

  return (
    <>
      {/* Full-width sticky block: filter controls + column headers */}
      {/* The demo tour's Bills stop (#1284) spotlights this bar (search, sort, filters) with the rows below it. */}
      <div className="bill-list-sticky-header" data-tour="bills-list" style={{ position: 'sticky', top: 0, zIndex: 10, background: color.surfaceMuted }}>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '16px 24px 0' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 16px', marginBottom: 12 }}>
        <h1 style={{ fontSize: fontSize.xxl, fontWeight: fontWeight.bold, color: color.textPrimary, margin: 0 }}>Bills</h1>
        <ViewSwitcher
          views={savedViews}
          currentSearch={location.search}
          isAdmin={isAdmin}
          onApply={applyViewFromSwitcher}
          digest={config?.notificationEmailsEnabled !== false ? {
            // The person's own: every morning, or once a week on a weekday they picked.
            cadence: user?.emailDigestWeeklyDay != null ? 'weekly' : 'daily',
            onToggle: toggleViewDigest,
          } : undefined}
          onRename={async (id, name) => {
            try {
              await apiFetch(`/admin/views/${id}`, {
                method: 'PUT',
                body: JSON.stringify({ name }),
              })
              await reloadViews()
            } catch {
              // Re-throw so ViewSwitcher's commitRename sees the rejection and
              // leaves the row in its editing state instead of closing as if
              // the rename had taken.
              setError('Failed to rename view.')
              throw new Error('Failed to rename view.')
            }
          }}
          onDelete={async (id) => {
            try {
              await apiFetch(`/admin/views/${id}`, { method: 'DELETE' })
              await reloadViews()
            } catch {
              setError('Failed to delete view.')
              throw new Error('Failed to delete view.')
            }
          }}
          onOverwrite={async (id) => {
            try {
              // Same current-filter string SaveViewButton's onSave captures below
              // — except location.search collapses to the bare `?view=<slug>`
              // form for as long as the on-screen filters keep matching the
              // applied view (see useBillFilters' sync effect), and in that
              // form normalizeViewQuery(location.search) is '' rather than the
              // filters actually being shown. Resolve the collapsed form back
              // to the applied view's own stored query — unambiguous, because
              // the sync effect only collapses the URL while the two are known
              // to match — rather than sending '' and 400ing on the server.
              const normalized = normalizeViewQuery(location.search)
              const query = normalized !== ''
                ? normalized
                : normalizeViewQuery(findActiveView(location.search, savedViews)?.query ?? '')
              await apiFetch(`/admin/views/${id}`, {
                method: 'PUT',
                body: JSON.stringify({ query }),
              })
              await reloadViews()
            } catch {
              // Re-throw so ViewSwitcher's commitOverwrite sees the rejection
              // and leaves the confirm row open instead of closing as though
              // the overwrite had taken.
              setError('Failed to update view.')
              throw new Error('Failed to update view.')
            }
          }}
          onReorder={async (order) => {
            try {
              await apiFetch('/admin/views/reorder', {
                method: 'PUT',
                body: JSON.stringify({ order }),
              })
              await reloadViews()
            } catch {
              // Re-throw so ViewSwitcher's commitReorder sees the rejection
              // and reverts the optimistic order instead of leaving it as
              // though the drag had persisted.
              setError('Failed to reorder views.')
              throw new Error('Failed to reorder views.')
            }
          }}
        />
        {/* Admins only: creating a draft is an admin action. In a locked demo the
            button shows but is disabled (AddDraftButton). */}
        {isAdmin && <AddDraftButton />}
      </div>

      {/* List-fetch error — rendered inline, above the toolbar and chip row (not
          in place of them), so a 400 from an over-cap filter selection still
          leaves every control needed to remove the offending filter. A bare
          replacement page here was a recoverability regression: the old
          truncating behaviour returned wrong results but left a usable page. */}
      {error && (
        <div role="alert" style={{ padding: '10px 12px', marginBottom: 12, color: color.textErrorRed, background: color.surfaceMuted, border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, fontSize: fontSize.sm }}>
          {error}
        </div>
      )}

      {/* Search warnings — above the box so they don't collide with the filter
          chips/dropdowns below. Composed from searchWarnings() (0, 1, or 2 lines). */}
      {searchWarn.length > 0 && (
        <div style={{ fontSize: fontSize.xs, color: color.textAmberWarning, marginBottom: 6 }}>
          {searchWarn.join(' ')}
        </div>
      )}
      {/* Filter bar — order matches table columns: Status, Relevance, Positions, Priority, Tags */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 6, alignItems: 'center' }}>
        <HoverTooltip
          maxWidth={400}
          placement="right"
          text={
            <>
              Show only bills matching your search terms. Searches bill number, title, and summary.
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                <li>Quotes match an exact phrase (e.g., <i>"voting rights act"</i>).</li>
                <li>Spaces act as ANDs — every word must match (e.g., <i>ballot military overseas</i> finds bills mentioning all three).</li>
                <li>Commas act as ORs (e.g., <i>A9699, S9143</i> finds both bills).</li>
              </ul>
            </>
          }
        >
          <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            <input
              placeholder="Search…"
              value={f.search}
              onChange={(e) => f.setSearch(e.target.value)}
              style={{ fontSize: fontSize.sm, padding: '6px 26px 6px 10px', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, minWidth: 200 }}
            />
            {f.search !== '' && <SearchClearButton onClear={() => f.setSearch('')} />}
          </div>
        </HoverTooltip>
        {/* Mobile filter button — hidden on desktop via CSS */}
        <button
          className="mobile-filter-btn"
          onClick={() => f.setFilterSheetOpen(true)}
          style={{
            fontSize: fontSize.sm,
            padding: '6px 12px',
            borderRadius: radius.md,
            border: '1px solid',
            cursor: 'pointer',
            alignItems: 'center',
            gap: 6,
            background: f.totalActiveFilters > 0 ? color.bgInfo : color.white,
            color: f.totalActiveFilters > 0 ? color.linkBlue : color.textSlate,
            borderColor: f.totalActiveFilters > 0 ? color.tagBorderBlue : color.borderDefault,
            fontWeight: f.totalActiveFilters > 0 ? fontWeight.medium : fontWeight.normal,
          }}
        >
          Filters
          {f.totalActiveFilters > 0 && (
            <span style={{
              background: color.linkBlue, color: color.textOnFill,
              borderRadius: radius.lg, padding: '0 6px', fontSize: fontSize.xs, fontWeight: fontWeight.bold,
            }}>
              {f.totalActiveFilters}
            </span>
          )}
        </button>
        {/* Desktop filter dropdowns — hidden on mobile via CSS */}
        <div className="desktop-filter-dropdowns">
          {/* Scope cluster — workflow filters (My bills, New matches, Not yet
              voted, Drafts). These always narrow and never join the chip
              row's AND/OR group operator, so they're clustered here, ahead
              of every bill-fact dimension, and separated visually below. */}
          <HoverTooltip text={discussionOn ? "Show only bills you've voted on, commented on, or noted" : "Show only bills you've noted"}>
            <FilterToggle
              label={filterDimensionLabel('myBills')}
              active={f.myBills}
              onToggle={() => f.setMyBills(v => !v)}
              count={filterCounts.myBillsCount}
            />
          </HoverTooltip>
          {isFilterDimensionVisible('newMatches', filterDimensionCtx) && (
            <HoverTooltip text="Show only newly keyword-matched bills awaiting a priority decision">
              <FilterToggle
                label={filterDimensionLabel('newMatches')}
                active={f.newMatches}
                onToggle={() => f.setNewMatches(v => !v)}
                count={isAdmin ? filterCounts.newMatchesCount : undefined}
              />
            </HoverTooltip>
          )}
          {isFilterDimensionVisible('unvoted', filterDimensionCtx) && (
            <HoverTooltip text="Show only bills you haven't voted on">
              <FilterToggle
                label={filterDimensionLabel('unvoted')}
                active={f.unvoted}
                onToggle={() => f.setUnvoted(!f.unvoted)}
                count={filterCounts.unvotedCount}
              />
            </HoverTooltip>
          )}
          {isFilterDimensionVisible('drafts', filterDimensionCtx) && (
            <HoverTooltip text="Show only draft bills — pre-filed, not yet introduced">
              <FilterToggle
                label={filterDimensionLabel('drafts')}
                active={f.drafts}
                onToggle={() => f.setDrafts(v => !v)}
                count={filterCounts.draftCount}
              />
            </HoverTooltip>
          )}
          {/* The Session filter narrows whatever the group operator says, so it sits with the filters that always do: left of the divider (#1221). */}
          <SessionFilterDropdown
            groups={sessionCountsFailed && f.session.length === 0 ? [] : f.sessionGroups}
            selected={f.session}
            onChange={f.setSession}
            isMultiState={f.isMultiState}
            loading={sessionCountsLoading}
            loadFailed={sessionCountsFailed}
          />
          <div
            data-testid="scope-separator"
            aria-hidden="true"
            style={{ width: 1, alignSelf: 'stretch', margin: '0 4px', background: color.borderDefault }}
          />
          {isFilterDimensionVisible('state', filterDimensionCtx) && (
            <FilterDropdown
              placeholder={filterDimensionLabel('state')}
              options={f.uniqueStates.map(s => ({ value: s }))}
              selected={f.state}
              onChange={f.setState}
              multi
              counts={filterCounts.state}
            />
          )}
          {statusGrouped ? (
            // One Status control, its options under stage headings (#677): a heading selects the whole stage, a status
            // one status, and the counts beside them are the facets' own.
            <HoverTooltip text="Filter by current legislative status">
              <FilterDropdown
                placeholder={filterDimensionLabel('status')}
                options={[]}
                selected={f.status}
                onChange={f.setStatus}
                multi
                counts={filterCounts.status}
                groups={f.statusGroupOptions ?? []}
                selectedGroups={f.stage}
                onGroupsChange={f.setStage}
              />
            </HoverTooltip>
          ) : (
            <>
              <HoverTooltip text="Filter by current legislative status">
                <FilterDropdown
                  placeholder={filterDimensionLabel('status')}
                  options={f.statuses.map(s => ({ value: s, label: decodeStatus(s) ?? s }))}
                  selected={f.status}
                  onChange={f.setStatus}
                  multi
                  counts={filterCounts.status}
                />
              </HoverTooltip>
              {/* The separate Stage control stays only for an API that sends no statusGroups to group by. */}
              {stageOffered && (
                <HoverTooltip text="Filter by common stage, which compares bills across states whose statuses differ">
                  <FilterDropdown
                    placeholder={STAGE_FILTER_LABEL}
                    options={f.stageOptions}
                    selected={f.stage}
                    onChange={f.setStage}
                    multi
                    counts={filterCounts.stage ?? {}}
                  />
                </HoverTooltip>
              )}
            </>
          )}
          <HoverTooltip text={`Filter by AI-scored relevance to your ${orgNoun}`}>
            <>
              <style>{`
                input[type=range].relevance-slider { -webkit-appearance: none; appearance: none; background: transparent; height: 14px; margin: 0; }
                input[type=range].relevance-slider::-webkit-slider-runnable-track {
                  background: linear-gradient(to right, ${color.accentAmber} 0%, ${color.accentAmber} ${(relevanceDraft / 10) * 100}%, ${color.borderDefault} ${(relevanceDraft / 10) * 100}%, ${color.borderDefault} 100%);
                  height: 4px; border-radius: 4px;
                }
                input[type=range].relevance-slider::-webkit-slider-thumb {
                  -webkit-appearance: none; width: 14px; height: 14px; background: ${color.accentAmber};
                  border-radius: 50%; margin-top: -5px; cursor: pointer; box-shadow: 0 1px 3px rgba(0,0,0,0.2);
                }
                input[type=range].relevance-slider::-moz-range-track { background: ${color.borderDefault}; height: 4px; border-radius: 4px; }
                input[type=range].relevance-slider::-moz-range-progress { background: ${color.accentAmber}; height: 4px; border-radius: 4px 0 0 4px; }
                input[type=range].relevance-slider::-moz-range-thumb { background: ${color.accentAmber}; border-radius: 50%; width: 14px; height: 14px; border: none; cursor: pointer; }
              `}</style>
              <div style={{
                display: 'flex', alignItems: 'center', gap: 8,
                background: relevanceDraft > 0 ? color.bgInfo : color.white,
                border: `1px solid ${relevanceDraft > 0 ? color.tagBorderBlue : color.borderDefault}`,
                borderRadius: radius.md, padding: '6px 10px',
              }}>
                <label style={{ fontSize: fontSize.sm, whiteSpace: 'nowrap', color: relevanceDraft > 0 ? color.linkBlue : color.textSlate, fontWeight: relevanceDraft > 0 ? fontWeight.medium : fontWeight.normal }}>
                  Relevance: <span style={{ display: 'inline-block', width: 26, textAlign: 'left' }}>{relevanceDraft === 0 ? 'All' : relevanceDraft < 10 ? `${relevanceDraft}+` : '10'}</span>
                </label>
                <input
                  type="range"
                  className="relevance-slider"
                  min={0}
                  max={10}
                  value={relevanceDraft}
                  onChange={(e) => setRelevanceDraft(Number(e.target.value))}
                  onPointerUp={commitRelevance}
                  onKeyUp={commitRelevance}
                  style={{ width: 80 }}
                />
              </div>
            </>
          </HoverTooltip>
          <FilterDropdown
            placeholder={filterDimensionLabel('position')}
            options={f.positionOptions}
            selected={f.position}
            onChange={f.setPosition}
            multi
            counts={filterCounts.position}
            anyIsFilter
          />
          <FilterDropdown
            placeholder={filterDimensionLabel('priority')}
            options={[
              { value: 'high', label: 'High Priority' },
              { value: 'medium', label: 'Medium Priority' },
              { value: 'low', label: 'Low Priority' },
              { value: 'none', label: 'Not set' },
            ]}
            selected={f.priority}
            onChange={f.setPriority}
            multi
            counts={filterCounts.priority}
            anyIsFilter
          />
          {f.allTags.length > 0 && (
            <HoverTooltip text="Filter by your team's AI-generated tags">
              <FilterDropdown
                placeholder={filterDimensionLabel('tag')}
                options={f.allTags.map(t => ({ value: t }))}
                selected={f.tag}
                onChange={f.handleTagsChange}
                multi
                counts={filterCounts.tag}
                anyIsFilter
              />
            </HoverTooltip>
          )}
          {subjectOffered && (
            <HoverTooltip
              maxWidth={280}
              text={subjectFilterTooltip(config?.states ?? [], facetCounts.subjectStates, facetCounts.billStates)}
            >
              <SubjectFilterDropdown
                subjectGroups={f.subjectGroups}
                selectedSubjects={f.subject}
                onSubjectChange={f.handleSubjectsChange}
                loading={subjectCountsLoading}
                loadFailed={subjectCountsFailed}
                onIntent={requestLazyFacets}
              />
            </HoverTooltip>
          )}
          {committeeOffered && (
            <HoverTooltip maxWidth={280} text={COMMITTEE_FILTER_HINT}>
              <CommitteeFilterDropdown
                groups={f.committeeGroups}
                selected={f.committee}
                onChange={f.setCommittee}
                scope={f.committeeScope}
                onScopeChange={f.setCommitteeScope}
                showStates={f.isMultiState}
                loading={committeeCountsLoading}
                loadFailed={committeeCountsFailed}
                onIntent={requestLazyFacets}
              />
            </HoverTooltip>
          )}
          {/* Custom field filters — binary and dropdown only. Which types are
              filterable, and what control each gets, is decided once in
              lib/customFieldFilters.ts and shared with the mobile FilterSheet
              (and the parity test) — this surface may not re-derive it. */}
          {filterableCustomFields(customFieldDefs)
            .map(({ def: field, kind }) => {
              const selectedValues = f.field[field.id] ?? []
              if (kind === 'toggle') {
                const isActive = selectedValues.includes('1')
                return (
                  <FilterToggle
                    key={field.id}
                    label={field.name}
                    active={isActive}
                    onToggle={() => f.setField(field.id, isActive ? [] : ['1'])}
                    count={filterCounts.field[field.id]?.['1'] ?? 0}
                    showCheck
                  />
                )
              }
              // Dropdown — reuse FilterDropdown
              const opts: string[] = field.options ?? []
              return (
                <FilterDropdown
                  key={field.id}
                  placeholder={field.name}
                  options={opts.map(o => ({ value: o }))}
                  selected={selectedValues}
                  onChange={v => f.setField(field.id, v)}
                  multi
                  counts={filterCounts.field[field.id] ?? {}}
                  anyIsFilter
                />
              )
            })
          }
        </div>
      </div>

      {/* The bar of active filters (#1221): the Session filter and the scope filters that are on, joined by fixed ANDs, then the other
          groups, in one bracket with the group operator when there are two or more. It draws nothing with nothing active. */}
      <ActiveFilterBar
        groups={activeFilterGroups}
        scopes={scopeChips}
        search={f.search}
        match={f.match}
        onToggleMatch={() => f.setMatch(f.match === 'any' ? 'all' : 'any')}
      />

      {/* Bill count + sort info + resets — paddingLeft 10 + spinner(12) + gap(6) = 28px, aligning "X bills" with STATE column header (header has 8px inner padding + 12px checkbox col + 8px gap = 28px) */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4, fontSize: fontSize.sm, color: color.textMuted, flexWrap: 'wrap', paddingLeft: 10 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ display: 'inline-block', width: 12, height: 12, border: `2px solid ${color.borderStrong}`, borderTopColor: color.accentBlue, borderRadius: '50%', animation: refreshing ? 'spin 0.7s linear infinite' : 'none', visibility: refreshing ? 'visible' : 'hidden' }} />
          {total > 0
            ? <>{total.toLocaleString()} {total === 1 ? 'bill' : 'bills'}</>
            : loading || refreshing ? null : <>0 bills</>
          }
        </span>
        {f.hasActiveFilters && (
          <button
            onClick={f.handleResetFilters}
            style={{
              fontSize: fontSize.sm, padding: '3px 10px', border: `1px solid ${color.borderDefault}`,
              borderRadius: radius.md, background: color.white, color: color.textSecondary, cursor: 'pointer',
            }}
          >
            Reset filters
          </button>
        )}
        {isAdmin && isNotDemo && normalizeViewQuery(location.search) !== '' && (
          <SaveViewButton
            currentSearch={location.search}
            onSave={async (name) => {
              try {
                await apiFetch('/admin/views', {
                  method: 'POST',
                  body: JSON.stringify({ name, query: normalizeViewQuery(location.search) }),
                })
                await reloadViews()
              } catch {
                setError('Failed to save view.')
                throw new Error('Failed to save view.')
              }
            }}
          />
        )}
        <span className="bill-list-sort-desc">{sortDescription(sortCol, orgPositionLabel(orgNoun), 'Relevance', facetCounts.hasDrafts, sortDir)}</span>
        <button
          onClick={handleReset}
          style={{
            fontSize: fontSize.sm, padding: '3px 10px', border: `1px solid ${color.borderDefault}`,
            borderRadius: radius.md, background: color.white, color: color.textSecondary, cursor: 'pointer',
            visibility: sortCol !== 'default' ? 'visible' : 'hidden',
          }}
        >
          Reset sort
        </button>
      </div>
      </div>
      {/* Column headers at bottom of sticky block — containerType for @container responsive queries */}
      <div className="bill-list-header-wrapper" style={{ maxWidth: 1100, margin: '0 auto', padding: '0 24px', containerType: 'inline-size' } as React.CSSProperties}>
        <div style={{ padding: `6px ${ROW_PADDING_RIGHT}px 6px ${ROW_PADDING_LEFT}px`, border: TABLE_BORDER, ...TABLE_HEADER_ROW, borderRadius: `${radius.lg}px ${radius.lg}px 0 0`, boxShadow: headerScrolled ? '0 5px 6px -4px rgba(0,0,0,0.18)' : 'none', transition: 'box-shadow 0.2s ease' }}>
          <div className={`bill-list-header-row${f.isMultiState ? ' bill-list-ms' : ''}`} style={{ display: 'grid', gridTemplateColumns: `12px ${OUTER_GRID}`, gap: 8, alignItems: 'center' }}>
            <div className="bill-list-header-checkbox" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {isAdmin && (
                <input
                  type="checkbox"
                  checked={selection.mode === 'filter'}
                  ref={el => { if (el) el.indeterminate = selection.mode === 'ids' }}
                  onChange={() => {
                    if (selection.mode === 'filter') handleClearSelection()
                    else handleSelectAllFilters()
                  }}
                  title={selection.mode === 'filter' ? 'Deselect all' : 'Select all matching filters'}
                  style={{ width: 15, height: 15, cursor: 'pointer', accentColor: color.accentBlue }}
                />
              )}
            </div>
            <div className="bill-row-chips-cell" style={{ display: 'grid', gridTemplateColumns: f.isMultiState ? CHIP_GRID_MULTISTATE : CHIP_GRID, ['--bill-col-w' as string]: f.isMultiState ? '105px' : '70px', gap: CHIP_GAP, alignItems: 'center', minWidth: 0, overflow: 'hidden' } as React.CSSProperties}>
              <SortHeader col="bill" label="Bill" current={sortCol} dir={sortDir} onSort={handleSort} naturalDir="asc" />
              <span className="bill-col-status"><SortHeader col="status" label="Status" current={sortCol} dir={sortDir} onSort={handleSort} /></span>
              <span className="bill-col-year"><SortHeader col="year" label="Session" current={sortCol} dir={sortDir} onSort={handleSort} /></span>
              <span className="bill-col-lastaction"><SortHeader col="lastAction" label="Last action" current={sortCol} dir={sortDir} onSort={handleSort} /></span>
              <SortHeader col="relevance" label="Relevance" current={sortCol} dir={sortDir} onSort={handleSort} />
            </div>
            <span className="bill-col-position"><SortHeader col="position" label="Position" current={sortCol} dir={sortDir} onSort={handleSort} /></span>
            <SortHeader col="priority" label="Priority" current={sortCol} dir={sortDir} onSort={handleSort} />
          </div>
        </div>
      </div>
      </div>

      {/* Scrolling bill rows. containerType lives on this padding wrapper (not the
          bordered .bill-list-container below) so the rows' @container query box has
          the same content-box width as the header wrapper above — both are 24px-padded,
          border-free divs. Putting it on .bill-list-container instead made its 1px
          border shrink the query box by 2px, so column breakpoints fired ~2px out of
          sync with the header and the status header could show while its chip hadn't. */}
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: `0 24px ${isSelectionMode ? 100 : 32}px`, containerType: 'inline-size' } as React.CSSProperties}>
      {/* data-tour-fit: the tour spotlights the first two rows (data-tour-row) at most, with the bar, not the whole list. */}
      <div className="bill-list-container" data-tour="bills-list" data-tour-fit="2" style={{ ...CARD, overflow: 'hidden', borderTop: 'none', borderRadius: '0 0 8px 8px' }}>
        {sorted.length === 0 && !loading ? (
          <p style={{ color: color.textMuted, fontSize: fontSize.base, padding: '16px' }}>No bills match the current filters.</p>
        ) : (
          /* Virtualized bill rows */
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((virtualRow) => (
              <div
                key={sorted[virtualRow.index].id}
                data-index={virtualRow.index}
                data-tour-row=""
                ref={virtualizer.measureElement}
                style={{ position: 'absolute', top: virtualRow.start, width: '100%' }}
              >
                {divider?.index === virtualRow.index && <SessionDividerRow label={divider.label} />}
                <BillRow
                  bill={sorted[virtualRow.index]}
                  index={virtualRow.index}
                  onTagClick={f.handleTagClick}
                  isAdmin={isAdmin}
                  positionVocabulary={positionVocabulary}
                  onStatusClick={f.handleStatusClick}
                  onPriorityClick={f.handlePriorityClick}
                  onPositionClick={f.handlePositionClick}
                  onYearClick={f.handleYearClick}
                  onRelevanceClick={f.handleRelevanceClick}
                  onPriorityChange={handlePriorityChange}
                  onPositionChange={handlePositionChange}
                  onTriageDismiss={handleTriageDismiss}
                  onVote={user?.canVote && discussionOn ? handleVote : undefined}
                  discussionOn={discussionOn}
                  filter={rowFilter}
                  sortedPaths={sortedPaths}
                  nextId={sorted[virtualRow.index + 1]?.id}
                  isMultiState={f.isMultiState}
                  onNavigate={handleBillNavigate}
                  isSelectionMode={isSelectionMode}
                  isSelected={selection.mode === 'ids' ? selection.ids.has(sorted[virtualRow.index].id) : selection.mode === 'filter'}
                  onToggleSelect={isAdmin ? (shiftKey: boolean) => handleToggleSelect(sorted[virtualRow.index].id, virtualRow.index, shiftKey) : undefined}
                />
              </div>
            ))}
          </div>
        )}
      </div>
      {/* Infinite scroll sentinel — IntersectionObserver fires next page fetch when this enters viewport */}
      <div ref={sentinelRef} style={{ height: 1 }} />
      {refreshing && hasMore && (
        <div style={{ textAlign: 'center', padding: '12px 0', fontSize: fontSize.sm, color: color.textMuted }}>
          Loading more…
        </div>
      )}
      </div>

      <FilterSheet
        isOpen={f.filterSheetOpen}
        onClose={() => f.setFilterSheetOpen(false)}
        status={f.status}
        stage={f.stage}
        priority={f.priority}
        position={f.position}
        tag={f.tag}
        subject={f.subject}
        session={f.session}
        minRelevance={f.minRelevance}
        myBills={f.myBills}
        search={f.search}
        state={f.state}
        isAdmin={isAdmin}
        newMatches={f.newMatches}
        newMatchesCount={filterCounts.newMatchesCount}
        unvoted={f.unvoted}
        unvotedCount={filterCounts.unvotedCount}
        showUnvoted={isFilterDimensionVisible('unvoted', filterDimensionCtx)}
        drafts={f.drafts}
        draftCount={filterCounts.draftCount}
        hasDrafts={filterCounts.hasDrafts}
        match={f.match}
        onMatchChange={f.setMatch}
        uniqueStates={f.uniqueStates}
        isMultiState={f.isMultiState}
        statusOptions={f.statuses.map(s => ({ value: s, label: decodeStatus(s) ?? s }))}
        stageOptions={f.stageOptions}
        statusGroups={statusGrouped ? (f.statusGroupOptions ?? []) : null}
        priorityOptions={[
          { value: 'high', label: 'High' },
          { value: 'medium', label: 'Medium' },
          { value: 'low', label: 'Low' },
        ]}
        positionOptions={positionVocabulary.map(p => ({ value: p, label: p }))}
        tagOptions={f.allTags}
        subjectGroups={f.subjectGroups}
        committee={f.committee}
        committeeScope={f.committeeScope}
        committeeGroups={f.committeeGroups}
        onCommitteeChange={f.setCommittee}
        onCommitteeScopeChange={f.setCommitteeScope}
        subjectOffered={subjectOffered}
        committeeOffered={committeeOffered}
        subjectLoading={subjectCountsLoading}
        committeeLoading={committeeCountsLoading}
        subjectLoadFailed={subjectCountsFailed}
        committeeLoadFailed={committeeCountsFailed}
        sessionGroups={sessionCountsFailed && f.session.length === 0 ? [] : f.sessionGroups}
        sessionLoading={sessionCountsLoading}
        sessionLoadFailed={sessionCountsFailed}
        stateOptions={f.uniqueStates.map(s => ({ value: s, label: s }))}
        customFieldDefs={customFieldDefs}
        field={f.field}
        onFieldChange={f.setField}
        onStatusChange={f.setStatus}
        onStageChange={f.setStage}
        onPriorityChange={f.setPriority}
        onPositionChange={f.setPosition}
        onTagChange={f.handleTagsChange}
        onSubjectChange={f.handleSubjectsChange}
        onSessionChange={f.setSession}
        onStateChange={f.setState}
        onMinRelevanceChange={f.setMinRelevance}
        onMyBillsChange={f.setMyBills}
        onNewMatchesChange={f.setNewMatches}
        onUnvotedChange={f.setUnvoted}
        onDraftsChange={f.setDrafts}
        counts={filterCounts}
        // Mobile's reset is the SAME operation as desktop's — calling the shared
        // handler rather than re-listing setters. The previous inline copy had
        // drifted (it missed search, unvoted, tags, the group operator, and custom fields)
        // and its trailing setSearchParams({}) raced the setters it did call.
        onClearAll={f.handleResetFilters}
      />
      {isAdmin && (
        <BulkActionBar
          selection={selection}
          total={total}
          positionVocabulary={positionVocabulary}
          customFieldDefs={customFieldDefs.filter((fld): fld is typeof fld & { type: 'binary' | 'dropdown' } => fld.type === 'binary' || fld.type === 'dropdown')}
          currentFilters={f.filter}
          // 0 hides the dismiss button until the reply for the current filters lands
          // (filter change in flight, or its request failed): never offer a count
          // for filters other than the ones the dismiss request will carry.
          filterNewMatchCount={facetCountsKey === filtersKey ? filterCounts.newMatchesCount : 0}
          selectedBills={selectedBills}
          onClearSelection={handleClearSelection}
          onApplied={handleBulkApplied}
          onDraftsDeleted={handleDraftsDeleted}
        />
      )}
    </>
  )
}
