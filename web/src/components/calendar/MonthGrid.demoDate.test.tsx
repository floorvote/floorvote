import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MonthGrid } from './MonthGrid'
import { setDemoDate } from '../../lib/calendarGrid'
import { color } from '../../styles/tokens'

// The Demo date (#1132): on a dated demo the month grid marks that day as today and the Today
// button returns to its month. With no demo date both follow the real clock.
describe('MonthGrid and the demo date', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 3, 12)) })
  afterEach(() => { vi.useRealTimers(); setDemoDate(undefined) })

  const grid = (year: number, month: number) =>
    render(<MonthGrid events={[]} initialYear={year} initialMonth={month} onSelect={() => {}} />)
  const cell = (container: HTMLElement, iso: string) => container.querySelector(`[data-daycell="${iso}"]`) as HTMLElement | null

  it('returns to the demo date month from the Today button, and marks the demo date', () => {
    setDemoDate('2026-03-06')
    const { container } = grid(2026, 7)
    expect(screen.getByText('August 2026')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(screen.getByText('March 2026')).toBeInTheDocument()
    expect(cell(container, '2026-03-06')!.style.background).toContain(color.bgAmberPriority)
    expect(cell(container, '2026-03-05')!.style.background).not.toContain(color.bgAmberPriority)
  })

  it('does not mark the real today on a demo date', () => {
    setDemoDate('2026-03-06')
    const { container } = grid(2026, 11)
    expect(cell(container, '2026-12-03')!.style.background).not.toContain(color.bgAmberPriority)
  })

  it('returns to the real month from the Today button, and marks the real today, with no demo date', () => {
    const { container } = grid(2026, 2)
    expect(cell(container, '2026-03-06')!.style.background).not.toContain(color.bgAmberPriority)
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(screen.getByText('December 2026')).toBeInTheDocument()
    expect(cell(container, '2026-12-03')!.style.background).toContain(color.bgAmberPriority)
  })
})
