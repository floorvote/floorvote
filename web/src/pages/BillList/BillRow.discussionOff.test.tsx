import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BillRow } from './BillRow'
import type { Bill } from './types'

const apiFetchMock = vi.fn()
vi.mock('../../lib/api', () => ({ apiFetch: (...args: unknown[]) => apiFetchMock(...args) }))

vi.mock('../../context/ConfigContext', () => ({
  useConfig: () => ({ config: null, multiState: false, loading: false }),
  useMultiState: () => false,
}))
const discussion = vi.hoisted(() => ({ on: true }))
vi.mock('../../hooks/useDiscussionOn', () => ({ useDiscussionOn: () => discussion.on }))
vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false }),
}))

function makeBill(over: Partial<Bill> = {}): Bill {
  return {
    id: 'b1', billNumber: 'HB 1', title: 'Test bill', state: 'RI', status: '2',
    session: '2025-2026', sessionSlug: '2025-2026', sessionId: null, yearStart: 2025, yearEnd: 2026,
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

function renderRow(isAdmin: boolean, bill: Partial<Bill> = {}) {
  const onPriorityChange = vi.fn()
  const onTriageDismiss = vi.fn()
  const onPriorityClick = vi.fn()
  const utils = render(
    <MemoryRouter>
      <BillRow
        bill={makeBill(bill)}
        index={0}
        onTagClick={vi.fn()}
        isAdmin={isAdmin}
        positionVocabulary={['Support', 'Oppose']}
        onStatusClick={vi.fn()}
        onPriorityClick={onPriorityClick}
        onPositionClick={vi.fn()}
        onRelevanceClick={vi.fn()}
        onPriorityChange={onPriorityChange}
        onPositionChange={vi.fn()}
        onTriageDismiss={onTriageDismiss}
        onVote={undefined}
        filter={{ status: [], priority: [], position: [], year: [], minRelevance: 0, tag: [] }}
        sortedPaths={[]}
        isMultiState={false}
        isSelectionMode={false}
        isSelected={false}
        onToggleSelect={isAdmin ? vi.fn() : undefined}
      />
    </MemoryRouter>,
  )
  return { ...utils, onPriorityChange, onTriageDismiss, onPriorityClick }
}

// The operator's DISCUSSION_FEATURES = "off" (#1172) takes the Member votes bars out of each row.
describe('BillRow with comments and member votes off', () => {
  it('shows no Member votes bars', () => {
    discussion.on = false
    renderRow(false, { voteCounts: { support: 2, oppose: 0, neutral: 0 } })
    expect(screen.queryByText('Member votes')).toBeNull()
  })

  it('shows them while on', () => {
    discussion.on = true
    renderRow(false, { voteCounts: { support: 2, oppose: 0, neutral: 0 } })
    expect(screen.getByText('Member votes')).toBeInTheDocument()
  })
})
