import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BillRow } from './BillRow'
import type { Bill } from './types'

// A Bills list row passes its bill's flag to the priority control (#1209). The control's own behavior is tested in
// CompactPrioritySelect.test.tsx: this proves the row hands it the flag and the years.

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

// Priority renders twice, in the desktop column and in the mobile meta line.
const firstSelect = () => screen.getAllByRole('combobox', { name: /priority/i })[0]

let confirmMock: ReturnType<typeof vi.spyOn>
beforeEach(() => { apiFetchMock.mockReset(); apiFetchMock.mockResolvedValue({ priority: 'high' }); confirmMock = vi.spyOn(window, 'confirm').mockReturnValue(false) })
afterEach(() => confirmMock.mockRestore())

describe('BillRow priority warning (#1209)', () => {
  it('asks before setting a priority on a bill from a session that has ended', () => {
    renderRow({ sessionCurrent: false })
    fireEvent.change(firstSelect(), { target: { value: 'high' } })
    expect(confirmMock).toHaveBeenCalledWith('This bill is from the 2026 session, which has ended. Set its priority anyway?')
    expect(apiFetchMock).not.toHaveBeenCalled()
  })

  it('does not ask for a bill from a current session, or one whose session is not known', () => {
    for (const sessionCurrent of [true, null, undefined]) {
      confirmMock.mockClear()
      const { unmount } = renderRow({ sessionCurrent })
      fireEvent.change(firstSelect(), { target: { value: 'high' } })
      expect(confirmMock).not.toHaveBeenCalled()
      unmount()
    }
  })
})
