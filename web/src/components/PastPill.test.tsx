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
