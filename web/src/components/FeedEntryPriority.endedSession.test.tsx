import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FeedEntryPriority } from './FeedEntryPriority'
import type { FeedListEntry } from './FeedBillList'

// A no-priority row's entry passes its lead bill's flag to the priority control (#1209).

const apiFetchMock = vi.fn()
vi.mock('../lib/api', () => ({ apiFetch: (...args: unknown[]) => apiFetchMock(...args) }))

const entry = (lead: object): FeedListEntry => ({
  key: 'b1', bills: [{ id: 'b1', billNumber: 'HB 1', title: 'Act', state: 'RI', sessionSlug: '2026', isDraft: false, ...lead }],
})

let confirmMock: ReturnType<typeof vi.spyOn>
beforeEach(() => { apiFetchMock.mockReset(); apiFetchMock.mockResolvedValue({ priority: 'high' }); confirmMock = vi.spyOn(window, 'confirm').mockReturnValue(false) })
afterEach(() => confirmMock.mockRestore())

const pick = () => fireEvent.change(screen.getByRole('combobox'), { target: { value: 'high' } })

describe('FeedEntryPriority warning (#1209)', () => {
  it('asks when the lead bill is from a session that has ended', () => {
    render(<FeedEntryPriority entry={entry({ sessionCurrent: false, yearStart: 2025, yearEnd: 2026 })} isAdmin onPrioritized={vi.fn()} onDismissed={vi.fn()} />)
    pick()
    expect(confirmMock).toHaveBeenCalledWith('This bill is from the 2025–2026 session, which has ended. Set its priority anyway?')
    expect(apiFetchMock).not.toHaveBeenCalled()
  })

  it('does not ask for a current session or an unknown one', () => {
    for (const sessionCurrent of [true, null]) {
      const { unmount } = render(<FeedEntryPriority entry={entry({ sessionCurrent, yearStart: 2026, yearEnd: 2026 })} isAdmin onPrioritized={vi.fn()} onDismissed={vi.fn()} />)
      pick()
      expect(confirmMock).not.toHaveBeenCalled()
      unmount()
    }
  })
})
