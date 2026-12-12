// Sample email payloads + a targeted sender, for QA of the email templates.
// Renders each email type from representative fixed data and sends to ONE
// address via the real send path (the shared sender) — used by the
// admin-gated POST /api/internal/send-sample-email endpoint and by the
// scripts/render-*-sample.ts preview generators (so the committed samples and
// the emails QA receives stay identical).

import type { AppDb, Env } from '../types'
import { senderFor, renderMagicLinkEmail } from './email'
import { renderWeekAheadEmail, type WeekAheadDay } from './weekAheadEmail'
import { renderDigestEmail, digestSubject, countUpdatedBills, type DigestEvent, type NewMatchDigestItem } from './digestEmail'
import { renderMentionEmail } from '../discussion/mentions'
import { renderReplyEmail, muteBillPageUrl } from '../discussion/replies'
import { renderInviteBounceEmail, type BouncedAddress } from './inviteBounceEmail'
import { renderHearingAlertEmail, hearingAlertSubject, type AlertHearing } from './hearingAlertEmail'
import { renderEmailChangeConfirmEmail, renderEmailChangeNoticeEmail, renderEmailChangeReportedEmail } from './emailChangeEmail'

// Summaries as the AI writes them, one of each case the email card handles. A long list and
// a long prose summary are abridged ("…" and a link to the full summary); the short list and
// the one-sentence prose fit whole. Invented text.
const SAMPLE_SUMMARY_LONG = [
  'Requires photo identification to vote in person and by mail, with free IDs issued by the state.',
  '- **Accepted IDs**: Lists the driver licenses, passports, student cards, and tribal IDs a voter may show at the polls or attach to a mail ballot application.',
  '- **Free state ID**: Directs the motor vehicle office to issue a free voter ID to anyone who signs a sworn statement that they cannot afford one.',
  '- **Provisional ballots**: Lets a voter without ID cast a provisional ballot, counted once they present ID to the local board within six days.',
  '- **Poll worker training**: Requires annual training for poll workers on checking IDs and offering provisional ballots.',
  '- **Reporting**: Has each local board report to the state how many voters were asked for ID and how many cast provisional ballots.',
].join('\n')
// A prose-only summary, long enough to be cut at a word.
const SAMPLE_SUMMARY_PROSE = 'Lets cities and towns adopt ranked-choice voting for local races by a vote of the governing body or a ballot question, with the state paying for voter education and for new tabulation software. The bill sets a schedule for pilot elections, requires clear ballot instructions in every language the municipality already provides, and directs local election administrators, and every ballot printer under contract, to test the tabulation software in public before each election.'
const SAMPLE_SUMMARY_SHORT = [
  'Authorizes secure 24-hour drop boxes in every municipality.',
  '- **Placement**: Puts at least one box at each town hall.',
  '- **Custody**: Sets chain-of-custody rules for collecting ballots.',
].join('\n')
const SAMPLE_SUMMARY_FITS = [
  'Requires photo identification to vote in person and by mail.',
  '- **Accepted IDs**: Lists the IDs a voter may show.',
  '- **Free state ID**: Issues a free voter ID on request.',
].join('\n')

export const SAMPLE_ASSOC_NAME = 'Lakeshore Association of Election Officials'

export const SAMPLE_WEEK_AHEAD_DAYS: WeekAheadDay[] = [
  {
    date: '2026-06-15', label: 'Monday, June 15',
    events: [
      { id: 'ev1', source: 'hearing', description: 'House Committee on State Government and Elections', location: 'State House, Room 101', time: '09:00', status: 'confirmed',
        bills: [
          { id: 'b1', billNumber: 'HB 1234', state: 'XX', priority: 'high', billTitle: 'Voter ID Act' },
          { id: 'b2', billNumber: 'HB 1240', state: 'XX', priority: 'medium', billTitle: 'Mail Ballot Drop Boxes' },
        ] },
      { id: 'ev2', source: 'hearing', description: 'Senate Judiciary Committee', location: 'State House, Room 313', time: '14:00', status: 'confirmed',
        bills: [{ id: 'b3', billNumber: 'S 0456', state: 'XX', priority: 'low', billTitle: 'Recount Procedures' }] },
    ],
  },
  {
    date: '2026-06-17', label: 'Wednesday, June 17',
    events: [
      { id: 'ev3', source: 'custom', description: 'Association board meeting', location: 'Zoom', time: '12:00', status: 'confirmed', bills: [] },
      { id: 'ev4', source: 'hearing', description: 'House Finance Committee', location: 'State House, Room 35', time: null, status: 'confirmed',
        bills: [{ id: 'b4', billNumber: 'HB 1502', state: 'XX', priority: 'high', billTitle: 'Election Administration Funding' }] },
    ],
  },
  {
    date: '2026-06-19', label: 'Friday, June 19',
    events: [{ id: 'ev5', source: 'custom', description: 'Quarterly staff training', location: null, time: null, status: 'confirmed', bills: [] }],
  },
]

