import type { DemoSeed, DemoSeedComment, DemoSeedMention, DemoSeedReaction } from '../types'
import { LM_ROLES, LM_USER_ROLES } from '../lakeMichigan/roster'
import { LM26_USERS } from './roster'
import { BILL } from './bills'
import { AFTER_THE_DAY, daysBefore, on, weekdayOf } from './dates'

// The team's discussion: comments, mentions, reactions, member votes, and private notes.
//
// All of it is fiction, written to sit on the real record. A comment that reports something
// a legislature did reports an action or hearing in bills.ts, on or after the day it
// happened, and says no more about it than the record does. Nobody knows on a given day what
// had not happened yet: nothing here knows how a bill ended up after 2026-03-06. Nobody
// writes before they joined (roster.ts), and the team works weekdays.
//
// A reply to the demo visitor's own comment stays within 14 days of the date, because it rings the visitor's bell
// (a quote notifies its author, like a mention) and the bell should not open on old news.
//
// The week before the date is the busy one, as it really was: Indiana SB0006 signed on
// March 4, Wisconsin AB131 through the Assembly 93 to 0 and into a Senate committee, a new
// Michigan bill on March 5, and two hearings to get ready for on March 11.
//
// A comment about something a legislature did that day is stamped after it: later than the
// hearing's start where the record has a time, and at 16:00 or later (`LATE`) where it has
// only the day, which is every floor vote, referral, filing, and signing.
//
// Comments are short, one idea each, under the 120 characters a feed card shows.

const JOSH = 'demo-user'
const KAREN = 'lm-user-ed'
const VARSHA = 'lm-user-dep'
const DEVON = 'lm-user-la1'
const SOFIA = 'lm-user-la2'
const TREVOR = 'lm-user-wq'
const MARINA = 'lm-user-gov'
const AARON = 'lm-user-fed'
const GRACE = 'lm-user-res'
const RENEE = 'lm-user-comms'
const PAUL = 'lm-user-gc'
const TANYA = 'lm-user-grants'
const MIGUEL = 'lm-user-prog'
const NINA = 'lm-user-data'
const MARCUS = 'lm-user-out'

/** Minutes into the working day that put a comment at 16:00. */
const LATE = AFTER_THE_DAY

/** An @mention of a person, as the editor writes it. */
const at = (userId: string): string => {
  const name = LM26_USERS.find(u => u.id === userId)!.name
  return `<span data-type="mention" data-id="user:${userId}" data-label="${name}">@${name}</span>`
}
/** An @mention of a team. */
const atTeam = (roleId: string): string => {
  const name = LM_ROLES.find(r => r.id === roleId)!.name
  return `<span data-type="mention" data-id="role:${roleId}" data-label="${name}">@${name}</span>`
}

/**
 * One bill's thread, oldest first. Each line is who, the day, the minutes into the working
 * day (which order a comment against a field change or a reply, see `on`), and what they
 * wrote. A comment gets its id from its place in the thread: `lm26-c-wi-ab131-2`.
 */
type Line = [userId: string, date: string, minutes: number, text: string | (() => string)]
/** Every comment built so far, so a reply can quote one that came before it. */
const BUILT = new Map<string, DemoSeedComment>()
const thread = (externalId: string, slug: string, lines: Line[]): DemoSeedComment[] =>
  lines.map(([userId, date, minutes, text], i) => {
    // A reply's text is a function, read here so it sees only the comments before it.
    const comment: DemoSeedComment = {
      id: `lm26-c-${slug}-${i + 1}`, externalId, userId, content: typeof text === 'function' ? text() : `<p>${text}</p>`,
      ...on(date, minutes),
    }
    BUILT.set(comment.id, comment)
    return comment
  })

const escapeText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A comment's own words as the Reply button quotes them: quotes left out, a mention as plain "@Name", one entry per paragraph. */
const quotedParagraphs = (html: string): string[] =>
  [...html.replace(/<blockquote\b[\s\S]*?<\/blockquote>/g, '').matchAll(/<p>([\s\S]*?)<\/p>/g)]
    .map(([, p]) => p.replace(/<span[^>]*data-label="([^"]*)"[^>]*>[^<]*<\/span>/g, '@$1').replace(/<[^>]+>/g, '').trim())
    .filter(Boolean)

