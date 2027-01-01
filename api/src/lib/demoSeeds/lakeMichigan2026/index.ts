import { truncateWithEllipsis, COMMENT_PREVIEW_MAX, commentPreviewText, commentReplyContext, commentQuotingContext } from '../../../../../shared/feedUtils'
import { parseHandle } from '../../../../../shared/billHandle'
import type { DemoSeed, DemoSeedFeedEvent } from '../types'
import { viewQuery } from '../viewQuery'
import { LM_ORG } from '../lakeMichigan/org'
import { LM_CUSTOM_FIELDS, LM_ROLES, LM_USER_ROLES } from '../lakeMichigan/roster'
import { LM26_USERS } from './roster'
import {
  LM26_BILL_UPDATED_EVENTS,
  LM26_CALENDAR_EVENTS,
  LM26_CUSTOM_FIELD_VALUES,
  LM26_ENGAGEMENT_EVENTS,
  LM26_POSITIONS,
  LM26_PRIORITIES,
  LM26_TEAM_FIELD_CHANGES,
} from './bills'
import { LM26_COMMENTS, LM26_MENTIONS, LM26_NOTES, LM26_REACTIONS, LM26_VOTES } from './discussion'
import { LAKE_MICHIGAN_2026_03_DATE } from './dates'
import type { DemoTourClosing, DemoTourStop } from '../../../../../shared/demoGuide'

export { LAKE_MICHIGAN_2026_03_DATE }

/** One comment_added event per comment, with the preview derived so it cannot drift from its comment. */
const commentEvents: DemoSeedFeedEvent[] = LM26_COMMENTS.map((c) => {
  const mentioned = LM26_MENTIONS.filter(m => m.commentId === c.id).map(m => m.userId)
  // As the live routes write it: the preview is the comment's own words, and whom it answers rides beside it.
  const replyingTo = commentReplyContext(c.content)
  const quoting = commentQuotingContext(c.content)
  return {
    id: `lm26-fe-c-${c.id.replace(/^lm26-c-/, '')}`,
    type: 'comment_added' as const,
    externalId: c.externalId,
    userId: c.userId,
    metadata: {
      commentId: c.id,
      preview: truncateWithEllipsis(commentPreviewText(c.content), COMMENT_PREVIEW_MAX),
      ...(replyingTo ? { replyingTo } : {}),
      ...(quoting ? { quoting } : {}),
      ...(mentioned.length ? { mentionedUserIds: mentioned } : {}),
    },
    daysAgo: c.daysAgo,
    ...(c.minutesLater !== undefined ? { minutesLater: c.minutesLater } : {}),
  }
})

/** A milestone once a bill draws four member votes, dated to the newest of them. */
const voteMilestones: DemoSeedFeedEvent[] = Object.entries(
  LM26_VOTES.reduce<Record<string, typeof LM26_VOTES>>((acc, v) => {
    (acc[v.externalId] ??= []).push(v)
    return acc
  }, {}),
)
  .filter(([, vs]) => vs.length >= 4)
  .map(([externalId, vs]) => {
    const newest = vs.reduce((a, b) => (a.daysAgo <= b.daysAgo ? a : b))
    return {
      id: `lm26-fe-v-${parseHandle(externalId)}`,
      type: 'vote_milestone' as const,
      externalId,
      userId: newest.userId,
      metadata: { message: `${vs.length} members have voted on this bill` },
      daysAgo: newest.daysAgo,
    }
  })

/**
 * The page of the bill the feed opens on, WI AB131: the newest card on the demo date, with a real
 * committee action that morning and the team's comment on it. Central names Wisconsin's session
 * "2025-2026 Regular Session", which slugs to "2025-2026" (a test builds this path from the seed's
 * data to keep it honest).
 */
const TOUR_BILL_PATH = '/WI/2025-2026/AB131'

/** The demo tour (#1284), in the maintainer's words. Stops 1 to 3 are about the bill the feed opens on. */
const LM26_TOUR: DemoTourStop[] = [
  {
    anchor: 'feed-card', path: '/',
    heading: "The Feed shows you at a glance what's happening with the bills you care about.",
    body: 'You see what the legislature is doing, and what your team is saying about it. (These updates also get emailed to you in a daily or weekly digest.)',
  },
  {
    anchor: 'bill-summary', path: TOUR_BILL_PATH,
    heading: 'Each bill gets summarized specifically for your team.',
    body: 'FloorVote reads and summarizes the full text of every bill you track, highlighting the provisions that your team cares about most. Each bill also gets scored for team relevance and tagged with topics from a list your team chooses.',
    hoverNote: 'Hover your mouse over a claim in the summary and you can see that passage of the bill text exactly.',
  },
  {
    anchor: 'bill-discussion', path: TOUR_BILL_PATH,
    heading: 'A dedicated area for your team to discuss specific bills.',
    body: "Comment with your thoughts on a bill. Tag a colleague, and they'll get notified. You can vote on the position you think the team should take; admins can set the position.",
  },
  {
    // About the whole page, so nothing is spotlit: only the coach mark shows (#1284 m1).
    anchor: 'bills-list', path: '/bills', spotlight: false,
    heading: 'Tens of thousands of bills, easy to sort, search, and filter.',
    body: "The Bills page has every bill in the sessions you're tracking. The bills you care about most rise to the top automatically.",
  },
  {
    anchor: 'calendar', path: '/calendar',
    heading: 'Never miss a hearing.',
    body: 'Hearings for the bills you follow go into a shared calendar that you can add to your own calendar app. You can also add custom team events, like coalition calls.',
  },
]

