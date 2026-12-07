import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TabularRow, TABULAR_ROW_GRID, badgeColumnWidth, tabularRowGrid } from './TabularRow'

describe('TabularRow', () => {
  it('renders three columns and no badge column without a badge prop', () => {
    const { container } = render(<TabularRow date="d" chip="c" content="x" />)
    expect((container.firstChild as HTMLElement).style.gridTemplateColumns).toBe('80px 120px 1fr')
    expect(TABULAR_ROW_GRID).toBe('80px 120px 1fr')
    expect(screen.queryByTestId('tabular-row-badge')).toBeNull()
  })

  it('keeps the ungrouped template even when a badge width is passed', () => {
    const { container } = render(<TabularRow date="d" chip="c" content="x" badgeWidth="9ch" />)
    expect((container.firstChild as HTMLElement).style.gridTemplateColumns).toBe('80px 120px 1fr')
  })

  it('renders date, badge, chip, content, in that order, when given a badge', () => {
    const { container } = render(<TabularRow date="d" chip="c" badge={<span>AB 1</span>} content="x" />)
    const row = container.firstChild as HTMLElement
    expect(row.children.length).toBe(4)
    expect(Array.from(row.children).map(c => c.textContent)).toEqual(['d', 'AB 1', 'c', 'x'])
    expect(screen.getByTestId('tabular-row-badge')).toHaveTextContent('AB 1')
  })

  it('uses 80px for the date, the passed badge width, 120px for the chip, and 1fr', () => {
    const { container } = render(<TabularRow date="d" chip="c" badge="AB 1" badgeWidth="123px" content="x" />)
    expect((container.firstChild as HTMLElement).style.gridTemplateColumns).toBe('80px 123px 120px 1fr')
    expect(tabularRowGrid('123px')).toBe('80px 123px 120px 1fr')
  })

  it('keeps an empty badge cell when the badge is null, so rows in one list stay aligned', () => {
    const { container } = render(<TabularRow date="d" chip="c" badge={null} content="x" />)
    expect((container.firstChild as HTMLElement).children.length).toBe(4)
  })

  it('gives rows of one list, and of different lists, the same template when they pass the same width', () => {
    const w = badgeColumnWidth(['AB 1', 'SB 22'])
    render(<>
      <TabularRow date="d" chip="c" badge="AB 1" badgeWidth={w} content="x" />
      <TabularRow date="d" chip="c" badge={null} badgeWidth={w} content="y" />
      <TabularRow date="d" chip="HEARING" badge="SB 22" badgeWidth={w} content="z" />
    </>)
    const templates = screen.getAllByTestId('tabular-row').map(r => r.style.gridTemplateColumns)
    expect(new Set(templates).size).toBe(1)
  })
})

describe('TabularRow on a phone', () => {
  // mobile.css stacks a row at phone width by these class names: an inline grid has no room for the columns there.
  it('names the row and its date, chip, and content cells for the phone stylesheet', () => {
    const { container } = render(<TabularRow date="d" chip="c" content="x" />)
    const row = container.firstChild as HTMLElement
    expect(row).toHaveClass('tabular-row')
    expect(Array.from(row.children).map(c => c.className)).toEqual(['tabular-row-date', 'tabular-row-chip', 'tabular-row-content'])
  })

  it('names the badge cell too, between the date and the chip', () => {
    const { container } = render(<TabularRow date="d" chip="c" badge="AB 1" content="x" />)
    const row = container.firstChild as HTMLElement
    expect(Array.from(row.children).map(c => c.className)).toEqual(['tabular-row-date', 'tabular-row-badge', 'tabular-row-chip', 'tabular-row-content'])
  })

  it('leaves an empty badge cell with no child nodes, so the phone stylesheet can drop it with :empty', () => {
    render(<TabularRow date="d" chip="c" badge={null} content="x" />)
    expect(screen.getByTestId('tabular-row-badge').childNodes.length).toBe(0)
  })

  it('leaves an empty chip cell with no child nodes as well', () => {
    const { container } = render(<TabularRow date="d" chip={null} content="x" />)
    expect((container.firstChild as HTMLElement).children[1].childNodes.length).toBe(0)
  })
})

describe('badgeColumnWidth', () => {
  const chars = (w: string) => Number(/^([\d.]+)ch$/.exec(w)?.[1])
  it('grows with the longest bill number', () => {
    expect(chars(badgeColumnWidth(['AB 1', 'SB 2']))).toBeLessThan(chars(badgeColumnWidth(['A3612'])))
    expect(chars(badgeColumnWidth(['A3612']))).toBeLessThan(chars(badgeColumnWidth(['HB11143'])))
  })
  it('is set by the longest number alone, not by how many there are', () => {
    expect(badgeColumnWidth(['HB11143'])).toBe(badgeColumnWidth(['AB 1', 'HB11143', 'SB 2']))
  })
  it('is the same whatever order the numbers come in', () => {
    expect(badgeColumnWidth(['AB 1', 'HB11143'])).toBe(badgeColumnWidth(['HB11143', 'AB 1']))
  })
  it('allows for the badge’s padding as well as its text', () => {
    expect(chars(badgeColumnWidth(['AB 1']))).toBe('AB 1'.length + 2)
  })
  it('adds room for the "WI " state prefix a multi-state badge shows, and only then', () => {
    expect(chars(badgeColumnWidth(['SB929'], true))).toBe(chars(badgeColumnWidth(['SB929'])) + 3)
    expect(badgeColumnWidth(['SB929'], false)).toBe(badgeColumnWidth(['SB929']))
  })
  it('has a width for a group with no numbers', () => {
    expect(badgeColumnWidth([])).toBe('2ch')
  })
})
