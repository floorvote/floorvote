import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { KebabButton } from './KebabButton'
import { OverflowMenu } from './OverflowMenu'

describe('KebabButton', () => {
  it('draws the vertical more_vert icon inside a flex-centered button', () => {
    render(<KebabButton aria-label="Options" />)
    const b = screen.getByRole('button', { name: 'Options' })
    expect(b.querySelector('.material-symbols-outlined')?.textContent).toBe('more_vert')
    expect(b.style.display).toBe('flex')
    expect(b.style.alignItems).toBe('center')
  })
  it('forwards its ref and props, and fires clicks', async () => {
    const ref = createRef<HTMLButtonElement>()
    const onClick = vi.fn()
    render(<KebabButton ref={ref} aria-label="Options" onClick={onClick} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Options' }))
    expect(ref.current).toBe(screen.getByRole('button', { name: 'Options' }))
    expect(onClick).toHaveBeenCalled()
  })
  it('is the button the bill page\'s OverflowMenu renders', () => {
    render(<OverflowMenu rows={[{ key: 'a', label: 'A', onSelect: () => {} }]} />)
    expect(screen.getByRole('button', { name: 'More actions' }).hasAttribute('data-kebab-button')).toBe(true)
  })
})