/**
 * The reply quote the editor makes for `commentId` (web/src/lib/replyBlockquote.ts): a blockquote
 * recording the comment, the author's mention pill as its first paragraph, then the quoted words.
 * It quotes the whole comment, or `quotedText`, a selection that must sit inside it.
 */
const replyTo = (commentId: string, quotedText?: string): string => {
  const quoted = BUILT.get(commentId)
  if (!quoted) throw new Error(`No earlier comment ${commentId} to reply to`)
  const whole = quotedParagraphs(quoted.content)
  if (quotedText !== undefined && !whole.join(' ').includes(quotedText)) throw new Error(`${commentId} does not say "${quotedText}"`)
  const paragraphs = quotedText === undefined ? whole : [quotedText]
  return `<blockquote data-comment-id="${commentId}"><p>${at(quoted.userId)}</p>${paragraphs.map(p => `<p>${escapeText(p)}</p>`).join('')}</blockquote>`
}
/** A comment's content: its reply quotes, then its own words. */
const reply = (quotes: () => string | string[], text: string): (() => string) =>
  () => `${[quotes()].flat().join('')}<p>${escapeText(text)}</p>`

export const LM26_COMMENTS: DemoSeedComment[] = [
  // MI HB4427: passed the House in October, waiting in a Senate committee.
  ...thread(BILL.miHb4427, 'mi-hb4427', [
    [JOSH, '2025-12-08', 0, 'Adding this now that we are on FloorVote. It passed the House 94 to 10 and sits in Senate Local Government.'],
    [RENEE, '2026-01-16', 0, 'If the Senate moves it, the brown alert name makes an easy press release. People get it immediately.'],
    [DEVON, '2026-02-10', 0, 'Still no Senate hearing set. I asked committee staff and they have nothing scheduled.'],
    [JOSH, '2026-02-10', 8, reply(() => replyTo('lm26-c-mi-hb4427-3', 'I asked committee staff and they have nothing scheduled.'), 'Thanks. Our House testimony still stands, so we wait.')],
  ]),

  // MI HB4768: nothing since August.
  ...thread(BILL.miHb4768, 'mi-hb4768', [
    [JOSH, '2025-12-08', 8, 'Microplastics testing for public drinking water. Referred in August and nothing since. Low for now.'],
    [TREVOR, '2026-01-05', 0, 'The testing and reporting language is worth knowing even if this one never moves.'],
    [NINA, '2026-02-03', 0, 'I can pull basin sampling data if we ever need numbers for testimony on this.'],
  ]),

  // MI HB5308: its first hearing is March 11, so this is the Michigan team's week.
  ...thread(BILL.miHb5308, 'mi-hb5308', [
    [JOSH, '2025-12-08', 20, 'Introduced last week: invasive species decals for watercraft registration. Medium until it gets a hearing.'],
    [DEVON, '2026-01-08', 0, 'No hearing yet in House Natural Resources and Tourism. I am watching the committee notices.'],
    [JOSH, '2026-03-04', 0, 'The committee hears this March 11 at noon. Moving it to High and taking a Support position.'],
    [DEVON, '2026-03-04', 12, reply(() => replyTo('lm26-c-mi-hb5308-3'), 'I will draft testimony by Monday. The prevention and remediation decals are our main point.')],
    [RENEE, '2026-03-04', 40, reply(() => [replyTo('lm26-c-mi-hb5308-3', 'The committee hears this March 11 at noon.'), replyTo('lm26-c-mi-hb5308-4')], 'I will come to Lansing on the 11th and handle any press.')],
  ]),

  // MI HB5674: a day old.
  ...thread(BILL.miHb5674, 'mi-hb5674', [
    [JOSH, '2026-03-05', LATE, 'Introduced today: changes to the clean drinking water rules for schools and child care centers. Medium for now.'],
    [GRACE, '2026-03-05', LATE + 15, 'Same ground as Indiana HB1124 and Wisconsin AB129. Worth reading the three side by side.'],
    [TREVOR, '2026-03-05', LATE + 30, `${atTeam('lm-role-mi')} it went to Government Operations, not a health committee. Do we know anyone there?`],
  ]),

  // MI SB0771: introduced in January, heard March 3.
  ...thread(BILL.miSb0771, 'mi-sb0771', [
    [JOSH, '2026-01-29', 0, 'Introduced yesterday by Sen. Singh. It regulates onsite wastewater systems, with assessments and evaluations. High.'],
    [JOSH, '2026-02-05', 0, 'Taking Monitor for now. Who pays for the evaluations, owners or counties, is the open question.'],
    [SOFIA, '2026-02-05', 15, 'Agreed. I would want the cost answer before we go to Support.'],
    [DEVON, '2026-02-27', LATE + 10, 'Prep call done. Wade has our testimony for the hearing on Tuesday.'],
    [JOSH, '2026-03-03', LATE + 10, 'Testified at the hearing today. Our testimony is on file, and I marked it submitted here.'],
    [RENEE, '2026-03-03', LATE + 25, reply(() => replyTo('lm26-c-mi-sb0771-5'), 'Nice work. I will post a short recap for members tomorrow.')],
  ]),

  // WI AB129: in committee for a year.
  ...thread(BILL.wiAb129, 'wi-ab129', [
    [KAREN, '2026-01-05', 0, 'Safe drinking water in schools. It has sat in committee since last March, so Low, but we support it.'],
    [VARSHA, '2026-02-09', 0, 'Raising this to Medium to track alongside Indiana HB1124. Same issue, two states.'],
    [TREVOR, '2026-02-09', 10, reply(() => replyTo('lm26-c-wi-ab129-2'), 'Makes sense. No hearing on either one yet.')],
  ]),

  // WI AB131: the bill that moved most. Hearing, committee vote, 93 to 0, and a Senate committee, in seven weeks.
  // The thread is two comments on purpose: the demo tour's third stop spotlights the whole discussion area
  // (the comments, the position, the member votes, and the note), and that fits on one screen only when the
  // thread is short. Its three priority and position changes (bills.ts) fill out the history, and are not comments.
  ...thread(BILL.wiAb131, 'wi-ab131', [
    [KAREN, '2026-02-19', LATE + 20, 'The Assembly passed this 93 to 0. I\'m moving it to High priority and setting our position to Support.'],
    [SOFIA, '2026-03-06', 20, `${at(KAREN)} Senate committee passed it 5 to 0. Full Senate is next. I'll update partners on today's coalition call.`],
    // Nobody has reacted to the March 6 committee report yet. Sofia's comment is on the report's own day, stamped
    // 9:20 and saying nothing that depends on the visitor's hour. Joint Finance is not mentioned: the bill was
    // not referred there until March 10.
  ]),

  // WI SB56: law since July 2025.
  ...thread(BILL.wiSb56, 'wi-sb56', [
    [VARSHA, '2025-12-23', 0, 'Law since July as 2025 Wisconsin Act 8. Tracking it for implementation. Medium.'],
    [SOFIA, '2025-12-23', 10, 'I will keep a list of the Wisconsin utilities on our shoreline that could use the funds.'],
    [TANYA, '2026-01-27', 0, 'For grants: this is federal capitalization grant money, so our utility partners should ask early.'],
  ]),

  // WI SB628: heard in December, out of committee February 19.
  ...thread(BILL.wiSb628, 'wi-sb628', [
    [VARSHA, '2025-12-23', 40, 'Public hearing was the 18th. Counties and tribes would get notice when a standard is exceeded. Low.'],
    [VARSHA, '2026-01-06', 0, 'Taking Support. Notice to counties and tribes is a simple ask.'],
    [TREVOR, '2026-02-19', LATE, 'Out of committee 4 to 1 with Senate Amendment 1. Available for scheduling.'],
    [VARSHA, '2026-02-20', 30, 'Moving to Medium now that it is out of committee.'],
    [NINA, '2026-02-20', 45, reply(() => replyTo('lm26-c-wi-sb628-3'), 'I will map the counties this would reach in case it gets a floor date.')],
  ]),

  // IL HB1175: out of Rules in February after ten months.
  ...thread(BILL.ilHb1175, 'il-hb1175', [
    [VARSHA, '2025-12-15', 0, 'Coal ash protections for the Great Lakes. Back in Rules since last April, but High for us.'],
    [MARINA, '2026-02-11', LATE, 'Rules approved it for consideration today, 5 to 0. First movement in ten months.'],
    [MARINA, '2026-02-13', LATE, 'On the calendar for second reading. I will check in with the sponsor\'s office.'],
    [PAUL, '2026-02-13', LATE + 15, reply(() => replyTo('lm26-c-il-hb1175-3'), 'Good. Send me the current text and I will reread it before it is called.')],
    [VARSHA, '2026-03-02', 0, reply(() => replyTo('lm26-c-il-hb1175-3', 'On the calendar for second reading.'), 'Moving this to Medium. It has sat on the second reading calendar since February 13 with no floor date.')],
  ]),

  // IL HB2516: law since August 2025.
  ...thread(BILL.ilHb2516, 'il-hb2516', [
    [VARSHA, '2025-12-15', 30, 'Signed in August as Public Act 104-0231. Tracking it as our model for a product ban.'],
    [TREVOR, '2026-01-12', 0, 'Useful when Wisconsin asks what a PFAS product ban looks like in statute.'],
    [PAUL, '2026-01-21', 0, 'I can summarize what it requires for members if that would help.'],
  ]),

  // IL HB5268: a month old. Its March hearings are left off the calendar (see bills.ts).
  ...thread(BILL.ilHb5268, 'il-hb5268', [
    [VARSHA, '2026-02-06', 0, 'Filed yesterday by Rep. Gabel, on the sale of Lake Michigan water. Medium until we have read it.'],
    [MARINA, '2026-02-24', LATE, 'Assigned to Energy &amp; Environment today.'],
    [PAUL, '2026-03-02', LATE, 'Rep. Gabel filed a committee amendment today. I will read it tonight.'],
    [PAUL, '2026-03-03', 0, 'Read the amendment. I would hold off on a position until we see what the committee does with it.'],
  ]),

  // IL SB4025: found its committee on March 4. Its March 11 hearing is on the calendar. The thread says
  // nothing about when that was posted, which the record does not hold, and does not name the date.
  ...thread(BILL.ilSb4025, 'il-sb4025', [
    [VARSHA, '2026-02-09', 0, 'Filed Friday by Sen. Villivalam: lead service line replacement. High from the start.'],
    [VARSHA, '2026-02-24', LATE, 'Assigned to Appropriations today. Taking Amend: disadvantaged communities should go first.'],
    [MARINA, '2026-03-03', LATE, 'Re-referred to Assignments today. It looks like it is changing committees.'],
    [MARINA, '2026-03-04', LATE, 'Re-assigned to Local Government.'],
    [PAUL, '2026-03-04', LATE + 20, reply(() => replyTo('lm26-c-il-sb4025-4'), 'Now that it is in Local Government, I will reread the bill before it is heard.')],
    [MARINA, '2026-03-04', LATE + 35, 'I will file our witness slip with our amendment request.'],
    [VARSHA, '2026-03-04', LATE + 50, reply(() => replyTo('lm26-c-il-sb4025-6'), 'Thank you, Marina. I will be in Springfield for the hearing.')],
  ]),

  // IN HB1124: referred in January and never heard.
  ...thread(BILL.inHb1124, 'in-hb1124', [
    [JOSH, '2026-01-13', 0, 'Lead testing for drinking water in school buildings. High, and we support it.'],
    [GRACE, '2026-01-13', 12, 'I will pull what the state already requires of schools so we can show the gap.'],
    [JOSH, '2026-02-27', 0, 'Nearly eight weeks and no hearing in House Public Health. Moving this down to Medium.'],
    [MARCUS, '2026-03-03', 10, reply(() => replyTo('lm26-c-in-hb1124-3', 'no hearing in House Public Health'), 'Parents in Lake County keep asking about this one. Should I tell them it has stalled?')],
    [JOSH, '2026-03-03', 30, reply(() => replyTo('lm26-c-in-hb1124-4'), 'Yes. Tell them it has not had a hearing and we are still asking for one.')],
  ]),

  // IN SB0006: first reading to the Governor's signature in under three months.
  ...thread(BILL.inSb0006, 'in-sb0006', [
    [KAREN, '2025-12-09', 0, 'Sen. Niemeyer\'s bill on extending water and wastewater mains. Medium for now.'],
    [GRACE, '2026-01-13', LATE, 'Passed the Senate 49 to 0.'],
    [KAREN, '2026-01-14', LATE, 'Unanimous in the Senate. Making our Support official.'],
    [GRACE, '2026-02-17', LATE, 'House Utilities adopted its committee report today, amend do pass.'],
    [MIGUEL, '2026-02-23', LATE, 'Passed the House 91 to 2.'],
    [GRACE, '2026-02-25', LATE, 'The Senate concurred 45 to 0. Next stop is the Governor.'],
    [GRACE, '2026-03-04', LATE + 5, 'Signed today as Public Law 65.'],
    [KAREN, '2026-03-04', LATE + 15, reply(() => replyTo('lm26-c-in-sb0006-7'), 'Congratulations, all. Grace, can you draft a note to members?')],
    [GRACE, '2026-03-04', LATE + 45, reply(() => replyTo('lm26-c-in-sb0006-8'), 'The member note is drafted. Renee has it for an edit.')],
  ]),

  // IN SB0188: filed and withdrawn in a week.
  ...thread(BILL.inSb0188, 'in-sb0188', [
    [JOSH, '2026-01-07', 0, 'Filed yesterday by Sen. Bohacek, on parking at Lake Michigan beaches. Low while we read it.'],
    [GRACE, '2026-01-12', LATE, 'Withdrawn today, six days after it was filed.'],
    [JOSH, '2026-01-13', 0, 'Keeping it here at Low in case the idea comes back in another bill.'],
  ]),

  // US HB284: in subcommittee for a year.
  ...thread(BILL.usHb284, 'us-hb284', [
    [AARON, '2026-01-06', 0, 'The GLRI Act. In the Water Resources and Environment Subcommittee for a year. High regardless.'],
    [KAREN, '2026-01-07', 0, 'Support, officially. This is the core federal program for our work.'],
    [TANYA, '2026-01-28', 0, 'Several of our partner grants depend on GLRI funding, so I am watching this closely.'],
    [AARON, '2026-03-04', 30, `${at(JOSH)} should we have a sign-on letter ready for when the subcommittee takes this up?`],
    [JOSH, '2026-03-04', 50, reply(() => replyTo('lm26-c-us-hb284-4'), 'Yes. Draft it and I will send it around to the partners.')],
    [AARON, '2026-03-05', LATE + 20, 'Asked the subcommittee staff about a date for HB284. Nothing is set yet, so we keep watching.'],
  ]),

  // US HB583: the same subcommittee, the same year.
  ...thread(BILL.usHb583, 'us-hb583', [
    [AARON, '2026-01-06', 30, 'The BEACH Act. In the same subcommittee since last January. Medium.'],
    [RENEE, '2026-01-16', 0, 'Worth a mention in our summer beach messaging whether or not it moves.'],
    [MARCUS, '2026-02-04', 0, 'Beach monitoring is the top question I get at community meetings.'],
  ]),

  // US HB6668: introduced in December, to subcommittee in February.
  ...thread(BILL.usHb6668, 'us-hb6668', [
    [TREVOR, '2026-01-12', 0, 'Introduced in December: federal clean water standards for PFAS. Medium, for the Contaminants group.'],
    [AARON, '2026-02-02', LATE, 'Referred to the Water Resources and Environment Subcommittee today.'],
    [VARSHA, '2026-03-03', 25, 'Taking Monitor. I want to see how it fits with the Wisconsin PFAS bill before we go further.'],
    [TREVOR, '2026-03-03', 40, reply(() => replyTo('lm26-c-us-hb6668-3'), 'Fair. I will compare the two next week.')],
  ]),
  // US SB1523: reported in October 2025 and waiting on the Senate calendar.
  ...thread(BILL.usSb1523, 'us-sb1523', [
    [AARON, '2026-01-06', 60, 'The Water Research Optimization Act. It changes how NOAA\'s National Water Center operates. Low for now.'],
    [TREVOR, '2026-01-08', 0, 'Senate Commerce reported it in October with a substitute. It has been on the Senate calendar since.'],
    [NINA, '2026-02-03', 0, 'I would like to follow this one. Changes at the National Water Center could matter for the data we use.'],
  ]),
  ...thread(BILL.usSb3457, 'us-sb3457', [
    [TREVOR, '2026-01-12', 5, 'Senate companion of HB6668. Our discussion is on the House bill.'],
  ]),
]

