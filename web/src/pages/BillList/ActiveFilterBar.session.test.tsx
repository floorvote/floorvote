import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { ActiveFilterBar } from './ActiveFilterBar'
import { buildActiveFilterGroups, activeFilterLabelGroups, type ActiveFilterGroupArgs } from './activeFilterGroups'

// The one Session capsule (#1332): Current, Past, "Met in 2026", or a session's name, joined by "or".

const noop = vi.fn()
const base: ActiveFilterGroupArgs = {
  state: [], status: [], stage: [], position: [], priority: [],
  year: [], tag: [], subject: [], field: {}, minRelevance: 0,
  positionOptions: [], customFieldDefs: [], isMultiState: false,
  onRemoveState: noop, onRemoveStatus: noop, onRemoveStage: noop, onRemovePosition: noop, onRemovePriority: noop,
  onRemoveYear: noop, onRemoveTag: noop, onRemoveSubject: noop, onRemoveField: noop, onRemoveMinRelevance: noop,
}

function bar(args: Partial<ActiveFilterGroupArgs>) {
  const groups = buildActiveFilterGroups({ ...base, ...args })
  return render(<ActiveFilterBar groups={groups} scopes={[]} match="all" onToggleMatch={noop} />)
}

describe('the Session capsule', () => {
  it('is named Session, never Session year', () => {
    bar({ year: [2026] })
    const capsule = screen.getByTestId('capsule-year')
    expect(within(capsule).getByText('Session')).toBeInTheDocument()
    expect(capsule).not.toHaveTextContent('Session year')
  })

  it('shows Current and a named past session in one capsule joined by or', () => {
    bar({ sessionStatus: ['current'], sessionName: ['CA:2023-2024 Regular Session'] })
    const capsule = screen.getByTestId('capsule-year')
    expect(within(capsule).getByText('Current')).toBeInTheDocument()
    expect(within(capsule).getByText('2023-2024 Regular Session')).toBeInTheDocument()
    expect(within(capsule).getAllByText('or')).toHaveLength(1)
    expect(screen.getAllByTestId(/^capsule-/)).toHaveLength(1)
  })

  it('reads a year as Met in 2026', () => {
    bar({ year: [2026] })
    expect(within(screen.getByTestId('capsule-year')).getByText('Met in 2026')).toBeInTheDocument()
  })

  it('reads Past for the past status', () => {
    bar({ sessionStatus: ['past'] })
    expect(within(screen.getByTestId('capsule-year')).getByText('Past')).toBeInTheDocument()
  })

  it('names the state before a session name on an instance that spans several', () => {
    bar({ sessionName: ['CA:2025-2026 Regular Session'], isMultiState: true })
    expect(within(screen.getByTestId('capsule-year')).getByText('CA: 2025-2026 Regular Session')).toBeInTheDocument()
  })

  it('removes each value through its own callback', () => {
    const onRemoveYear = vi.fn(), onRemoveSessionStatus = vi.fn(), onRemoveSessionName = vi.fn()
    bar({ year: [2026], sessionStatus: ['current'], sessionName: ['CA:Regular'], onRemoveYear, onRemoveSessionStatus, onRemoveSessionName })
    const xs = within(screen.getByTestId('capsule-year')).getAllByRole('button', { name: '×' })
    expect(xs).toHaveLength(3)
    fireEvent.click(xs[0]); expect(onRemoveSessionStatus).toHaveBeenCalledWith('current')
    fireEvent.click(xs[1]); expect(onRemoveYear).toHaveBeenCalledWith(2026)
    fireEvent.click(xs[2]); expect(onRemoveSessionName).toHaveBeenCalledWith('CA:Regular')
  })

  it('words the same filters the same way in the split pane summary', () => {
    const groups = activeFilterLabelGroups({ ...base, sessionStatus: ['current'], year: [2026], sessionName: ['CA:Regular'] })
    expect(groups.find(g => g.key === 'year')!.labels).toEqual(['Current', 'Met in 2026', 'Regular'])
  })
})
