import { describe, it, expect } from 'vitest'
import { COMMENT_PREVIEW_MAX, formatBillUpdateDetail, groupEventsByBillAndDay, stripHtml, truncateWithEllipsis, type FeedEvent } from './feedUtils'

function ev(id: string, billId: string, createdAt: string): FeedEvent {
  return {
    id, type: 'priority_set', billId, billNumber: 'H 1', billSessionSlug: null,
    billState: null, billTitle: 't', billSummary: null, billPriority: 'high',
    billMatchType: 'keyword', userId: 'u', userName: 'U', userTitle: null,
    metadata: {}, createdAt,
  }
}

describe('groupEventsByBillAndDay mixed-format ordering', () => {
  it('orders a space-format 14:00 group above an ISO 09:00 group (same day)', () => {
    // Two different bills, same calendar day; group sort key is events[0].createdAt.
    const events: FeedEvent[] = [
      ev('a', 'bill-iso', '2026-06-06T09:00:00.000Z'),   // ISO, earlier
      ev('b', 'bill-space', '2026-06-06 14:00:00'),       // space, later
    ]
    const groups = groupEventsByBillAndDay(events)
    expect(groups.map((g) => g.billId)).toEqual(['bill-space', 'bill-iso'])
  })
})

describe('truncateWithEllipsis', () => {
  it('leaves a string at or under the cap untouched', () => {
    expect(truncateWithEllipsis('short', COMMENT_PREVIEW_MAX)).toBe('short')
    expect(truncateWithEllipsis('x'.repeat(COMMENT_PREVIEW_MAX), COMMENT_PREVIEW_MAX)).toBe('x'.repeat(COMMENT_PREVIEW_MAX))
  })
  it('marks a cut string with an ellipsis', () => {
    const out = truncateWithEllipsis('x'.repeat(COMMENT_PREVIEW_MAX + 5), COMMENT_PREVIEW_MAX)
    expect(out).toBe(`${'x'.repeat(COMMENT_PREVIEW_MAX)}…`)
  })
  it('drops the trailing space so the ellipsis sits against the last word', () => {
    expect(truncateWithEllipsis('ab cdef', 3)).toBe('ab…')
  })
})

describe('groupEventsByBillAndDay: the new-match flag', () => {
  it('carries a bill\'s untriaged-new-match flag onto its group', () => {
    const [g] = groupEventsByBillAndDay([{ ...ev('a', 'b1', '2026-06-06 09:00:00'), billNewMatch: true }])
    expect(g.billNewMatch).toBe(true)
  })

  it('reads an event with no flag as not a new match', () => {
    const [g] = groupEventsByBillAndDay([ev('a', 'b1', '2026-06-06 09:00:00')])
    expect(g.billNewMatch).toBe(false)
  })

  it('gives a companion group\'s card the flag of its events', () => {
    const [g] = groupEventsByBillAndDay([
      { ...ev('a', 'b1', '2026-06-06 09:00:00'), billGroupKey: 'b1', billNewMatch: true },
      { ...ev('b', 'b2', '2026-06-06 10:00:00'), billGroupKey: 'b1', billNewMatch: true },
    ])
    expect(g.billNewMatch).toBe(true)
  })
})

// A companion group's no-priority card (#921) is named by the group's lead bill,
// which GET /feed sends on the card's updates as groupLead (#945): the card's
// title, summary, and priority dropdown are the lead's, whichever member moved.
describe('groupEventsByBillAndDay: a no-priority card named by its group\'s lead', () => {
  const lead = { id: 'sb100', billNumber: 'SB 100', title: 'Act on SB 100', state: 'XX', sessionSlug: '2026', isDraft: false, groupKey: 'g', summary: 'The group\'s analysis.' }
  const update = (id: string, billId: string, billNumber: string, createdAt: string): FeedEvent => ({
    ...ev(id, billId, createdAt), billNumber, billTitle: `Act on ${billNumber}`, billSummary: null, billGroupKey: 'g', noPriorityCard: true, groupLead: lead,
  })

  it('names the card by the lead, its header listing the lead first and then the members that moved', () => {
    const [g] = groupEventsByBillAndDay([update('a', 'hb200', 'HB 200', '2026-06-06 10:00:00'), update('b', 'hb300', 'HB 300', '2026-06-06 09:00:00')])
    expect(g).toMatchObject({ billId: 'sb100', billNumber: 'SB 100', billTitle: 'Act on SB 100', billSummary: 'The group\'s analysis.', billState: 'XX', billSessionSlug: '2026', groupKey: 'g' })
    expect(g.bills!.map((b) => b.billId)).toEqual(['sb100', 'hb200', 'hb300'])
    expect(g.events.map((e) => e.id)).toEqual(['a', 'b'])
  })

  it('lists the lead once when it is the member that moved, with the group\'s analysis rather than its own', () => {
    const [g] = groupEventsByBillAndDay([{ ...update('a', 'sb100', 'SB 100', '2026-06-06 10:00:00'), billSummary: 'Its own, older analysis.' }])
    expect(g.billId).toBe('sb100')
    expect(g.billSummary).toBe('The group\'s analysis.')
    expect(g.bills!.map((b) => b.billId)).toEqual(['sb100'])
  })

  it('leaves a card with no lead named by its newest update\'s bill, as before', () => {
    const [g] = groupEventsByBillAndDay([{ ...ev('a', 'hb200', '2026-06-06 10:00:00'), billGroupKey: 'g' }])
    expect(g.billId).toBe('hb200')
    expect(g.bills!.map((b) => b.billId)).toEqual(['hb200'])
  })
})