// ── Mentions ─────────────────────────────────────────────────────────────────
// Read off the comments, as the app does: one notification per person a mention reaches,
// the author aside. A team mention reaches each of its members.
export const LM26_MENTIONS: DemoSeedMention[] = LM26_COMMENTS.flatMap(c =>
  [...c.content.matchAll(/data-id="(user|role):([^"]+)"/g)].flatMap(([, sourceType, sourceId]) => {
    const audience = sourceType === 'role' ? LM_USER_ROLES.filter(ur => ur.roleId === sourceId).map(ur => ur.userId) : [sourceId]
    return audience.filter(userId => userId !== c.userId).map(userId => ({
      id: `lm26-m-${c.id.replace('lm26-c-', '')}-${userId.replace('lm-user-', '')}`,
      commentId: c.id, userId, sourceType: sourceType as 'user' | 'role', sourceId, daysAgo: c.daysAgo,
    }))
  }))

// ── Reactions ────────────────────────────────────────────────────────────────
// A reaction has no minutes, so it sits at the start of its day. It lands on the weekday after
// its comment, or the same day for a comment on the seed's date.
const weekdayAfter = (daysAgo: number): number => {
  let d = daysAgo - 1
  while (d > 0 && (weekdayOf(d) === 0 || weekdayOf(d) === 6)) d--
  return Math.max(d, 0)
}
const reactions = (slugAndPlace: string, given: Array<[userId: string, emoji: string]>): DemoSeedReaction[] => {
  const comment = LM26_COMMENTS.find(c => c.id === `lm26-c-${slugAndPlace}`)
  if (!comment) throw new Error(`No comment lm26-c-${slugAndPlace}`)
  const daysAgo = (comment.minutesLater ?? 0) > 0 ? weekdayAfter(comment.daysAgo) : comment.daysAgo
  return given.map(([userId, emoji]) => ({
    id: `lm26-r-${slugAndPlace}-${userId.replace('lm-user-', '')}`, commentId: comment.id, userId, emoji, daysAgo,
  }))
}

