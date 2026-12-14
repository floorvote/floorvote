import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { ActiveFilterBar } from './ActiveFilterBar'
import { buildActiveFilterGroups, type ActiveFilterGroupArgs } from './activeFilterGroups'

const noop = vi.fn()
const base: ActiveFilterGroupArgs = {
  state: [], status: [], stage: [], position: [], priority: [],
  year: [], tag: [], subject: [], field: {}, minRelevance: 0,
  positionOptions: [], customFieldDefs: [], isMultiState: false,
  onRemoveState: noop, onRemoveStatus: noop, onRemoveStage: noop, onRemovePosition: noop, onRemovePriority: noop,
  onRemoveYear: noop, onRemoveTag: noop, onRemoveSubject: noop, onRemoveField: noop, onRemoveMinRelevance: noop,
}

function bar(args: Partial<ActiveFilterGroupArgs>, extra: { scopes?: { key: string; label: string; onRemove: () => void }[]; match?: 'all' | 'any'; onToggleMatch?: () => void; search?: string } = {}) {
  const groups = buildActiveFilterGroups({ ...base, ...args })
  return render(<ActiveFilterBar groups={groups} scopes={extra.scopes ?? []} match={extra.match ?? 'all'} onToggleMatch={extra.onToggleMatch ?? noop} search={extra.search} />)
}
const myBills = (onRemove: () => void = noop) => ({ key: 'myBills', label: 'My bills', onRemove })
const bracket = () => screen.queryByTestId('filter-bracket')
const joiners = () => screen.queryAllByTestId('fixed-and')