// The one function that turns a comment's HTML into its one-line preview text.
describe('stripHtml (comment preview text)', () => {
  it('adds no space where an inline tag ends', () => {
    expect(stripHtml('<p>See <a href="https://example.org">the report</a>.</p>')).toBe('See the report.')
    expect(stripHtml('<p><strong>Fl</strong>oor <em>v</em>ote</p>')).toBe('Floor vote')
    expect(stripHtml('<p>Thanks <span data-type="mention" data-id="u1">@Sam Rivera</span>!</p>')).toBe('Thanks @Sam Rivera!')
  })
  it('keeps a space between list items and table cells', () => {
    expect(stripHtml('<ul><li><p>One</p></li><li><p>Two</p></li></ul>')).toBe('One Two')
    expect(stripHtml('<ol><li>One</li><li>Two</li></ol>')).toBe('One Two')
    expect(stripHtml('<blockquote>Quoted</blockquote>After')).toBe('Quoted After')
    expect(stripHtml('<h2>Title</h2>Body')).toBe('Title Body')
    expect(stripHtml('<td>A</td><td>B</td>')).toBe('A B')
  })
  it('keeps a space for <br> spelled <br/> or <BR />', () => {
    expect(stripHtml('one<br/>two<BR />three')).toBe('one two three')
  })
  it('keeps a space between paragraphs', () => {
    expect(stripHtml('<p>First point.</p><p>Second point.</p>')).toBe('First point. Second point.')
  })
  it('turns a <br> into a space', () => {
    expect(stripHtml('<p>First line<br>Second line<br/>Third line</p>')).toBe('First line Second line Third line')
  })
  it('collapses an empty paragraph between two into one space', () => {
    expect(stripHtml('<p>Above.</p><p></p><p>Below.</p>')).toBe('Above. Below.')
  })
  it('keeps a space between list items', () => {
    expect(stripHtml('<ul><li>Staffing</li><li>Training</li><li>Funding</li></ul>')).toBe('Staffing Training Funding')
  })
  it('reads a mention as the text around it does', () => {
    // The editor puts real spaces in the text on either side of a mention.
    const html = '<p>Thanks <span data-type="mention" data-id="u1" data-label="Pat">@Pat</span> for flagging.</p>'
    expect(stripHtml(html)).toBe('Thanks @Pat for flagging.')
  })
  it('turns &nbsp; and a literal non-breaking space into one ordinary space', () => {
    expect(stripHtml('<p>one&nbsp;&nbsp;two\u00a0\u00a0three</p>')).toBe('one two three')
  })
  it('collapses newlines and tabs between and inside tags', () => {
    expect(stripHtml('<p>one\n\n\ttwo</p>\n<p>three</p>')).toBe('one two three')
  })
  it('decodes &amp;, &lt;, &gt;, &quot;, and numeric entities', () => {
    expect(stripHtml('<p>R&amp;D &lt;draft&gt; &quot;quoted&quot; it&#39;s &#x2019;ok&#8217;</p>')).toBe('R&D <draft> "quoted" it\'s \u2019ok\u2019')
  })
  it('does not decode twice', () => {
    expect(stripHtml('<p>&amp;lt;b&amp;gt;</p>')).toBe('&lt;b&gt;')
  })
  it('keeps typed angle-bracket text as text, not as a tag', () => {
    expect(stripHtml('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')).toBe('<script>alert(1)</script>')
  })
  it('trims leading and trailing whitespace, including from empty tags', () => {
    expect(stripHtml(' \n<p> </p><p>  text  </p><p>&nbsp;</p> ')).toBe('text')
  })
  it('is empty for a body that is only a mention chip with no label, an image, or empty tags', () => {
    expect(stripHtml('<p><img src="https://example.com/a.png"></p>')).toBe('')
    expect(stripHtml('<p></p><p><br></p>')).toBe('')
    expect(stripHtml('')).toBe('')
  })
  it('keeps the label of a mention-only comment', () => {
    expect(stripHtml('<p><span data-type="mention" data-id="u1" data-label="Pat">@Pat</span></p>')).toBe('@Pat')
  })
})

describe('formatBillUpdateDetail: action lines name the chamber', () => {
  const action = (over: Record<string, unknown> = {}) =>
    ({ changeType: 'action_added', oldValue: null, newValue: 'Read first time', detail: '2026-02-20', ...over }) as Parameters<typeof formatBillUpdateDetail>[0]

  it.each([
    ['S', 'Senate'], ['upper', 'Senate'], ['H', 'House'], ['lower', 'House'],
    ['A', 'Assembly'], ['C', 'Council'], ['J', 'Joint'],
  ])('names the %s chamber %s', (code, name) => {
    expect(formatBillUpdateDetail(action({ chamber: code }))).toBe(`${name} action: Read first time`)
  })

  it('keeps today\'s wording for a record with no chamber', () => {
    expect(formatBillUpdateDetail(action())).toBe('Action: Read first time')
  })

  it('keeps today\'s wording for a record with an empty or null chamber', () => {
    expect(formatBillUpdateDetail(action({ chamber: '' }))).toBe('Action: Read first time')
    expect(formatBillUpdateDetail(action({ chamber: null }))).toBe('Action: Read first time')
  })

  it('keeps "New action" for a record with a chamber but no action text', () => {
    expect(formatBillUpdateDetail(action({ chamber: 'S', newValue: null }))).toBe('New action')
  })

  it('does not change other change types that carry a chamber', () => {
    expect(formatBillUpdateDetail(action({ changeType: 'status_change', oldValue: 'A', newValue: 'B', chamber: 'S' }))).toBe('Status: A → B')
  })
})
