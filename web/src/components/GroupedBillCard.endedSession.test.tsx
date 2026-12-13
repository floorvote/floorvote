import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ConfigContext, type AppConfig } from '../context/ConfigContext'
import { GroupedBillCard } from './GroupedBillCard'
import { groupEventsByBillAndDay, type FeedEvent } from '../lib/feedUtils'

// A feed card passes its bill's flag to the priority control (#1209): from the event's bill, or from a companion
// group's lead, which names the card. The control's own behavior is tested in CompactPrioritySelect.test.tsx.

const apiFetchMock = vi.fn()
vi.mock('../lib/api', () => ({ apiFetch: (...args: unknown[]) => apiFetchMock(...args) }))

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

let confirmMock: ReturnType<typeof vi.spyOn>
beforeEach(() => { apiFetchMock.mockReset(); apiFetchMock.mockResolvedValue({ priority: 'high' }); confirmMock = vi.spyOn(window, 'confirm').mockReturnValue(false) })
afterEach(() => confirmMock.mockRestore())

const pick = () => fireEvent.change(screen.getByRole('combobox', { name: /priority/i }), { target: { value: 'high' } })

describe('GroupedBillCard priority warning (#1209)', () => {
  it('asks for a bill from a session that has ended', () => {
    renderCard([ev({ billSessionCurrent: false, billYearStart: 2026, billYearEnd: 2026 })])
    pick()
    expect(confirmMock).toHaveBeenCalledWith('This bill is from the 2026 session, which has ended. Set its priority anyway?')
    expect(apiFetchMock).not.toHaveBeenCalled()
  })

  it('does not ask for a current session or an unknown one', () => {
    renderCard([ev({ billSessionCurrent: true, billYearStart: 2026, billYearEnd: 2026 })])
    pick()
    expect(confirmMock).not.toHaveBeenCalled()
  })

  it('reads a companion group card\'s flag from its lead, which names the card', () => {
    const lead = { id: 'h0', billNumber: 'H 100', title: 'Lead', state: 'RI', sessionSlug: '2025rs', isDraft: false, groupKey: 'h0', summary: null, sessionCurrent: false, yearStart: 2025, yearEnd: 2025 }
    // The member that moved is in a current session, and the lead, whose priority the card sets, is not.
    renderCard([ev({ billGroupKey: 'h0', groupLead: lead, billSessionCurrent: true, billYearStart: 2026, billYearEnd: 2026 })])
    pick()
    expect(confirmMock).toHaveBeenCalledWith('This bill is from the 2025 session, which has ended. Set its priority anyway?')
  })
})
