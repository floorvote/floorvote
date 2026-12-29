// Parity test for the desktop toolbar (index.tsx) and the mobile filter sheet
// (components/FilterSheet.tsx): both must expose the same filter dimensions,
// under the same visibility conditions, with the same labels — driven off the
// single shared registry in lib/filterDimensions.ts, not a hand-copied list
// written a third time here.
//
// Every expectation below is computed FROM `FILTER_DIMENSIONS` /
// `filterDimensionLabel` — never spelled out as a literal string — so:
//   - renaming a label in the registry keeps this test green (both surfaces
//     and this test all read the new label from the same place), and
//   - a dimension whose registry-declared visibility doesn't match what one
//     surface actually renders (added to only one surface, or a visibility
//     condition re-derived instead of reused) fails this test.
//
// Two matrices are exercised for the two conditional dimensions:
//   - State:       isMultiState = false       (hidden) vs true      (shown)
//   - New matches: isAdmin = false             (hidden) vs true      (shown)
// (State's real gate — see lib/filterDimensions.ts — is isMultiState ("more
// than one known state"), so single-state instances hide State. The "shown"
// cases use two states to demonstrate the multi-state case correctly.)

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, within, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import type { ReactNode } from 'react'
import { FILTER_DIMENSIONS, STAGE_FILTER_LABEL, filterDimensionLabel, type FilterDimensionContext } from '../../lib/filterDimensions'
import { filterableCustomFields, customFieldFilterKind } from '../../lib/customFieldFilters'
import { FilterSheet } from '../../components/FilterSheet'
import { ConfigContext, type AppConfig } from '../../context/ConfigContext'
import type { SubjectGroup } from './FilterPanel'
import type { CustomFieldDef } from './types'
import { serializeBillFilter, parseBillFilter } from '../../../../shared/billFilter'

// --- Desktop harness (BillList), adapted from index.test.tsx ---------------
// Role and known states are mutable so each test can drive the two
// conditional dimensions without duplicating the mock setup.
const authState = vi.hoisted(() => ({ role: 'member' as 'member' | 'admin' }))
const facetState = vi.hoisted(() => ({
  states: ['RI'] as string[],
  // The facets' statusGroups (#677). Absent is an older API, which leaves the page on its two separate dropdowns.
  statusGroups: undefined as Record<string, { stage: string | null; rank: number }> | undefined,
}))
// draftCount is the filtered badge number; hasDrafts is the unfiltered
// tenant-wide existence signal that now drives visibility (see
// lib/filterDimensions.ts) — kept independent so a test can put them at odds
// (has drafts overall, but the active filters match none of them).
const draftState = vi.hoisted(() => ({ draftCount: 2, hasDrafts: true }))
// Custom field defs are dynamic (tenant-defined) — mutable per test the same
// way authState/facetState are, so the custom-field parity tests below can
// drive '/config/custom-fields' without a second mock setup.
const cfDefsState = vi.hoisted(() => ({ defs: [] as CustomFieldDef[] }))

vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false }),
}))

const CONFIG = {
  associationName: 'Test Assoc',
  states: ['RI'],
  positionVocabulary: ['Support', 'Oppose'],
  orgNoun: 'association',
}

const BILL = {
  id: 'b1', billNumber: 'HB 1', title: 'Default bill', state: 'RI', status: '2',
  session: '2025-2026', sessionId: null, yearStart: 2025, yearEnd: 2026,
  abstract: null, url: null, stateUrl: null, lastAction: 'Referred',
  lastActionDate: '2026-02-01', tenantSummary: null, tags: [], priority: null,
  matchType: 'keyword', position: null, relevanceScore: 80, aiProcessedAt: null,
  voteCounts: { support: 0, oppose: 0, neutral: 0 }, myVote: null,
  commentCount: 0, hasNote: false, hasComment: false, updatedAt: '2026-02-01 10:00:00',
  customFieldValues: {},
}

vi.mock('../../lib/api', () => {
  async function apiFetch<T>(path: string): Promise<T> {
    if (path === '/auth/me') {
      return { id: 'u1', email: 'u1@example.com', name: 'U1', role: authState.role,
        title: null, canVote: true, emailDigestEnabled: false, lastSeenFeed: null } as T
    }
    if (path === '/config') return CONFIG as T
    if (path === '/users/me/bills') return [] as T
    if (path === '/config/custom-fields') return cfDefsState.defs as T
    if (path.startsWith('/bills/facets')) {
      const stateCounts = Object.fromEntries(facetState.states.map(s => [s, 1]))
      // Answered as the API does for `omit` and `only`: the page loads without the Subject and Committee counts and
      // asks for them when one of those controls is about to be used. The tenant keys offer the two controls.
      const { facetsReply } = await import('../../test/facetsContract')
      return facetsReply(path, {
        subjectStates: ['RI'], billStates: facetState.states, hasCommittees: true,
        status: { '2': 1 }, stage: { enacted: 1 }, ...(facetState.statusGroups ? { statusGroups: facetState.statusGroups } : {}), priority: {}, sessionName: {}, sessionStatus: { current: 1, past: 0 }, year: { '2026': 1 }, state: stateCounts, position: {},
        tag: { Education: 1 }, subject: { 'RI:Roads': 1 },
        committee: { 101: 3, 102: 9 },
        committeeInfo: { 101: { name: 'Judiciary', state: 'RI', chamber: 'S' }, 102: { name: 'Rules', state: 'RI', chamber: 'S' } },
        field: {}, myBillsCount: 0, newMatchesCount: 3,
        draftCount: draftState.draftCount,
        hasDrafts: draftState.hasDrafts,
      }) as T
    }
    if (path.startsWith('/bills?')) {
      return { bills: [BILL], pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 } } as T
    }
    return {} as T
  }
  class ApiError extends Error {
    constructor(public status: number, message: string) { super(message); this.name = 'ApiError' }
  }
  return { apiFetch, ApiError }
})

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 150,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 150, size: 150 })),
    measureElement: () => {},
  }),
}))

