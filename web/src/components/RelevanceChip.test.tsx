import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { color } from '../styles/tokens'
import { RELEVANCE_METER } from '../../../shared/billChipColors'
import { RelevanceChip } from './RelevanceChip'
import { LastActionChip } from './LastActionChip'

describe('RelevanceChip', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])('score %i fills the meter to score x 10% before the text', (score) => {
    render(<RelevanceChip score={score} />)
    expect(screen.getByTestId('relevance-meter-fill').style.width).toBe(`${score * 10}%`)
    const chip = screen.getByText(`${score}/10`)
    expect(chip.firstElementChild).toBe(screen.getByTestId('relevance-meter'))
  })

  it('uses the Last action chip colors and no Honey or amber fill', () => {
    render(<RelevanceChip score={9} />)
    render(<LastActionChip date="2026-03-04" />)
    const chip = screen.getByText('9/10')
    const ref = screen.getByText('2026-03-04')
    expect(chip.style.background).toBe(ref.style.background)
    expect(chip.style.background).toBe(color.countChipBg)
    expect(chip.style.color).toBe(color.textSecondary)
    expect(chip.style.border).toBe(ref.style.border)
    expect(chip.style.background).not.toBe(color.accentAmber)
    expect(chip.style.background).not.toBe(color.bgAmberPriority)
  })

  it('draws the track and fill from the shared meter definition, with a flat fill edge', () => {
    render(<RelevanceChip score={6} />)
    const meter = screen.getByTestId('relevance-meter')
    const fill = screen.getByTestId('relevance-meter-fill')
    expect(meter.style.width).toBe(`${RELEVANCE_METER.width}px`)
    expect(meter.style.height).toBe(`${RELEVANCE_METER.height}px`)
    expect(meter.style.background).toBe(RELEVANCE_METER.track)
    expect(meter.style.background).toBe(color.white)
    expect(meter.style.border).toBe(`1px solid ${RELEVANCE_METER.border}`)
    expect(meter.style.border).toContain(color.borderStrong)
    expect(meter.style.borderRadius).toBe(`${RELEVANCE_METER.radius}px`)
    expect(fill.style.background).toBe(RELEVANCE_METER.fill)
    expect(fill.style.background).toBe(color.accentAmber)
    expect(fill.style.borderRadius).toBe('')
  })

  it('renders nothing for a null score', () => {
    const { container } = render(<RelevanceChip score={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('calls onClick once when clicked and shows an outline when active', async () => {
    const onClick = vi.fn()
    const { rerender } = render(<RelevanceChip score={7} onClick={onClick} />)
    await userEvent.setup().click(screen.getByRole('button'))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(screen.getByText('7/10').style.outline).not.toContain(color.accentBlue)
    rerender(<RelevanceChip score={7} onClick={onClick} isActive />)
    expect(screen.getByText('7/10').style.outline).toContain(color.accentBlue)
  })

  it('the long-label variant reads "N/10 topic relevance" with the meter', () => {
    render(<RelevanceChip score={4} showLabel />)
    expect(screen.getByText('4/10 topic relevance')).toBeInTheDocument()
    expect(screen.getByTestId('relevance-meter-fill').style.width).toBe('40%')
  })

  it('hides the meter from assistive technology and leaves the score as the chip text', () => {
    render(<RelevanceChip score={8} />)
    expect(screen.getByTestId('relevance-meter')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByText('8/10')).toHaveTextContent(/^8\/10$/)
  })
})
