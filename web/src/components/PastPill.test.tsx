import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PastPill } from './PastPill'
import { SessionChip } from './SessionChip'

describe('PastPill', () => {
  it('is the small Past label the session chip and the Session menu share', () => {
    const { container } = render(<PastPill />)
    expect(container.querySelector('[data-past-pill]')).toHaveTextContent('Past')
  })

  it('is the one pill the session chip draws for a past session', () => {
    const { container } = render(<SessionChip session="2025" past />)
    expect(container.querySelectorAll('[data-past-pill]')).toHaveLength(1)
    expect(screen.getByText('Past')).toBe(container.querySelector('[data-past-pill]'))
  })
})

describe('PastPill menu variant', () => {
  it('keeps the white pill on the session chip', () => {
    const { container } = render(<PastPill />)
    expect(container.querySelector<HTMLElement>('[data-past-pill]')!.style.background).toBe('var(--fv-white)')
  })

  it('stays visible on a white or highlighted menu row: a token border and a subtle fill, not white', () => {
    const { container } = render(<PastPill menu />)
    const pill = container.querySelector<HTMLElement>('[data-past-pill]')!
    expect(pill.style.background).not.toBe('var(--fv-white)')
    expect(pill.style.border).toContain('1px solid')
  })
})