import { BillList, knownStates } from './index'
import { AuthProvider } from '../../context/AuthContext'
import { SidebarRefreshProvider } from '../../context/SidebarRefreshContext'

function Wrapper({ children, initialUrl = '/bills' }: { children: ReactNode; initialUrl?: string }) {
  return (
    <MemoryRouter initialEntries={[initialUrl]}>
      <AuthProvider>
        <SidebarRefreshProvider>{children}</SidebarRefreshProvider>
      </AuthProvider>
    </MemoryRouter>
  )
}

class FakeIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  authState.role = 'member'
  facetState.states = ['RI']
  facetState.statusGroups = undefined
  draftState.draftCount = 2
  draftState.hasDrafts = true
  cfDefsState.defs = []
  // knownStates is a module-level cache that only grows (see index.tsx) —
  // clear it so one test's facet response can't leak into the next test's
  // "is State visible" decision.
  knownStates.clear()
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function renderDesktop(opts: { isAdmin: boolean; states: string[]; draftCount?: number; hasDrafts?: boolean; initialUrl?: string }) {
  authState.role = opts.isAdmin ? 'admin' : 'member'
  facetState.states = opts.states
  if (opts.draftCount !== undefined) draftState.draftCount = opts.draftCount
  if (opts.hasDrafts !== undefined) draftState.hasDrafts = opts.hasDrafts
  render(<BillList />, { wrapper: (props) => <Wrapper {...props} initialUrl={opts.initialUrl} /> })
  await screen.findByText('Default bill')
}

// --- Mobile harness (FilterSheet) — every dimension gets non-empty options
// so only the two conditional dimensions vary across the matrix.
function renderMobile(
  ctx: Omit<FilterDimensionContext, 'hasDrafts' | 'draftsActive' | 'newMatchesActive'> & {
    hasDrafts?: boolean
    draftCount?: number
    drafts?: boolean
    newMatches?: boolean
    newMatchesCount?: number
    customFieldDefs?: CustomFieldDef[]
  },
) {
  const subjectGroups: SubjectGroup[] = [{ state: 'RI', options: [{ value: 'RI:Roads', label: 'Roads', count: 1 }] }]
  return render(
    <FilterSheet
      isOpen
      onClose={() => {}}
      status={[]} stage={[]} priority={[]} position={[]} tag={[]} subject={[]} session={[]} state={[]}
      minRelevance={0} myBills={false}
      isAdmin={ctx.isAdmin}
      newMatches={ctx.newMatches ?? false}
      newMatchesCount={ctx.newMatchesCount ?? 3}
      unvoted={false}
      drafts={ctx.drafts ?? false}
      draftCount={ctx.draftCount ?? 3}
      hasDrafts={ctx.hasDrafts ?? true}
      match="all"
      onMatchChange={() => {}}
      uniqueStates={ctx.uniqueStates}
      isMultiState={ctx.isMultiState}
      statusOptions={[{ value: 'active', label: 'Active' }]}
      stageOptions={[{ value: 'enacted', label: 'Enacted' }]}
      priorityOptions={[{ value: 'high', label: 'High' }]}
      positionOptions={[{ value: 'support', label: 'Support' }]}
      tagOptions={['Education']}
      subjectGroups={subjectGroups}
      committee={[]}
      committeeScope="any"
      committeeGroups={[{ state: 'RI', options: [{ value: '101', label: 'Judiciary (Senate)', count: 3 }] }]}
      onCommitteeChange={() => {}}
      onCommitteeScopeChange={() => {}}
      sessionGroups={[{ state: 'status', heading: null, options: [{ value: 'status:current', label: 'Current sessions', count: 1 }, { value: 'year:2026', label: 'Met in 2026', count: 1 }] }]}
      stateOptions={ctx.uniqueStates.map(s => ({ value: s, label: s }))}
      customFieldDefs={ctx.customFieldDefs ?? []}
      field={{}}
      onFieldChange={() => {}}
      onStatusChange={() => {}} onStageChange={() => {}} onPriorityChange={() => {}} onPositionChange={() => {}}
      onTagChange={() => {}} onSubjectChange={() => {}} onSessionChange={() => {}} onStateChange={() => {}}
      onMinRelevanceChange={() => {}} onMyBillsChange={() => {}} onNewMatchesChange={() => {}}
      onUnvotedChange={() => {}}
      onDraftsChange={() => {}}
      onClearAll={() => {}}
    />,
  )
}

// The always-visible options-kind dimensions, asserted on both surfaces in
// every context. State and New matches are handled separately since their
// presence itself is the thing under test.
// 'myBills' and 'unvoted' are excluded too: both are toggle-kind, not
// options-kind, so neither renders via FilterDropdown/DimensionRow — this
// loop is specifically about the options-kind dimensions, and it runs on
// both surfaces with one query per key, so a toggle needs its own assertion
// either way. Each is asserted separately below instead (mirroring the
// existing myBills special-case).
// 'myBills' has a second, independent reason to stay out of this loop: on
// desktop its accessible name is a compound (label + count badge), not a
// bare exact match. 'unvoted' now carries a count badge too (Task 4 gave it
// an unvotedCount, mirroring myBillsCount/newMatchesCount), so its direct
// assertions below use a case-insensitive substring match instead of an
// exact name, on both desktop and mobile (Task 7 wired it into the desktop
// FilterToggle cluster; the Critical-1 fix wired the matching control into
// FilterSheet).
const ALWAYS_VISIBLE_OPTION_KEYS = FILTER_DIMENSIONS
  .filter(d => d.key !== 'state' && d.key !== 'newMatches' && d.key !== 'myBills' && d.key !== 'unvoted' && d.key !== 'drafts')
  .map(d => d.key)

