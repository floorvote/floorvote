import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { useState } from 'react'
import { render, screen, within, fireEvent, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { FilterSheet } from './FilterSheet'
import type { SubjectGroup } from '../pages/BillList/FilterPanel'
import type { CustomFieldDef } from '../pages/BillList/types'
import { MAX_SUBJECT_FILTERS } from '../../../shared/limits'
import { ConfigContext, type AppConfig } from '../context/ConfigContext'
import type { StatusStageGroup } from '../lib/statusGroups'
import { committeeGroups } from '../lib/committeeGroups'
import { subjectGroupsOf } from '../lib/pickedFacetOptions'
import { color } from '../styles/tokens'

function makeDefaults(): ComponentProps<typeof FilterSheet> {
  return {
    isOpen: true,
    onClose: vi.fn(),
    status: [],
    stage: [],
    priority: [],
    position: [],
    tag: [],
    subject: [],
    session: [],
    state: [],
    minRelevance: 0,
    myBills: false,
    isAdmin: false,
    newMatches: false,
    newMatchesCount: 0,
    unvoted: false,
    drafts: false,
    draftCount: 0,
    match: 'all',
    onMatchChange: vi.fn(),
    uniqueStates: ['UT'],
    isMultiState: false,
    statusOptions: [{ value: 'active', label: 'Active' }, { value: 'dead', label: 'Dead' }],
    stageOptions: [{ value: 'enacted', label: 'Enacted' }, { value: 'introduced', label: 'Introduced' }],
    priorityOptions: [{ value: 'high', label: 'High' }],
    positionOptions: [{ value: 'support', label: 'Support' }],
    tagOptions: ['Education', 'Health Care'],
    subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    sessionGroups: [{ state: 'status', heading: null, options: [{ value: 'status:current', label: 'Current sessions', count: 1 }, { value: 'year:2026', label: 'Met in 2026', count: 1 }] }],
    stateOptions: [{ value: 'UT', label: 'UT' }],
    customFieldDefs: [],
    field: {},
    onFieldChange: vi.fn(),
    onStatusChange: vi.fn(),
    onStageChange: vi.fn(),
    onPriorityChange: vi.fn(),
    onPositionChange: vi.fn(),
    onTagChange: vi.fn(),
    onSubjectChange: vi.fn(),
    onSessionChange: vi.fn(),
    onStateChange: vi.fn(),
    onMinRelevanceChange: vi.fn(),
    onMyBillsChange: vi.fn(),
    onNewMatchesChange: vi.fn(),
    onUnvotedChange: vi.fn(),
    onDraftsChange: vi.fn(),
    onClearAll: vi.fn(),
  }
}

const BINARY_CF: CustomFieldDef = {
  id: 'cf-sponsor', name: 'Sponsor Support', slug: 'sponsor-support', type: 'binary', options: null, displayOrder: 0,
}
const DROPDOWN_CF: CustomFieldDef = {
  id: 'cf-region', name: 'Region', slug: 'region', type: 'dropdown', options: ['North', 'South'], displayOrder: 1,
}
const TEXT_CF: CustomFieldDef = {
  id: 'cf-notes', name: 'Notes', slug: 'notes', type: 'text', options: null, displayOrder: 2,
}

function renderSheet(overrides: Partial<ComponentProps<typeof FilterSheet>> = {}) {
  return render(<FilterSheet {...makeDefaults()} {...overrides} />)
}

function makeSubjectGroups(spec: Record<string, number>): SubjectGroup[] {
  return Object.entries(spec).map(([state, count]) => ({
    state,
    options: Array.from({ length: count }, (_, i) => ({
      value: `${state}:Subject ${i}`,
      label: `Subject ${i}`,
      count: count - i,
    })),
  }))
}

function makeTagOptions(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `Tag ${i}`)
}

// FilterSheetVirtualList (Subjects, Tags) is virtualized (@tanstack/react-virtual).
// jsdom performs no layout, so the scroll container's real clientHeight is 0 and
// the virtualizer would compute a 0-row viewport and render nothing. Stub
// clientHeight (and offsetHeight, which virtual-core read before 3.19) on
// HTMLElement.prototype to a realistic pixel value, same technique as
// FilterPanel.test.tsx (and TanStack Virtual's own jsdom tests), rather than
// mocking the virtualizer away — that would make it impossible to assert that
// a 2000-option panel renders only a handful of row nodes.
let restoreViewportHeight: (() => void) | undefined
beforeAll(() => {
  const props = ['clientHeight', 'offsetHeight'] as const
  const descriptors = props.map((prop) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop))
  for (const prop of props) Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 600 })
  restoreViewportHeight = () => {
    props.forEach((prop, i) => {
      const descriptor = descriptors[i]
      if (descriptor) Object.defineProperty(HTMLElement.prototype, prop, descriptor)
    })
  }
})
afterAll(() => { restoreViewportHeight?.() })

