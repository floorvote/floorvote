import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { BillTextChip } from './BillTextChip'

describe('BillTextChip', () => {
  it.each(['1969-12-31', '0000-00-00', null])('keeps the version label without a placeholder date (%s)', date => {
    render(<BillTextChip type="Chaptered" date={date} />)
    expect(screen.getByRole('button')).toHaveTextContent(/^Chaptered$/)
  })

  it('keeps a real document date', () => {
    render(<BillTextChip type="Chaptered" date="2025-05-07" />)
    expect(screen.getByRole('button')).toHaveTextContent('2025-05-07')
  })
})