// The filter control, not the sort header of the same name: a header's arrow is aria-hidden, so both read "Status".
function filterButton(name: string | RegExp) {
  return screen.getAllByRole('button', { name }).find(b => !b.closest('.bill-list-header-row'))!
}

describe('filter dimension parity — registry-driven visibility and labels', () => {
  it('every always-visible dimension label rendered by BOTH surfaces comes from the registry', async () => {
    await renderDesktop({ isAdmin: false, states: ['RI'] })
    for (const key of ALWAYS_VISIBLE_OPTION_KEYS) {
      expect(filterButton(filterDimensionLabel(key))).toBeInTheDocument()
    }
    // My bills and Not yet voted (toggles) are always visible too, just not
    // via FilterDropdown.
    expect(screen.getByText(filterDimensionLabel('myBills'))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: new RegExp(filterDimensionLabel('unvoted'), 'i') })).toBeInTheDocument()
    cleanup()

    renderMobile({ uniqueStates: ['RI'], isAdmin: false, isMultiState: false })
    for (const key of ALWAYS_VISIBLE_OPTION_KEYS) {
      expect(screen.getByRole('button', { name: new RegExp(`^${filterDimensionLabel(key)}$`) })).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: filterDimensionLabel('myBills') })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: new RegExp(filterDimensionLabel('unvoted'), 'i') })).toBeInTheDocument()
  })

  describe.each([
    { label: 'no known states', uniqueStates: [] as string[] },
    { label: 'one known state', uniqueStates: ['RI'] },
    { label: 'multiple known states', uniqueStates: ['RI', 'NJ'] },
  ])('State dimension — $label', ({ uniqueStates }) => {
    const isMultiState = uniqueStates.length > 1
    const expectedVisible = FILTER_DIMENSIONS.find(d => d.key === 'state')!.isVisible({ uniqueStates, isAdmin: false, isMultiState, hasDrafts: false, draftsActive: false, newMatchesActive: false })

    it(`is ${expectedVisible ? 'shown' : 'hidden'} on desktop`, async () => {
      await renderDesktop({ isAdmin: false, states: uniqueStates })
      const stateButton = screen.queryByRole('button', { name: filterDimensionLabel('state') })
      expect(stateButton !== null).toBe(expectedVisible)
    })

    it(`is ${expectedVisible ? 'shown' : 'hidden'} on mobile`, () => {
      renderMobile({ uniqueStates, isAdmin: false, isMultiState })
      const stateRow = screen.queryByRole('button', { name: new RegExp(`^${filterDimensionLabel('state')}$`) })
      expect(stateRow !== null).toBe(expectedVisible)
    })
  })

  describe.each([
    { label: 'non-admin', isAdmin: false },
    { label: 'admin', isAdmin: true },
  ])('New matches dimension — $label', ({ isAdmin }) => {
    const expectedVisible = FILTER_DIMENSIONS.find(d => d.key === 'newMatches')!.isVisible({ uniqueStates: ['RI'], isAdmin, isMultiState: false, hasDrafts: false, draftsActive: false, newMatchesActive: false })

    it(`is ${expectedVisible ? 'shown, with a count' : 'hidden'} on desktop`, async () => {
      await renderDesktop({ isAdmin, states: ['RI'] })
      const newMatchesText = screen.queryByText(filterDimensionLabel('newMatches'))
      expect(newMatchesText !== null).toBe(expectedVisible)
      if (expectedVisible) {
        const button = newMatchesText!.closest('button')!
        expect(within(button).getByText('3')).toBeInTheDocument()
      }
    })

    it(`is ${expectedVisible ? 'shown, with a count' : 'hidden'} on mobile`, () => {
      renderMobile({ uniqueStates: ['RI'], isAdmin, isMultiState: false, newMatchesCount: 3 })
      const newMatchesButton = screen.queryByRole('button', { name: /new matches/i })
      expect(newMatchesButton !== null).toBe(expectedVisible)
      if (expectedVisible) {
        expect(within(newMatchesButton!).getByText('3')).toBeInTheDocument()
      }
    })
  })

  // A member reaches the bill list filtered to new matches from the digest and
  // from the feed's new-matches row, though the filter is otherwise admin-only.
  // The chip must stay visible while that filter is on, so the member can see
  // what is narrowing the list and turn it off. Unlike the admin worklist it
  // shows no count: the server returns 0 to a member.
  describe('New matches dimension — a member on /bills?newMatches=1', () => {
    it('registry isVisible reports true only while the filter is on', () => {
      const dim = FILTER_DIMENSIONS.find(d => d.key === 'newMatches')!
      const ctx = { uniqueStates: ['RI'], isAdmin: false, isMultiState: false, hasDrafts: false, draftsActive: false }
      expect(dim.isVisible({ ...ctx, newMatchesActive: true })).toBe(true)
      expect(dim.isVisible({ ...ctx, newMatchesActive: false })).toBe(false)
    })

    it('shows the chip on desktop, pressed and with no count, and clears the filter when clicked', async () => {
      await renderDesktop({ isAdmin: false, states: ['RI'], initialUrl: '/bills?newMatches=1' })
      // The pill, and the chip the bar draws for the filter while it is on (#1221).
      expect(screen.getAllByText(filterDimensionLabel('newMatches'))).toHaveLength(2)
      const chip = screen.getByRole('button', { name: filterDimensionLabel('newMatches') })
      expect(chip).toHaveAttribute('aria-pressed', 'true')
      expect(within(chip).queryByText('3')).not.toBeInTheDocument()
      fireEvent.click(chip)
      // Off, a member has no chip to bring it back.
      await waitFor(() => expect(screen.queryByText(filterDimensionLabel('newMatches'))).not.toBeInTheDocument())
    })

    it('shows the chip on mobile, pressed and with no count', () => {
      renderMobile({ uniqueStates: ['RI'], isAdmin: false, isMultiState: false, newMatches: true, newMatchesCount: 0 })
      const chip = screen.getByRole('button', { name: /new matches/i })
      expect(chip).toHaveAttribute('aria-pressed', 'true')
      expect(within(chip).queryByText('0')).not.toBeInTheDocument()
    })
  })

  // Drafts hides only when the tenant has NO drafts at all (hasDrafts) —
  // UNLESS its own filter is active, in which case it must stay visible so
  // the user has a control to turn it back off (see lib/filterDimensions.ts's
  // draftsActive doc comment). Critically, it must NOT hide just because the
  // active dimensional filters match zero drafts while the tenant has some
  // (the "has drafts, filters match none" row below) — that was the bug.
  describe.each([
    { label: 'no drafts at all, filter off', hasDrafts: false, draftCount: 0, draftsActive: false, expectedVisible: false },
    { label: 'has drafts, filter off', hasDrafts: true, draftCount: 2, draftsActive: false, expectedVisible: true },
    { label: 'has drafts, active filters match none, filter off', hasDrafts: true, draftCount: 0, draftsActive: false, expectedVisible: true },
    { label: 'no drafts at all, filter ON', hasDrafts: false, draftCount: 0, draftsActive: true, expectedVisible: true },
  ])('Drafts dimension — $label', ({ hasDrafts, draftCount, draftsActive, expectedVisible }) => {
    it(`registry isVisible reports ${expectedVisible}`, () => {
      const actual = FILTER_DIMENSIONS.find(d => d.key === 'drafts')!.isVisible({ uniqueStates: ['RI'], isAdmin: false, isMultiState: false, hasDrafts, draftsActive, newMatchesActive: false })
      expect(actual).toBe(expectedVisible)
    })

    it(`is ${expectedVisible ? 'shown' : 'hidden'} on desktop`, async () => {
      await renderDesktop({ isAdmin: false, states: ['RI'], hasDrafts, draftCount, initialUrl: draftsActive ? '/bills?drafts=1' : '/bills' })
      const draftsButton = screen.queryByRole('button', { name: new RegExp(filterDimensionLabel('drafts'), 'i') })
      expect(draftsButton !== null).toBe(expectedVisible)
    })

    it(`is ${expectedVisible ? 'shown' : 'hidden'} on mobile`, () => {
      renderMobile({ uniqueStates: ['RI'], isAdmin: false, isMultiState: false, hasDrafts, draftCount, drafts: draftsActive })
      const draftsRow = screen.queryByRole('button', { name: new RegExp(filterDimensionLabel('drafts'), 'i') })
      expect(draftsRow !== null).toBe(expectedVisible)
    })
  })

  it('an admin on a multi-state tenant sees State and New matches on both surfaces, with identical labels', async () => {
    await renderDesktop({ isAdmin: true, states: ['RI', 'NJ'] })
    expect(screen.getByRole('button', { name: filterDimensionLabel('state') })).toBeInTheDocument()
    expect(screen.getByText(filterDimensionLabel('newMatches'))).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: filterDimensionLabel('state') }))
    expect(screen.getByText('RI')).toBeInTheDocument()
    expect(screen.getByText('NJ')).toBeInTheDocument()
    cleanup()

    renderMobile({ uniqueStates: ['RI', 'NJ'], isAdmin: true, isMultiState: true })
    expect(screen.getByRole('button', { name: new RegExp(`^${filterDimensionLabel('state')}$`) })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /new matches/i })).toBeInTheDocument()
  })
})

