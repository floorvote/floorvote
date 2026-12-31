import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { groupEventsByBillAndDay, filterPriorityEvents, formatBillUpdateDetail, stripHtml, commentPreviewText, commentReplyContext, shortenReplyQuotes, commentQuotingContext, commentContextPhrase } from './feedUtils'
import type { FeedEvent, GroupedBillEvents } from './feedUtils'

// Day bucketing/labeling is timezone-sensitive by design — it must read in the
// viewer's local time, not UTC. Pin a negative-offset zone so these assertions
// are deterministic regardless of the CI runner's TZ. (Node re-reads
// process.env.TZ at runtime.)
const originalTz = process.env.TZ
beforeAll(() => { process.env.TZ = 'America/New_York' })
afterAll(() => { process.env.TZ = originalTz })

function makeEvent(overrides: Partial<FeedEvent> & { billId: string | null; createdAt: string }): FeedEvent {
  return {
    id: overrides.id ?? `evt-${Math.random()}`,
    type: overrides.type ?? 'bill_added',
    billId: overrides.billId,
    billNumber: overrides.billNumber ?? (overrides.billId === null ? '' : 'HB 1'),
    billSessionSlug: overrides.billSessionSlug ?? (overrides.billId === null ? null : '2026'),
    billState: overrides.billState ?? (overrides.billId === null ? null : 'RI'),
    billTitle: overrides.billTitle ?? (overrides.billId === null ? '' : 'Test Bill'),
    billSummary: overrides.billSummary ?? null,
    billPriority: overrides.billPriority ?? null,
    billMatchType: overrides.billMatchType ?? null,
    billIsDraft: overrides.billIsDraft,
    billGroupKey: overrides.billGroupKey,
    userId: overrides.userId ?? 'user-1',
    userName: overrides.userName ?? 'Alice',
    userTitle: overrides.userTitle ?? null,
    metadata: overrides.metadata ?? {},
    createdAt: overrides.createdAt,
  }
}

// ── groupEventsByBillAndDay ──────────────────────────────────────────────────

describe('groupEventsByBillAndDay', () => {
  it('groups same bill+day into one group', () => {
    const events = [
      makeEvent({ billId: 'b1', createdAt: '2026-04-20T10:00:00Z' }),
      makeEvent({ billId: 'b1', createdAt: '2026-04-20T14:00:00Z' }),
    ]
    const groups = groupEventsByBillAndDay(events)
    expect(groups).toHaveLength(1)
    expect(groups[0].events).toHaveLength(2)
    expect(groups[0].billId).toBe('b1')
    expect(groups[0].date).toBe('2026-04-20')
  })

  it('separates different bills on the same day', () => {
    const events = [
      makeEvent({ billId: 'b1', billNumber: 'HB 1', createdAt: '2026-04-20T10:00:00Z' }),
      makeEvent({ billId: 'b2', billNumber: 'HB 2', createdAt: '2026-04-20T11:00:00Z' }),
    ]
    const groups = groupEventsByBillAndDay(events)
    expect(groups).toHaveLength(2)
    const billIds = groups.map(g => g.billId)
    expect(billIds).toContain('b1')
    expect(billIds).toContain('b2')
  })

  it('separates same bill on different days', () => {
    const events = [
      makeEvent({ billId: 'b1', createdAt: '2026-04-20T10:00:00Z' }),
      makeEvent({ billId: 'b1', createdAt: '2026-04-21T10:00:00Z' }),
    ]
    const groups = groupEventsByBillAndDay(events)
    expect(groups).toHaveLength(2)
    const dates = groups.map(g => g.date)
    expect(dates).toContain('2026-04-20')
    expect(dates).toContain('2026-04-21')
  })

  it('sorts most-recent first', () => {
    const events = [
      makeEvent({ billId: 'b1', createdAt: '2026-04-20T10:00:00Z' }),
      makeEvent({ billId: 'b2', createdAt: '2026-04-22T10:00:00Z' }),
      makeEvent({ billId: 'b3', createdAt: '2026-04-21T10:00:00Z' }),
    ]
    const groups = groupEventsByBillAndDay(events)
    expect(groups[0].billId).toBe('b2')
    expect(groups[1].billId).toBe('b3')
    expect(groups[2].billId).toBe('b1')
  })

  it('returns empty array for empty input', () => {
    expect(groupEventsByBillAndDay([])).toHaveLength(0)
  })

  it('carries billMatchType from the first event into the group', () => {
    const events = [
      makeEvent({ billId: 'b1', billMatchType: 'keyword', createdAt: '2026-04-20T10:00:00Z' }),
      makeEvent({ billId: 'b1', billMatchType: 'keyword', createdAt: '2026-04-20T11:00:00Z' }),
    ]
    const groups = groupEventsByBillAndDay(events)
    expect(groups[0].billMatchType).toBe('keyword')
  })

  it('buckets an instant by the viewer local day, not its UTC date', () => {
    // 2026-06-08 00:30:00 UTC == 2026-06-07 20:30 EDT — still June 7 locally.
    // Naive .slice(0,10) of the UTC string would mis-bucket it to June 8.
    const events = [makeEvent({ billId: 'b1', createdAt: '2026-06-08 00:30:00' })]
    const groups = groupEventsByBillAndDay(events)
    expect(groups[0].date).toBe('2026-06-07')
  })
})

