import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { Section } from './Section'

describe('Section', () => {
  it('renders a level-two heading and its children', () => {
    render(<Section title="Per-state status"><p>body text</p></Section>)
    expect(screen.getByRole('heading', { level: 2, name: 'Per-state status' })).toBeInTheDocument()
    expect(screen.getByText('body text')).toBeInTheDocument()
  })

  it('is a labelled region named by its title', () => {
    render(<Section title="Recent syncs"><p>inside</p></Section>)
    const region = screen.getByRole('region', { name: 'Recent syncs' })
    expect(within(region).getByText('inside')).toBeInTheDocument()
  })

  it('wraps children in the shared card by default', () => {
    render(<Section title="T"><p>inside</p></Section>)
    expect(screen.getByText('inside').closest('.section-card')).not.toBeNull()
  })

  it('can drop the card for content that brings its own layout', () => {
    render(<Section title="T" bare><p>inside</p></Section>)
    expect(screen.getByText('inside').closest('.section-card')).toBeNull()
  })

  it('shows a caption between the title and the content when given one', () => {
    render(<Section title="T" caption="Read the Status column."><p>inside</p></Section>)
    expect(screen.getByText('Read the Status column.')).toBeInTheDocument()
  })

  it('shows no caption element when none is given', () => {
    render(<Section title="T"><p>inside</p></Section>)
    expect(screen.getByRole('heading', { level: 2, name: 'T' })).toBeInTheDocument()
    expect(document.querySelector('.section-caption')).toBeNull()
  })

  it('accepts a control as the title and keeps it inside the heading', () => {
    render(<Section title={<button>Sine die (2)</button>}><p>inside</p></Section>)
    const h = screen.getByRole('heading', { level: 2 })
    expect(within(h).getByRole('button', { name: 'Sine die (2)' })).toBeInTheDocument()
  })

  it('shows actions beside the title, outside the heading', () => {
    render(<Section title="Engagement" actions={<button>Refresh now</button>}><p>inside</p></Section>)
    const h = screen.getByRole('heading', { level: 2, name: 'Engagement' })
    expect(within(h).queryByRole('button')).toBeNull()
    expect(screen.getByRole('button', { name: 'Refresh now' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Engagement' })).toContainElement(screen.getByRole('button', { name: 'Refresh now' }))
  })
})
