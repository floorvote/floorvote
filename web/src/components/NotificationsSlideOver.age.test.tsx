/**
 * NotificationsSlideOver: the age on each row follows the shared relative-time
 * rule, relative through six days and a plain date after that.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { NotificationsSlideOver } from './NotificationsSlideOver'
import { NotificationsProvider } from '../context/NotificationsContext'

vi.mock('../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false, settled: true, demoResetAt: 'epoch-1' }),
}))

const NOW = new Date(2026, 2, 6, 12, 0, 0)

const row = (id: string, authorName: string, createdAt: string) => ({
  kind: 'mention', id, commentId: `c-${id}`, billId: 'b1',
  billNumber: 'SB123', billTitle: 'A test bill', billState: 'NJ', billIsDraft: false,
  sessionSlug: 'session-1', authorId: 'u1', authorName, authorTitle: null,
  commentPreview: 'preview', commentHtml: '<p>Please review.</p>',
  sourceType: 'user', sourceLabel: null, createdAt, isUnread: false,
})

vi.mock('../lib/api', () => ({
  apiFetch: vi.fn(async (path: string) => {
    if (path === '/notifications') {
      const now = new Date(2026, 2, 6, 12, 0, 0).getTime()
      const ago = (ms: number) => new Date(now - ms).toISOString()
      return {
        unreadCount: 0,
        notifications: [
          row('n1', 'Fresh Author', ago(20_000)),
          row('n2', 'Hours Author', ago(5 * 3_600_000)),
          row('n3', 'Six Author', ago(6 * 86_400_000)),
          row('n4', 'Old Author', ago(114 * 86_400_000)),
          row('n5', 'Last Year Author', new Date(2025, 9, 14, 12).toISOString()),
        ],
      }
    }
    if (path === '/roles') return []
    return {}
  }),
}))

describe('NotificationsSlideOver row age', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
  afterEach(() => vi.useRealTimers())

  it('reads like relativeTime: relative through six days, a plain date after', async () => {
    render(
      <MemoryRouter>
        <NotificationsProvider>
          <NotificationsSlideOver onClose={() => {}} />
        </NotificationsProvider>
      </MemoryRouter>,
    )
    await screen.findByText('Last Year Author')
    const text = document.body.textContent ?? ''
    expect(text).toContain('Just now')
    expect(text).toContain('5h ago')
    expect(text).toContain('6d ago')
    expect(text).toContain('Nov 12, 2025')
    expect(text).toContain('Oct 14, 2025')
    expect(text).not.toContain('114d ago')
    expect(screen.getByText('Nov 12, 2025')).toHaveAttribute('title', 'November 12, 2025 at 12:00 PM')
  })
})