// A bill-less event (a bulk edit) belongs to no bill, so it can't share a group
// with anything: each one is its own group, rendered as its own activity row.
describe('groupEventsByBillAndDay with bill-less events', () => {
  const billless = (id: string, createdAt: string) =>
    makeEvent({ id, billId: null, type: 'priority_set', createdAt, metadata: { priority: 'high', count: 11, billIds: ['b1'] } })

  it('gives each bill-less event its own group, never merging two on the same day', () => {
    const groups = groupEventsByBillAndDay([
      billless('e1', '2026-04-20T10:00:00Z'),
      billless('e2', '2026-04-20T11:00:00Z'),
    ])
    expect(groups).toHaveLength(2)
    expect(groups.every((g) => g.billId === null && g.events.length === 1)).toBe(true)
    expect(new Set(groups.map((g) => g.key)).size).toBe(2)
  })

  it('orders them among per-bill groups by time, and keeps per-bill grouping intact', () => {
    const groups = groupEventsByBillAndDay([
      makeEvent({ id: 'a1', billId: 'b1', createdAt: '2026-04-20T09:00:00Z' }),
      billless('bulk', '2026-04-20T10:00:00Z'),
      makeEvent({ id: 'a2', billId: 'b1', createdAt: '2026-04-20T08:00:00Z' }),
      makeEvent({ id: 'c1', billId: 'b2', createdAt: '2026-04-20T11:00:00Z' }),
    ])
    expect(groups.map((g) => g.events.map((e) => e.id))).toEqual([['c1'], ['bulk'], ['a1', 'a2']])
  })

  it('does not merge a bill-less event into a bill whose id it names', () => {
    const groups = groupEventsByBillAndDay([
      makeEvent({ id: 'a1', billId: 'b1', createdAt: '2026-04-20T09:00:00Z' }),
      billless('bulk', '2026-04-20T10:00:00Z'),
    ])
    expect(groups.find((g) => g.billId === 'b1')!.events.map((e) => e.id)).toEqual(['a1'])
  })
})

// ── filterPriorityEvents ──────────────────────────────────────────────────────

describe('filterPriorityEvents', () => {
  function makeGroup(overrides: { billPriority: string | null; billMatchType?: 'keyword' | 'manual' | null; events: FeedEvent[] }): GroupedBillEvents {
    return {
      key: 'bill-1::2026-04-20',
      billId: 'bill-1',
      billNumber: 'S1234',
      billSessionSlug: '2026',
      billState: 'RI',
      billTitle: 'Test Bill',
      billSummary: null,
      billPriority: overrides.billPriority,
      billMatchType: overrides.billMatchType ?? null,
      events: overrides.events,
      date: '2026-04-20',
    }
  }

  it('keeps all events for priority bills', () => {
    const group = makeGroup({
      billPriority: 'high',
      events: [
        makeEvent({ billId: 'b1', type: 'bill_updated', createdAt: '2026-04-20T10:00:00Z' }),
        makeEvent({ billId: 'b1', type: 'priority_set', createdAt: '2026-04-20T09:00:00Z' }),
      ],
    })
    const result = filterPriorityEvents([group])
    expect(result).toHaveLength(1)
    expect(result[0].events).toHaveLength(2)
  })

  it('keeps a priority bill whose only event is a hearing change', () => {
    const group = makeGroup({
      billPriority: 'medium',
      events: [makeEvent({ billId: 'b1', type: 'hearing_changed', createdAt: '2026-04-20T10:00:00Z' })],
    })
    expect(filterPriorityEvents([group])).toHaveLength(1)
  })

  it('keeps all same-day events (incl. bill_updated and hearing_changed) when a non-priority bill has engagement that day', () => {
    const group = makeGroup({
      billPriority: null,
      events: [
        makeEvent({ billId: 'b1', type: 'bill_updated', createdAt: '2026-04-20T11:00:00Z' }),
        makeEvent({ billId: 'b1', type: 'hearing_changed', createdAt: '2026-04-20T10:30:00Z' }),
        makeEvent({ billId: 'b1', type: 'comment_added', createdAt: '2026-04-20T09:00:00Z' }),
      ],
    })
    const result = filterPriorityEvents([group])
    expect(result).toHaveLength(1)
    expect(result[0].events).toHaveLength(3)
  })

  it('surfaces a non-priority group whose engagement is a vote or position', () => {
    const voteGroup = makeGroup({
      billPriority: null,
      events: [makeEvent({ billId: 'b1', type: 'vote_milestone', createdAt: '2026-04-20T10:00:00Z' })],
    })
    const positionGroup = makeGroup({
      billPriority: null,
      events: [makeEvent({ billId: 'b1', type: 'position_set', createdAt: '2026-04-20T10:00:00Z' })],
    })
    expect(filterPriorityEvents([voteGroup])).toHaveLength(1)
    expect(filterPriorityEvents([positionGroup])).toHaveLength(1)
  })

  it('removes a non-priority group whose only event is bill_updated', () => {
    const group = makeGroup({
      billPriority: null,
      events: [makeEvent({ billId: 'b1', type: 'bill_updated', createdAt: '2026-04-20T10:00:00Z' })],
    })
    expect(filterPriorityEvents([group])).toHaveLength(0)
  })

  it('removes a non-priority group whose only events are hearing changes (the SB1414 leak)', () => {
    const group = makeGroup({
      billPriority: null,
      events: [
        makeEvent({ billId: 'b1', type: 'hearing_changed', createdAt: '2026-04-20T10:00:00Z' }),
        makeEvent({ billId: 'b1', type: 'hearing_added', createdAt: '2026-04-20T09:00:00Z' }),
      ],
    })
    expect(filterPriorityEvents([group])).toHaveLength(0)
  })

  it('handles empty input', () => {
    expect(filterPriorityEvents([])).toHaveLength(0)
  })

  // #921: the day's no-priority updates row resolved to this one bill, so the
  // server sent its updates, marked, to be drawn as its card.
  it('keeps a non-priority group of updates the server marked as the day\'s lone card', () => {
    const group = makeGroup({
      billPriority: null,
      events: [
        { ...makeEvent({ billId: 'b1', type: 'bill_updated', createdAt: '2026-04-20T10:00:00Z' }), noPriorityCard: true },
        { ...makeEvent({ billId: 'b1', type: 'hearing_added', createdAt: '2026-04-20T09:00:00Z' }), noPriorityCard: true },
      ] as FeedEvent[],
    })
    expect(filterPriorityEvents([group])).toEqual([group])
  })

  it('still removes a non-priority group of updates marked as no card', () => {
    const group = makeGroup({
      billPriority: null,
      events: [{ ...makeEvent({ billId: 'b1', type: 'bill_updated', createdAt: '2026-04-20T10:00:00Z' }), noPriorityCard: false }] as FeedEvent[],
    })
    expect(filterPriorityEvents([group])).toHaveLength(0)
  })
})