describe('FilterSheet — dimension list (level 1)', () => {
  it('opens on the dimension list, not on any dimension\'s options', () => {
    renderSheet()
    expect(screen.getByText('Filter Bills')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /status/i })).toBeInTheDocument()
    // No option chips or checkboxes from any dimension are mounted yet.
    expect(screen.queryByText('Active')).not.toBeInTheDocument()
    expect(screen.queryByText('Counties')).not.toBeInTheDocument()
  })

  it('shows a dimension row for each rendered dimension', () => {
    renderSheet()
    for (const name of [/status/i, /priority/i, /position/i, /session/i, /tags/i, /subject/i]) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
  })

  it('shows a drill-down row (not the options themselves) when a dimension has options, and omits the row when it has none', () => {
    const { rerender } = renderSheet({
      tagOptions: ['Education'],
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    })
    // The row itself is present as a button...
    expect(screen.getByRole('button', { name: /tags/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /subject/i })).toBeInTheDocument()
    // ...but its options are not rendered inline on the dimension list — that
    // would be the old, pre-drill-down behavior this task replaces.
    expect(screen.queryByText('Education')).not.toBeInTheDocument()
    expect(screen.queryByText('Counties')).not.toBeInTheDocument()

    rerender(<FilterSheet {...makeDefaults()} tagOptions={[]} subjectGroups={[]} />)
    expect(screen.queryByRole('button', { name: /tags/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /subject/i })).not.toBeInTheDocument()
  })

  it('a dimension row shows the count of currently-selected options within it', () => {
    renderSheet({ status: ['active', 'dead'], priority: [] })
    const statusRow = screen.getByRole('button', { name: /status/i })
    expect(within(statusRow).getByText('2')).toBeInTheDocument()
    const priorityRow = screen.getByRole('button', { name: /priority/i })
    expect(within(priorityRow).queryByText('0')).not.toBeInTheDocument()
  })

  it('keeps My bills and Min. Relevance as direct controls on the dimension list, not drill-down rows', () => {
    renderSheet()
    // The "My bills" toggle chip has no drill-down chevron and doesn't
    // appear a second time as a DimensionRow.
    const myBillsButtons = screen.getAllByRole('button', { name: 'My bills' })
    expect(myBillsButtons).toHaveLength(1)
    expect(myBillsButtons[0].querySelector('svg')).not.toBeInTheDocument()
    expect(screen.getByText('Min. Relevance')).toBeInTheDocument()
  })

  it('shows New matches as a direct toggle (with a count), admin-only, not a drill-down row', () => {
    const { rerender } = renderSheet({ isAdmin: false })
    expect(screen.queryByText('New matches')).not.toBeInTheDocument()

    rerender(<FilterSheet {...makeDefaults()} isAdmin newMatchesCount={7} />)
    const newMatchesButton = screen.getByRole('button', { name: /new matches/i })
    expect(within(newMatchesButton).getByText('7')).toBeInTheDocument()
    expect(newMatchesButton.querySelector('svg')).not.toBeInTheDocument()
  })

  it('shows a count on Not yet voted, like New matches (Task 4)', () => {
    renderSheet({ unvotedCount: 7 })
    const unvotedButton = screen.getByRole('button', { name: /not yet voted/i })
    expect(within(unvotedButton).getByText('7')).toBeInTheDocument()
  })

  it('shows Not yet voted as a direct, always-visible toggle, and can both set and clear it (Critical 1)', () => {
    // Regression coverage: `unvoted` is reachable on mobile only through the
    // sheet (the desktop toolbar's scope cluster doesn't exist here, and
    // `.desktop-filter-dropdowns` is display:none on mobile — see
    // task-7-report.md, Critical 1). Before the fix, FilterSheet had no
    // "Not yet voted" control at all, so a state that IS reachable on
    // mobile (Sidebar's "N unvoted" chip, saved views) had no visible
    // indicator and no way to clear it from the sheet.
    const onUnvotedChange = vi.fn()
    const { rerender } = renderSheet({ unvoted: false, onUnvotedChange })
    fireEvent.click(screen.getByRole('button', { name: /not yet voted/i }))
    expect(onUnvotedChange).toHaveBeenCalledWith(true)

    // Once active, the same control clears it back off ...
    rerender(<FilterSheet {...makeDefaults()} unvoted onUnvotedChange={onUnvotedChange} />)
    fireEvent.click(screen.getByRole('button', { name: /not yet voted/i }))
    expect(onUnvotedChange).toHaveBeenCalledWith(false)

    // ... and Reset filters clears it too, same as every other active filter.
    const onClearAll = vi.fn()
    rerender(<FilterSheet {...makeDefaults()} unvoted onClearAll={onClearAll} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
    expect(onClearAll).toHaveBeenCalledTimes(1)
  })

  it('counts an active Not yet voted toward the sheet\'s own "Reset filters" gate, matching the mobile filter button badge (Critical 1)', () => {
    // Before the fix, the mobile filter button's badge (f.totalActiveFilters,
    // which counts unvoted) disagreed with this sheet's own totalActive
    // (which didn't) — the badge could read "1" over a sheet showing no
    // active filters and no "Reset filters" button.
    const { rerender } = renderSheet({ unvoted: false })
    expect(screen.queryByRole('button', { name: 'Reset filters' })).not.toBeInTheDocument()

    rerender(<FilterSheet {...makeDefaults()} unvoted />)
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeInTheDocument()
  })

  // Task 2: the mobile sheet's clear control must call the SAME operation as
  // desktop (BillList wires this prop straight to useBillFilters'
  // handleResetFilters) rather than a hand-duplicated subset that drifts —
  // see task-2-report.md. This test only proves the sheet still invokes
  // onClearAll once with everything active; index.test.tsx is what proves
  // the real handler actually clears every filter.
  it('clears every filter, including the ones the old copy missed', () => {
    const onClearAll = vi.fn()
    renderSheet({
      ...makeDefaults(),
      unvoted: true, tag: ['Clerk'], match: 'any', onClearAll,
    })
    fireEvent.click(screen.getByRole('button', { name: /reset filters/i }))
    expect(onClearAll).toHaveBeenCalledTimes(1)
  })

  it('labels the control the same as desktop', () => {
    renderSheet({ ...makeDefaults(), status: ['Introduced'] })
    expect(screen.getByRole('button', { name: /reset filters/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^clear all$/i })).not.toBeInTheDocument()
  })

  it('shows State only when the tenant has multiple known states, using the same values as its options', () => {
    const { rerender } = renderSheet({ uniqueStates: [], isMultiState: false })
    expect(screen.queryByRole('button', { name: /^state/i })).not.toBeInTheDocument()

    rerender(<FilterSheet {...makeDefaults()} uniqueStates={['UT', 'NJ']} isMultiState stateOptions={[{ value: 'UT', label: 'UT' }, { value: 'NJ', label: 'NJ' }]} />)
    expect(screen.getByRole('button', { name: /^state/i })).toBeInTheDocument()
  })
})

describe('FilterSheet — drilling into a dimension', () => {
  it('tapping a dimension shows its options, and the back affordance returns to the dimension list', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: /status/i }))
    expect(screen.getByText('Active')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /priority/i })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /back to filters/i }))
    expect(screen.queryByText('Active')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /status/i })).toBeInTheDocument()
  })

  it('selecting an option inside a dimension propagates through the existing change callback', () => {
    const onStatusChange = vi.fn()
    renderSheet({ onStatusChange })
    fireEvent.click(screen.getByRole('button', { name: /status/i }))
    fireEvent.click(screen.getByText('Active'))
    expect(onStatusChange).toHaveBeenCalledWith(['active'])
  })

  it('drills into Stage and toggles a stage through its change callback, with counts', () => {
    const onStageChange = vi.fn()
    renderSheet({ onStageChange, counts: { status: {}, stage: { enacted: 4 }, priority: {}, position: {}, tag: {} } })
    fireEvent.click(screen.getByRole('button', { name: /^stage$/i }))
    const enacted = screen.getByRole('button', { name: /enacted/i })
    expect(within(enacted).getByText('4')).toBeInTheDocument()
    fireEvent.click(enacted)
    expect(onStageChange).toHaveBeenCalledWith(['enacted'])
  })

  it('resets to the dimension list whenever the sheet re-opens', () => {
    const { rerender } = renderSheet({ isOpen: true })
    fireEvent.click(screen.getByRole('button', { name: /status/i }))
    expect(screen.getByText('Active')).toBeInTheDocument()

    rerender(<FilterSheet {...makeDefaults()} isOpen={false} />)
    rerender(<FilterSheet {...makeDefaults()} isOpen={true} />)
    expect(screen.queryByText('Active')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /status/i })).toBeInTheDocument()
  })

  it('clear all keeps working while drilled into a dimension', () => {
    const onClearAll = vi.fn()
    renderSheet({ status: ['active'], onClearAll })
    fireEvent.click(screen.getByRole('button', { name: /status/i }))
    fireEvent.click(screen.getByText('Reset filters'))
    expect(onClearAll).toHaveBeenCalled()
  })

  // Level 1 <-> level 2 replaces the sheet's content in place with no page
  // navigation to carry a keyboard/screen-reader user's position, so focus
  // has to be moved by hand on both sides of the transition.
  it('moves focus onto the dimension heading on drill-in, so it is announced to a screen reader', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: /status/i }))
    const heading = screen.getByRole('heading', { name: /status/i })
    expect(document.activeElement).toBe(heading)
  })

  it('moves focus back to the originating dimension row on drill-out', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: /status/i }))
    fireEvent.click(screen.getByRole('button', { name: /back to filters/i }))
    const statusRow = screen.getByRole('button', { name: /status/i })
    expect(document.activeElement).toBe(statusRow)
  })

  it('does not steal focus back to a row on the next open after a stale drill-in/out history', () => {
    const { rerender } = renderSheet({ isOpen: true })
    fireEvent.click(screen.getByRole('button', { name: /status/i }))
    fireEvent.click(screen.getByRole('button', { name: /back to filters/i }))

    // Close and reopen — a leftover "last drilled dimension" from the
    // previous session must not yank focus onto that row again now that the
    // sheet has reset to level 1.
    rerender(<FilterSheet {...makeDefaults()} isOpen={false} />)
    rerender(<FilterSheet {...makeDefaults()} isOpen={true} />)
    const statusRow = screen.getByRole('button', { name: /status/i })
    expect(document.activeElement).not.toBe(statusRow)
  })
})

