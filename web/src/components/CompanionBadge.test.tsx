import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { CompanionBadge } from './CompanionBadge'
import { ConfigContext } from '../context/ConfigContext'
import type { AppConfig } from '../context/ConfigContext'

const GROUP = [
  { billId: 'a', billNumber: 'AB 1', state: 'WI', sessionSlug: '2025', status: '' },
  { billId: 'b', billNumber: 'SB929', state: 'WI', sessionSlug: '2025', status: '' },
]
const SENTENCE = 'This action was taken on SB929, a companion bill in this group.'
const bubbles = () => screen.queryAllByText(SENTENCE).filter(el => el.getAttribute('aria-hidden') === 'true')

function renderBadge(multiState = false, groupBills: typeof GROUP | null = GROUP) {
  return render(
    <ConfigContext.Provider value={{ config: { states: multiState ? ['WI', 'NJ'] : ['WI'] } as AppConfig, multiState, loading: false }}>
      <MemoryRouter><CompanionBadge billId="b" billNumber="SB929" sentence={SENTENCE} groupBills={groupBills ?? undefined} /></MemoryRouter>
    </ConfigContext.Provider>,
  )
}

describe('CompanionBadge', () => {
  it('is a mini badge linking to the companion bill', () => {
    renderBadge()
    expect(screen.getByRole('link', { name: 'SB929' })).toHaveAttribute('href', '/WI/2025/SB929')
  })

  it('links by id when the bill has left the group', () => {
    renderBadge(false, [GROUP[0]])
    expect(screen.getByRole('link', { name: 'SB929' })).toHaveAttribute('href', '/bills/b')
  })

  it('links by id when the page sent no group bills', () => {
    renderBadge(false, null)
    expect(screen.getByRole('link', { name: 'SB929' })).toHaveAttribute('href', '/bills/b')
  })

  it('shows its sentence at once on hover, and drops it on leave', async () => {
    const user = userEvent.setup()
    renderBadge()
    const badge = screen.getByRole('link', { name: 'SB929' })
    expect(bubbles()).toHaveLength(0)
    await user.hover(badge)
    expect(bubbles()).toHaveLength(1)
    await user.unhover(badge)
    expect(bubbles()).toHaveLength(0)
  })

  it('shows its sentence on keyboard focus, and describes the link by it', async () => {
    const user = userEvent.setup()
    renderBadge()
    await user.tab()
    const badge = screen.getByRole('link', { name: 'SB929' })
    expect(badge).toHaveFocus()
    expect(bubbles()).toHaveLength(1)
    expect(badge).toHaveAccessibleDescription(SENTENCE)
  })

  it('has no native title', () => {
    renderBadge()
    expect(screen.getByRole('link', { name: 'SB929' })).not.toHaveAttribute('title')
  })

  it('shows the state before the number on a multi-state instance, and not on a single-state one', () => {
    const { unmount } = renderBadge(true)
    expect(screen.getByRole('link')).toHaveTextContent('WI SB929')
    unmount()
    renderBadge(false)
    expect(screen.getByRole('link')).toHaveTextContent(/^SB929$/)
  })

  it('gives two badges on one page their own descriptions', () => {
    render(<MemoryRouter>
      <CompanionBadge billId="b" billNumber="SB929" sentence="one" groupBills={GROUP} />
      <CompanionBadge billId="a" billNumber="AB 1" sentence="two" groupBills={GROUP} />
    </MemoryRouter>)
    const [x, y] = screen.getAllByRole('link')
    expect(x.getAttribute('aria-describedby')).not.toBe(y.getAttribute('aria-describedby'))
    fireEvent.pointerEnter(x.parentElement!, { pointerType: 'mouse' })
    expect(screen.getAllByText('one').length).toBeGreaterThan(0)
  })
})