// --- General anti-drift sweep ----------------------------------------------
// The matrix above pins the two conditional dimensions, but it only looks
// where it already knows to look — which is exactly how a hard-coded
// `<ActiveChip label="New matches" />` survived it: that chip lives in the
// active-filter row, OUTSIDE `.desktop-filter-dropdowns`, and renders on both
// surfaces.
//
// These tests enumerate no call sites at all. For each dimension in the
// registry they rename its label to a sentinel at runtime, render the
// surface, and assert the OLD label appears NOWHERE in that surface's filter
// chrome while the sentinel does. Any label rendered from a literal instead
// of from the registry keeps its old text and fails — wherever it lives,
// including call sites that don't exist yet.
//
// Scope caveat (structural, and deliberately not a list of filter call
// sites): two regions of the desktop sticky header carry their own SORT
// vocabulary, which legitimately shares words with filter dimensions
// ("Status", "Position", "Priority") and is not sourced from this registry —
// the column-header row (`.bill-list-header-wrapper`, a row of SortHeaders)
// and the sort-order description (`.bill-list-sort-desc`, built from
// FilterPanel's own HIERARCHY_LABELS). Both are excluded by structure.
// Everything else in the sticky header — the filter bar, the active-chip
// row, and anything either grows later — is asserted on.
const SENTINEL = 'Zqx Renamed Dimension 9'

// Every dimension active, so the active-filter chip row renders too.
const ACTIVE_FILTER_SEARCH =
  '?status=2&priority=none&position=Support&year=2026&tag=Education&subject=RI%3ARoads&state=RI&myBills=1&newMatches=1'

function ActiveFilterWrapper({ children }: { children: ReactNode }) {
  return (
    <MemoryRouter initialEntries={[`/bills${ACTIVE_FILTER_SEARCH}`]}>
      <AuthProvider>
        <SidebarRefreshProvider>{children}</SidebarRefreshProvider>
      </AuthProvider>
    </MemoryRouter>
  )
}

