import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TabularRow, TABULAR_ROW_GRID } from './TabularRow'

describe('TabularRow', () => {
  it('renders three columns and no badge column without a badge prop', () => {
    const { container } = render(<TabularRow date="d" chip="c" content="x" />)
    expect((container.firstChild as HTMLElement).style.gridTemplateColumns).toBe(TABULAR_ROW_GRID)
    expect(screen.queryByTestId('tabular-row-badge')).toBeNull()
  })

  it('renders a badge column between the chip and the content when given a badge', () => {
    const { container } = render(<TabularRow date="d" chip="c" badge={<span>AB 1</span>} content="x" />)
    const row = container.firstChild as HTMLElement
    expect(row.style.gridTemplateColumns).not.toBe(TABULAR_ROW_GRID)
    expect(row.style.gridTemplateColumns.split(' ').length).toBe(4)
    const cells = Array.from(row.children).map(c => c.textContent)
    expect(cells).toEqual(['d', 'c', 'AB 1', 'x'])
    expect(screen.getByTestId('tabular-row-badge')).toHaveTextContent('AB 1')
  })

  it('keeps an empty badge cell when the badge is null, so rows in one list stay aligned', () => {
    const { container } = render(<TabularRow date="d" chip="c" badge={null} content="x" />)
    expect((container.firstChild as HTMLElement).children.length).toBe(4)
  })
})
