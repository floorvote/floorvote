import { describe, it, expect, vi } from 'vitest'
import type React from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SessionChip, PAST_SESSION_HINT } from './SessionChip'

// A past session reads "Past" inside the session chip itself, beside the year, not as a second chip. The whole chip
// takes a dashed border and no fill, and explains itself on hover. Where it filters, focus shows the explanation too; where it
// sits inside a row link or card, it adds no button, so a click opens the row.

const chipOf = (text: string) => screen.getByText(text).closest('[data-session-chip]') as HTMLElement

describe('SessionChip, past', () => {
  it('puts the year and Past in one chip', () => {
    render(<SessionChip session="2024–25" past />)
    const chip = chipOf('2024–25')
    expect(chip).not.toBeNull()
    expect(chipOf('Past')).toBe(chip)
    expect(document.querySelectorAll('[data-session-chip]')).toHaveLength(1)
  })

  it('draws the whole chip dashed and unfilled', () => {
    render(<SessionChip session="2024" past />)
    const style = chipOf('2024').getAttribute('style')
    expect(style).toMatch(/border:\s*1px dashed/)
    expect(style).toMatch(/background:\s*transparent/)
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

  it('leaves a current session plain: no Past, no dashed border, no hover', async () => {
    const user = userEvent.setup()
    render(<SessionChip session="2026" />)
    expect(screen.queryByText('Past')).toBeNull()
    expect(chipOf('2026').getAttribute('style')).not.toMatch(/dashed/)
    await user.hover(chipOf('2026'))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('renders nothing for a current session with no year', () => {
    const { container } = render(<SessionChip session={null} />)
    expect(container).toBeEmptyDOMElement()
  })
})
