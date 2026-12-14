import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { GroupOperator } from './GroupOperator'

const G = ['Tags', 'Subject']

describe('GroupOperator', () => {
  it('reads AND when matching all', () => {
    render(<GroupOperator groups={G} match="all" onToggle={vi.fn()} />)
    expect(screen.getByRole('button', { hidden: true })).toHaveTextContent('AND')
  })

  it('reads OR when matching any', () => {
    render(<GroupOperator groups={G} match="any" onToggle={vi.fn()} />)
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
    render(<GroupOperator lead groups={G} match="all" onToggle={vi.fn()} />)
    const button = screen.getByRole('button')
    expect(button.tagName).toBe('BUTTON')
    expect(button).toHaveAttribute('aria-pressed', 'false')
  })

  it('toggles on click', () => {
    const onToggle = vi.fn()
    render(<GroupOperator lead groups={G} match="all" onToggle={onToggle} />)
    fireEvent.click(screen.getByRole('button'))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  // The accessible name is what reaches assistive tech (the bubble is aria-hidden; see GroupOperator.tsx), so it carries
  // the state, the groups it joins, and the filters it leaves alone.
  it('carries the current state and the groups it joins in its accessible name', () => {
    render(<GroupOperator lead groups={G} match="all" onToggle={vi.fn()} />)
    const button = screen.getByRole('button')
    expect(button).toHaveAccessibleName(/Tags and Subject/)
    expect(button).toHaveAccessibleName(/not yet voted/i)
  })

  it('names Drafts among the filters that always apply, in its accessible name', () => {
    for (const match of ['all', 'any'] as const) {
      const { unmount } = render(<GroupOperator lead groups={G} match={match} onToggle={vi.fn()} />)
      expect(screen.getByRole('button')).toHaveAccessibleName(/drafts/i)
      unmount()
    }
  })

  it('is a native submit-less button and reports its pressed state', () => {
    const { rerender } = render(<GroupOperator lead groups={G} match="all" onToggle={vi.fn()} />)
    const button = screen.getByRole('button')
    expect(button).toHaveAttribute('type', 'button')
    expect(button).toHaveAttribute('aria-pressed', 'false')

    rerender(<GroupOperator lead groups={G} match="any" onToggle={vi.fn()} />)
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true')
  })

  describe('the keyboard meets one toggle (#1221)', () => {
    it('leaves a joiner out of the tab order and the accessibility tree, and keeps the lead in both', () => {
      const { rerender } = render(<GroupOperator groups={G} match="any" onToggle={vi.fn()} />)
      const joiner = screen.getByRole('button', { hidden: true })
      expect(joiner).toHaveAttribute('tabindex', '-1')
      expect(joiner).toHaveAttribute('aria-hidden', 'true')
      expect(screen.queryByRole('button')).toBeNull()
      rerender(<GroupOperator lead groups={G} match="any" onToggle={vi.fn()} />)
      const lead = screen.getByRole('button')
      expect(lead).not.toHaveAttribute('tabindex')
      expect(lead).not.toHaveAttribute('aria-hidden')
    })

    it('still toggles when a joiner is clicked', () => {
      const onToggle = vi.fn()
      render(<GroupOperator groups={G} match="all" onToggle={onToggle} />)
      fireEvent.click(screen.getByRole('button', { hidden: true }))
      expect(onToggle).toHaveBeenCalledTimes(1)
    })
  })

  describe('the bracket lead and joiners (#1221)', () => {
    it('reads ANY OF / ALL OF as the bracket\'s lead, and OR / AND as a joiner', () => {
      const { rerender } = render(<GroupOperator lead groups={G} match="any" onToggle={vi.fn()} />)
      expect(screen.getByRole('button')).toHaveTextContent('ANY OF')
      rerender(<GroupOperator lead groups={G} match="all" onToggle={vi.fn()} />)
      expect(screen.getByRole('button')).toHaveTextContent('ALL OF')
      rerender(<GroupOperator groups={G} match="any" onToggle={vi.fn()} />)
      expect(screen.getByRole('button', { hidden: true })).toHaveTextContent(/^OR$/)
    })

    it('is link-blue text in a dotted link-blue box on white, not the gray dashed look', () => {
      render(<GroupOperator lead groups={G} match="all" onToggle={vi.fn()} />)
      const style = screen.getByRole('button').style
      expect(style.border).toContain('dotted')
      expect(style.border).toContain('--fv-link-blue')
      expect(style.color).toContain('--fv-link-blue')
      expect(style.border).not.toContain('dashed')
    })

    it('says in its accessible name which filters always apply, without the word "bracketed"', () => {
      for (const match of ['all', 'any'] as const) {
        const { unmount } = render(<GroupOperator lead groups={G} match={match} onToggle={vi.fn()} />)
        const name = screen.getByRole('button').getAttribute('aria-label')!
        expect(name).not.toMatch(/bracket/i)
        expect(name).toMatch(/session year/i)
        expect(name).toMatch(/search/i)
        unmount()
      }
    })
  })

  // The hover names the groups in the box (#1233 follow-up): "filters" read as every value, when a group's own values
  // always join with OR, and "bracketed" named a design term nobody sees.
  describe('the hover names the groups it joins', () => {
    const hover = async (props: { match: 'all' | 'any'; groups: string[] }) => {
      render(<GroupOperator lead {...props} onToggle={vi.fn()} />)
      fireEvent.focus(screen.getByRole('button'))
      return (await screen.findByText(/^Bills need to match/)).closest('[aria-hidden="true"]')!.textContent
    }

    it('matching any: names the groups joined by "or", and offers to require both', async () => {
      expect(await hover({ match: 'any', groups: G })).toBe(
        'Bills need to match Tags or Subject. Click to require both.Filters outside the box always apply.')
    })

    it('matching all: names the groups joined by "and", says one pick in each is enough, and offers to need just one', async () => {
      expect(await hover({ match: 'all', groups: G })).toBe(
        'Bills need to match Tags and Subject. Within each, one of its picks is enough. Click to need just one.Filters outside the box always apply.')
    })

    it('lists three or more groups with a serial comma, and says "all of them"', async () => {
      expect(await hover({ match: 'any', groups: ['Tags', 'Subject', 'Priority'] })).toBe(
        'Bills need to match Tags, Subject, or Priority. Click to require all of them.Filters outside the box always apply.')
    })

    it('says "bracketed" nowhere', async () => {
      expect(await hover({ match: 'all', groups: G })).not.toMatch(/bracket/i)
    })

    it('sets the outside-the-box line apart from the rest', async () => {
      render(<GroupOperator lead groups={G} match="any" onToggle={vi.fn()} />)
      fireEvent.focus(screen.getByRole('button'))
      const line = await screen.findByText('Filters outside the box always apply.')
      expect(line.style.color).toContain('--fv-text-muted')
      expect(line.tagName).toBe('DIV')
    })
 
    it('leaves out "within each" under ALL OF when no group has two or more picks', async () => {
      render(<GroupOperator lead groups={G} multiPick={false} match="all" onToggle={vi.fn()} />)
      fireEvent.focus(screen.getByRole('button'))
      const text = (await screen.findByText(/^Bills need to match/)).closest('[aria-hidden="true"]')!.textContent
      expect(text).toBe('Bills need to match Tags and Subject. Click to need just one.Filters outside the box always apply.')
    })
  })
})