const j = (o: unknown) => JSON.stringify(o)
export const SAMPLE_DIGEST_EVENTS: DigestEvent[] = [
  { type: 'priority_set', metadata: j({ priority: 'high' }), createdAt: '2026-06-09 14:02:00', billId: 'b1', billNumber: 'HB 1234', billTitle: 'Voter ID Act', billState: 'XX', billSession: '2026', priority: 'high', summary: SAMPLE_SUMMARY_LONG, userName: 'Dana Reed' },
  { type: 'bill_updated', metadata: j({ changes: [{ changeType: 'action_added', newValue: 'Passed House committee' }] }), createdAt: '2026-06-10 09:30:00', billId: 'b1', billNumber: 'HB 1234', billTitle: 'Voter ID Act', billState: 'XX', billSession: '2026', priority: 'high', summary: null, userName: null },
  { type: 'comment_added', metadata: j({ preview: 'We should testify against this at the hearing.' }), createdAt: '2026-06-10 16:45:00', billId: 'b1', billNumber: 'HB 1234', billTitle: 'Voter ID Act', billState: 'XX', billSession: '2026', priority: 'high', summary: null, userName: 'Sam Ortiz' },
  // Long comment, stored cut at COMMENT_PREVIEW_MAX with no trailing marker —
  // the legacy shape written before the ellipsis fix. Kept in the sample so the
  // digest QA email and the snapshot both cover a truncated comment row.
  { type: 'comment_added', metadata: j({ preview: 'Free IDs sound simple, but our office would need a second workstation and staff coverage to issue them during peak weeks' }), createdAt: '2026-06-10 17:20:00', billId: 'b1', billNumber: 'HB 1234', billTitle: 'Voter ID Act', billState: 'XX', billSession: '2026', priority: 'high', summary: null, userName: 'Marguerite Okonkwo' },
  { type: 'position_set', metadata: j({ position: 'Oppose' }), createdAt: '2026-06-10 11:15:00', billId: 'b2', billNumber: 'S 0456', billTitle: 'Mail Ballot Drop Boxes', billState: 'XX', billSession: '2026', priority: 'medium', summary: SAMPLE_SUMMARY_SHORT, userName: 'Dana Reed' },
  // A companion group: identical bills in both chambers are one card, each event labeled by its bill.
  { type: 'bill_updated', metadata: j({ changes: [{ changeType: 'action_added', newValue: 'Passed House committee' }] }), createdAt: '2026-06-10 10:05:00', billId: 'b8', billNumber: 'HB 1240', billTitle: 'Early Voting Site Requirements', billState: 'XX', billSession: '2026', priority: 'high', summary: 'Sets minimum hours and staffing for early voting sites in every county.', userName: null, billGroupKey: 'b8' },
  { type: 'bill_updated', metadata: j({ changes: [{ changeType: 'action_added', newValue: 'Reported from committee' }] }), createdAt: '2026-06-10 13:40:00', billId: 'b9', billNumber: 'S 0733', billTitle: 'Early Voting Site Requirements', billState: 'XX', billSession: '2026', priority: 'high', summary: null, userName: null, billGroupKey: 'b8' },
]