function desktopFilterChromeText(): string {
  const stickies = document.querySelectorAll('.bill-list-sticky-header')
  if (stickies.length !== 1) throw new Error(`expected exactly one sticky header, found ${stickies.length}`)
  const clone = stickies[0].cloneNode(true) as HTMLElement
  clone.querySelectorAll('.bill-list-header-wrapper, .bill-list-sort-desc').forEach(el => el.remove())
  return clone.textContent ?? ''
}

// Renames one registry dimension for the duration of `body`, then restores it
// (the registry is `readonly` to TypeScript but a live object at runtime, and
// both surfaces read labels through it at render time).
async function withRenamedDimension(key: string, body: (originalLabel: string) => Promise<void> | void) {
  const def = FILTER_DIMENSIONS.find(d => d.key === key)!
  const original = def.label
  ;(def as { label: string }).label = SENTINEL
  try {
    await body(original)
  } finally {
    ;(def as { label: string }).label = original
  }
}

// 'unvoted' now has a rendered affordance on both surfaces (Task 7's desktop
// scope cluster, and the Critical-1 fix's matching FilterSheet control), so
// both sweeps cover every dimension with no exclusion. Keep it that way: an
// exclusion here is exactly the stale-scaffolding risk this sweep exists to
// catch (see Task 1's original review) — if a dimension is ever added to a
// surface without wiring it into that surface's chrome, this sweep should
// fail for it, not silently skip it.
const EVERY_DIMENSION = FILTER_DIMENSIONS.map(d => ({ key: d.key }))

describe('no dimension label may be rendered from a literal', () => {
  it.each(EVERY_DIMENSION)(
    'desktop renders $key from the registry alone — renaming it leaves no stale text in the filter chrome',
    async ({ key }) => {
      await withRenamedDimension(key, async (originalLabel) => {
        authState.role = 'admin'
        facetState.states = ['RI']
        render(<BillList />, { wrapper: ActiveFilterWrapper })
        await screen.findByText('Default bill')
        const chrome = desktopFilterChromeText()
        // The dimension really is on screen, under its new name...
        expect(chrome).toContain(SENTINEL)
        // ...and nothing anywhere in the filter chrome still says the old one.
        expect(chrome).not.toContain(originalLabel)
      })
    },
  )

  it.each(EVERY_DIMENSION)(
    'mobile renders $key from the registry alone — renaming it leaves no stale text in the sheet',
    async ({ key }) => {
      await withRenamedDimension(key, (originalLabel) => {
        // Use multi-state context so State dimension is visible (it's conditionally hidden on single-state)
        const { container } = renderMobile({ uniqueStates: ['RI', 'NJ'], isAdmin: true, isMultiState: true })
        const sheetText = container.textContent ?? ''
        expect(sheetText).toContain(SENTINEL)
        expect(sheetText).not.toContain(originalLabel)
      })
    },
  )
})

// --- Custom fields — a dynamic dimension --------------------------------
// State and New matches (the matrix above) are fixed registry entries.
// Custom fields are tenant-defined and dynamic (a variable count), so they
// can't live in FILTER_DIMENSIONS — instead both surfaces (and this test)
// derive "which types are filterable, and how" from the shared helper in
// lib/customFieldFilters.ts. Nothing below hard-codes a type->filterability
// mapping: every expectation is computed from `filterableCustomFields`, so a
// field type made filterable (or unfilterable) on only one surface, or
// exposed under a different label there, fails this test.
const CUSTOM_FIELD_DEFS: CustomFieldDef[] = [
  { id: 'cf-sponsor', name: 'Sponsor Support', slug: 'sponsor-support', type: 'binary', options: null, displayOrder: 0 },
  { id: 'cf-region', name: 'Region', slug: 'region', type: 'dropdown', options: ['North', 'South'], displayOrder: 1 },
  { id: 'cf-notes', name: 'Notes', slug: 'notes', type: 'text', options: null, displayOrder: 2 },
]

const FILTERABLE_CF_NAMES = filterableCustomFields(CUSTOM_FIELD_DEFS).map(({ def }) => def.name)
const UNFILTERABLE_CF_NAMES = CUSTOM_FIELD_DEFS
  .filter(def => customFieldFilterKind(def.type) === null)
  .map(def => def.name)