/** The card after the tour's last stop (#1284): the maintainer's copy, and where its two links lead. */
const LM26_TOUR_CLOSING: DemoTourClosing = {
  heading: 'Now try it yourself.',
  body: 'Open a bill, leave a comment, or change a priority. The demo resets every few hours, so nothing you do here sticks.',
  button: 'Explore the Feed',
  learnMore: { label: 'Learn more about FloorVote', url: 'https://floorvote.org/' },
  contact: { label: 'Contact us to get started', url: 'https://floorvote.org/#contact' },
}

/**
 * The Lake Michigan demo set on one real day, 2026-03-06.
 *
 * The undated `lake-michigan` seed moves real bills' activity to wherever "today" is. This
 * one does not move anything: every legislative action and hearing is on its real date
 * (bills.ts), and the same fictional organization and staff discuss them in the weeks
 * before (discussion.ts). Its days-ago numbers count back from that date, which it declares
 * as its `date`, so the reset writes the same real dates whatever day it runs.
 *
 * It has no `noPriorityEvents`: the record it is checked against covers the tracked bills
 * only, so activity on other bills would be unverified.
 */
export const LAKE_MICHIGAN_2026_03_SEED: DemoSeed = {
  ...LM_ORG,
  slug: 'lake-michigan-2026-03',
  date: LAKE_MICHIGAN_2026_03_DATE,
  welcome: { orgDescription: 'a coalition that tracks water-related bills in the states around Lake Michigan' },
  tour: LM26_TOUR,
  tourClosing: LM26_TOUR_CLOSING,
  bannerText:
    'This is a demo set on March 6, 2026. The bills, their actions, and their hearings are real, as they stood ' +
    'that day in Michigan, Wisconsin, Illinois, Indiana, and Congress. The organization, its staff, and their ' +
    'discussion are fictional. Anything you change resets every few hours.',
  users: LM26_USERS, roles: LM_ROLES, userRoles: LM_USER_ROLES, customFields: LM_CUSTOM_FIELDS,
  priorities: LM26_PRIORITIES, positions: LM26_POSITIONS, votes: LM26_VOTES,
  comments: LM26_COMMENTS, reactions: LM26_REACTIONS, mentions: LM26_MENTIONS,
  feedEvents: [...LM26_BILL_UPDATED_EVENTS, ...LM26_ENGAGEMENT_EVENTS, ...commentEvents, ...voteMilestones],
  customFieldValues: LM26_CUSTOM_FIELD_VALUES, notes: LM26_NOTES,
  calendarEvents: LM26_CALENDAR_EVENTS,
  teamFieldChanges: LM26_TEAM_FIELD_CHANGES,
  // The undated seed's four views, under the same ids and slugs so a shared `?view=` link
  // means the same thing in both demos. Counts are for this seed's 20 bills on its date.
  savedViews: [
    {
      // 10 bills: 6 tagged Drinking Water or Lead Service Lines, plus the 4 the Contaminants group owns
      // (WI AB131, WI SB628, IL HB2516, US HB6668).
      id: 'lm-view-water-supply-or-contaminants', name: 'Drinking water or contaminants', slug: 'drinking-water-or-contaminants',
      query: viewQuery([
        ['match', 'any'], ['tag', 'Drinking Water'], ['tag', 'Lead Service Lines'], ['field.working-group', 'Contaminants'],
      ]),
    },
    {
      // 3 bills: MI HB4768, MI HB5674, and IL HB5268, which the Infrastructure group owns and no one has taken a position on.
      id: 'lm-view-infrastructure-open', name: 'Infrastructure bills with no position', slug: 'infrastructure-bills-with-no-position',
      query: viewQuery([['field.working-group', 'Infrastructure'], ['position', 'none']]),
    },
    {
      // 3 bills: MI HB5308, MI SB0771, and WI AB131.
      id: 'lm-view-high-mi-wi', name: 'High priority in Michigan and Wisconsin', slug: 'high-priority-in-michigan-and-wisconsin',
      query: viewQuery([['priority', 'high'], ['state', 'MI'], ['state', 'WI']]),
    },
    {
      // The coalition's environment and natural resources committees, by central's ids (see the undated seed).
      id: 'lm-view-environment-committees', name: 'Environment committees, high and medium priority',
      slug: 'environment-committees-high-and-medium-priority',
      query: viewQuery([
        ...['4122', '5058', '5004', '4774', '3958', '1290', '2325', '2551'].map((id): [string, string] => ['committee', id]),
        ['priority', 'high'], ['priority', 'medium'],
      ]),
    },
  ],
}
