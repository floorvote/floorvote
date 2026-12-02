import { describe, it, expect } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { Sparkline } from './Sparkline'

describe('Sparkline', () => {
  it('draws the line with an accessible summary and no per-point tooltip', () => {
    const { container } = render(<Sparkline values={[3, 5, 9]} />)
    const svg = container.querySelector('svg')!
    expect(svg).toHaveAttribute('role', 'img')
    expect(svg.getAttribute('aria-label')).toBe('Trend from 3 to 9')
    expect(container.querySelector('polyline')).not.toBeNull()
    expect(container.querySelector('title')).toBeNull()
  })

  it('shows no tooltip text or marker when hovered', () => {
    const { container } = render(<Sparkline values={[3, 5, 9]} width={100} height={30} />)
    const svg = container.querySelector('svg')!
    fireEvent.mouseMove(svg, { clientX: 50, clientY: 10 })
    expect(container.textContent).toBe('')
    expect(container.querySelector('circle')).toBeNull()
    expect(container.querySelectorAll('rect')).toHaveLength(0)
  })

  it('summarizes labeled points by their first and last labels', () => {
    const { container } = render(<Sparkline points={[{ label: 'Nov 1', value: 2 }, { label: 'Nov 2', value: 8 }]} width={200} height={80} />)
    expect(container.querySelector('svg')!.getAttribute('aria-label')).toBe('Trend from 2 (Nov 1) to 8 (Nov 2)')
    expect(container.querySelector('title')).toBeNull()
  })

  it('renders an empty placeholder for no data', () => {
    const { container } = render(<Sparkline values={[]} />)
    expect(container.querySelector('svg')).toBeNull()
  })
})