// New matches awaiting triage, the digest's second section. Relevance scores are
// on the real 1-10 scale. The last one has no summary yet, so its card has no preview.
export const SAMPLE_NEW_MATCHES: NewMatchDigestItem[] = [
  { billId: 'b5', billNumber: 'HB 1602', billTitle: 'Automatic voter registration at the DMV', billState: 'XX', billSession: '2026', relevanceScore: 9, summary: 'Registers eligible residents to vote automatically when they get or renew a license, unless they opt out.' },
  { billId: 'b6', billNumber: 'S 0712', billTitle: 'Ranked-choice voting for municipal elections', billState: 'XX', billSession: '2026', relevanceScore: 7, summary: SAMPLE_SUMMARY_PROSE },
  { billId: 'b7', billNumber: 'HB 1455', billTitle: 'Poll worker compensation increase', billState: 'XX', billSession: '2026', relevanceScore: 5 },
]

// A heavy filing day: more matches than the digest lists, so the sample shows the
// cap (top 10 by relevance) and the "See all N new matches" link.
const heavyDayMatch = (n: number, billNumber: string, billTitle: string, relevanceScore: number): NewMatchDigestItem =>
  ({ billId: `b${n}`, billNumber, billTitle, billState: 'XX', billSession: '2026', relevanceScore })
export const SAMPLE_NEW_MATCHES_HEAVY_DAY: NewMatchDigestItem[] = [
  ...SAMPLE_NEW_MATCHES,
  heavyDayMatch(10, 'HB 1710', 'Early voting site requirements', 8),
  heavyDayMatch(11, 'S 0804', 'Election audit procedures', 8),
  heavyDayMatch(12, 'HB 1233', 'Provisional ballot cure period', 6),
  heavyDayMatch(13, 'HB 1890', 'Voter list maintenance standards', 6),
  heavyDayMatch(14, 'S 0911', 'Mail ballot signature verification', 4),
  heavyDayMatch(15, 'HB 1347', 'Campaign finance reporting deadlines', 3),
  heavyDayMatch(16, 'S 0377', 'Municipal election date alignment', 3),
  heavyDayMatch(17, 'HB 1521', 'Voting machine certification', 2),
  heavyDayMatch(18, 'S 0688', 'Candidate filing fee changes', 2),
  heavyDayMatch(19, 'HB 1099', 'Redistricting commission membership', 1),
  heavyDayMatch(20, 'S 0540', 'Election day holiday designation', 1),
]

// Bounced invites from one hourly check: a typo the receiving server rejected,
// and a full mailbox whose retries ran out.
export const SAMPLE_INVITE_BOUNCES: BouncedAddress[] = [
  { email: 'jordan.lee@exmaple.org', reason: '550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup' },
  { email: 'casey.morgan@example.org', reason: '552 5.2.2 The email account that you tried to reach is over quota' },
]

// The new address in the email-change samples. The notices to the old address show it masked.
export const SAMPLE_NEW_EMAIL = 'dana.reed@newcounty.gov'

/**
 * A short-notice hearing alert's entries: one meeting on two bills, one hearing with a date and no time (#1074),
 * and a cancelled and a moved hearing (#1075).
 */
function sampleAlertHearings(appUrl: string): AlertHearing[] {
  const bill = (id: string, billNumber: string) => ({ id, billNumber, state: 'XX', href: `${appUrl}/XX/2026/${encodeURIComponent(billNumber)}` })
  return [
    { date: '2026-06-17', time: '09:30:00', location: 'State House, Room 101', description: 'House Committee on State Government and Elections', kind: 'hearing', zone: 'America/New_York',
      bills: [bill('b1', 'SB 204'), bill('b2', 'HB 517')] },
    { date: '2026-06-18', time: null, location: null, description: 'Senate Judiciary Committee', kind: 'hearing', zone: 'America/New_York',
      bills: [bill('b3', 'S 0456')] },
    { date: '2026-06-17', time: '14:00:00', location: 'State House, Room 35', description: 'House Finance Committee', kind: 'hearing', zone: 'America/New_York',
      cancelled: true, bills: [bill('b4', 'HB 301')] },
    { date: '2026-06-17', time: '14:00:00', location: 'State House, Room 212', description: 'Senate Committee on Health and Human Services', kind: 'hearing', zone: 'America/New_York',
      movedFrom: { date: '2026-06-16', time: '09:00:00' }, bills: [bill('b5', 'SB 118')] },
  ]
}

