import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { color } from '../styles/tokens'
import { SentimentBars } from './SentimentBars'

describe('SentimentBars fill', () => {
  it('fills to a flat right edge and keeps the lighter track border', () => {
    render(<SentimentBars isAdmin={false} voteCounts={{ support: 3, oppose: 1, neutral: 0, total: 4 }} memberVotes={[]} />)
    const fills = screen.getAllByTestId('vote-bar-fill')
    expect(fills.length).toBeGreaterThan(0)
    for (const f of fills) expect(f.style.borderRadius).toBe('')
    const track = screen.getAllByTestId('vote-bar-track')[0]
    expect(track.style.border).toContain(color.borderDefault)
    expect(track.style.border).not.toContain(color.borderStrong)
  })
})