export const LM26_REACTIONS: DemoSeedReaction[] = [
  // The signing, and the 93 to 0 vote: the two stacked rows.
  ...reactions('in-sb0006-7', [[KAREN, '🎉'], [JOSH, '🎉'], [MIGUEL, '🎉'], [MARCUS, '🎉'], [VARSHA, '👍']]),
  ...reactions('in-sb0006-8', [[GRACE, '🙏']]),
  ...reactions('wi-ab131-1', [[SOFIA, '👍']]),
  ...reactions('mi-sb0771-5', [[KAREN, '👍'], [DEVON, '👍'], [SOFIA, '👍'], [VARSHA, '👍']]),
  ...reactions('mi-sb0771-6', [[JOSH, '❤️']]),
  ...reactions('mi-hb5308-3', [[DEVON, '👍'], [KAREN, '👍']]),
  ...reactions('mi-hb5674-2', [[JOSH, '💯'], [TREVOR, '👍']]),
  ...reactions('mi-hb4427-3', [[JOSH, '👍']]),
  ...reactions('il-sb4025-5', [[MARINA, '👍']]),
  ...reactions('il-sb4025-6', [[PAUL, '👍'], [JOSH, '🙏']]),
  ...reactions('il-hb1175-2', [[VARSHA, '🎉'], [PAUL, '👍']]),
  ...reactions('il-hb5268-4', [[VARSHA, '👍'], [MARINA, '👍']]),
  ...reactions('in-hb1124-2', [[JOSH, '🙏']]),
  ...reactions('us-hb284-5', [[AARON, '👍']]),
  ...reactions('us-hb6668-3', [[AARON, '👍']]),
  ...reactions('wi-sb628-3', [[VARSHA, '👍']]),
  ...reactions('wi-sb56-3', [[SOFIA, '👍']]),
]