describe('FilterSheet — Subjects', () => {
  it('renders state headings for multiple states and omits them for one', () => {
    const { rerender } = renderSheet({
      subjectGroups: [
        { state: 'NJ', options: [{ value: 'NJ:Education', label: 'Education', count: 4 }] },
        { state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: /subject/i }))
    expect(screen.getByText('NJ')).toBeInTheDocument()
    expect(screen.getByText('UT')).toBeInTheDocument()

    rerender(<FilterSheet {...makeDefaults()} subjectGroups={[{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }]} />)
    expect(screen.queryByText('UT')).not.toBeInTheDocument()
    expect(screen.getByText('Counties')).toBeInTheDocument()
  })

  // The subject-exclusion warning ("Excludes all bills from ... those
  // legislatures do not publish subjects") was removed entirely — it no
  // longer renders for any combination of selected subjects and states.
  it('never renders a subject-exclusion notice, regardless of selected subjects', () => {
    const { rerender } = renderSheet({
      subject: [],
      subjectGroups: [
        { state: 'NJ', options: [{ value: 'NJ:Education', label: 'Education', count: 4 }] },
        { state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: /subject/i }))
    expect(screen.queryByText(/do not publish subjects/)).not.toBeInTheDocument()

    rerender(<FilterSheet {...makeDefaults()} subject={['UT:Counties']} />)
    expect(screen.queryByText(/do not publish subjects/)).not.toBeInTheDocument()

    rerender(<FilterSheet {...makeDefaults()} subject={['UT:Counties', 'NJ:Education']} />)
    expect(screen.queryByText(/do not publish subjects/)).not.toBeInTheDocument()
  })
})

describe('FilterSheet — long dimensions (virtualized + search)', () => {
  it('mounts only a small subset of option nodes for a large Subjects dimension', () => {
    renderSheet({ subjectGroups: makeSubjectGroups({ CA: 1000, TX: 1000 }) })
    fireEvent.click(screen.getByRole('button', { name: /subject/i }))
    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes.length).toBeGreaterThan(0)
    expect(checkboxes.length).toBeLessThan(100)
  })

  it('mounts only a small subset of option nodes for a large Tags dimension', () => {
    renderSheet({ tagOptions: makeTagOptions(2000) })
    fireEvent.click(screen.getByRole('button', { name: /tags/i }))
    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes.length).toBeGreaterThan(0)
    expect(checkboxes.length).toBeLessThan(100)
  })

  it('narrows Subjects options by search, case-insensitively', () => {
    renderSheet({
      subjectGroups: [{
        state: 'UT',
        options: [
          { value: 'UT:Counties', label: 'Counties', count: 2 },
          { value: 'UT:Education', label: 'Education', count: 5 },
        ],
      }],
    })
    fireEvent.click(screen.getByRole('button', { name: /subject/i }))
    fireEvent.change(screen.getByPlaceholderText(/search subjects/i), { target: { value: 'COUN' } })
    expect(screen.getByText('Counties')).toBeInTheDocument()
    expect(screen.queryByText('Education')).not.toBeInTheDocument()
  })

  it('narrows Tags options by search, case-insensitively', () => {
    renderSheet({ tagOptions: ['Education', 'Health Care', 'Transportation'] })
    fireEvent.click(screen.getByRole('button', { name: /tags/i }))
    fireEvent.change(screen.getByPlaceholderText(/search tags/i), { target: { value: 'health' } })
    expect(screen.getByText('Health Care')).toBeInTheDocument()
    expect(screen.queryByText('Education')).not.toBeInTheDocument()
  })

  it('truncates a long subject label to a single line instead of wrapping', () => {
    const longLabel = 'Governor’s Office of Economic Opportunity and Interstate Commerce Regulation'
    renderSheet({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Long', label: longLabel, count: 3 }] }],
    })
    fireEvent.click(screen.getByRole('button', { name: /subject/i }))
    const labelEl = screen.getByText(longLabel)
    const style = getComputedStyle(labelEl)
    expect(style.whiteSpace).toBe('nowrap')
    expect(style.overflow).toBe('hidden')
    expect(style.textOverflow).toBe('ellipsis')
  })

  it('puts the full, untruncated subject label in the title attribute for the native browser tooltip', () => {
    const longLabel = 'Department of Health and Human Services, Behavioral Health Division'
    renderSheet({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Long', label: longLabel, count: 1 }] }],
    })
    fireEvent.click(screen.getByRole('button', { name: /subject/i }))
    const labelEl = screen.getByText(longLabel)
    expect(labelEl).toHaveAttribute('title', longLabel)
  })

  it('still renders the count badge alongside a truncated long subject label', () => {
    const longLabel = 'Government Operations (State Issues) and Administrative Rulemaking Oversight'
    renderSheet({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Long', label: longLabel, count: 42 }] }],
    })
    fireEvent.click(screen.getByRole('button', { name: /subject/i }))
    expect(screen.getByText(longLabel)).toBeInTheDocument()
    expect(screen.getByText('42')).toBeInTheDocument()
  })

  it('truncates a long tag label to a single line and exposes it via title', () => {
    const longLabel = 'A Very Long Tag Name That Would Otherwise Wrap Onto Multiple Lines'
    renderSheet({ tagOptions: [longLabel] })
    fireEvent.click(screen.getByRole('button', { name: /tags/i }))
    const labelEl = screen.getByText(longLabel)
    const style = getComputedStyle(labelEl)
    expect(style.whiteSpace).toBe('nowrap')
    expect(style.overflow).toBe('hidden')
    expect(style.textOverflow).toBe('ellipsis')
    expect(labelEl).toHaveAttribute('title', longLabel)
  })

  it('propagates a Tags selection through the existing change callback', () => {
    const onTagChange = vi.fn()
    renderSheet({ tagOptions: ['Education', 'Health Care'], onTagChange })
    fireEvent.click(screen.getByRole('button', { name: /tags/i }))
    fireEvent.click(screen.getByText('Education'))
    expect(onTagChange).toHaveBeenCalledWith(['Education'])
  })
})

