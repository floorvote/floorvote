import { describe, it, expect, vi } from 'vitest'
import type React from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SessionChip, PAST_SESSION_HINT } from './SessionChip'
import { CHIP_BASE } from '../lib/chipStyles'
import { color } from '../styles/tokens'

// A past session reads "Past" inside the session chip itself, beside the year, not as a second chip. Past sits in a
// small pill of the card surface inside the normal gray chip, and the chip explains itself on hover. Where it
// filters, focus shows the explanation too; where it sits inside a row link or card, it adds no button, so a click
// opens the row.

const chipOf = (text: string) => screen.getByText(text).closest('[data-session-chip]') as HTMLElement

describe('SessionChip, past', () => {
  it('puts the year and Past in one chip', () => {
    render(<SessionChip session="2024–25" past />)
    const chip = chipOf('2024–25')
    expect(chip).not.toBeNull()
    expect(chipOf('Past')).toBe(chip)
    expect(document.querySelectorAll('[data-session-chip]')).toHaveLength(1)
  })

  it('keeps the normal gray chip, with no dashed or dotted line', () => {
    render(<SessionChip session="2024" past />)
    const chip = chipOf('2024')
    expect(chip.style.background).toBe(CHIP_BASE.background)
    expect(chip.getAttribute('style')).not.toMatch(/dashed|dotted/)
  })

  it('sets Past in a rounded pill of the card surface inside the chip', () => {
    render(<SessionChip session="2024" past />)
    const pill = screen.getByText('Past')
    expect(pill.hasAttribute('data-past-pill')).toBe(true)
    expect(pill.style.background).toBe(color.white)
    expect(pill.style.borderRadius).not.toBe('')
    expect(pill.closest('[data-session-chip]')).toBe(chipOf('2024'))
  })

  it('explains itself on hover', async () => {
    const user = userEvent.setup()
    render(<SessionChip session="2024" past />)
    await user.hover(chipOf('2024'))
    expect(await screen.findByText(PAST_SESSION_HINT)).toBeInTheDocument()
  })

  it('adds no control of its own inside a row link, so a click still opens the row', async () => {
    const user = userEvent.setup()
    const onRowClick = vi.fn((e: React.MouseEvent) => e.preventDefault())
    render(<a href="/bills/b1" onClick={onRowClick}><SessionChip session="2024" past /></a>)
    const link = screen.getByRole('link')
    expect(within(link).queryByRole('button')).toBeNull()
    await user.click(chipOf('2024'))
    expect(onRowClick).toHaveBeenCalledTimes(1)
    await user.hover(chipOf('2024'))
    expect(await screen.findByText(PAST_SESSION_HINT)).toBeInTheDocument()
  })

  it('keeps its own click when it filters, and carries the explanation as its description', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<SessionChip session="2024" past onClick={onClick} />)
    const button = screen.getByRole('button', { name: /2024/ })
    expect(button).toHaveAccessibleDescription(PAST_SESSION_HINT)
    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('shows Past alone where there is no year', () => {
    render(<SessionChip session={null} past />)
    expect(chipOf('Past')).not.toBeNull()
  })

  it('leaves a current session plain: no Past pill, no hover', async () => {
    const user = userEvent.setup()
    render(<SessionChip session="2026" />)
    expect(screen.queryByText('Past')).toBeNull()
    expect(document.querySelector('[data-past-pill]')).toBeNull()
    await user.hover(chipOf('2026'))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('renders nothing for a current session with no year', () => {
    const { container } = render(<SessionChip session={null} />)
    expect(container).toBeEmptyDOMElement()
  })
})