describe('custom field filter parity', () => {
  it('desktop exposes exactly the filterable custom fields, by name', async () => {
    cfDefsState.defs = CUSTOM_FIELD_DEFS
    await renderDesktop({ isAdmin: false, states: ['RI'] })
    for (const name of FILTERABLE_CF_NAMES) {
      expect(screen.getByRole('button', { name: new RegExp(name, 'i') })).toBeInTheDocument()
    }
    for (const name of UNFILTERABLE_CF_NAMES) {
      expect(screen.queryByText(name)).not.toBeInTheDocument()
    }
  })

  it('mobile exposes exactly the filterable custom fields, by name', () => {
    renderMobile({ uniqueStates: ['RI'], isAdmin: false, isMultiState: false, customFieldDefs: CUSTOM_FIELD_DEFS })
    for (const name of FILTERABLE_CF_NAMES) {
      expect(screen.getByRole('button', { name: new RegExp(name, 'i') })).toBeInTheDocument()
    }
    for (const name of UNFILTERABLE_CF_NAMES) {
      expect(screen.queryByText(name)).not.toBeInTheDocument()
    }
  })

  it('renders no custom field affordance on either surface when there are zero custom fields', async () => {
    cfDefsState.defs = []
    await renderDesktop({ isAdmin: false, states: ['RI'] })
    for (const name of [...FILTERABLE_CF_NAMES, ...UNFILTERABLE_CF_NAMES]) {
      expect(screen.queryByText(new RegExp(name, 'i'))).not.toBeInTheDocument()
    }
    cleanup()

    const { container } = renderMobile({ uniqueStates: ['RI'], isAdmin: false, isMultiState: false, customFieldDefs: [] })
    for (const name of [...FILTERABLE_CF_NAMES, ...UNFILTERABLE_CF_NAMES]) {
      expect(container.textContent ?? '').not.toMatch(new RegExp(name, 'i'))
    }
  })

  // Ties the two surfaces together directly: whatever `filterableCustomFields`
  // says is filterable must show up on BOTH surfaces under the SAME name. A
  // field added to only one surface's render (the exact shape of the bug
  // this task closes) makes one of these two sets diverge from the shared
  // expected list and fails here — verified by temporarily commenting out
  // the custom-field block in either surface while developing this test.
  it('desktop and mobile agree on the set of filterable custom-field labels', async () => {
    cfDefsState.defs = CUSTOM_FIELD_DEFS
    await renderDesktop({ isAdmin: false, states: ['RI'] })
    const desktopNames = FILTERABLE_CF_NAMES.filter(
      name => screen.queryByRole('button', { name: new RegExp(name, 'i') }) !== null,
    )
    cleanup()

    renderMobile({ uniqueStates: ['RI'], isAdmin: false, isMultiState: false, customFieldDefs: CUSTOM_FIELD_DEFS })
    const mobileNames = FILTERABLE_CF_NAMES.filter(
      name => screen.queryByRole('button', { name: new RegExp(name, 'i') }) !== null,
    )

    expect(desktopNames).toEqual(FILTERABLE_CF_NAMES)
    expect(mobileNames).toEqual(FILTERABLE_CF_NAMES)
    expect(mobileNames).toEqual(desktopNames)
  })
})

describe('dimension scope classification', () => {
  it('classifies every dimension as a bill fact or workflow scope', () => {
    for (const d of FILTER_DIMENSIONS) {
      expect(['bill', 'workflow']).toContain(d.scope)
    }
  })

  it('treats the workflow-relative dimensions as scope', () => {
    const workflow = FILTER_DIMENSIONS.filter(d => d.scope === 'workflow').map(d => d.key).sort()
    expect(workflow).toEqual(['drafts', 'myBills', 'newMatches', 'unvoted'])
  })

  it('treats every value dimension as a bill fact', () => {
    const bill = FILTER_DIMENSIONS.filter(d => d.scope === 'bill').map(d => d.key).sort()
    // Stage is a grouping inside Status (#677), not a dimension of its own.
    expect(bill).toEqual(['committee', 'position', 'priority', 'state', 'status', 'subject', 'tag', 'year'])
  })

  it('registers unvoted so the bills page can set it, not only clear it', () => {
    // Previously settable only via the Sidebar's "N unvoted" chip
    // (?priority=…&unvoted=1) — see Sidebar.prioritizedChips.test.tsx.
    const d = FILTER_DIMENSIONS.find(x => x.key === 'unvoted')
    expect(d).toBeDefined()
    expect(d!.kind).toBe('toggle')
    expect(d!.label).toBe('Not yet voted')
  })

  it('does not classify by control shape', () => {
    // A binary custom field renders as a toggle identical to the My bills pill
    // but is a fact about the bill. `kind` is a rendering concern; `scope` is
    // semantic. They must stay independent.
    const myBills = FILTER_DIMENSIONS.find(d => d.key === 'myBills')!
    const state = FILTER_DIMENSIONS.find(d => d.key === 'state')!
    expect(myBills.kind).toBe('toggle')
    expect(myBills.scope).toBe('workflow')
    expect(state.kind).toBe('options')
    expect(state.scope).toBe('bill')
  })
})