// Custom fields are tenant-defined and dynamic — see lib/customFieldFilters.ts
// for the shared type-to-control mapping both this sheet and the desktop
// toolbar use. Only 'binary' (a direct toggle) and 'dropdown' (a drill-down
// options list) are filterable at all; 'text' and 'date' are not.
describe('FilterSheet — custom field filters', () => {
  it('renders a binary custom field as a direct, togglable control on the dimension list', () => {
    const onFieldChange = vi.fn()
    renderSheet({ customFieldDefs: [BINARY_CF], field: {}, onFieldChange })
    const toggle = screen.getByRole('button', { name: /sponsor support/i })
    expect(toggle).toBeInTheDocument()
    // Direct control, not a drill-down row — no chevron.
    expect(toggle.querySelector('svg')).not.toBeInTheDocument()

    fireEvent.click(toggle)
    expect(onFieldChange).toHaveBeenCalledWith('cf-sponsor', ['1'])
  })

  it('reflects an already-active binary custom field and clears it on a second click', () => {
    const onFieldChange = vi.fn()
    renderSheet({ customFieldDefs: [BINARY_CF], field: { 'cf-sponsor': ['1'] }, onFieldChange })
    const toggle = screen.getByRole('button', { name: /sponsor support/i })
    fireEvent.click(toggle)
    expect(onFieldChange).toHaveBeenCalledWith('cf-sponsor', [])
  })

  it('renders a dropdown custom field as a drill-down row whose level 2 lists its options', () => {
    const onFieldChange = vi.fn()
    renderSheet({ customFieldDefs: [DROPDOWN_CF], field: {}, onFieldChange })
    const row = screen.getByRole('button', { name: /^region$/i })
    expect(row).toBeInTheDocument()
    // Options aren't rendered until the row is drilled into.
    expect(screen.queryByText('North')).not.toBeInTheDocument()

    fireEvent.click(row)
    expect(screen.getByText('North')).toBeInTheDocument()
    expect(screen.getByText('South')).toBeInTheDocument()

    fireEvent.click(screen.getByText('North'))
    expect(onFieldChange).toHaveBeenCalledWith('cf-region', ['North'])
  })

  it('shows the count of currently-selected options on a dropdown custom field row', () => {
    renderSheet({ customFieldDefs: [DROPDOWN_CF], field: { 'cf-region': ['North', 'South'] } })
    const row = screen.getByRole('button', { name: /region/i })
    expect(within(row).getByText('2')).toBeInTheDocument()
  })

  it('does not render a custom field of a non-filterable type (text/date)', () => {
    renderSheet({ customFieldDefs: [TEXT_CF] })
    expect(screen.queryByText('Notes')).not.toBeInTheDocument()
  })

  it('renders no custom field affordance at all when there are zero filterable custom fields', () => {
    const { container } = renderSheet({ customFieldDefs: [] })
    // Nothing beyond the fixed set of section labels/dimension rows already
    // covered by other tests — no stray heading or empty section for custom
    // fields.
    expect(container.textContent).not.toMatch(/sponsor support/i)
    expect(container.textContent).not.toMatch(/region/i)
  })

  it('does not render a custom field affordance when only non-filterable fields are defined', () => {
    renderSheet({ customFieldDefs: [TEXT_CF] })
    // Same check as the "zero fields" case — a text-only tenant should look
    // identical to a tenant with no custom fields at all.
    expect(screen.queryByText('Notes')).not.toBeInTheDocument()
  })

  // Whole-branch review finding: the sheet had the scope-cluster ORDERING
  // (scope dimensions before bill-fact dimensions — see the "scope and
  // operator parity" describe below) but not the SEPARATOR marking the
  // boundary between them, so a binary custom field toggle sat flush against
  // My bills/New matches/Not yet voted, rendered as a byte-identical control.
  // Desktop marks this boundary with a `data-testid="scope-separator"`
  // vertical rule; the sheet needs the same marker (adapted to its vertical
  // layout) and only when there's an actual bill-fact toggle for it to
  // separate from.
  it('renders the scope/bill-fact separator when a binary custom field is present', () => {
    renderSheet({ customFieldDefs: [BINARY_CF] })
    expect(screen.getByTestId('scope-separator')).toBeInTheDocument()
  })

  it('renders no separator when there is no binary custom field to separate from', () => {
    renderSheet({ customFieldDefs: [] })
    expect(screen.queryByTestId('scope-separator')).not.toBeInTheDocument()
  })
})

// Task 8: mobile parity with desktop's scope cluster + AND/OR group operator.
describe('FilterSheet scope and operator parity', () => {
  it('lists scope dimensions (My bills, New matches, Not yet voted) before bill-fact dimensions (Status, ...)', () => {
    // Ordering already falls out of the existing hand-written layout — My
    // bills / New matches / Not yet voted render as direct level-1 controls
    // before the "Filters" section's DimensionRows (see FilterSheet.tsx) —
    // rather than from `visibleFilterDimensions` registry order, which this
    // component does not consume for its level-1 layout. This test locks
    // that already-correct behavior in place.
    renderSheet({ isAdmin: true })
    const labels = screen.getAllByRole('button').map(b => b.textContent ?? '')
    const lastScope = Math.max(
      labels.findIndex(t => t.includes('My bills')),
      labels.findIndex(t => t.includes('New matches')),
      labels.findIndex(t => t.includes('Not yet voted')),
    )
    const firstBillFact = labels.findIndex(t => /^status\b/i.test(t))
    expect(lastScope).toBeGreaterThanOrEqual(0)
    expect(firstBillFact).toBeGreaterThan(lastScope)
  })

  it('offers the operator when two groups are active: a lead and one joiner, in one bracket', () => {
    renderSheet({ tag: ['Education'], status: ['active'] })
    const bracket = screen.getByTestId('filter-bracket')
    expect(within(bracket).getAllByRole('button', { hidden: true }).map(b => b.textContent).filter(t => /^(ALL OF|AND)$/.test(t ?? ''))).toEqual(['ALL OF', 'AND'])
    // The lead is the only one a screen reader or the keyboard meets.
    expect(within(bracket).getAllByRole('button', { name: /bills need to match/i }).map(b => b.textContent)).toEqual(['ALL OF'])
  })

  describe('the same algebra as desktop (#1221)', () => {
    it('says in its operator control which groups it joins, and the filters that also apply', () => {
      renderSheet({ session: ['year:2026'], tag: ['Education'], status: ['active'], match: 'any', search: 'water' })
      const lead = within(screen.getByTestId('filter-bracket')).getAllByRole('button', { name: /bills need to match/i })[0]
      expect(lead).toHaveTextContent('ANY OF')
      expect(lead.getAttribute('aria-label')).toMatch(/Also applied: Session and your search for "water"\.$/)
    })

    it('draws the Session filter as a capsule before the bracket, joined by a fixed AND, outside the operator', () => {
      renderSheet({ session: ['year:2026'], tag: ['Education'], status: ['active'], match: 'any' })
      const row = screen.getByTestId('sheet-active-filter-chips')
      const capsule = within(row).getByTestId('capsule-year')
      expect(capsule).toHaveTextContent('Session')
      expect(capsule).not.toHaveTextContent('Session year')
      expect(capsule).toHaveTextContent('Met in 2026')
      expect(within(screen.getByTestId('filter-bracket')).queryByTestId('capsule-year')).toBeNull()
      expect(within(row).getAllByTestId('fixed-and')).toHaveLength(1)
    })

    it('draws no bracket and no operator with a year and one other group', () => {
      renderSheet({ session: ['year:2026'], tag: ['Education'], match: 'any' })
      expect(screen.queryByTestId('filter-bracket')).toBeNull()
      expect(screen.queryByRole('button', { name: /bills need to match/i })).toBeNull()
      expect(within(screen.getByTestId('sheet-active-filter-chips')).getAllByTestId('fixed-and')).toHaveLength(1)
    })

    it('draws each scope that is on as a chip after the year, each with its own ×', () => {
      const onMyBillsChange = vi.fn()
      const onUnvotedChange = vi.fn()
      renderSheet({ session: ['year:2026'], myBills: true, unvoted: true, onMyBillsChange, onUnvotedChange })
      const row = screen.getByTestId('sheet-active-filter-chips')
      expect(within(row).getAllByTestId('fixed-and')).toHaveLength(2)
      fireEvent.click(within(within(row).getByText('My bills').closest('span') as HTMLElement).getByRole('button', { name: '×' }))
      expect(onMyBillsChange).toHaveBeenCalledWith(false)
      fireEvent.click(within(within(row).getByText('Not yet voted').closest('span') as HTMLElement).getByRole('button', { name: '×' }))
      expect(onUnvotedChange).toHaveBeenCalledWith(false)
    })

    it('removes a year through the session callback', () => {
      const onSessionChange = vi.fn()
      renderSheet({ session: ['year:2025', 'year:2026'], onSessionChange })
      fireEvent.click(within(screen.getByTestId('capsule-year')).getAllByRole('button', { name: '×' })[1])
      expect(onSessionChange).toHaveBeenCalledWith(['year:2025'])
    })
  })

  it('reflects match from props', () => {
    // GroupOperator's aria-label is a full sentence mentioning both "AND" and
    // "OR" regardless of state (see GroupOperator.tsx) — the visible button
    // text ("AND"/"OR") is what actually flips, so assert on that directly
    // rather than the accessible name.
    renderSheet({ tag: ['Education'], status: ['active'], match: 'any' })
    const summary = screen.getByTestId('sheet-active-filter-chips')
    expect(within(summary).getByText('OR')).toBeInTheDocument()
    expect(within(summary).queryByText('AND')).not.toBeInTheDocument()
  })

  it('does not offer the operator with one active group', () => {
    renderSheet({ tag: ['Education'] })
    expect(screen.queryByRole('button', { name: /^and$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^or$/i })).not.toBeInTheDocument()
  })

  it('does not offer the operator when only viewer-scope filters (My bills / Not yet voted) are active', () => {
    renderSheet({ myBills: true, unvoted: true })
    expect(screen.queryByRole('button', { name: /^and$/i })).not.toBeInTheDocument()
  })

  it('propagates a toggle to the parent', () => {
    const onMatchChange = vi.fn()
    renderSheet({ tag: ['Education'], status: ['active'], onMatchChange })
    const summary = screen.getByTestId('sheet-active-filter-chips')
    fireEvent.click(within(summary).getByText('AND'))
    expect(onMatchChange).toHaveBeenCalledWith('any')
  })
})

