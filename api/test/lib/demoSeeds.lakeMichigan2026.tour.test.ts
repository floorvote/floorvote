import { describe, it, expect } from 'vitest'
import { LAKE_MICHIGAN_2026_03_SEED as seed } from '../../src/lib/demoSeeds/lakeMichigan2026'
import { LAKE_MICHIGAN_SEED as undated } from '../../src/lib/demoSeeds/lakeMichigan'
import { LM26_BILLS, LM26_COMPANION_BILLS } from '../../src/lib/demoSeeds/lakeMichigan2026/bills'
import { TOUR_ANCHORS } from '../../../shared/demoGuide'
import { billUrl } from '../../../shared/sessionSlug'
import { LEGISLATIVE_EVENT_TYPES } from '../../../shared/feedUtils'

// The dated seed's welcome line and demo tour (#1284). The wording is the maintainer's, from the
// ticket, so these assert it word for word.
describe('lake-michigan-2026-03: the demo welcome and tour', () => {
  it('describes the organization for the welcome', () => {
    expect(seed.welcome).toEqual({ orgDescription: 'a coalition that tracks water-related bills in the states around Lake Michigan' })
  })

  it('has the five stops, in order, with the ticket\'s copy', () => {
    expect(seed.tour!.map(s => [s.anchor, s.heading, s.body])).toEqual([
      ['feed-card', "The Feed shows you at a glance what's happening with the bills you care about.",
        "You see what the legislature is doing, and what your team is saying about it. (These updates also get emailed to you in a daily or weekly digest.)"],
      ['bill-summary', 'Each bill gets summarized specifically for your team.',
        'FloorVote reads and summarizes the full text of every bill you track, highlighting the provisions that your team cares about most. Each bill also gets scored for team relevance and tagged.'],
      ['bill-comment-mention', 'A dedicated area for your team to discuss specific bills.',
        "Comment with your thoughts on a bill. @-mention a colleague, and they'll get notified. You can vote on the position you think the team should take; admins can set the position and priority level."],
      ['bills-list', 'You can find thousands more bills over here.',
        "The Bills page has every single bill in the legislative sessions you're tracking. The bills you care most about are right at the top."],
      ['calendar', 'Never miss a hearing.',
        'Hearings for the bills you follow land here, and you can subscribe from your own calendar app. You can also add custom team events, like coalition calls.'],
    ])
  })

  it('tells a visitor with a mouse to hover a claim, in the maintainer\'s words, and says nothing extra on touch', () => {
    expect(seed.tour![1].hoverNote).toBe('Hover your mouse over a claim in the summary and you can see that passage of the bill text exactly.')
    // A tap on a claim opens the bill text panel and scrolls the page away from the stop, so there is no touch sentence.
    for (const s of seed.tour!) expect(s.touchNote).toBeUndefined()
  })

  it('points stop 3 at the comment with an @-mention: Sofia\'s on the demo date, opening with Karen', () => {
    const c = seed.comments.find(c => c.id === 'lm26-c-wi-ab131-8')!
    expect(c.content).toBe('<p><span data-type="mention" data-id="user:lm-user-ed" data-label="Karen Waters">@Karen Waters</span> the Senate committee recommended concurrence, 5 to 0. I will take it to the coalition call.</p>')
  })

  it('notifies Karen of that mention, and the feed card names her', () => {
    const m = seed.mentions.filter(m => m.commentId === 'lm26-c-wi-ab131-8')
    expect(m.map(x => [x.userId, x.sourceType, x.sourceId])).toEqual([['lm-user-ed', 'user', 'lm-user-ed']])
    const event = seed.feedEvents.find(e => e.id === 'lm26-fe-c-wi-ab131-8')!
    expect(event.metadata).toMatchObject({ mentionedUserIds: ['lm-user-ed'] })
    expect((event.metadata as { preview: string }).preview).toMatch(/^@Karen Waters the Senate committee/)
  })

  it('names only anchors the app knows', () => {
    for (const s of seed.tour!) expect(TOUR_ANCHORS).toContain(s.anchor)
  })

  it('sends the stops to the feed, the bill, the bill, the Bills page, and the calendar', () => {
    expect(seed.tour!.map(s => s.path)).toEqual(['/', expect.stringMatching(/^\/WI\//), expect.stringMatching(/^\/WI\//), '/bills', '/calendar'])
    expect(seed.tour![1].path).toBe(seed.tour![2].path)
  })

  it('shows the bill the feed opens on: the newest card on the demo date', () => {
    const groupOf = new Map(LM26_COMPANION_BILLS.map(c => [c.externalId, c.companionOf]))
    const stamp = (e: { daysAgo: number; minutesLater?: number }) => -e.daysAgo * 1440 + (e.minutesLater ?? 0)
    const newest = [...seed.feedEvents].sort((a, b) => stamp(b) - stamp(a))[0]
    const topBill = LM26_BILLS.find(b => b.externalId === (groupOf.get(newest.externalId!) ?? newest.externalId))!
    // central names the session "2025-2026 Regular Session", which slugs to "2025-2026".
    expect(seed.tour![1].path).toBe(billUrl({ state: topBill.jurisdiction, session: '2025-2026 Regular Session', billNumber: topBill.billNumber }))
    expect(LEGISLATIVE_EVENT_TYPES.length).toBeGreaterThan(0)
  })

  it('is on a dated seed only: the undated seed has neither field', () => {
    expect(undated.welcome).toBeUndefined()
    expect(undated.tour).toBeUndefined()
  })
})