// Status is grouped under stage headings where Stage was offered (#677): some covered state's provider is not LegiScan,
// or a stage filter is already applied. Config tells which providers own the covered states (`attribution.providers`).
// Everywhere else the Status list stays flat, as before, and there is no Stage control.
describe('Status grouped by Stage — where Stage was offered', () => {
  const credit = (id: string) => ({ id, name: id, url: 'https://example.com', note: 'n' })
  const withConfig = (providers: string[] | undefined, ui: ReactNode) => (
    <ConfigContext value={{
      config: { states: ['RI'], attribution: providers && { providers: providers.map(credit) } } as AppConfig,
      multiState: false, loading: false,
    }}>
      {ui}
    </ConfigContext>
  )
  const GROUPS = { '2': { stage: 'enacted', rank: 701 } }
  const stageName = new RegExp(`^${STAGE_FILTER_LABEL}$`)
  // The control, not the column header of the same name: the desktop trigger reads "Status (2)" with picks, the phone row "Status2".
  const statusName = new RegExp(`^${filterDimensionLabel('status')}( \\(\\d+\\)| ?\\d*)$`)
  const renderConfiguredDesktop = async (providers: string[] | undefined, initialUrl?: string, groups: typeof GROUPS | null = GROUPS) => {
    facetState.statusGroups = groups ?? undefined
    render(withConfig(providers, <BillList />), { wrapper: (props) => <Wrapper {...props} initialUrl={initialUrl} /> })
    await screen.findByText('Default bill')
    // The facets reply decides between the one grouped control and the two an older API leaves, so wait for it.
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  const sheetGroups = [{ stage: 'enacted' as const, label: 'Enacted', count: 1, options: [{ value: 'active', label: 'Active' }] }]
  const renderConfiguredMobile = (providers: string[] | undefined, stages: string[] = [], groups: typeof sheetGroups | null = sheetGroups) => render(withConfig(providers,
    <FilterSheet
      isOpen onClose={() => {}}
      status={[]} stage={stages} priority={[]} position={[]} tag={[]} subject={[]} session={[]} state={[]}
      minRelevance={0} myBills={false} isAdmin={false} newMatches={false} newMatchesCount={0} unvoted={false}
      drafts={false} draftCount={0} hasDrafts={false} match="all" onMatchChange={() => {}}
      uniqueStates={['RI']} isMultiState={false}
      statusOptions={[{ value: 'active', label: 'Active' }]}
      stageOptions={[{ value: 'enacted', label: 'Enacted' }]}
      statusGroups={groups}
      priorityOptions={[]} positionOptions={[]} tagOptions={[]} subjectGroups={[]} sessionGroups={[]}
      stateOptions={[{ value: 'RI', label: 'RI' }]} customFieldDefs={[]} field={{}} onFieldChange={() => {}}
      onStatusChange={() => {}} onStageChange={() => {}} onPriorityChange={() => {}} onPositionChange={() => {}}
      onTagChange={() => {}} onSubjectChange={() => {}} onSessionChange={() => {}} onStateChange={() => {}}
      onMinRelevanceChange={() => {}} onMyBillsChange={() => {}} onNewMatchesChange={() => {}}
      onUnvotedChange={() => {}} onDraftsChange={() => {}} onClearAll={() => {}}
    />))

  it('has no Stage control on either surface when LegiScan owns every state, and the Status list stays flat', async () => {
    await renderConfiguredDesktop(['legiscan'])
    expect(screen.queryByRole('button', { name: stageName })).toBeNull()
    fireEvent.click(filterButton(statusName))
    expect(screen.getByRole('checkbox', { name: /^2|Engrossed/ })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /^Enacted/ })).toBeNull()
    cleanup()
    renderConfiguredMobile(['legiscan'])
    expect(screen.queryByRole('button', { name: stageName })).toBeNull()
    expect(filterButton(statusName)).toBeInTheDocument()
  })

  it('shows one grouped Status control, and no separate Stage control, when any covered state is on another provider', async () => {
    await renderConfiguredDesktop(['legiscan', 'mga'])
    expect(screen.queryByRole('button', { name: stageName })).toBeNull()
    fireEvent.click(filterButton(statusName))
    expect(screen.getByRole('checkbox', { name: /^Enacted/ })).toHaveAttribute('aria-checked', 'false')
    cleanup()
    renderConfiguredMobile(['legiscan', 'mga'])
    expect(screen.queryByRole('button', { name: stageName })).toBeNull()
    fireEvent.click(filterButton(statusName))
    expect(screen.getByRole('checkbox', { name: /^Enacted/ })).toHaveAttribute('aria-checked', 'false')
  })

  it('groups Status on the demo-shaped credits, LegiScan plus GovInfo (#1100)', async () => {
    await renderConfiguredDesktop(['legiscan', 'govinfo'])
    expect(screen.queryByRole('button', { name: stageName })).toBeNull()
    fireEvent.click(filterButton(statusName))
    expect(screen.getByRole('checkbox', { name: /^Enacted/ })).toBeInTheDocument()
  })

  it('groups Status until config names the providers, as Stage was shown before central had answered', async () => {
    await renderConfiguredDesktop(undefined)
    expect(screen.queryByRole('button', { name: stageName })).toBeNull()
    fireEvent.click(filterButton(statusName))
    expect(screen.getByRole('checkbox', { name: /^Enacted/ })).toBeInTheDocument()
  })

  it('shows the grouped control and a Stage chip on LegiScan for a link that carries a stage, and the chip can be removed', async () => {
    await renderConfiguredDesktop(['legiscan'], '/bills?stage=enacted')
    expect(screen.queryByRole('button', { name: stageName })).toBeNull()
    expect(screen.getByRole('button', { name: 'Status (1)' })).toBeInTheDocument()
    const chip = screen.getByText('Stage: Enacted')
    fireEvent.click(within(chip.closest('span')!).getByRole('button', { name: '×' }))
    await waitFor(() => expect(screen.queryByText('Stage: Enacted')).toBeNull())
    // With the stage gone, LegiScan's Status list is flat again.
    expect(filterButton(statusName)).toBeInTheDocument()
    cleanup()
    renderConfiguredMobile(['legiscan'], ['enacted'])
    fireEvent.click(filterButton(statusName))
    expect(screen.getByRole('checkbox', { name: /^Enacted/ })).toHaveAttribute('aria-checked', 'true')
  })

  it('says "Filter by current legislative status" on hover of the grouped Status control, and nothing longer', async () => {
    await renderConfiguredDesktop(['legiscan', 'mga'])
    fireEvent.pointerEnter(filterButton(statusName), { pointerType: 'mouse' })
    expect(await screen.findByText('Filter by current legislative status')).toBeInTheDocument()
    expect(screen.queryByText(/grouped by common stage/)).toBeNull()
  })

  it('says the same on hover of the flat Status control', async () => {
    await renderConfiguredDesktop(['legiscan'])
    fireEvent.pointerEnter(filterButton(statusName), { pointerType: 'mouse' })
    expect(await screen.findByText('Filter by current legislative status')).toBeInTheDocument()
  })

  it('stays on the two separate dropdowns, with no error, when the API sends no statusGroups', async () => {
    await renderConfiguredDesktop(['legiscan', 'mga'], undefined, null)
    expect(screen.getByRole('button', { name: stageName })).toBeInTheDocument()
    expect(filterButton(statusName)).toBeInTheDocument()
    cleanup()
    renderConfiguredMobile(['legiscan', 'mga'], [], null)
    expect(screen.getByRole('button', { name: stageName })).toBeInTheDocument()
    expect(filterButton(statusName)).toBeInTheDocument()
  })

  it('draws the Stage chip of an older API\'s two dropdowns in the one Status chip group', async () => {
    await renderConfiguredDesktop(['legiscan', 'mga'], '/bills?stage=enacted&status=2', null)
    expect(screen.getByRole('button', { name: /^Stage \(1\)/ })).toBeInTheDocument()
    expect(screen.getByText('Stage: Enacted')).toBeInTheDocument()
  })
})