describe('the filter with bill-less events', () => {
  const group = (type: FeedEvent['type']) => groupEventsByBillAndDay([
    makeEvent({ billId: null, type, createdAt: '2026-04-20T10:00:00Z' }),
  ])

  it('keeps a bill-less engagement event and drops a bill-less passive one', () => {
    expect(filterPriorityEvents(group('priority_set'))).toHaveLength(1)
    expect(filterPriorityEvents(group('bill_matched'))).toHaveLength(0)
  })
})

// ── formatBillUpdateDetail ───────────────────────────────────────────────────

describe('formatBillUpdateDetail', () => {
  it('formats status_change with old and new values', () => {
    expect(formatBillUpdateDetail({ changeType: 'status_change', oldValue: 'Introduced', newValue: 'Enrolled', detail: null }))
      .toBe('Status: Introduced → Enrolled')
  })

  it('formats action_added using newValue', () => {
    expect(formatBillUpdateDetail({ changeType: 'action_added', oldValue: null, newValue: 'Referred to Senate Judiciary', detail: '2026-04-20' }))
      .toBe('Action: Referred to Senate Judiciary')
  })

  it('formats action_added without newValue', () => {
    expect(formatBillUpdateDetail({ changeType: 'action_added', oldValue: null, newValue: null, detail: null }))
      .toBe('New action')
  })

  it('formats text_added using detail as type name', () => {
    expect(formatBillUpdateDetail({ changeType: 'text_added', oldValue: null, newValue: '12345', detail: 'Enrolled' }))
      .toBe('New text: Enrolled')
  })

  it('formats text_added without detail', () => {
    expect(formatBillUpdateDetail({ changeType: 'text_added', oldValue: null, newValue: '12345', detail: null }))
      .toBe('New text version')
  })

  it('formats amendment_added with detail', () => {
    expect(formatBillUpdateDetail({ changeType: 'amendment_added', oldValue: null, newValue: '99', detail: 'Senate Amendment 1' }))
      .toBe('Amendment added: Senate Amendment 1')
  })

  it('formats amendment_added without detail', () => {
    expect(formatBillUpdateDetail({ changeType: 'amendment_added', oldValue: null, newValue: '99', detail: null }))
      .toBe('Amendment added')
  })

  it('formats supplement_added with detail', () => {
    expect(formatBillUpdateDetail({ changeType: 'supplement_added', oldValue: null, newValue: '55', detail: 'Fiscal Note' }))
      .toBe('Document added: Fiscal Note')
  })

  it('formats sponsor_added', () => {
    expect(formatBillUpdateDetail({ changeType: 'sponsor_added', oldValue: null, newValue: 'Sen. Jane Smith (D)', detail: null }))
      .toBe('Sponsor added: Sen. Jane Smith (D)')
  })

  it('formats sponsor_removed', () => {
    expect(formatBillUpdateDetail({ changeType: 'sponsor_removed', oldValue: 'Sen. Tom Jones (R)', newValue: null, detail: null }))
      .toBe('Sponsor removed: Sen. Tom Jones (R)')
  })

  it('formats vote_added using detail', () => {
    expect(formatBillUpdateDetail({ changeType: 'vote_added', oldValue: null, newValue: '123', detail: 'Yea 35 Nay 5' }))
      .toBe('Vote: Yea 35 Nay 5')
  })

  it('formats vote_added without detail', () => {
    expect(formatBillUpdateDetail({ changeType: 'vote_added', oldValue: null, newValue: '123', detail: null }))
      .toBe('Vote recorded')
  })

  it('formats title_changed', () => {
    expect(formatBillUpdateDetail({ changeType: 'title_changed', oldValue: 'Old Title', newValue: 'New Title', detail: null }))
      .toBe('Title updated')
  })

  it('formats description_changed', () => {
    expect(formatBillUpdateDetail({ changeType: 'description_changed', oldValue: 'a', newValue: 'b', detail: null }))
      .toBe('Description updated')
  })

  it('falls back to "Bill updated" for unknown changeType', () => {
    expect(formatBillUpdateDetail({ changeType: 'unknown_xyz', oldValue: null, newValue: null, detail: null }))
      .toBe('Bill updated')
  })
})

