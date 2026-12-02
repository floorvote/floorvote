import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PageTitle } from './PageTitle'

describe('PageTitle', () => {
  it('renders a level-one heading with the title text', () => {
    render(<PageTitle>Widgets</PageTitle>)
    expect(screen.getByRole('heading', { level: 1, name: 'Widgets' })).toBeInTheDocument()
  })

  it('takes its size and weight from the stylesheet class, not inline styles', () => {
    render(<PageTitle>Widgets</PageTitle>)
    const h = screen.getByRole('heading', { level: 1 })
    expect(h).toHaveClass('page-title')
    expect(h.style.fontSize).toBe('')
    expect(h.style.fontWeight).toBe('')
  })

  it('accepts rich content such as a muted suffix', () => {
    render(<PageTitle>Acme <span>· acme-1</span></PageTitle>)
    expect(screen.getByRole('heading', { level: 1, name: /Acme\s+· acme-1/ })).toBeInTheDocument()
  })

  it('renders only one heading level-one per use', () => {
    render(<><PageTitle>One</PageTitle></>)
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })
})