// Serialization parity. The desktop toolbar and the phone sheet are two controls over the one bill filter, so the
// same picks on each must leave the same value in the URL, and that value is the shared serialize of the filter:
// the same string the list, the facets, and a bulk action send. Registry-driven labels alone would let one
// surface write a filter under another key, or in another order, and nothing would notice.
describe('filter UI parity — both surfaces serialize the same bill filter', () => {
  function Probe() {
    const loc = useLocation()
    return <div data-testid="url-search">{loc.search}</div>
  }
  const urlSearch = () => screen.getByTestId('url-search').textContent ?? ''

  async function renderWithProbe(initialUrl = '/bills') {
    render(
      <Wrapper initialUrl={initialUrl}><BillList /><Probe /></Wrapper>,
    )
    await screen.findByText('Default bill')
  }

  // One pick on a surface: open the dimension, then choose the option.
  // The two surfaces word a few options differently ("High Priority" and "High"), which is label parity's concern, not this one's.
  type Pick = { dimension: Parameters<typeof filterDimensionLabel>[0]; desktop: string; phone: string }
  const desktopPick = ({ dimension, desktop }: Pick) => {
    // The toolbar comes before the list's column headers, which carry some of the same words.
    fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${filterDimensionLabel(dimension)}`) })[0])
    fireEvent.click(screen.getByText(desktop))
    fireEvent.keyDown(document.body, { key: 'Escape' })
  }
  const phonePick = ({ dimension, phone }: Pick) => {
    fireEvent.click(document.querySelector('.mobile-filter-btn') as HTMLElement)
    // The sheet is the last thing BillList renders, after the toolbar and the list's column headers.
    const rows = screen.getAllByRole('button', { name: new RegExp(`^${filterDimensionLabel(dimension)}`) })
    fireEvent.click(rows[rows.length - 1])
    const options = screen.getAllByText(phone)
    fireEvent.click(options[options.length - 1])
    fireEvent.click(screen.getByRole('button', { name: /back to filters/i }))
    fireEvent.click(screen.getByRole('button', { name: /close filters/i }))
  }

  // Picks chosen so their natural order (priority first, then Session) is not the shared serialize's (Session first).
  const PICKS: Pick[] = [
    { dimension: 'priority', desktop: 'High Priority', phone: 'High' },
    { dimension: 'year', desktop: 'Current sessions', phone: 'Current sessions' },
  ]

  it('writes the same URL from the same picks on desktop and on the phone sheet', async () => {
    await renderWithProbe()
    PICKS.forEach(desktopPick)
    const desktop = urlSearch()
    cleanup()

    await renderWithProbe()
    PICKS.forEach(phonePick)
    expect(urlSearch()).toBe(desktop)
  })

  it('writes the shared serialize of the value, in its one key order, from either surface', async () => {
    const expected = `?${serializeBillFilter(parseBillFilter('sessionStatus=current&priority=high'))}`
    expect(expected).toBe('?sessionStatus=current&priority=high')

    await renderWithProbe()
    PICKS.forEach(desktopPick)
    expect(urlSearch()).toBe(expected)
    cleanup()

    await renderWithProbe()
    PICKS.forEach(phonePick)
    expect(urlSearch()).toBe(expected)
  })

  // The Committee filter (#471): a committee and the switch to its current committee, from either surface.
  it('writes the same committee filter from the desktop menu and from the phone sheet', async () => {
    const expected = '?committee=101&committeeScope=current'

    await renderWithProbe()
    fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${filterDimensionLabel('committee')}`) })[0])
    // The committee counts load once the menu opens.
    fireEvent.click(await screen.findByText('Judiciary (Senate)'))
    fireEvent.click(screen.getByRole('radio', { name: 'Current committee' }))
    expect(urlSearch()).toBe(expected)
    cleanup()

    await renderWithProbe()
    fireEvent.click(document.querySelector('.mobile-filter-btn') as HTMLElement)
    const rows = screen.getAllByRole('button', { name: new RegExp(`^${filterDimensionLabel('committee')}`) })
    fireEvent.click(rows[rows.length - 1])
    const options = await screen.findAllByText('Judiciary (Senate)')
    fireEvent.click(options[options.length - 1])
    const switches = screen.getAllByRole('radio', { name: 'Current committee' })
    fireEvent.click(switches[switches.length - 1])
    fireEvent.click(screen.getByRole('button', { name: /back to filters/i }))
    fireEvent.click(screen.getByRole('button', { name: /close filters/i }))
    expect(urlSearch()).toBe(expected)
  })

  it('reads a URL in any key order as the same value on both, and writes it back canonically', async () => {
    await renderWithProbe('/bills?priority=high&year=2026')
    // Nothing is touched, so the URL stays as given until a control writes it. A pick on either surface rewrites it.
    desktopPick({ dimension: 'priority', desktop: 'Medium Priority', phone: 'Medium' })
    const desktop = urlSearch()
    expect(desktop).toBe('?year=2026&priority=high&priority=medium')
    cleanup()

    await renderWithProbe('/bills?priority=high&year=2026')
    phonePick({ dimension: 'priority', desktop: 'Medium Priority', phone: 'Medium' })
    expect(urlSearch()).toBe(desktop)
  })
})
