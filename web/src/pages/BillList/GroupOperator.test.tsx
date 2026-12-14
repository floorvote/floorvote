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
    expect(screen.getByRole('button')).toHaveAccessibleName(/^Matching all: .*each of the Tags and Subject filters/)
  })

  it('names the filters that also apply in its accessible name, and none when none are on', () => {
    const { unmount } = render(<GroupOperator lead groups={G} also={[{ name: 'Drafts' }]} match="any" onToggle={vi.fn()} />)
    expect(screen.getByRole('button')).toHaveAccessibleName(/Also applied: Drafts\.$/)
    unmount()
    render(<GroupOperator lead groups={G} match="any" onToggle={vi.fn()} />)
    expect(screen.getByRole('button').getAttribute('aria-label')).not.toMatch(/also applied|always apply/i)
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

    it('says "bracketed" nowhere in its accessible name', () => {
      for (const match of ['all', 'any'] as const) {
        const { unmount } = render(<GroupOperator lead groups={G} match={match} onToggle={vi.fn()} />)
        expect(screen.getByRole('button').getAttribute('aria-label')).not.toMatch(/bracket/i)
        unmount()
      }
    })
  })

  // The hover names the groups in the box, says whether one value from any or from each is needed, and lists the filters
  // outside the box only when some are on.
  describe('the hover', () => {
    const hover = async (props: { match: 'all' | 'any'; groups: string[]; also?: { name: string; lead?: string }[] }) => {
      render(<GroupOperator lead {...props} onToggle={vi.fn()} />)
      fireEvent.focus(screen.getByRole('button'))
      return (await screen.findByText(/^Bills need to match/)).closest('[aria-hidden="true"]')!.textContent
    }

    it('matching any: one selected value from any of the groups, and offers to need one from each', async () => {
      expect(await hover({ match: 'any', groups: G })).toBe(
        'Bills need to match at least one selected value from any of the Tags and Subject filters. Click to require a match from each filter instead.')
    })

    it('matching all: one selected value from each of the groups, and offers to need one from any', async () => {
      expect(await hover({ match: 'all', groups: G })).toBe(
        'Bills need to match at least one selected value from each of the Tags and Subject filters. Click to show bills matching any of these filters instead.')
    })

    it('lists three or more groups with a serial comma', async () => {
      expect(await hover({ match: 'all', groups: ['Tags', 'Subject', 'Priority'] })).toMatch(
        /from each of the Tags, Subject, and Priority filters\./)
    })

    it('says nothing about other filters when none are on', async () => {
      expect(await hover({ match: 'any', groups: G })).not.toMatch(/also applied|always apply|outside/i)
    })

    const SEARCH = { lead: 'your search for ', name: '"water"' }
    const line = async () => (await screen.findByText(/^Also applied:/)).closest('div')!
    const bold = (el: Element) => [...el.querySelectorAll('strong')].map(b => b.textContent)

    it('lists the filters that are on outside the box, on a muted line of its own', async () => {
      render(<GroupOperator lead groups={G} also={[{ name: 'Session year' }, { name: 'New matches' }, SEARCH]} match="all" onToggle={vi.fn()} />)
      fireEvent.focus(screen.getByRole('button'))
      const el = await line()
      expect(el.textContent).toBe('Also applied: Session year, New matches, and your search for "water"')
      expect(el.style.color).toContain('--fv-text-muted')
      expect(el.tagName).toBe('DIV')
    })

    it('bolds each also-applied filter name and the search query, and nothing else on that line', async () => {
      render(<GroupOperator lead groups={G} also={[{ name: 'Session year' }, { name: 'New matches' }, SEARCH]} match="all" onToggle={vi.fn()} />)
      fireEvent.focus(screen.getByRole('button'))
      expect(bold(await line())).toEqual(['Session year', 'New matches', '"water"'])
    })

    it('joins two also-applied filters with "and" and no comma', async () => {
      render(<GroupOperator lead groups={G} also={[{ name: 'My bills' }, { name: 'Drafts' }]} match="any" onToggle={vi.fn()} />)
      fireEvent.focus(screen.getByRole('button'))
      expect((await line()).textContent).toBe('Also applied: My bills and Drafts')
    })

    it('bolds each group name in the first sentence, not the words joining them', async () => {
      render(<GroupOperator lead groups={['Tags', 'Subject', 'Priority']} match="all" onToggle={vi.fn()} />)
      fireEvent.focus(screen.getByRole('button'))
      const first = (await screen.findByText(/^Bills need to match/)).closest('div')!
      expect(bold(first)).toEqual(['Tags', 'Subject', 'Priority'])
      expect(first.textContent).toMatch(/each of the Tags, Subject, and Priority filters\./)
    })

    it('puts the search text in the accessible name in full, lead and query', () => {
      render(<GroupOperator lead groups={G} also={[{ name: 'My bills' }, SEARCH]} match="any" onToggle={vi.fn()} />)
      expect(screen.getByRole('button')).toHaveAccessibleName(/Also applied: My bills and your search for "water"\.$/)
    })

    it('says "bracketed" nowhere', async () => {
      expect(await hover({ match: 'all', groups: G })).not.toMatch(/bracket/i)
    })
  })
})