describe('FilterSheet — SheetChip accessibility (aria-pressed)', () => {
  it('exposes pressed state on the My bills toggle', () => {
    renderSheet({ myBills: true })
    expect(screen.getByRole('button', { name: 'My bills' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('exposes unpressed state on the Not yet voted toggle', () => {
    renderSheet({ unvoted: false })
    expect(screen.getByRole('button', { name: /not yet voted/i })).toHaveAttribute('aria-pressed', 'false')
  })

  it('exposes pressed state on an option chip once drilled into (e.g. Status)', () => {
    renderSheet({ status: ['active'] })
    fireEvent.click(screen.getByRole('button', { name: /status/i }))
    expect(screen.getByRole('button', { name: /^active/i })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^dead/i })).toHaveAttribute('aria-pressed', 'false')
  })
})

// The mobile sheet offers the same Subjects list as the desktop picker, and the
// API answers 400 past MAX_SUBJECT_FILTERS (#692), so the sheet stops at the
// same number. 80 options per state, every other one selected. The picked ones list first, so the viewport is made
// tall enough here (every row renders) for the window to hold both checked and unchecked options.
describe('FilterSheet — Subjects stop at the subject limit', () => {
  let restoreHeight: (() => void) | undefined
  beforeAll(() => {
    const descriptors = (['clientHeight', 'offsetHeight'] as const).map(prop => [prop, Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)] as const)
    for (const [prop] of descriptors) Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 6000 })
    restoreHeight = () => { for (const [prop, d] of descriptors) if (d) Object.defineProperty(HTMLElement.prototype, prop, d) }
  })
  afterAll(() => { restoreHeight?.() })
  const HINT = `You can pick up to ${MAX_SUBJECT_FILTERS} subjects.`
  const everyOther = (state: string, n: number) => Array.from({ length: n }, (_, i) => `${state}:Subject ${i * 2}`)
  const rows = () => screen.getAllByRole('checkbox') as HTMLInputElement[]
  const unchecked = () => rows().filter(box => !box.checked)
  const checked = () => rows().filter(box => box.checked)

  function openSubjects(subjects: string[], onSubjectChange = vi.fn(), subjectGroups = makeSubjectGroups({ UT: 80 })) {
    const props = { ...makeDefaults(), subject: subjects, onSubjectChange, subjectGroups }
    const utils = render(<FilterSheet {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /subject/i }))
    const rerenderWith = (next: string[]) => utils.rerender(<FilterSheet {...props} subject={next} />)
    return { ...utils, rerenderWith, onSubjectChange }
  }

  it('lets the last allowed subject be picked: with one below the cap, nothing is disabled and no hint shows', () => {
    const { onSubjectChange } = openSubjects(everyOther('UT', MAX_SUBJECT_FILTERS - 1))
    expect(unchecked().length).toBeGreaterThan(0)
    expect(unchecked().every(box => !box.disabled)).toBe(true)
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Subject 1'))
    expect(onSubjectChange).toHaveBeenCalledTimes(1)
    expect(onSubjectChange.mock.calls[0][0]).toHaveLength(MAX_SUBJECT_FILTERS)
  })

  it('disables every unchecked option at the cap and says why', () => {
    openSubjects(everyOther('UT', MAX_SUBJECT_FILTERS))
    expect(unchecked().length).toBeGreaterThan(0)
    expect(unchecked().every(box => box.disabled)).toBe(true)
    expect(screen.getByText(HINT)).toBeInTheDocument()
  })

  it('keeps the selected options enabled at the cap, so any of them can be unchecked', () => {
    openSubjects(everyOther('UT', MAX_SUBJECT_FILTERS))
    expect(checked().length).toBeGreaterThan(0)
    expect(checked().every(box => !box.disabled)).toBe(true)
  })

  it('does not select a 41st subject when a disabled option is clicked', () => {
    const { onSubjectChange } = openSubjects(everyOther('UT', MAX_SUBJECT_FILTERS))
    fireEvent.click(screen.getByText('Subject 1'))
    expect(onSubjectChange).not.toHaveBeenCalled()
  })

  it('re-enables the rest and hides the hint once one of the 40 is unchecked', () => {
    const { onSubjectChange, rerenderWith } = openSubjects(everyOther('UT', MAX_SUBJECT_FILTERS))
    fireEvent.click(screen.getByText('Subject 0'))
    const next = onSubjectChange.mock.calls[0][0] as string[]
    expect(next).toHaveLength(MAX_SUBJECT_FILTERS - 1)

    rerenderWith(next)
    expect(unchecked().every(box => !box.disabled)).toBe(true)
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
  })

  it('counts selected subjects across all states, not per state', () => {
    const selected = [...everyOther('NJ', MAX_SUBJECT_FILTERS / 2), ...everyOther('UT', MAX_SUBJECT_FILTERS / 2)]
    openSubjects(selected, vi.fn(), makeSubjectGroups({ NJ: 40, UT: 40 }))
    expect(unchecked().length).toBeGreaterThan(0)
    expect(unchecked().every(box => box.disabled)).toBe(true)
    expect(screen.getByText(HINT)).toBeInTheDocument()
  })

  it('shows how far over a saved view or link already is, and still lets its subjects be unchecked', () => {
    const over = MAX_SUBJECT_FILTERS + 3
    const { onSubjectChange } = openSubjects(everyOther('UT', over))
    expect(unchecked().every(box => box.disabled)).toBe(true)
    expect(checked().every(box => !box.disabled)).toBe(true)
    expect(screen.getByText(`${HINT} This filter has ${over}. Remove 3 to continue.`)).toBeInTheDocument()

    fireEvent.click(screen.getByText('Subject 0'))
    expect(onSubjectChange).toHaveBeenCalledTimes(1)
    expect((onSubjectChange.mock.calls[0][0] as string[]).length).toBe(over - 1)
  })

  it('does not cap Tags, which the API does not limit', () => {
    const tags = makeTagOptions(4 * MAX_SUBJECT_FILTERS)
    const selected = tags.filter((_, i) => i % 2 === 0) // 2 x the cap, interleaved so the visible rows hold both kinds
    render(<FilterSheet {...makeDefaults()} tagOptions={tags} tag={selected} />)
    fireEvent.click(screen.getByRole('button', { name: /tags/i }))
    expect(unchecked().length).toBeGreaterThan(0)
    expect(unchecked().every(box => !box.disabled)).toBe(true)
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
  })
})

