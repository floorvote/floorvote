---
title: "Free legislative tracking features for teams"
description: "AI bill summaries with inline citations, member voting, comments, official team positions, email digests, and hearing calendars across all 50 states, DC, and Congress."
---

# What can FloorVote do?

FloorVote is free, open source legislative tracking software that you deploy on your own Cloudflare account. It monitors legislation across all 50 states, DC, and Congress, surfacing the bills that matter to your team — filtered by your keywords, and summarized, scored, and tagged by AI according to your instructions.

Instead of everyone on a team checking legislature websites on their own and trading spreadsheets over email, FloorVote gives the whole team one shared workspace to review bills, vote, discuss, track hearings, and record official positions. Each team gets a private, isolated instance with its own database, member roster, bill list, activity feed, and calendar.

## Set keywords for the topics you care about

Point FloorVote at the states you track—and Congress, if federal legislation matters to you—and you get access to every bill introduced there.

From that full pool, you set keywords for the issues your team actually cares about. Whenever a bill's title, description, or bill number matches one of your keywords, FloorVote pulls it out for a closer look—summarizing, tagging, and everything else below—so nobody on your team has to track the whole legislative session by hand. Bills that don't match stay on the Bills page without AI analysis.

So every bill is one of two kinds:

- **Analyzed bills** match a keyword, or an admin picked them by hand. They get a summary, tags, and a relevance score, and they appear in your feed, notifications, and calendar.
- **Monitored bills** are all the rest. They are searchable, and their status and latest action stay current. Where FloorVote reads a legislature's own data, as it can for Congress, they also carry history, sponsors, votes, and text. An admin can analyze any of them with one click.

## Custom AI summaries, relevance scores, tags

Once a bill matches, AI reads it and produces a plain-language summary, a relevance score, and tags—so your team can tell at a glance what a bill does and whether it's worth their attention. Individual sentences in the bill summary link directly to the passages of the bill that it is summarizing, so you can easily find a specific provision buried in a huge bill.

You control how the analysis works: write your own directions for what "relevant" means to your team, and the AI scores bills and pulls tags from your own taxonomy accordingly. The full bill text, fiscal notes, and amendments are all accessible right there next to the summary.

## Voting

Team members record how they feel about a bill by voting support, oppose, or neutral.

Admins can make prioritized bills show up in each member's sidebar as a standing reminder to vote on them.

## Commenting

Team members discuss each bill on its page with comments and reactions, file attachments, and personal notes. The page also shows who changed the bill's priority, position, or custom fields, and when.

## Set positions

Once the team has talked a bill through, admins can set the team's official position. That's the position your team might point to publicly or share with a coalition.

## Notifications

Admins decide whether FloorVote emails members at all, and each person chooses which emails they get.

**Admins:** in the **Emails** box on the Config page, **Send email to members** is the one switch. Turn it off and FloorVote stops the email digest, the week ahead email, short-notice hearing alerts, and mention and reply emails for everyone, after asking you to confirm. Sign-in links, invites, and email-change confirmations still send, and people still see mentions and replies in FloorVote. The same box sets **Week ahead email day**, the day that email goes out for everyone, so you know when events need to be on the calendar. It starts on Friday for a new instance.

**Everyone:** each person's own settings are on the **Notifications** tab, next to Account. It looks the same for every role, and each setting says what it does.

- **Email digest.** One email that sums up activity on your team's bills, sent only when something changed. In the menu beside its heading, each person chooses how often: every morning, or once a week on a weekday they pick. It has three parts:
  - **Activity on prioritized bills:** legislative activity and FloorVote activity, like comments and team positions.
  - **New bills that match your team's keywords:** newly filed or prefiled bills that match, waiting for a priority.
  - **Views you follow:** you get what changed in each one you follow, even with the other two parts off. A view is a filtered list of bills; to follow one, click the envelope beside it in the Views menu on the Bills page. They show as chips, and you can remove one there.

  A bill with a priority that's also in a view you follow appears once, under prioritized bills. If you've turned that part off, it appears in the view.
- **Hearings and team events.** One switch, **Get hearing emails**, covers two emails: the week ahead email, with hearings on prioritized bills and events on your team calendar for the upcoming week (the card says which day it's sent), and an email right away when a hearing on a prioritized bill is set, moved, or cancelled with less than two business days' notice.
- **Comments.** Mentions of you, your role, @admins, or @everyone always send an email. "Someone replies on a bill you commented on" has your own switch, and covers FloorVote and email.

Everything starts on for every person, with the digest every morning. When an admin has turned off email to members, a line at the top of the tab says so, and the email settings are disabled. The replies switch still works, since it also covers FloorVote. (If your instance calls its group something else, such as a coalition, the settings on that tab use that word.) Links in emails go straight to the setting that stops them, and older links still land in the right place.

## Feed

A single feed shows everything happening across your tracked bills and your team — new bills, status changes, comments, votes, and position changes — so members can stay on top of the conversation without digging through individual bill pages.

Prioritized bills (and any bill your team comments, votes, or takes a position on) get their own cards. Legislative movement on the rest of your analyzed bills rolls up into a single expandable daily row (*"Updates on N bills with no priority"*), ranked by relevance, so routine movement never crowds out your top bills or floods email digests. Admins can assign a priority right from the row.

## Searchable bills page

Every bill in the states you are tracking is accessible on one page.

Search covers bill numbers, titles, abstracts, and AI summaries, and a comma-separated list of bill numbers pulls up a whole batch at once. Filters narrow the list by state, session, status, tag, committee (current or any referral), priority, position, and custom fields. Where a state publishes its own data, statuses group by stage, so bills compare across states.

### Triage new matches

Each newly matched bill waits for an admin to give it a priority or dismiss it, marked "New" until they do. A New matches filter lists what's waiting, a minimum relevance score keeps weak matches out, and the team's feed gets a daily row of new matches.

### Saved views

Save any combination of filters as a named view the whole team shares, such as one per committee, issue area, or member's beat. A view can be bookmarked, sent as a link, or followed: the envelope beside a view emails you what changed in it, on your digest's schedule, with one click. The envelope shows while your team sends email to members.

### Bulk edit bills

Admins can select bills and edit them together—set a priority, record the team's position, or fill in custom fields across the whole selection in one step.

## Shared calendar

Hearings on your prioritized bills land on a shared calendar as they're scheduled, alongside your own events, dates from your custom fields, and, where a state publishes one, the legislature's own calendar. Members can subscribe from Outlook or Google Calendar, and you can import a spreadsheet or .ics file of events.

## Custom fields

Track whatever else matters to your team with custom fields you define yourself: perhaps a "Testimony submitted" checkbox, a "Lead person" dropdown, or a "Draft amendment" text field.

## Roles and permissions

Not everyone on a team needs the same level of access. FloorVote has three permission levels—owner, admin, and standard member—plus roles you define yourself, like committees, so you can group members however your team actually works.

Admins can also restrict voting on a per-member basis, for cases where someone should be able to follow and discuss bills without casting an official vote.

## Companion bills

When legislators file companion bills in both chambers, FloorVote combines the pair so there's just one place for your team to discuss. Comments, votes, priority, and position are all on that one page, though each bill's status is still being tracked individually. Admins can group or split bills by hand.

## Try it

See FloorVote in action at this [demo site](https://demo.floorvote.org/).