describe('ActiveFilterBar', () => {
  it('renders nothing with nothing active', () => {
    const { container } = bar({})
    expect(container).toBeEmptyDOMElement()
  })

  it('names the year as a capsule whose values drop the "Year:" prefix and read "or" between them', () => {
    bar({ year: [2025, 2026] })
    const capsule = screen.getByTestId('capsule-year')
    expect(within(capsule).getByText('Session year')).toBeInTheDocument()
    expect(within(capsule).getByText('2025')).toBeInTheDocument()
    expect(within(capsule).getByText('2026')).toBeInTheDocument()
    expect(within(capsule).getAllByText('or')).toHaveLength(1)
    expect(capsule).not.toHaveTextContent('Year:')
  })

  it('names every fact filter as a capsule, even with one value', () => {
    bar({ subject: ['UT:Elections'], status: ['Introduced'] })
    expect(within(screen.getByTestId('capsule-subject')).getByText('Subject')).toBeInTheDocument()
    expect(within(screen.getByTestId('capsule-status')).getByText('Status')).toBeInTheDocument()
  })

  it('shows years first, then scope chips, joined by fixed ANDs, then the bracket', () => {
    bar({ year: [2026], subject: ['UT:Elections'], tag: ['Clerk'] }, { scopes: [myBills()], match: 'any' })
    const order = [...screen.getByTestId('active-filter-chips').querySelectorAll('[data-testid="capsule-year"], [data-chip-scope="myBills"], [data-testid="filter-bracket"]')].map(e => e.getAttribute('data-testid') ?? e.getAttribute('data-chip-scope'))
    expect(order).toEqual(['capsule-year', 'myBills', 'filter-bracket'])
    // year AND my bills AND [bracket]
    expect(joiners()).toHaveLength(2)
    joiners().forEach(a => expect(a).toHaveTextContent('AND'))
  })

  it('puts the fact groups in one bracket, opened by ANY OF under OR with OR between the groups', () => {
    bar({ year: [2026], subject: ['UT:Elections'], tag: ['Clerk'], status: ['Introduced'] }, { match: 'any' })
    const b = bracket()!
    expect(b).toBeInTheDocument()
    expect(within(b).getAllByRole('button', { name: /bills need to match/i, pressed: true })[0]).toHaveTextContent('ANY OF')
    expect(within(b).getAllByText('OR')).toHaveLength(2)
    expect(within(b).queryByTestId('capsule-year')).toBeNull()
    expect(within(b).getByTestId('capsule-status')).toBeInTheDocument()
    expect(within(b).getByTestId('capsule-subject')).toBeInTheDocument()
    expect(within(b).getByTestId('capsule-tag')).toBeInTheDocument()
  })

  it('reads ALL OF and AND between the groups under AND', () => {
    bar({ subject: ['UT:Elections'], tag: ['Clerk'] }, { match: 'all' })
    const b = bracket()!
    expect(within(b).getAllByRole('button', { name: /bills need to match/i })[0]).toHaveTextContent('ALL OF')
    expect(within(b).getAllByText('AND')).toHaveLength(1)
    expect(within(b).queryByText('OR')).toBeNull()
  })

  it('flips the lead and every joiner together on one toggle, with the lead the only tab stop', () => {
    const onToggleMatch = vi.fn()
    bar({ subject: ['UT:Elections'], tag: ['Clerk'], status: ['Introduced'] }, { match: 'any', onToggleMatch })
    const b = bracket()!
    const operators = within(b).getAllByRole('button', { hidden: true }).filter(x => /^(ANY OF|ALL OF|OR|AND)$/.test(x.textContent ?? ''))
    expect(operators.map(x => x.textContent)).toEqual(['ANY OF', 'OR', 'OR'])
    expect(operators.filter(x => x.getAttribute('tabindex') !== '-1')).toHaveLength(1)
    for (const x of operators) fireEvent.click(x)
    expect(onToggleMatch).toHaveBeenCalledTimes(3)
  })

  it('draws no bracket and no toggle with zero fact groups', () => {
    bar({ year: [2026] }, { scopes: [myBills()] })
    expect(bracket()).toBeNull()
    expect(screen.queryByRole('button', { name: /bills need to match/i })).toBeNull()
    expect(joiners()).toHaveLength(1)
  })

  it('draws no bracket and no toggle with one fact group, which joins the rest by a fixed AND', () => {
    bar({ year: [2026], subject: ['UT:Elections', 'UT:Voting'] }, { match: 'any' })
    expect(bracket()).toBeNull()
    expect(screen.queryByRole('button', { name: /^(ANY OF|ALL OF|OR|AND)$/ })).toBeNull()
    expect(joiners()).toHaveLength(1)
    expect(within(screen.getByTestId('capsule-subject')).getAllByText('or')).toHaveLength(1)
  })

  it('draws a bracket with no year or scope before it, and no fixed AND', () => {
    bar({ subject: ['UT:Elections'], tag: ['Clerk'] })
    expect(joiners()).toHaveLength(0)
    expect(bracket()).toBeInTheDocument()
  })

  it('draws three fact groups in one bracket', () => {
    bar({ subject: ['UT:Elections'], tag: ['Clerk'], state: ['UT'] }, { match: 'all' })
    expect(within(bracket()!).getAllByText('AND')).toHaveLength(2)
  })

  it('draws the year with three fact groups and with none', () => {
    bar({ year: [2025], subject: ['UT:Elections'], tag: ['Clerk'], status: ['x'] })
    expect(screen.getByTestId('capsule-year')).toBeInTheDocument()
    expect(bracket()).toBeInTheDocument()
  })

  it('draws scope chips with their own ×, and calls the scope\'s remover', () => {
    const onRemove = vi.fn()
    bar({}, { scopes: [myBills(onRemove)] })
    const chip = screen.getByText('My bills').closest('span')!
    fireEvent.click(within(chip).getByRole('button', { name: '×' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('removing a value removes it; removing the last value of a capsule is the caller\'s change, and the capsule is gone once it holds none', () => {
    const onRemoveYear = vi.fn()
    const { rerender } = bar({ year: [2025, 2026], onRemoveYear })
    const capsule = screen.getByTestId('capsule-year')
    fireEvent.click(within(capsule).getAllByRole('button', { name: '×' })[1])
    expect(onRemoveYear).toHaveBeenCalledWith(2026)
    rerender(<ActiveFilterBar groups={buildActiveFilterGroups({ ...base, year: [] })} scopes={[]} match="all" onToggleMatch={noop} />)
    expect(screen.queryByTestId('capsule-year')).toBeNull()
  })

  it('drops the bracket when a removal leaves one fact group', () => {
    const groups2 = buildActiveFilterGroups({ ...base, subject: ['UT:Elections'], tag: ['Clerk'] })
    const { rerender } = render(<ActiveFilterBar groups={groups2} scopes={[]} match="any" onToggleMatch={noop} />)
    expect(bracket()).toBeInTheDocument()
    rerender(<ActiveFilterBar groups={buildActiveFilterGroups({ ...base, subject: ['UT:Elections'] })} scopes={[]} match="any" onToggleMatch={noop} />)
    expect(bracket()).toBeNull()
    expect(screen.queryByRole('button', { name: /bills need to match/i })).toBeNull()
  })

  it('adds and removes a scope chip as the scope turns on and off', () => {
    const { rerender } = render(<ActiveFilterBar groups={[]} scopes={[]} match="all" onToggleMatch={noop} />)
    expect(screen.queryByText('My bills')).toBeNull()
    rerender(<ActiveFilterBar groups={[]} scopes={[myBills()]} match="all" onToggleMatch={noop} />)
    expect(screen.getByText('My bills')).toBeInTheDocument()
    rerender(<ActiveFilterBar groups={[]} scopes={[]} match="all" onToggleMatch={noop} />)
    expect(screen.queryByText('My bills')).toBeNull()
  })

  it('is a bar of scope chips alone when only scopes are on', () => {
    bar({}, { scopes: [myBills(), { key: 'unvoted', label: 'Not yet voted', onRemove: noop }] })
    expect(screen.getByText('My bills')).toBeInTheDocument()
    expect(screen.getByText('Not yet voted')).toBeInTheDocument()
    expect(joiners()).toHaveLength(1)
  })

  describe('a yes/no custom field (#1221)', () => {
    const FLAG = { id: 'cf-flag', slug: 'reviewed', name: 'Reviewed Twice', type: 'binary' as const, options: null, displayOrder: 0 }
    const SELECT = { id: 'cf-sel', slug: 'phase', name: 'Phase', type: 'dropdown' as const, options: ['Early', 'Late'], displayOrder: 1 }

    it('draws one plain chip named for the field, with no capsule and no Yes chip', () => {
      bar({ field: { 'cf-flag': ['1'] }, customFieldDefs: [FLAG] })
      expect(screen.getByText('Reviewed Twice')).toBeInTheDocument()
      expect(screen.queryByText('Yes')).toBeNull()
      expect(screen.queryByTestId('capsule-field.cf-flag')).toBeNull()
    })

    it('styles it as the scope chips are, and removes the param with its ×', () => {
      const onRemoveField = vi.fn()
      bar({ field: { 'cf-flag': ['1'] }, customFieldDefs: [FLAG], onRemoveField }, { scopes: [myBills()] })
      const chip = screen.getByText('Reviewed Twice').closest('span') as HTMLElement
      const scopeChip = screen.getByText('My bills').closest('span') as HTMLElement
      expect(chip.getAttribute('style')).toBe(scopeChip.getAttribute('style'))
      fireEvent.click(within(chip).getByRole('button', { name: '×' }))
      expect(onRemoveField).toHaveBeenCalledWith('cf-flag', '1')
    })

    it('stays a fact group in the bracket, joined by the operator', () => {
      bar({ field: { 'cf-flag': ['1'] }, customFieldDefs: [FLAG], subject: ['UT:Elections'] }, { match: 'any' })
      const b = bracket()!
      expect(within(b).getByText('Reviewed Twice')).toBeInTheDocument()
      expect(within(b).getByText('OR')).toBeInTheDocument()
      expect(within(b).getByText('ANY OF')).toBeInTheDocument()
    })

    it('reads a "no" value as the same plain chip, "<Field>: No"', () => {
      bar({ field: { 'cf-flag': ['0'] }, customFieldDefs: [FLAG] })
      expect(screen.getByText('Reviewed Twice: No')).toBeInTheDocument()
    })

    it('still draws a dropdown field as a capsule with gray value chips', () => {
      bar({ field: { 'cf-sel': ['Early', 'Late'] }, customFieldDefs: [SELECT] })
      const capsule = screen.getByTestId('capsule-field.cf-sel')
      expect(within(capsule).getByText('Phase')).toBeInTheDocument()
      expect(within(capsule).getByText('Early')).toBeInTheDocument()
      expect(within(capsule).getByText('Late')).toBeInTheDocument()
      expect(within(capsule).getAllByText('or')).toHaveLength(1)
    })
  })

  // The operator's hover names the groups in the bracket, in the bar's order, and only those: the year and scopes stay out.
  it("names the bracket's groups, in order, in the operator's accessible name", () => {
    bar({ year: [2027], tag: ['Water'], subject: ['XX:Elections'] }, { scopes: [myBills()], match: 'any' })
    const lead = within(bracket()!).getByRole('button', { name: /bills need to match/i })
    expect(lead).toHaveAccessibleName(/any of the Tags and Subject filters\./)
    expect(lead.getAttribute('aria-label')).not.toMatch(/the Session year|My bills and Tags/)
  })

  describe('the filters that also apply', () => {
    const name = () => within(bracket()!).getByRole('button', { name: /bills need to match/i }).getAttribute('aria-label')

    it('names none when only bracketed groups are on', () => {
      bar({ tag: ['Water'], subject: ['XX:Elections'] })
      expect(name()).not.toMatch(/also applied/i)
    })

    it('names the session year, the scopes that are on, and the search, in that order', () => {
      bar({ year: [2027], tag: ['Water'], subject: ['XX:Elections'] }, { scopes: [myBills(), { key: 'newMatches', label: 'New matches', onRemove: noop }], search: 'water' })
      expect(name()).toMatch(/Also applied: Session year, My bills, New matches, and your search for "water"\.$/)
    })

    it('names a search alone', () => {
      bar({ tag: ['Water'], subject: ['XX:Elections'] }, { search: 'roads' })
      expect(name()).toMatch(/Also applied: your search for "roads"\.$/)
    })

    it('ignores a blank search', () => {
      bar({ tag: ['Water'], subject: ['XX:Elections'] }, { search: '   ' })
      expect(name()).not.toMatch(/also applied/i)
    })

    it('cuts a long search to 30 characters with an ellipsis', () => {
      bar({ tag: ['Water'], subject: ['XX:Elections'] }, { search: 'a'.repeat(29) + 'bcdefgh' })
      expect(name()).toMatch(new RegExp(`your search for "${'a'.repeat(29)}b…"\\.$`))
    })
  })
})
