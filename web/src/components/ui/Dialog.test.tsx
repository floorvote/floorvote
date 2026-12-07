import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { Dialog } from './Dialog'
import { axe } from '../../test/axe'

function mount(extra?: Partial<React.ComponentProps<typeof Dialog>>) {
  const root = document.createElement('div'); root.id = 'root'; document.body.appendChild(root)
  const onClose = vi.fn()
  render(
    <Dialog onClose={onClose} labelledBy="t" {...extra}>
      <h2 id="t">Send feedback</h2>
      <input aria-label="message" />
    </Dialog>,
    { container: root },
  )
  return { onClose, root }
}

describe('Dialog', () => {
  it('renders role=dialog, aria-modal, and an accessible name', () => {
    mount()
    const d = screen.getByRole('dialog')
    expect(d.getAttribute('aria-modal')).toBe('true')
    expect(d.getAttribute('aria-labelledby')).toBe('t')
  })

  it('has no aria-describedby unless given describedBy', () => {
    mount()
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-describedby')
  })

  it('points aria-describedby at describedBy and puts cardClassName on the card', () => {
    mount({ describedBy: 't', cardClassName: 'tall-card' })
    const d = screen.getByRole('dialog')
    expect(d).toHaveAttribute('aria-describedby', 't')
    expect(d).toHaveClass('tall-card')
  })

  it('centers the card by default', () => {
    mount()
    const backdrop = screen.getByTestId('dialog-backdrop')
    expect(backdrop.style.alignItems).toBe('center')
    expect(backdrop.style.padding).toBe('')
  })

  it('docks the card to the bottom edge with align="bottom"', () => {
    mount({ align: 'bottom' })
    expect(screen.getByTestId('dialog-backdrop').style.alignItems).toBe('flex-end')
    expect(screen.getByTestId('dialog-backdrop').style.justifyContent).toBe('center')
  })

  it('moves focus inside on open', () => {
    mount()
    expect(document.activeElement).toBe(screen.getByLabelText('message'))
  })

  it('closes on Escape', () => {
    const { onClose } = mount()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on backdrop click by default, not on card click', () => {
    const { onClose } = mount()
    fireEvent.click(screen.getByTestId('dialog-backdrop'))
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('dialog'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('has no axe violations when given an accessible name', async () => {
    // Dialog portals to document.body, so the rendered tree is under the
    // backdrop node, not `root` (which stays empty). Scan the actual subtree —
    // otherwise the assertion is vacuous and would pass even for a broken dialog.
    mount()
    expect(await axe(screen.getByTestId('dialog-backdrop'))).toHaveNoViolations()
  })
})