// ── stripHtml ─────────────────────────────────────────────────────────────────

describe('stripHtml', () => {
  it('removes simple tags', () => {
    expect(stripHtml('<p>Hello world</p>')).toBe('Hello world')
  })

  it('removes nested tags', () => {
    expect(stripHtml('<ul><li>Sets the maximum award</li><li>Other item</li></ul>'))
      .toBe('Sets the maximum award Other item')
  })

  it('collapses whitespace runs to a single space', () => {
    expect(stripHtml('foo   <br/>   bar')).toBe('foo bar')
  })

  it('trims leading and trailing whitespace', () => {
    expect(stripHtml('  <em>hello</em>  ')).toBe('hello')
  })

  it('leaves plain text unchanged', () => {
    expect(stripHtml('plain text here')).toBe('plain text here')
  })

  it('returns empty string for empty input', () => {
    expect(stripHtml('')).toBe('')
  })

  it('handles self-closing tags', () => {
    expect(stripHtml('line one<br/>line two')).toBe('line one line two')
  })

  it('strips tags with attributes', () => {
    expect(stripHtml('<a href="https://example.com">link text</a>')).toBe('link text')
  })
})

// ── companion groups (#381) ─────────────────────────────────────────────────
//
// A companion group is one policy: the feed shows one card per group per day,
// whichever member an event is on. The API tags each event with the group key
// of its bill (null for a bill in no group).

