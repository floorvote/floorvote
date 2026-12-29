import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ConfigContext, type AppConfig } from '../context/ConfigContext'
import { GroupedBillCard } from './GroupedBillCard'
import { groupEventsByBillAndDay, type FeedEvent } from '../lib/feedUtils'

// A feed card is marked Past by the rule of its lead bill (#1331): the event's bill, or a companion group's lead.

vi.mock('../lib/api', () => ({ apiFetch: vi.fn() }))

function ev(over: Partial<FeedEvent> = {}): FeedEvent {
  return {
    id: 'e', type: 'comment_added', billId: 'h1', billNumber: 'H 101', billSessionSlug: '2026rs', billState: 'RI',
    billTitle: 'Mail Ballot Processing', billSummary: null, billPriority: null, billMatchType: 'keyword', billGroupKey: null,
    billNewMatch: false, userId: 'u', userName: 'Ada', userTitle: null, metadata: { preview: 'hi' }, createdAt: '2026-01-01T10:00:00Z', ...over,
  }
}

function renderCard(events: FeedEvent[]) {
  const group = groupEventsByBillAndDay(events)[0]
  const value = { config: { states: ['RI'] } as AppConfig, multiState: false, loading: false }
  return render(
    <MemoryRouter>
      <ConfigContext.Provider value={value}>
        <GroupedBillCard group={group} isAdmin onPriorityChange={vi.fn()} onTriageDismiss={vi.fn()} />
      </ConfigContext.Provider>
    </MemoryRouter>,
  )
}


const PAST = () => screen.queryAllByText('Past')

describe('GroupedBillCard Past mark (#1331)', () => {
  it('marks a card whose bill is from a past session', () => {
    renderCard([ev({ billSessionCurrent: false, billYearStart: 2025, billYearEnd: 2025 })])
    expect(PAST()).toHaveLength(1)
  })

  it('leaves a current bill, a draft, and an unknown session unmarked', () => {
    // Control: the same card is marked when its session is past, so the unmarked cases below are not an empty page.
    const control = renderCard([ev({ billSessionCurrent: false })])
    expect(PAST()).toHaveLength(1)
    control.unmount()
    for (const over of [
      { billSessionCurrent: true },
      { billSessionCurrent: false, billIsDraft: true },
      { billSessionCurrent: null },
      {},
    ] as Array<Partial<FeedEvent>>) {
      const { unmount } = renderCard([ev(over)])
      expect(PAST()).toHaveLength(0)
      unmount()
    }
  })

  it('marks a companion group card by its lead, not by the member that moved', () => {
    const lead = { id: 'h0', billNumber: 'H 100', title: 'Lead', state: 'RI', sessionSlug: '2025rs', isDraft: false, groupKey: 'h0', summary: null, sessionCurrent: false, yearStart: 2025, yearEnd: 2025 }
    const { unmount } = renderCard([ev({ billGroupKey: 'h0', groupLead: lead, billSessionCurrent: true })])
    expect(PAST()).toHaveLength(1)
    unmount()
    renderCard([ev({ billGroupKey: 'h0', groupLead: { ...lead, sessionCurrent: true }, billSessionCurrent: false })])
    expect(PAST()).toHaveLength(0)
  })
})