describe('FilterSheet: Reset reads the one list of active filters', () => {
  it('shows Reset for a search alone, and no chip, as the page does', () => {
    renderSheet({ search: 'storm' })
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeInTheDocument()
    expect(screen.queryByTestId('sheet-active-filter-chips')).not.toBeInTheDocument()
  })

  it('shows no Reset for a blank search', () => {
    renderSheet({ search: '   ' })
    expect(screen.queryByRole('button', { name: 'Reset filters' })).not.toBeInTheDocument()
  })

  it('shows no Reset for the match mode alone', () => {
    renderSheet({ match: 'any' })
    expect(screen.queryByRole('button', { name: 'Reset filters' })).not.toBeInTheDocument()
  })

  it('shows Reset for a custom field filter, and for a toggle, each on its own', () => {
    const { unmount } = renderSheet({ customFieldDefs: [BINARY_CF], field: { 'cf-sponsor': ['true'] } })
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeInTheDocument()
    unmount()
    renderSheet({ myBills: true })
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeInTheDocument()
  })

  it('draws a toggle that has its own pill as a chip of its own, and keeps Reset', () => {
    const onNewMatchesChange = vi.fn()
    renderSheet({ newMatches: true, isAdmin: true, onNewMatchesChange })
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeInTheDocument()
    const row = screen.getByTestId('sheet-active-filter-chips')
    fireEvent.click(within(row).getByRole('button', { name: '×' }))
    expect(onNewMatchesChange).toHaveBeenCalledWith(false)
  })

  it('does not count Drafts for an instance that has no drafts and a filter that is off', () => {
    renderSheet({ drafts: false, hasDrafts: false })
    expect(screen.queryByRole('button', { name: 'Reset filters' })).not.toBeInTheDocument()
  })
})

