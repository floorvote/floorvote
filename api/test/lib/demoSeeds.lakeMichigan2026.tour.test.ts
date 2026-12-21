import { describe, it, expect } from 'vitest'
import { LAKE_MICHIGAN_2026_03_SEED as seed } from '../../src/lib/demoSeeds/lakeMichigan2026'
import { LAKE_MICHIGAN_SEED as undated } from '../../src/lib/demoSeeds/lakeMichigan'
import { LM26_BILLS, LM26_COMPANION_BILLS } from '../../src/lib/demoSeeds/lakeMichigan2026/bills'
import { TOUR_ANCHORS } from '../../../shared/demoGuide'
import { billUrl } from '../../../shared/sessionSlug'
import { LEGISLATIVE_EVENT_TYPES } from '../../../shared/feedUtils'

// The dated seed's welcome line and demo tour (#1284). The wording is the maintainer's, from the
// ticket, so these assert it word for word.
const stripTags = (html: string) => html.replace(/<[^>]*>/g, '')

describe('lake-michigan-2026-03: the demo welcome and tour', () => {
  it('describes the organization for the welcome', () => {
    expect(seed.welcome).toEqual({ orgDescription: 'a coalition that tracks water-related bills in the states around Lake Michigan' })
  })

  it("closes the tour with the maintainer's copy and the two floorvote.org links (#1284)", () => {
    expect(seed.tourClosing).toEqual({
      heading: 'Now try it yourself.',
      body: 'Open a bill, leave a comment, or change a priority. The demo resets every few hours, so nothing you do here sticks.',
      button: 'Explore the Feed',
      learnMore: { label: 'Learn more about FloorVote', url: 'https://floorvote.org/' },
      contact: { label: 'Contact us to get started', url: 'https://floorvote.org/#contact' },
    })
  })

  it('has the five stops, in order, with the ticket\'s copy', () => {
    expect(seed.tour!.map(s => [s.anchor, s.heading, s.body])).toEqual([
      ['feed-card', "The Feed shows you at a glance what's happening with the bills you care about.",
        "You see what the legislature is doing, and what your team is saying about it. (These updates also get emailed to you in a daily or weekly digest.)"],
      ['bill-summary', 'Each bill gets summarized specifically for your team.',
        'FloorVote reads and summarizes the full text of every bill you track, highlighting the provisions that your team cares about most. Each bill also gets scored for team relevance and tagged with topics from a list your team chooses.'],
      ['bill-discussion', 'A dedicated area for your team to discuss specific bills.',
        "Comment with your thoughts on a bill. Tag a colleague, and they'll get notified. You can vote on the position you think the team should take; admins can set the position."],
      ['bills-list', 'Tens of thousands of bills, easy to sort, search, and filter.',
        "The Bills page has every bill in the sessions you're tracking. The bills you care about most rise to the top automatically."],
      ['calendar', 'Never miss a hearing.',
        'Hearings for the bills you follow go into a shared calendar that you can add to your own calendar app. You can also add custom team events, like coalition calls.'],
    ])
  })

  it('tells a visitor with a mouse to hover a claim, in the maintainer\'s words, and says nothing extra on touch', () => {
    expect(seed.tour![1].hoverNote).toBe('Hover your mouse over a claim in the summary and you can see that passage of the bill text exactly.')
    // A tap on a claim opens the bill text panel and scrolls the page away from the stop, so there is no touch sentence.
    for (const s of seed.tour!) expect(s.touchNote).toBeUndefined()
  })

  it('points stop 3 at the whole discussion area, not one comment', () => {
    expect(seed.tour![2].anchor).toBe('bill-discussion')
    expect(TOUR_ANCHORS).not.toContain('bill-comment-mention')
  })

  it('keeps WI AB131\'s thread to two comments, so the discussion fits one spotlight', () => {
    const ab131 = LM26_BILLS.find(b => b.billNumber === 'AB131')!.externalId
    const thread = seed.comments.filter(c => c.externalId === ab131)
    expect(thread.map(c => c.id)).toEqual(['lm26-c-wi-ab131-1', 'lm26-c-wi-ab131-2'])
    expect(thread.map(c => stripTags(c.content))).toEqual([
      "The Assembly passed this 93 to 0. I'm moving it to High priority and setting our position to Support.",
      "@Karen Waters Senate committee passed it 5 to 0. Full Senate is next. I'll update partners on today's coalition call.",
    ])
  })

  // Stop 3's activity log is the comments and these three lines, so the comments are not lost among field changes.
  it('keeps WI AB131\'s activity to three changes: Medium, Medium to High, and Support', () => {
    const ab131 = LM26_BILLS.find(b => b.billNumber === 'AB131')!.externalId
    expect(seed.teamFieldChanges.filter(c => c.externalId === ab131).map(c => [c.field, c.old, c.new])).toEqual([
      ['priority', null, 'medium'],
      ['priority', 'medium', 'high'],
      ['position', null, 'Support'],
    ])
  })

  it('still holds WI AB131\'s working group and fiscal impact, with no activity line for either', () => {
    const ab131 = LM26_BILLS.find(b => b.billNumber === 'AB131')!.externalId
    const values = seed.customFieldValues.filter(v => v.externalId === ab131).map(v => [v.fieldId, v.value])
    expect(values).toEqual(expect.arrayContaining([['lm-cf-2', 'Contaminants'], ['lm-cf-1', 'Significant (>$100K)']]))
  })

  it('still @-mentions Karen in Sofia\'s comment, with her notification and the feed card naming her', () => {
    const c = seed.comments.find(c => c.id === 'lm26-c-wi-ab131-2')!
    expect(c.content).toContain('data-type="mention" data-id="user:lm-user-ed"')
    const m = seed.mentions.filter(m => m.commentId === 'lm26-c-wi-ab131-2')
    expect(m.map(x => [x.userId, x.sourceType, x.sourceId])).toEqual([['lm-user-ed', 'user', 'lm-user-ed']])
    const event = seed.feedEvents.find(e => e.id === 'lm26-fe-c-wi-ab131-2')!
    expect(event.metadata).toMatchObject({ mentionedUserIds: ['lm-user-ed'] })
    expect((event.metadata as { preview: string }).preview).toMatch(/^@Karen Waters Senate committee/)
    expect(seed.feedEvents.some(e => e.id === 'lm26-fe-c-wi-ab131-8')).toBe(false)
  })

  it('spotlights nothing at the Bills page stop, which is about the whole page, and something at every other', () => {
    expect(seed.tour!.map(s => s.spotlight)).toEqual([undefined, undefined, undefined, false, undefined])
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