export type SampleEmailType = 'login' | 'invite' | 'week-ahead' | 'hearing-alert' | 'digest' | 'digest-weekly' | 'digest-new-only' | 'mention' | 'reply' | 'invite-bounced'
  | 'email-change-confirm' | 'email-change-requested' | 'email-change-changed' | 'email-change-reported'

export function isSampleEmailType(t: string): t is SampleEmailType {
  return (ALL_SAMPLE_EMAIL_TYPES as string[]).includes(t)
}

export interface SampleSendResult { ok: boolean; provider?: string | null; error?: string }

/**
 * Pure render of one sample email type → { subject, html }. THE single source for
 * QA samples, the committed preview HTML (scripts/render-*-sample.ts), and the
 * conformance/snapshot test (test/lib/emailConformance.test.ts). Add a new email
 * type to `SampleEmailType` + a case here and it is automatically covered by the
 * test and the sender — that's the anti-drift guarantee.
 */
export function renderSampleEmail(type: SampleEmailType, appUrl: string): { subject: string; html: string } {
  switch (type) {
    case 'login':
    case 'invite':
      return renderMagicLinkEmail({
        type, magicLinkUrl: `${appUrl}/login?token=sample-link-not-functional`, appUrl,
        instanceName: SAMPLE_ASSOC_NAME, orgPhrase: SAMPLE_ASSOC_NAME,
      })
    case 'week-ahead':
      return {
        subject: '[Sample] Your week ahead',
        html: renderWeekAheadEmail({
          days: SAMPLE_WEEK_AHEAD_DAYS, assocName: SAMPLE_ASSOC_NAME, appUrl,
        }),
      }
    case 'hearing-alert': {
      const hearings = sampleAlertHearings(appUrl)
      return {
        subject: `[Sample] ${hearingAlertSubject(hearings, new Date('2026-06-16T15:00:00Z'))}`,
        html: renderHearingAlertEmail({ hearings, assocName: SAMPLE_ASSOC_NAME, appUrl }),
      }
    }
    case 'digest':
      // Daily cadence (the default). Fixed period so the date range is deterministic (committed sample + snapshot).
      return {
        subject: `[Sample] ${digestSubject({ updatedBills: countUpdatedBills(SAMPLE_DIGEST_EVENTS), newMatches: SAMPLE_NEW_MATCHES.length, cadence: 'daily' })}`,
        html: renderDigestEmail({ events: SAMPLE_DIGEST_EVENTS, assocName: SAMPLE_ASSOC_NAME, appUrl, newMatches: SAMPLE_NEW_MATCHES, periodStart: '2026-06-10', periodEnd: '2026-06-11' }),
      }
    case 'digest-weekly':
      // Weekly cadence: the same digest over a seven-day window.
      return {
        subject: `[Sample] ${digestSubject({ updatedBills: countUpdatedBills(SAMPLE_DIGEST_EVENTS), newMatches: SAMPLE_NEW_MATCHES.length, cadence: 'weekly' })}`,
        html: renderDigestEmail({ events: SAMPLE_DIGEST_EVENTS, assocName: SAMPLE_ASSOC_NAME, appUrl, newMatches: SAMPLE_NEW_MATCHES, periodStart: '2026-06-04', periodEnd: '2026-06-11' }),
      }
    case 'digest-new-only':
      // Digest when there are NO priority-bill updates — only new matches, on a heavy
      // day so it shows the cap and the "See all N new matches" link.
      return {
        subject: `[Sample] ${digestSubject({ updatedBills: 0, newMatches: SAMPLE_NEW_MATCHES_HEAVY_DAY.length, cadence: 'daily' })}`,
        html: renderDigestEmail({ events: [], assocName: SAMPLE_ASSOC_NAME, appUrl, newMatches: SAMPLE_NEW_MATCHES_HEAVY_DAY, periodStart: '2026-06-10', periodEnd: '2026-06-11' }),
      }
    case 'mention':
      return {
        subject: '[Sample] You were mentioned in a comment',
        html: renderMentionEmail({
          appUrl,
          instanceName: SAMPLE_ASSOC_NAME,
          author: { name: 'Sam Ortiz', title: 'Town Clerk, Cranston' },
          bill: { id: 'b1', billNumber: 'HB 1234', title: 'Voter ID Act', state: 'XX', session: '2026 Regular Session', priority: 'high', tenantSummary: SAMPLE_SUMMARY_LONG },
          comment: { id: 'sample-comment', createdAt: '2026-06-10 16:45:00', html: '<p>Hey <span data-type="mention" data-id="user:u2" data-label="@Dana Reed">@Dana Reed</span> — we should testify against this at Thursday\'s hearing. Can you pull the talking points?</p>' },
          via: 'user',
        }),
      }
    case 'reply':
      return {
        subject: '[Sample] New comment',
        html: renderReplyEmail({
          appUrl,
          instanceName: SAMPLE_ASSOC_NAME,
          author: { name: 'Sam Ortiz', title: 'Town Clerk, Cranston' },
          bill: { id: 'b1', billNumber: 'HB 1234', title: 'Voter ID Act', state: 'XX', session: '2026 Regular Session', priority: 'high', tenantSummary: SAMPLE_SUMMARY_FITS },
          comment: { id: 'sample-comment', createdAt: '2026-06-10 16:45:00', html: '<p>I read the amended text. Section two still lets a clerk waive the ID check, so I don\'t think we need to oppose it after all.</p>' },
          // A sample is not signed for anyone, so its mute link opens the page and goes no further.
          muteUrl: muteBillPageUrl(appUrl, 'sample'),
        }),
      }
    case 'invite-bounced': {
      const { subject, html } = renderInviteBounceEmail({ appUrl, instanceName: SAMPLE_ASSOC_NAME, bounces: SAMPLE_INVITE_BOUNCES })
      return { subject: `[Sample] ${subject}`, html }
    }
    case 'email-change-confirm': {
      const { subject, html } = renderEmailChangeConfirmEmail({
        appUrl, instanceName: SAMPLE_ASSOC_NAME, confirmUrl: `${appUrl}/auth/confirm-email?token=sample-link-not-functional`,
      })
      return { subject: `[Sample] ${subject}`, html }
    }
    case 'email-change-requested':
    case 'email-change-changed': {
      const { subject, html } = renderEmailChangeNoticeEmail({
        stage: type === 'email-change-requested' ? 'requested' : 'changed',
        appUrl, instanceName: SAMPLE_ASSOC_NAME, newEmail: SAMPLE_NEW_EMAIL, notMeUrl: `${appUrl}/auth/not-me?token=sample-link-not-functional`,
      })
      return { subject: `[Sample] ${subject}`, html }
    }
    case 'email-change-reported': {
      const { subject, html } = renderEmailChangeReportedEmail({
        appUrl, instanceName: SAMPLE_ASSOC_NAME, memberName: 'Dana Reed', memberEmail: 'dana.reed@county.gov',
        oldEmail: 'dana.reed@county.gov', newEmail: SAMPLE_NEW_EMAIL, requestedBy: 'the member',
        requestedAt: 'June 15, 2026 at 2:41 p.m. UTC', current: 'new', currentEmail: SAMPLE_NEW_EMAIL, changeCommitted: false, cancelledTo: null, stillPendingTo: null,
      })
      return { subject: `[Sample] ${subject}`, html }
    }
  }
}

/** Render a sample email and send it to a single address via the real send path.
 *  Never throws. Returns the sender's result as it is, for the operator who asked:
 *  whether it went out, which provider sent it, the error when it did not, and
 *  every attempt made. */
export async function sendSampleEmail(env: Env, _db: AppDb, to: string, type: SampleEmailType): Promise<SampleSendResult> {
  const { subject, html } = renderSampleEmail(type, env.APP_URL)
  // The operator purpose never counts toward email health, so a sample's
  // success cannot make a failing provider look recovered.
  return senderFor(env).send({ purpose: 'operator', to: [to], subject, html })
}

/** Every sample email type — drives the conformance test's iteration. */
export const ALL_SAMPLE_EMAIL_TYPES: SampleEmailType[] = ['login', 'invite', 'week-ahead', 'hearing-alert', 'digest', 'digest-weekly', 'digest-new-only', 'mention', 'reply', 'invite-bounced',
  'email-change-confirm', 'email-change-requested', 'email-change-changed', 'email-change-reported']
