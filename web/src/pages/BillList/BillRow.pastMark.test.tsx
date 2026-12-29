import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BillRow } from './BillRow'
import type { Bill } from './types'

// A past bill's session chip reads Past beside its year, in every sort (#1331).

const apiFetchMock = vi.fn()
vi.mock('../../lib/api', () => ({ apiFetch: (...args: unknown[]) => apiFetchMock(...args) }))
vi.mock('../../context/ConfigContext', () => ({
  useConfig: () => ({ config: null, multiState: false, loading: false }),
  useMultiState: () => false,
}))
vi.mock('../../context/DemoContext', () => ({ useDemo: () => ({ demoMode: false, demoLocked: false }) }))

function makeBill(over: Partial<Bill> = {}): Bill {
  return {
    id: 'b1', billNumber: 'HB 1', title: 'Test bill', state: 'RI', status: '2',
    session: '2026 Regular Session', sessionSlug: '2026', sessionId: 'ri26', yearStart: 2026, yearEnd: 2026,
    abstract: null, url: null, stateUrl: null, lastAction: null,
    lastActionDate: '2026-02-01', tenantSummary: null, tags: [], priority: null,
    matchType: null, isDraft: false, position: null, relevanceScore: null,
    aiProcessedAt: null, newMatchAt: null, triagedAt: null,
    voteCounts: { support: 0, oppose: 0, neutral: 0 }, myVote: null,
    commentCount: 0, hasNote: false, hasComment: false, updatedAt: '2026-02-01 10:00:00',
    customFieldValues: {},
    ...over,
  }
}

function renderRow(bill: Partial<Bill>) {
  return render(
    <MemoryRouter>
      <BillRow
        bill={makeBill(bill)} index={0} onTagClick={vi.fn()} isAdmin positionVocabulary={['Support']}
        onStatusClick={vi.fn()} onPriorityClick={vi.fn()} onPositionClick={vi.fn()} onRelevanceClick={vi.fn()}
        onPriorityChange={vi.fn()} onPositionChange={vi.fn()} onTriageDismiss={vi.fn()} onVote={undefined}
        filter={{ status: [], priority: [], position: [], year: [], minRelevance: 0, tag: [] }}
        sortedPaths={[]} isMultiState={false} isSelectionMode={false} isSelected={false} onToggleSelect={vi.fn()}
      />
    </MemoryRouter>,
  )
}


const PAST = () => screen.queryAllByText('Past')

describe('BillRow Past mark (#1331)', () => {
  it('marks a bill whose session is not current', () => {
    renderRow({ sessionCurrent: false })
    expect(PAST()).toHaveLength(1)
  })

  it('leaves a current bill, a draft, and a bill whose currentness is unknown unmarked', () => {
    // Control: the same row is marked when its session is past, so the unmarked cases below are not an empty page.
    const control = renderRow({ sessionCurrent: false })
    expect(PAST()).toHaveLength(1)
    control.unmount()
    for (const over of [
      { sessionCurrent: true },
      { sessionCurrent: false, isDraft: true },
      { sessionCurrent: null },
      { sessionCurrent: undefined },
    ] as Array<Partial<Bill>>) {
      const { unmount } = renderRow(over)
      expect(PAST()).toHaveLength(0)
      unmount()
    }
  })

  it('puts Past inside the session chip, beside the year', () => {
    renderRow({ sessionCurrent: false, yearStart: 2024, yearEnd: 2025 })
    const chip = screen.getByText('2024–25').closest('[data-session-chip]')
    expect(chip).not.toBeNull()
    expect(PAST()[0].closest('[data-session-chip]')).toBe(chip)
  })

  it('marks a companion group row by its lead bill', () => {
    const member = { id: 'b1', billNumber: 'HB 1', state: 'RI', status: '2', sessionSlug: '2026' }
    renderRow({ sessionCurrent: false, group: [member, { ...member, id: 'b2', billNumber: 'SB 2' }] })
    expect(PAST()).toHaveLength(1)
  })
})
