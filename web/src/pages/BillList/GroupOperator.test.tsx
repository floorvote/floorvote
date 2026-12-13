import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { GroupOperator } from './GroupOperator'

describe('GroupOperator', () => {
  it('reads AND when matching all', () => {
    render(<GroupOperator match="all" onToggle={vi.fn()} />)
    expect(screen.getByRole('button', { hidden: true })).toHaveTextContent('AND')
  })

  it('reads OR when matching any', () => {
    render(<GroupOperator match="any" onToggle={vi.fn()} />)
    expect(screen.getByRole('button', { hidden: true })).toHaveTextContent('OR')
  })

  // Renamed from "is a real button so the tooltip is keyboard-reachable": that
  // rationale was disproven mid-branch (HoverTooltip only wires up
  // aria-describedby in its `toggletip` branch; the default branch used here
  // renders an aria-hidden bubble, so a real <button> does nothing for tooltip
  // reachability). The actual reason it must be a real, operable <button> is
  // that it's a toggle control — native activation via click/Enter/Space, and
  // aria-pressed to expose its on/off state to assistive tech.
  it('is a real, operable toggle button (native activation, aria-pressed)', () => {
    render(<GroupOperator lead match="all" onToggle={vi.fn()} />)
    const button = screen.getByRole('button')
    expect(button.tagName).toBe('BUTTON')
    expect(button).toHaveAttribute('aria-pressed', 'false')
  })

  it('toggles on click', () => {
    const onToggle = vi.fn()
    render(<GroupOperator lead match="all" onToggle={onToggle} />)
    fireEvent.click(screen.getByRole('button'))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  // Renamed from "states the scope boundary in its tooltip": the visual
  // bubble this asserts against is rendered `aria-hidden` (HoverTooltip is
  // used here without `toggletip`), so this only proves the text is present
  // for a sighted mouse/keyboard user, not that it reaches assistive tech.
  it('shows the scope boundary in its visual (sighted-user) tooltip', async () => {
    render(<GroupOperator lead match="all" onToggle={vi.fn()} />)
    fireEvent.focus(screen.getByRole('button'))
    expect(await screen.findByText(/always narrow/i)).toBeInTheDocument()
  })

  // The accessible name is the actual accessibility mechanism (the tooltip
  // bubble is aria-hidden and unreachable by touch or screen reader — see
  // GroupOperator.tsx), so it alone must carry the scope boundary and the
  // current/target state.
  it('carries the scope boundary and current state in its accessible name', () => {
    render(<GroupOperator lead match="all" onToggle={vi.fn()} />)
    const button = screen.getByRole('button')
    expect(button).toHaveAccessibleName(/not yet voted/i)
    expect(button).toHaveAccessibleName(/AND/)
  })

  it('names Drafts among the filters that always narrow, in its tooltip and its accessible name', async () => {
    for (const match of ['all', 'any'] as const) {
      const { unmount } = render(<GroupOperator lead match={match} onToggle={vi.fn()} />)
      const button = screen.getByRole('button')
      expect(button).toHaveAccessibleName(/drafts/i)
      fireEvent.focus(button)
      expect(await screen.findByText(/Not yet voted, and Drafts always narrow\./)).toBeInTheDocument()
      unmount()
    }
  })

  it('is a native submit-less button and reports its pressed state', () => {
    const { rerender } = render(<GroupOperator lead match="all" onToggle={vi.fn()} />)
    const button = screen.getByRole('button')
    expect(button).toHaveAttribute('type', 'button')
    expect(button).toHaveAttribute('aria-pressed', 'false')

    rerender(<GroupOperator lead match="any" onToggle={vi.fn()} />)
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true')
  })

  describe('the keyboard meets one toggle (#1221)', () => {
    it('leaves a joiner out of the tab order and the accessibility tree, and keeps the lead in both', () => {
      const { rerender } = render(<GroupOperator match="any" onToggle={vi.fn()} />)
      const joiner = screen.getByRole('button', { hidden: true })
      expect(joiner).toHaveAttribute('tabindex', '-1')
      expect(joiner).toHaveAttribute('aria-hidden', 'true')
      expect(screen.queryByRole('button')).toBeNull()
      rerender(<GroupOperator lead match="any" onToggle={vi.fn()} />)
      const lead = screen.getByRole('button')
      expect(lead).not.toHaveAttribute('tabindex')
      expect(lead).not.toHaveAttribute('aria-hidden')
    })

    it('still toggles when a joiner is clicked', () => {
      const onToggle = vi.fn()
      render(<GroupOperator match="all" onToggle={onToggle} />)
      fireEvent.click(screen.getByRole('button', { hidden: true }))
      expect(onToggle).toHaveBeenCalledTimes(1)
    })
  })

  describe('the bracket lead and joiners (#1221)', () => {
    it('reads ANY OF / ALL OF as the bracket\'s lead, and OR / AND as a joiner', () => {
      const { rerender } = render(<GroupOperator lead match="any" onToggle={vi.fn()} />)
      expect(screen.getByRole('button')).toHaveTextContent('ANY OF')
      rerender(<GroupOperator lead match="all" onToggle={vi.fn()} />)
      expect(screen.getByRole('button')).toHaveTextContent('ALL OF')
      rerender(<GroupOperator match="any" onToggle={vi.fn()} />)
      expect(screen.getByRole('button', { hidden: true })).toHaveTextContent(/^OR$/)
    })

    it('is link-blue text in a dotted link-blue box on white, not the gray dashed look', () => {
      render(<GroupOperator lead match="all" onToggle={vi.fn()} />)
      const style = screen.getByRole('button').style
      expect(style.border).toContain('dotted')
      expect(style.border).toContain('--fv-link-blue')
      expect(style.color).toContain('--fv-link-blue')
      expect(style.border).not.toContain('dashed')
    })

    it('says in its accessible name that it applies to the bracketed groups only, and that the year narrows', () => {
      for (const match of ['all', 'any'] as const) {
        const { unmount } = render(<GroupOperator lead match={match} onToggle={vi.fn()} />)
        const name = screen.getByRole('button').getAttribute('aria-label')!
        expect(name).toMatch(/bracketed groups only/i)
        expect(name).toMatch(/session year/i)
        expect(name).toMatch(/search/i)
        unmount()
      }
    })

    it('says the same in its tooltip', async () => {
      render(<GroupOperator lead match="any" onToggle={vi.fn()} />)
      fireEvent.focus(screen.getByRole('button'))
      expect(await screen.findByText(/applies to the bracketed groups only/i)).toBeInTheDocument()
      expect(screen.getByText(/Session year/)).toBeInTheDocument()
    })
  })
})