describe('groupEventsByBillAndDay: companion groups', () => {
  const house = (createdAt: string, over: Partial<FeedEvent> = {}) =>
    makeEvent({ billId: 'h1', billNumber: 'H 101', billGroupKey: 'h1', createdAt, ...over })
  const senate = (createdAt: string, over: Partial<FeedEvent> = {}) =>
    makeEvent({ billId: 's1', billNumber: 'S 202', billGroupKey: 'h1', createdAt, ...over })

  it('rolls both members\' same-day events into one card keyed by the group', () => {
    const groups = groupEventsByBillAndDay([
      senate('2026-04-20T14:00:00Z', { id: 'e3' }),
      house('2026-04-20T12:00:00Z', { id: 'e2' }),
      senate('2026-04-20T10:00:00Z', { id: 'e1' }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('group:h1::2026-04-20')
    expect(groups[0].groupKey).toBe('h1')
    expect(groups[0].events.map(e => e.id)).toEqual(['e3', 'e2', 'e1'])
  })

  it('lists the bills in the card, the newest event\'s bill first, each once', () => {
    const [g] = groupEventsByBillAndDay([
      senate('2026-04-20T14:00:00Z'), house('2026-04-20T12:00:00Z'), senate('2026-04-20T10:00:00Z'),
    ])
    expect(g.bills!.map(b => b.billNumber)).toEqual(['S 202', 'H 101'])
    expect(g.billNumber).toBe('S 202')
    expect(g.bills![0]).toMatchObject({ billId: 's1', billState: 'RI', billSessionSlug: '2026', billIsDraft: false })
  })

  it('makes one card per group per day', () => {
    const groups = groupEventsByBillAndDay([
      house('2026-04-21T10:00:00Z'), senate('2026-04-21T11:00:00Z'),
      house('2026-04-20T10:00:00Z'), senate('2026-04-20T11:00:00Z'),
    ])
    expect(groups.map(g => g.date)).toEqual(['2026-04-21', '2026-04-20'])
    expect(groups.every(g => g.events.length === 2)).toBe(true)
  })

  it('keeps two groups apart on the same day', () => {
    const groups = groupEventsByBillAndDay([
      house('2026-04-20T10:00:00Z'), senate('2026-04-20T11:00:00Z'),
      makeEvent({ billId: 'k1', billNumber: 'H 601', billGroupKey: 'k1', createdAt: '2026-04-20T12:00:00Z' }),
      makeEvent({ billId: 'k2', billNumber: 'S 602', billGroupKey: 'k1', createdAt: '2026-04-20T13:00:00Z' }),
    ])
    expect(groups.map(g => g.groupKey).sort()).toEqual(['h1', 'k1'])
  })

  it('still makes a group card when only one member had events', () => {
    const [g] = groupEventsByBillAndDay([senate('2026-04-20T10:00:00Z')])
    expect(g.groupKey).toBe('h1')
    expect(g.bills!.map(b => b.billNumber)).toEqual(['S 202'])
  })

  it('flags a draft member in the card\'s bills', () => {
    const [g] = groupEventsByBillAndDay([
      senate('2026-04-20T11:00:00Z', { billIsDraft: true }), house('2026-04-20T10:00:00Z'),
    ])
    expect(g.bills!.find(b => b.billNumber === 'S 202')!.billIsDraft).toBe(true)
    expect(g.bills!.find(b => b.billNumber === 'H 101')!.billIsDraft).toBe(false)
  })

  it('leaves a bill in no group exactly as it was: keyed by the bill, no group, no bills list', () => {
    const [g] = groupEventsByBillAndDay([
      makeEvent({ billId: 'b9', billNumber: 'HB 9', createdAt: '2026-04-20T10:00:00Z' }),
      makeEvent({ billId: 'b9', billNumber: 'HB 9', billGroupKey: null, createdAt: '2026-04-20T11:00:00Z' }),
    ])
    expect(g.key).toBe('b9::2026-04-20')
    expect(g.groupKey).toBeNull()
    expect(g.bills).toBeUndefined()
  })

  it('keeps a group apart from an ungrouped bill whose id happens to equal the group key', () => {
    const groups = groupEventsByBillAndDay([
      house('2026-04-20T10:00:00Z'),
      makeEvent({ billId: 'h1', billNumber: 'H 101', billGroupKey: null, createdAt: '2026-04-20T11:00:00Z' }),
    ])
    // Same member id, one tagged and one not (the group changed between two reads): one card each, never a crash.
    expect(groups).toHaveLength(2)
  })

  it('sorts cards across groups and bills by their newest event', () => {
    // The feed serves events newest first.
    const groups = groupEventsByBillAndDay([
      senate('2026-04-20T13:00:00Z'), house('2026-04-20T10:00:00Z'),
      makeEvent({ billId: 'b9', billNumber: 'HB 9', createdAt: '2026-04-20T09:00:00Z' }),
    ])
    expect(groups.map(g => g.billNumber)).toEqual(['S 202', 'HB 9'])
  })
})

// ── commentPreviewText (#1346) ──────────────────────────────────────────────
//
// A reply quote is a blockquote with data-comment-id whose first paragraph is the
// quoted author's mention pill. Previews skip it and say whom the comment answers.

const pill = (name: string) => `<p><span data-type="mention" data-id="user:u-${name.length}" data-label="${name}">@${name}</span></p>`
const replyQuote = (name: string | null, text: string, id = 'c1') =>
  `<blockquote data-comment-id="${id}">${name ? pill(name) : ''}<p>${text}</p></blockquote>`

describe('commentPreviewText', () => {
  it('leaves a plain comment as stripHtml reads it', () => {
    expect(commentPreviewText('<p>Hello &amp; welcome</p>')).toBe('Hello & welcome')
  })

  it('skips a reply quote and names its author before the new text', () => {
    const html = `${replyQuote('Sofia Marino', 'Ten days is plenty.')}<p>Thirty days is safer.</p>`
    expect(commentPreviewText(html)).toBe('Thirty days is safer.')
  })

  it('names two authors with "and"', () => {
    const html = `${replyQuote('Sofia Marino', 'One.', 'c1')}${replyQuote('Karen Waters', 'Two.', 'c2')}<p>I agree with both.</p>`
    expect(commentPreviewText(html)).toBe('I agree with both.')
  })

  it('names three authors with an Oxford comma', () => {
    const html = `${replyQuote('Ann Lee', 'a', 'c1')}${replyQuote('Bo Chen', 'b', 'c2')}${replyQuote('Cy Diaz', 'c', 'c3')}<p>Thanks all.</p>`
    expect(commentPreviewText(html)).toBe('Thanks all.')
  })

  it('names four authors in a list with an Oxford comma', () => {
    const html = ['Ann Lee', 'Bo Chen', 'Cy Diaz', 'Di Ng'].map((n, i) => replyQuote(n, 'x', `c${i}`)).join('') + '<p>Hi.</p>'
    expect(commentPreviewText(html)).toBe('Hi.')
  })

  it('names an author once when two quotes are by the same author', () => {
    const html = `${replyQuote('Sofia Marino', 'One.', 'c1')}${replyQuote('Sofia Marino', 'Two.', 'c2')}<p>Fair point.</p>`
    expect(commentPreviewText(html)).toBe('Fair point.')
  })

  it('skips a quote whose mention pill was deleted, with no "Replying to"', () => {
    const html = `${replyQuote(null, 'Ten days is plenty.')}<p>Thirty days is safer.</p>`
    expect(commentPreviewText(html)).toBe('Thirty days is safer.')
  })

  it('names only the authors that have a pill when one pill was deleted', () => {
    const html = `${replyQuote('Sofia Marino', 'One.', 'c1')}${replyQuote(null, 'Two.', 'c2')}<p>Both fair.</p>`
    expect(commentPreviewText(html)).toBe('Both fair.')
  })

  it('falls back to the quote text, without the author name, when the comment is only a quote', () => {
    expect(commentPreviewText(replyQuote('Sofia Marino', 'Ten days is plenty.'))).toBe('Ten days is plenty.')
  })

  it('falls back to every quote text when the comment is only quotes', () => {
    const html = `${replyQuote('Sofia Marino', 'One.', 'c1')}${replyQuote('Karen Waters', 'Two.', 'c2')}`
    expect(commentPreviewText(html)).toBe('One. Two.')
  })

  it('falls back to the quote text when its pill was deleted and nothing else is there', () => {
    expect(commentPreviewText(replyQuote(null, 'Ten days is plenty.'))).toBe('Ten days is plenty.')
  })

  it('is never empty for a quote holding only a pill', () => {
    expect(commentPreviewText(`<blockquote data-comment-id="c1">${pill('Sofia Marino')}</blockquote>`)).toBe('@Sofia Marino')
  })

  it('keeps a typed blockquote (no data-comment-id) in the preview', () => {
    expect(commentPreviewText('<blockquote><p>Section 4 is unclear.</p></blockquote><p>Agreed.</p>')).toBe('Section 4 is unclear. Agreed.')
  })

  it('keeps a typed blockquote while skipping a reply quote beside it', () => {
    const html = `${replyQuote('Sofia Marino', 'Hidden.')}<blockquote><p>Typed.</p></blockquote><p>Mine.</p>`
    expect(commentPreviewText(html)).toBe('Typed. Mine.')
  })

  it('skips the whole reply quote when a typed blockquote is nested inside it', () => {
    const html = `<blockquote data-comment-id="c1">${pill('Sofia Marino')}<blockquote><p>Inner.</p></blockquote><p>Outer.</p></blockquote><p>Mine.</p>`
    expect(commentPreviewText(html)).toBe('Mine.')
  })

  it('keeps a mention in the new text', () => {
    const html = `${replyQuote('Sofia Marino', 'x')}<p>Thanks <span data-type="mention" data-id="user:u9" data-label="Jo">@Jo</span>.</p>`
    expect(commentPreviewText(html)).toBe('Thanks @Jo.')
  })

  it('decodes entities in the author name and keeps it as text, not markup', () => {
    const html = `<blockquote data-comment-id="c1"><p><span data-type="mention" data-id="user:u1" data-label="R&amp;D &lt;b&gt;Lee">@R&amp;D</span></p><p>x</p></blockquote><p>Yes.</p>`
    expect(commentPreviewText(html)).toBe('Yes.')
  })

  it('handles an unterminated reply quote without throwing', () => {
    expect(commentPreviewText(`<p>Before.</p><blockquote data-comment-id="c1">${pill('Sofia Marino')}<p>cut off`)).toBe('Before.')
  })
})

describe('commentReplyContext', () => {
  it('names whom the quotes answer, without a lead-in', () => {
    expect(commentReplyContext(`${replyQuote('Sofia Marino', 'x')}<p>Mine.</p>`)).toBe('Sofia Marino')
  })
  it('names two authors with "and"', () => {
    expect(commentReplyContext(`${replyQuote('Sofia Marino', 'x', 'c1')}${replyQuote('Karen Waters', 'y', 'c2')}`)).toBe('Sofia Marino and Karen Waters')
  })
  it('names three with an Oxford comma, and four', () => {
    const q = (names: string[]) => names.map((n, i) => replyQuote(n, 'x', `c${i}`)).join('')
    expect(commentReplyContext(q(['Ann Lee', 'Bo Chen', 'Cy Diaz']))).toBe('Ann Lee, Bo Chen, and Cy Diaz')
    expect(commentReplyContext(q(['Ann Lee', 'Bo Chen', 'Cy Diaz', 'Di Ng']))).toBe('Ann Lee, Bo Chen, Cy Diaz, and Di Ng')
  })
  it('names a twice-quoted author once', () => {
    expect(commentReplyContext(`${replyQuote('Sofia Marino', 'x', 'c1')}${replyQuote('Sofia Marino', 'y', 'c2')}`)).toBe('Sofia Marino')
  })
  it('is null with no quote, a typed blockquote, or no header pill', () => {
    expect(commentReplyContext('<p>Hi.</p>')).toBeNull()
    expect(commentReplyContext('<blockquote><p>Typed.</p></blockquote>')).toBeNull()
    expect(commentReplyContext(replyQuote(null, 'x'))).toBeNull()
  })
  it('names only the pilled authors when one pill was deleted', () => {
    expect(commentReplyContext(`${replyQuote('Sofia Marino', 'x', 'c1')}${replyQuote(null, 'y', 'c2')}`)).toBe('Sofia Marino')
  })
  it('does not take a mention inside the quoted words for the author', () => {
    const html = '<blockquote data-comment-id="c1"><p>I agree with <span data-type="mention" data-id="user:u7" data-label="Karen Waters">@Karen Waters</span> here.</p></blockquote><p>Mine.</p>'
    expect(commentReplyContext(html)).toBeNull()
    expect(commentPreviewText(html)).toBe('Mine.')
  })
  it('does not take a mention in the second paragraph for the author', () => {
    const html = `<blockquote data-comment-id="c1"><p>Opening line.</p>${pill('Karen Waters')}</blockquote><p>Mine.</p>`
    expect(commentReplyContext(html)).toBeNull()
  })
  it('adds no context, and no duplicate text, for a reply quote nested in a reply quote', () => {
    const inner = `<blockquote data-comment-id="c2">${pill('Karen Waters')}<p>Inner words.</p></blockquote>`
    const outer = `<blockquote data-comment-id="c1">${pill('Sofia Marino')}${inner}<p>Outer words.</p></blockquote>`
    expect(commentReplyContext(`${outer}<p>Mine.</p>`)).toBe('Sofia Marino')
    expect(commentPreviewText(outer)).toBe('@Karen Waters Inner words. Outer words.')
  })
})

describe('shortenReplyQuotes', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i + 1}`).join(' ')
  const quoteBody = (html: string) => html.match(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/)![1]

  it('cuts a long quote to ten words ending with an ellipsis', () => {
    const out = shortenReplyQuotes(replyQuote('Sofia Marino', words(25)))
    expect(stripHtml(quoteBody(out))).toBe(`@Sofia Marino ${words(10)}…`)
  })

  it('leaves a quote of ten words or fewer without an ellipsis', () => {
    const out = shortenReplyQuotes(replyQuote('Sofia Marino', words(10)))
    expect(stripHtml(quoteBody(out))).toBe(`@Sofia Marino ${words(10)}`)
  })

  it('cuts eleven words', () => {
    const out = shortenReplyQuotes(replyQuote('Sofia Marino', words(11)))
    expect(stripHtml(quoteBody(out))).toBe(`@Sofia Marino ${words(10)}…`)
  })

  it('keeps the pill and the data-comment-id', () => {
    const out = shortenReplyQuotes(replyQuote('Sofia Marino', words(25), 'c-9'))
    expect(out).toContain('data-comment-id="c-9"')
    expect(out).toContain('data-label="Sofia Marino"')
  })

  it('collapses a multi-paragraph quote to one line', () => {
    const out = shortenReplyQuotes(`<blockquote data-comment-id="c1">${pill('Sofia Marino')}<p>First point here.</p><p>Second point here.</p></blockquote>`)
    expect(quoteBody(out).match(/<p>/g)!.length).toBe(2)
    expect(stripHtml(quoteBody(out))).toBe('@Sofia Marino First point here. Second point here.')
  })

  it('keeps a mention inside the quoted words in place when the header pill was deleted', () => {
    const html = '<blockquote data-comment-id="c1"><p>I agree with <span data-type="mention" data-id="user:u7" data-label="Karen Waters">@Karen Waters</span> here.</p></blockquote>'
    const out = shortenReplyQuotes(html)
    expect(stripHtml(quoteBody(out))).toBe('I agree with @Karen Waters here.')
    expect(quoteBody(out).match(/<p>/g)).toHaveLength(1)
  })

  it('cuts a reply quote nested in a reply quote with its outer quote, once', () => {
    const inner = `<blockquote data-comment-id="c2">${pill('Karen Waters')}<p>Inner words.</p></blockquote>`
    const out = shortenReplyQuotes(`<blockquote data-comment-id="c1">${pill('Sofia Marino')}${inner}<p>Outer.</p></blockquote>`)
    expect(out.match(/<blockquote/g)).toHaveLength(1)
    expect(stripHtml(out)).toBe('@Sofia Marino @Karen Waters Inner words. Outer.')
  })

  it('leaves new text and typed blockquotes untouched', () => {
    const typed = `<blockquote><p>${words(25)}</p></blockquote>`
    const html = `${typed}<p>${words(25)}</p>`
    expect(shortenReplyQuotes(html)).toBe(html)
  })

  it('cuts each quote on its own', () => {
    const out = shortenReplyQuotes(`${replyQuote('Ann Lee', words(20), 'c1')}${replyQuote('Bo Chen', words(3), 'c2')}<p>Mine.</p>`)
    expect(stripHtml(out)).toBe(`@Ann Lee ${words(10)}… @Bo Chen ${words(3)} Mine.`)
  })

  it('escapes what it cuts: no markup survives from quote text', () => {
    const out = shortenReplyQuotes(`<blockquote data-comment-id="c1"><p>${'&lt;script&gt;alert(1)&lt;/script&gt; '.repeat(8)}</p></blockquote>`)
    expect(out).not.toContain('<script')
    expect(out).toContain('&lt;script&gt;')
  })
})

// ── Bill quotes in previews (#1347) ─────────────────────────────────────────

const billQuote = (bill: string, text: string, docId = '9001') =>
  `<blockquote data-doc-id="${docId}" data-start="10" data-end="80" data-bill="${bill}" data-version="Introduced"><p>${bill}, Introduced</p><p>${text}</p></blockquote>`

describe('commentPreviewText, bill quotes', () => {
  it('leaves out a bill quote and keeps the new text', () => {
    expect(commentPreviewText(`${billQuote('HB 204', 'Each county shall have a drop box.')}<p>This worries me.</p>`)).toBe('This worries me.')
  })

  it('reads a comment that is only a bill quote as the quoted passage, without its label', () => {
    expect(commentPreviewText(billQuote('HB 204', 'Each county shall have a drop box.'))).toBe('Each county shall have a drop box.')
  })

  it('leaves out both a reply quote and a bill quote', () => {
    const html = `${replyQuote('Sofia Marino', 'Ten days is plenty.')}${billQuote('HB 204', 'Each county shall have a drop box.')}<p>Read section 2.</p>`
    expect(commentPreviewText(html)).toBe('Read section 2.')
  })

  it('treats a blockquote whose bill attributes were dropped as the member\'s own words', () => {
    expect(commentPreviewText('<blockquote><p>HB 204, Introduced</p><p>Typed.</p></blockquote><p>Mine.</p>')).toBe('HB 204, Introduced Typed. Mine.')
  })
})

describe('commentQuotingContext', () => {
  it('names the bill a bill quote is from', () => {
    expect(commentQuotingContext(`${billQuote('HB 204', 'x')}<p>Mine.</p>`)).toBe('HB 204')
  })

  it('names each bill once, joined with "and"', () => {
    expect(commentQuotingContext(`${billQuote('HB 204', 'x')}${billQuote('HB 204', 'y', '9002')}${billQuote('SB 12', 'z', '9003')}`)).toBe('HB 204 and SB 12')
  })

  it('is null for a comment with no bill quote, or only a reply quote', () => {
    expect(commentQuotingContext('<p>Hi.</p>')).toBeNull()
    expect(commentQuotingContext(`${replyQuote('Sofia Marino', 'x')}<p>Mine.</p>`)).toBeNull()
  })

  it('takes no context from a bill quote inside a reply quote, which is the quoted comment\'s', () => {
    const html = `<blockquote data-comment-id="c1">${pill('Sofia Marino')}${billQuote('HB 204', 'x')}<p>Hers.</p></blockquote><p>Mine.</p>`
    expect(commentQuotingContext(html)).toBeNull()
    expect(commentReplyContext(html)).toBe('Sofia Marino')
    expect(commentPreviewText(html)).toBe('Mine.')
  })

  it('does not name a bill quote as someone the comment replies to', () => {
    expect(commentReplyContext(`${billQuote('HB 204', 'x')}<p>Mine.</p>`)).toBeNull()
  })

  it('decodes the bill label as text', () => {
    expect(commentQuotingContext('<blockquote data-doc-id="9" data-start="1" data-end="2" data-bill="H.B. 5-A"><p>x</p></blockquote>')).toBe('H.B. 5-A')
  })
})

describe('commentContextPhrase', () => {
  it('says whom a comment replies to and which bill it quotes, together', () => {
    expect(commentContextPhrase({ replyingTo: 'Sofia Marino', quoting: 'HB 204' })).toBe('replying to Sofia Marino and quoting HB 204')
  })

  it('says either alone', () => {
    expect(commentContextPhrase({ replyingTo: 'Sofia Marino', quoting: null })).toBe('replying to Sofia Marino')
    expect(commentContextPhrase({ replyingTo: null, quoting: 'HB 204' })).toBe('quoting HB 204')
  })

  it('is null with neither', () => {
    expect(commentContextPhrase({ replyingTo: null, quoting: null })).toBeNull()
    expect(commentContextPhrase({ replyingTo: '', quoting: '' })).toBeNull()
  })
})

describe('shortenReplyQuotes, bill quotes', () => {
  it('leaves a bill quote whole: only reply quotes are cut', () => {
    const quote = billQuote('HB 204', Array.from({ length: 30 }, (_, i) => `w${i}`).join(' '))
    expect(shortenReplyQuotes(`${quote}<p>Mine.</p>`)).toBe(`${quote}<p>Mine.</p>`)
  })
})