// ── Member votes ─────────────────────────────────────────────────────────────
// Each voting member's own view of a bill, cast on a weekday after they joined. Four staff
// do not vote (roster.ts).
const votes = (
  externalId: string, slug: string, cast: Array<[userId: string, position: 'support' | 'oppose' | 'neutral', date: string]>,
): DemoSeed['votes'] => cast.map(([userId, position, date]) => ({
  id: `lm26-v-${slug}-${userId.replace('lm-user-', '')}`, externalId, userId, position, daysAgo: daysBefore(date),
}))

export const LM26_VOTES: DemoSeed['votes'] = [
  ...votes(BILL.miHb4427, 'mi-hb4427', [
    [JOSH, 'support', '2025-12-08'], [KAREN, 'support', '2025-12-09'], [DEVON, 'support', '2025-12-16'],
    [TREVOR, 'support', '2026-01-05'], [RENEE, 'support', '2026-01-16'],
  ]),
  ...votes(BILL.miHb4768, 'mi-hb4768', [[JOSH, 'neutral', '2025-12-08'], [TREVOR, 'support', '2026-01-05']]),
  ...votes(BILL.miHb5308, 'mi-hb5308', [
    [JOSH, 'support', '2026-03-04'], [DEVON, 'support', '2026-03-04'], [RENEE, 'support', '2026-03-04'],
    [KAREN, 'support', '2026-03-04'], [SOFIA, 'support', '2026-03-04'],
  ]),
  ...votes(BILL.miHb5674, 'mi-hb5674', [[GRACE, 'support', '2026-03-06'], [TREVOR, 'support', '2026-03-06']]),
  ...votes(BILL.miSb0771, 'mi-sb0771', [
    [DEVON, 'support', '2026-01-29'], [JOSH, 'neutral', '2026-02-05'], [SOFIA, 'neutral', '2026-02-05'],
    [MARINA, 'support', '2026-02-06'],
  ]),
  ...votes(BILL.wiAb129, 'wi-ab129', [[KAREN, 'support', '2026-01-05'], [VARSHA, 'support', '2026-02-09'], [TREVOR, 'support', '2026-02-09']]),
  ...votes(BILL.wiAb131, 'wi-ab131', [
    [VARSHA, 'support', '2026-01-22'], [TREVOR, 'support', '2026-01-22'], [SOFIA, 'support', '2026-02-19'],
    [KAREN, 'support', '2026-02-19'], [JOSH, 'support', '2026-02-20'], [AARON, 'support', '2026-02-20'],
  ]),
  ...votes(BILL.wiSb56, 'wi-sb56', [[VARSHA, 'support', '2025-12-23'], [SOFIA, 'support', '2025-12-23']]),
  ...votes(BILL.wiSb628, 'wi-sb628', [
    [VARSHA, 'support', '2026-01-06'], [TREVOR, 'support', '2026-02-19'], [SOFIA, 'support', '2026-02-20'],
    [JOSH, 'neutral', '2026-02-20'],
  ]),
  ...votes(BILL.ilHb1175, 'il-hb1175', [
    [VARSHA, 'support', '2025-12-15'], [KAREN, 'support', '2025-12-15'], [JOSH, 'support', '2025-12-15'],
    [MARINA, 'support', '2026-02-11'], [PAUL, 'support', '2026-02-13'],
  ]),
  ...votes(BILL.ilHb2516, 'il-hb2516', [[VARSHA, 'support', '2025-12-15'], [TREVOR, 'support', '2026-01-12'], [PAUL, 'support', '2026-01-21']]),
  ...votes(BILL.ilHb5268, 'il-hb5268', [[VARSHA, 'neutral', '2026-02-06'], [MARINA, 'neutral', '2026-02-24'], [PAUL, 'neutral', '2026-03-03']]),
  ...votes(BILL.ilSb4025, 'il-sb4025', [
    [VARSHA, 'support', '2026-02-09'], [MARINA, 'support', '2026-02-24'], [JOSH, 'support', '2026-03-04'],
    [KAREN, 'support', '2026-03-04'], [PAUL, 'support', '2026-03-04'], [SOFIA, 'support', '2026-03-04'],
  ]),
  ...votes(BILL.inHb1124, 'in-hb1124', [[JOSH, 'support', '2026-01-13'], [GRACE, 'support', '2026-01-13'], [KAREN, 'support', '2026-01-14']]),
  ...votes(BILL.inSb0006, 'in-sb0006', [
    [KAREN, 'support', '2025-12-09'], [GRACE, 'support', '2026-01-13'], [JOSH, 'support', '2026-01-14'],
    [VARSHA, 'support', '2026-01-14'],
  ]),
  // The one bill the team split on, before it was withdrawn.
  ...votes(BILL.inSb0188, 'in-sb0188', [[JOSH, 'neutral', '2026-01-07'], [KAREN, 'oppose', '2026-01-08'], [GRACE, 'oppose', '2026-01-12']]),
  ...votes(BILL.usHb284, 'us-hb284', [
    [AARON, 'support', '2026-01-06'], [KAREN, 'support', '2026-01-07'], [JOSH, 'support', '2026-01-07'],
    [VARSHA, 'support', '2026-01-07'], [TREVOR, 'support', '2026-01-08'],
  ]),
  ...votes(BILL.usHb583, 'us-hb583', [[AARON, 'support', '2026-01-06'], [RENEE, 'support', '2026-01-16']]),
  ...votes(BILL.usSb1523, 'us-sb1523', [[AARON, 'neutral', '2026-01-06'], [TREVOR, 'support', '2026-01-08']]),
  ...votes(BILL.usHb6668, 'us-hb6668', [[TREVOR, 'support', '2026-01-12'], [AARON, 'support', '2026-02-02'], [VARSHA, 'neutral', '2026-03-03']]),
]

// ── Private notes ────────────────────────────────────────────────────────────
// Wade Rivers's own, which only the demo visitor sees.
export const LM26_NOTES: DemoSeed['notes'] = [
  { id: 'lm26-n-1', externalId: BILL.miHb5308, daysAgo: daysBefore('2026-03-05'),
    content: '<p>Bring printed copies of the testimony on the 11th.</p>' },
  { id: 'lm26-n-2', externalId: BILL.miSb0771, daysAgo: daysBefore('2026-02-06'),
    content: '<p>Call the counties association about who would pay for the evaluations.</p>' },
  { id: 'lm26-n-3', externalId: BILL.wiAb131, daysAgo: daysBefore('2026-02-20'),
    content: '<p>Read Substitute Amendment 2 before Monday.</p>' },
  { id: 'lm26-n-4', externalId: BILL.ilSb4025, daysAgo: daysBefore('2026-03-05'),
    content: '<p>Ask Varsha whether she wants a second person in Springfield.</p>' },
  { id: 'lm26-n-5', externalId: BILL.wiSb56, daysAgo: daysBefore('2025-12-23'),
    content: '<p>Good template for a Michigan lead service line bill.</p>' },
]