// Status grouped by Stage (#677): the phone sheet has one Status row, which opens a list under the same stage headings
// the desktop control has. A heading is a button that is pressed when its stage is chosen, and writes the stage.
describe('FilterSheet — Status grouped by Stage', () => {
  const GROUPS: StatusStageGroup[] = [
    { stage: 'enacted', label: 'Enacted', count: 5, options: [{ value: 'Chaptered', label: 'Chaptered' }, { value: 'Signed', label: 'Signed' }] },
    { stage: 'in_committee', label: 'In committee', count: 2, options: [{ value: 'In Committee', label: 'In Committee' }] },
    { stage: null, label: 'Other', count: null, options: [{ value: 'Not Applicable', label: 'Not Applicable' }] },
  ]
  const COUNTS = { status: { Chaptered: 2, Signed: 3, 'In Committee': 2, 'Not Applicable': 1 }, stage: { enacted: 5, in_committee: 2 }, priority: {}, position: {}, tag: {} }

  const credit = (id: string) => ({ id, name: id, url: 'https://example.com', note: 'n' })
  function renderWithProviders(providers: string[] | undefined, over: Partial<ComponentProps<typeof FilterSheet>> = {}) {
    return render(
      <ConfigContext value={{ config: { states: ['RI'], attribution: providers && { providers: providers.map(credit) } } as AppConfig, multiState: false, loading: false }}>
        <FilterSheet {...makeDefaults()} {...over} />
      </ConfigContext>,
    )
  }
  const grouped = (over: Partial<ComponentProps<typeof FilterSheet>> = {}) => ({ statusGroups: GROUPS, counts: COUNTS, ...over })

  it('shows one Status row and no Stage row', () => {
    renderSheet(grouped())
    expect(screen.getByRole('button', { name: /^status/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^stage/i })).toBeNull()
  })

  it('counts the stages and the statuses chosen together on the Status row', () => {
    renderSheet(grouped({ status: ['Signed'], stage: ['enacted', 'in_committee'] }))
    expect(within(screen.getByRole('button', { name: /^status/i })).getByText('3')).toBeInTheDocument()
  })

  it('opens a list with a heading button for each stage and the statuses under it, with a count beside each', () => {
    renderSheet(grouped())
    fireEvent.click(screen.getByRole('button', { name: /^status/i }))
    const heading = screen.getByRole('checkbox', { name: /^Enacted/ })
    expect(within(heading.closest('label')!).getByText('5')).toBeInTheDocument()
    expect(within(screen.getByRole('button', { name: /^Signed/ })).getByText('3')).toBeInTheDocument()
    expect(within(screen.getByRole('checkbox', { name: /^In committee/ }).closest('label')!).getByText('2')).toBeInTheDocument()
    // Headings come in stage order, with Other last and without a button.
    const labels = screen.getAllByRole('heading', { level: 3 }).map(h => (h.textContent ?? '').replace(/\d+$/, ''))
    expect(labels).toEqual(['Enacted', 'In committee', 'Other'])
    expect(screen.queryByRole('checkbox', { name: /^Other/ })).toBeNull()
  })

  it('draws a heading as a checkbox, checked when its stage is chosen', () => {
    renderSheet(grouped({ stage: ['enacted'] }))
    fireEvent.click(screen.getByRole('button', { name: /^status/i }))
    expect(screen.getByRole('checkbox', { name: /^Enacted/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('checkbox', { name: /^In committee/ })).toHaveAttribute('aria-checked', 'false')
  })

  const openStatus = () => fireEvent.click(screen.getByRole('button', { name: /^status/i }))

  it('checks a heading when every status under it is chosen, and draws it mixed when only some are', () => {
    renderSheet(grouped({ status: ['Chaptered', 'Signed', 'In Committee'] }))
    openStatus()
    expect(screen.getByRole('checkbox', { name: /^Enacted/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('checkbox', { name: /^In committee/ })).toHaveAttribute('aria-checked', 'true')
    cleanup()
    renderSheet(grouped({ status: ['Signed'] }))
    openStatus()
    const box = screen.getByRole('checkbox', { name: /^Enacted/ }) as HTMLInputElement
    expect(box.indeterminate).toBe(true)
    expect(box).toHaveAttribute('aria-checked', 'mixed')
    expect((screen.getByRole('checkbox', { name: /^In committee/ }) as HTMLInputElement).indeterminate).toBe(false)
  })

  it('selects the whole stage from a mixed heading, keeping the statuses chosen', () => {
    const onStageChange = vi.fn()
    const onStatusChange = vi.fn()
    renderSheet(grouped({ status: ['Signed'], onStageChange, onStatusChange }))
    openStatus()
    fireEvent.click(screen.getByRole('checkbox', { name: /^Enacted/ }))
    expect(onStageChange).toHaveBeenLastCalledWith(['enacted'])
    expect(onStatusChange).not.toHaveBeenCalled()
  })

  it('clears a stage and the statuses chosen one by one under it when its checked heading is tapped', () => {
    const onStageChange = vi.fn()
    const onStatusChange = vi.fn()
    renderSheet(grouped({ stage: ['enacted'], status: ['Signed', 'In Committee'], onStageChange, onStatusChange }))
    openStatus()
    fireEvent.click(screen.getByRole('checkbox', { name: /^Enacted/ }))
    expect(onStageChange).toHaveBeenLastCalledWith([])
    expect(onStatusChange).toHaveBeenLastCalledWith(['In Committee'])
  })

  it('clears the statuses of a stage chosen only status by status when its checked heading is tapped', () => {
    const onStageChange = vi.fn()
    const onStatusChange = vi.fn()
    renderSheet(grouped({ status: ['Chaptered', 'Signed'], onStageChange, onStatusChange }))
    openStatus()
    fireEvent.click(screen.getByRole('checkbox', { name: /^Enacted/ }))
    expect(onStatusChange).toHaveBeenLastCalledWith([])
    expect(onStageChange).not.toHaveBeenCalled()
  })

  it('toggles a heading from the keyboard with Space and with Enter', async () => {
    const user = userEvent.setup()
    const onStageChange = vi.fn()
    renderSheet(grouped({ onStageChange }))
    openStatus()
    screen.getByRole('checkbox', { name: /^Enacted/ }).focus()
    await user.keyboard(' ')
    expect(onStageChange).toHaveBeenLastCalledWith(['enacted'])
    await user.keyboard('{Enter}')
    expect(onStageChange).toHaveBeenCalledTimes(2)
  })

  it('writes a stage through the stage callback, and takes it back on a second tap', () => {
    const onStageChange = vi.fn()
    const onStatusChange = vi.fn()
    const { unmount } = renderSheet(grouped({ onStageChange, onStatusChange, stage: ['in_committee'] }))
    fireEvent.click(screen.getByRole('button', { name: /^status/i }))
    fireEvent.click(screen.getByRole('checkbox', { name: /^Enacted/ }))
    expect(onStageChange).toHaveBeenLastCalledWith(['in_committee', 'enacted'])
    fireEvent.click(screen.getByRole('checkbox', { name: /^In committee/ }))
    expect(onStageChange).toHaveBeenLastCalledWith([])
    expect(onStatusChange).not.toHaveBeenCalled()
    unmount()
  })

  it('writes a status through the status callback, beside a chosen stage', () => {
    const onStatusChange = vi.fn()
    const onStageChange = vi.fn()
    renderSheet(grouped({ onStatusChange, onStageChange, stage: ['enacted'], status: ['Chaptered'] }))
    fireEvent.click(screen.getByRole('button', { name: /^status/i }))
    fireEvent.click(screen.getByRole('button', { name: /^Signed/ }))
    expect(onStatusChange).toHaveBeenLastCalledWith(['Chaptered', 'Signed'])
    fireEvent.click(screen.getByRole('button', { name: /^Chaptered/ }))
    expect(onStatusChange).toHaveBeenLastCalledWith([])
    expect(onStageChange).not.toHaveBeenCalled()
  })

  it('says a heading selects every status in its stage', () => {
    renderSheet(grouped())
    fireEvent.click(screen.getByRole('button', { name: /^status/i }))
    expect(screen.getByRole('checkbox', { name: /^Enacted/ }).closest('label')).toHaveAttribute('title', 'All statuses in this stage.')
  })

  it('shows the stage chip and the status chip in one chip group on the sheet', () => {
    renderSheet(grouped({ stage: ['enacted'], status: ['Signed'] }))
    const row = screen.getByTestId('sheet-active-filter-chips')
    expect(within(row).getByText('Signed')).toBeInTheDocument()
    expect(within(row).getByText('Stage: Enacted')).toBeInTheDocument()
    expect(within(row).getAllByRole('button', { name: '×' })).toHaveLength(2)
    // One group, so no operator between them.
    expect(within(row).queryByRole('button', { name: /currently matching/i })).toBeNull()
  })

  it('removes the stage chip through the stage callback', () => {
    const onStageChange = vi.fn()
    renderSheet(grouped({ stage: ['enacted', 'in_committee'], onStageChange }))
    fireEvent.click(within(screen.getByTestId('sheet-active-filter-chips')).getAllByRole('button', { name: '×' })[0])
    expect(onStageChange).toHaveBeenCalledWith(['in_committee'])
  })

  it('wraps a long status label on a narrow screen instead of widening the list', () => {
    const long = 'A very long status label that a provider might use for a bill awaiting action by the other chamber'
    renderSheet(grouped({ statusGroups: [{ stage: 'enacted', label: 'Enacted', count: 1, options: [{ value: long, label: long }] }] }))
    fireEvent.click(screen.getByRole('button', { name: /^status/i }))
    const chip = screen.getByRole('button', { name: new RegExp(long.slice(0, 30)) })
    expect(chip.style.maxWidth).toBe('100%')
    expect(chip.style.whiteSpace).not.toBe('nowrap')
    expect(chip.parentElement!.style.flexWrap).toBe('wrap')
  })

  it('falls back to the Status and Stage rows when it is given no groups, as for an older API', () => {
    renderSheet({ statusGroups: null })
    expect(screen.getByRole('button', { name: /^status/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^stage/i })).toBeInTheDocument()
  })

  it('keeps the Status list flat where every covered state is on LegiScan and no stage is applied', () => {
    renderWithProviders(['legiscan'], grouped())
    expect(screen.queryByRole('button', { name: /^stage/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^status/i }))
    expect(screen.getByText('Active')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull()
  })

  it('groups it on LegiScan when a link or a saved view applied a stage, so the stage can be removed', () => {
    renderWithProviders(['legiscan'], grouped({ stage: ['enacted'] }))
    fireEvent.click(screen.getByRole('button', { name: /^status/i }))
    expect(screen.getByRole('checkbox', { name: /^Enacted/ })).toHaveAttribute('aria-checked', 'true')
  })

  it('groups it until config names the providers, as Stage was shown before central had answered', () => {
    renderWithProviders(undefined, grouped())
    fireEvent.click(screen.getByRole('button', { name: /^status/i }))
    expect(screen.getByRole('checkbox', { name: /^Enacted/ })).toBeInTheDocument()
  })
})

describe('FilterSheet — Committee options', () => {
  const INFO = {
    101: { name: 'Judiciary', state: 'UT', chamber: 'S' },
    102: { name: 'Rules', state: 'UT', chamber: 'S' },
    103: { name: 'Calendars', state: 'UT', chamber: 'H' },
  }

  function openCommittee(counts: Record<string, number>) {
    renderSheet({ committeeGroups: committeeGroups(counts, INFO) })
    fireEvent.click(screen.getByRole('button', { name: /^committee/i }))
  }

  it('lists a large Rules committee first, by count, with no Procedural tag on any chip', () => {
    openCommittee({ 101: 12, 102: 140, 103: 3 })
    const chips = screen.getAllByRole('button', { pressed: false }).map(b => b.textContent)
    expect(chips.filter(t => /Senate|House/.test(t ?? ''))).toEqual(['Rules (Senate)140', 'Judiciary (Senate)12', 'Calendars (House)3'])
    expect(screen.queryByText('Procedural')).toBeNull()
  })

  it('puts the scope radios on the same gray as the desktop menu, and still switches the scope', () => {
    const onCommitteeScopeChange = vi.fn()
    renderSheet({ committeeGroups: committeeGroups({ 101: 12 }, INFO), onCommitteeScopeChange })
    fireEvent.click(screen.getByRole('button', { name: /^committee/i }))
    expect(screen.getByRole('radiogroup').style.background).toBe(color.surfaceMuted)
    fireEvent.click(screen.getByRole('radio', { name: 'Current committee' }))
    expect(onCommitteeScopeChange).toHaveBeenCalledWith('current')
  })
})

// The Subject and Committee counts load on demand, so the page tells the sheet whether to offer each (from the
// instance's subjectStates and hasCommittees) and whether their counts are still loading.
describe('FilterSheet — Subject and Committee before their counts load', () => {
  it('offers Subject when the page says so, with no subjects loaded', () => {
    renderSheet({ subjectGroups: [], subjectOffered: true })
    expect(screen.getByRole('button', { name: /^subject/i })).toBeInTheDocument()
  })

  it('leaves Subject out when the page says the instance has none', () => {
    renderSheet({ subjectOffered: false, subjectGroups: [] })
    expect(screen.queryByRole('button', { name: /^subject/i })).toBeNull()
  })

  it('shows a Loading row in the Subject list while its counts load, and no options', () => {
    renderSheet({ subjectOffered: true, subjectLoading: true })
    fireEvent.click(screen.getByRole('button', { name: /^subject/i }))
    const list = screen.getByRole('group', { name: 'Subject' })
    expect(within(list).getByText('Loading…')).toBeInTheDocument()
    expect(within(list).queryByText('Counties')).toBeNull()
    expect(within(list).queryAllByRole('checkbox')).toEqual([])
  })

  it('says there are no subjects when they loaded empty', () => {
    renderSheet({ subjectOffered: true, subjectGroups: [] })
    fireEvent.click(screen.getByRole('button', { name: /^subject/i }))
    expect(within(screen.getByRole('group', { name: 'Subject' })).getByText('No subjects.')).toBeInTheDocument()
  })

  // A request for the counts can fail (the database's budget spent, D1 7429): the list says so, never that the
  // instance has none.
  it('says the subjects could not load when their request failed', () => {
    renderSheet({ subjectOffered: true, subjectGroups: [], subjectLoadFailed: true })
    fireEvent.click(screen.getByRole('button', { name: /^subject/i }))
    const list = screen.getByRole('group', { name: 'Subject' })
    expect(within(list).getByText('Couldn’t load subjects.')).toBeInTheDocument()
    expect(within(list).queryByText('No subjects.')).toBeNull()
    expect(within(list).queryAllByRole('checkbox')).toEqual([])
  })

  it('says the committees could not load when their request failed, under the scope switch', () => {
    renderSheet({ committeeOffered: true, committeeGroups: [], committeeLoadFailed: true })
    fireEvent.click(screen.getByRole('button', { name: /^committee/i }))
    expect(screen.getByText('Couldn’t load committees.')).toBeInTheDocument()
    expect(screen.queryByText('Loading…')).toBeNull()
    expect(screen.getByRole('radio', { name: 'Current committee' })).toBeInTheDocument()
  })

  it('offers Committee when the page says so, with no committees loaded', () => {
    renderSheet({ committeeGroups: [], committeeOffered: true })
    expect(screen.getByRole('button', { name: /^committee/i })).toBeInTheDocument()
  })

  it('leaves Committee out when the page says the instance has none', () => {
    renderSheet({ committeeGroups: [], committeeOffered: false })
    expect(screen.queryByRole('button', { name: /^committee/i })).toBeNull()
  })

  it('shows a Loading row in the Committee list while its counts load, under the scope switch', () => {
    renderSheet({ committeeOffered: true, committeeLoading: true, committeeGroups: committeeGroups({ 101: 3 }, { 101: { name: 'Judiciary', state: 'UT', chamber: 'S' } }) })
    fireEvent.click(screen.getByRole('button', { name: /^committee/i }))
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Current committee' })).toBeInTheDocument()
    expect(screen.queryByText('Judiciary (Senate)')).toBeNull()
  })
})

// Picked options first, the order fixed while a list is open (the sheet's list is open while drilled into it): the
// order is set from the selection when it opens, and a pick made in it takes effect the next time it opens. The
// harness holds the selection and rebuilds the groups from it on every pick, as the page does.
describe('FilterSheet — picked options first, with the order fixed while the list is open', () => {
  const SUBJECT_COUNTS = { 'RI:Air': 6, 'RI:Bridges': 5, 'RI:Courts': 4, 'RI:Dams': 3, 'RI:Energy': 2, 'RI:Fire': 1 }
  const INFO = Object.fromEntries(['Air', 'Bridges', 'Courts', 'Dams', 'Energy', 'Fire'].map((name, i) => [String(i + 1), { name, state: 'RI', chamber: null }]))
  const COMMITTEE_COUNTS = { 1: 6, 2: 5, 3: 4, 4: 3, 5: 2, 6: 1 }

  function Harness({ initialSubject, initialCommittee }: { initialSubject: string[]; initialCommittee: string[] }) {
    const [subject, setSubject] = useState(initialSubject)
    const [committee, setCommittee] = useState(initialCommittee)
    return (
      <FilterSheet
        {...makeDefaults()}
        subject={subject}
        onSubjectChange={setSubject}
        subjectGroups={subjectGroupsOf(SUBJECT_COUNTS, subject)}
        committee={committee}
        onCommitteeChange={setCommittee}
        committeeGroups={committeeGroups(COMMITTEE_COUNTS, INFO, committee)}
      />
    )
  }

  const NAMES = ['Air', 'Bridges', 'Courts', 'Dams', 'Energy', 'Fire']
  const subjectOrder = () => within(screen.getByRole('group', { name: /subject/i })).getAllByRole('checkbox').map(c => c.closest('label')!.textContent!.replace(/\d+$/, ''))
  const committeeOrder = () => screen.getAllByRole('button', { pressed: undefined }).map(b => b.textContent!.replace(/\d+$/, '')).filter(t => NAMES.includes(t))
  const reopen = (name: RegExp) => {
    fireEvent.click(screen.getByRole('button', { name: 'Back to filters' }))
    fireEvent.click(screen.getByRole('button', { name }))
  }

  it('Subject: checking a row low in the list leaves it in place, checked, and it is first the next time the list opens', () => {
    render(<Harness initialSubject={[]} initialCommittee={[]} />)
    fireEvent.click(screen.getByRole('button', { name: /^subject/i }))
    expect(subjectOrder()).toEqual(NAMES)
    fireEvent.click(within(screen.getByRole('group', { name: /subject/i })).getByRole('checkbox', { name: /Fire/ }))
    expect(subjectOrder()).toEqual(NAMES)
    expect((within(screen.getByRole('group', { name: /subject/i })).getByRole('checkbox', { name: /Fire/ }) as HTMLInputElement).checked).toBe(true)
    reopen(/^subject/i)
    expect(subjectOrder()).toEqual(['Fire', 'Air', 'Bridges', 'Courts', 'Dams', 'Energy'])
  })

  it('Subject: unchecking a picked row while the list is open leaves it in place', () => {
    render(<Harness initialSubject={['RI:Fire']} initialCommittee={[]} />)
    fireEvent.click(screen.getByRole('button', { name: /^subject/i }))
    expect(subjectOrder()).toEqual(['Fire', 'Air', 'Bridges', 'Courts', 'Dams', 'Energy'])
    fireEvent.click(within(screen.getByRole('group', { name: /subject/i })).getByRole('checkbox', { name: /Fire/ }))
    expect(subjectOrder()).toEqual(['Fire', 'Air', 'Bridges', 'Courts', 'Dams', 'Energy'])
    reopen(/^subject/i)
    expect(subjectOrder()).toEqual(NAMES)
  })

  it('Committee: picking a chip low in the list leaves it in place, pressed, and it is first the next time the list opens', () => {
    render(<Harness initialSubject={[]} initialCommittee={[]} />)
    fireEvent.click(screen.getByRole('button', { name: /^committee/i }))
    expect(committeeOrder()).toEqual(NAMES)
    fireEvent.click(screen.getByRole('button', { name: /^Fire/ }))
    expect(committeeOrder()).toEqual(NAMES)
    expect(screen.getByRole('button', { name: /^Fire/ })).toHaveAttribute('aria-pressed', 'true')
    reopen(/^committee/i)
    expect(committeeOrder()).toEqual(['Fire', 'Air', 'Bridges', 'Courts', 'Dams', 'Energy'])
  })

  it('Committee: unpicking a picked chip while the list is open leaves it in place', () => {
    render(<Harness initialSubject={[]} initialCommittee={['6']} />)
    fireEvent.click(screen.getByRole('button', { name: /^committee/i }))
    expect(committeeOrder()).toEqual(['Fire', 'Air', 'Bridges', 'Courts', 'Dams', 'Energy'])
    fireEvent.click(screen.getByRole('button', { name: /^Fire/ }))
    expect(committeeOrder()).toEqual(['Fire', 'Air', 'Bridges', 'Courts', 'Dams', 'Energy'])
    reopen(/^committee/i)
    expect(committeeOrder()).toEqual(NAMES)
  })
})
