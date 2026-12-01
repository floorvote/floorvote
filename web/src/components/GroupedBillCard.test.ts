import { describe, it, expect } from 'vitest'
import { userDetailLine } from '../lib/billCardModel'
import type { FeedEvent } from '../lib/feedUtils'

function makeEvent(overrides: Partial<FeedEvent>): FeedEvent {
  return {
    id: 'evt-1',
    type: 'comment_added',
    billId: 'bill-1',
    billNumber: 'HB 1',
    billSessionSlug: '2026',
    billState: 'RI',
    billTitle: 'Test Bill',
    billSummary: null,
    billPriority: null,
    billMatchType: null,
    userId: 'user-1',
    userName: 'Jane Doe',
    userTitle: null,
    metadata: {},
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

describe('userDetailLine', () => {
  it('wraps a comment preview in matched quotes', () => {
    const line = userDetailLine(makeEvent({
      type: 'comment_added',
      metadata: { preview: 'Hi, @everyone! I am testing the feature.' },
    }))
    expect(line).toBe('Jane Doe: "Hi, @everyone! I am testing the feature."')
  })

  // The stored preview is plain text (stripHtml ran when it was written), so the
  // quote shows it as is: text that looks like a tag is what the commenter typed.
  it('quotes the stored preview as plain text, without stripping it again', () => {
    const line = userDetailLine(makeEvent({
      type: 'comment_added',
      metadata: { preview: 'Use <b> for bold. First point. Second point.' },
    }))
    expect(line).toBe('Jane Doe: "Use <b> for bold. First point. Second point."')
  })
})
