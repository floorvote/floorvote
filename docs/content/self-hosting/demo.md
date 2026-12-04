---
description: "Run a public, no-signup FloorVote instance by deploying a tenant with DEMO_MODE enabled, and choose which bills and content the demo shows."
---

# Public demo site (optional)

Most deployments don't need this — **skip this page and every tenant is a normal, sign-in-required instance.**

A "demo site" is just a regular tenant deployed with one extra var, `DEMO_MODE = "true"` (in `[env.<id>.vars]` in `api/wrangler.toml`), and a reset cron. The flag turns the tenant into a public, no-signup showcase:

- **Auto-login.** Visitors without a session are silently signed in as a shared demo user — no magic link.
- **No outbound email.** Digests and notifications are never sent from a demo tenant.
- **Additive actions only.** Visitors can comment, vote, react, take notes, and set priorities, positions, and custom fields. Destructive and admin actions are refused. See [What a visitor can change](#what-a-visitor-can-change) below.
- **Reset every six hours.** A cron at 00:00, 06:00, 12:00, and 18:00 UTC resets and re-seeds the tenant to a known state. You add that cron yourself (see below). You can also trigger a reset by hand with `POST /api/internal/demo-reset`.

To run one, deploy a tenant as in [Adding tenants](/self-hosting/tenants), with `DEMO_MODE = "true"` added to its vars (see [Choosing the demo content](#choosing-the-demo-content) for what else the seed controls). Change one thing in its config block: replace the two crons in `[env.<id>.triggers]` with the reset cron, because a demo tenant never sends digests or re-runs AI, and any cron it receives runs the reset.

```toml
[env.<id>.triggers]
crons = ["0 0,6,12,18 * * *"]
```

To not run a demo, just leave `DEMO_MODE` out.

## What a visitor can change

A demo is a showcase, and a showcase nobody can touch reads like a screenshot. So a `DEMO_MODE` tenant accepts the **additive member actions** — post a comment, edit your own, cast or clear a vote, react, write a personal note, set a bill's priority or official position, fill in a custom field, dismiss a single new match — and refuses everything else. Visitors share one login, so a destructive action would leave the demo broken for the next visitor until the reset; an additive one is just the product working.

The server is the enforcement point. `DEMO_WRITE_ALLOWLIST` in `api/src/middleware/auth.ts` names every permitted method-and-path, the guard refuses every other non-GET request under `/api/` regardless of who is signed in (superadmins included), and a test fails if any registered route is neither allowed nor explicitly denied. The app disables the matching controls so a visitor sees the state rather than an error; admin controls carry a "Locked in demo mode" tooltip alongside an in-page notice.

Because auto-login hands every visitor a session with no interaction, those writes are anonymous by construction, so two limits sit behind them: allowed writes are rate-limited per client IP (the optional `DEMO_WRITE_RATE_LIMITER` binding — see `api/wrangler.example.toml`; without it the check fails open), and any one bill accepts at most 60 live comments. A visitor never meets either — the busiest seeded bill carries 8 comments — but together they keep a script from growing the tenant between resets. Reactions need no such limit: a reaction must be one of the eight emojis the picker offers, so the chips one comment can carry are bounded at eight by construction.

Reads have no limit in the app: the guard passes every `GET` straight through, so a script looping over bill texts, exports, or filtered lists is never metered. If your demo is public, add a Cloudflare [rate limiting rule](https://developers.cloudflare.com/waf/rate-limiting-rules/) scoped to the demo's hostname. It runs before the Worker, so a blocked request costs nothing. Keep it generous: one page load fans out to about ten API calls, and a group demo from one office shares one IP, so something like 300–600 requests a minute per IP fits. On the Free plan that's 50–100 requests per 10 seconds, the only counting period offered. Scope the rule to the demo's hostname rather than turning on zone-wide Bot Fight Mode, which on the Free plan challenges every non-browser client in the zone. That includes the calendar apps polling your other tenants' iCal feeds and the link-preview fetchers that unfurl shared links.

Refused: deleting comments, inviting or removing members, creating or renaming roles, bill-list bulk actions, calendar event creation, edits, deletion, restore, import and subscribe, draft-bill editing and link-and-merge, account deactivation and deletion, and logout.

Two deliberate exceptions to the pattern:

- **Module toggles still work.** The sidebar's **Customize widgets** panel — the admin-only link pinned above the user section — is live, so visitors can turn the optional widgets on and see what they do. The reset puts them back to the seeded state.
- **The Feedback link is hidden, not disabled.** It's the one control removed outright rather than greyed out — a shared demo login can't produce feedback anyone could act on.

## Running AI on a demo

A demo tenant never calls the model, so its bills carry no summaries or citations until an operator asks for one analysis. Send central's targeted reprocess a direct call with the admin secret and `operatorAi`:

```bash
curl -X POST "$CENTRAL/api/tenants/reprocess/<tenant-id>" \
  -H "x-admin-secret: $ADMIN_SECRET" -H "content-type: application/json" \
  -d '{"billIds": [12345, 12346], "operatorAi": true}'
```

`billIds` are central's bill ids for bills the demo already tracks, and `operatorAi` is honored only with `billIds`. Central honors it only on a direct call like this one. A request that arrives through a tenant's service binding, which is everything a demo visitor can reach, has the flag dropped, so no visitor can cause a model call.

Run it after the demo's first reset, so the analysis reads the seed's AI instructions, and again whenever those instructions change.

### Seeding a demo's bills

Seed each covered state's full session (`scripts/seed-legiscan.ts --from-dir` with the whole bulk dataset and `--tenant`), not a slice of it. A seed's companion-bill comments land only when both bills of a pair are in the tenant, and a companion that doesn't match the keywords arrives only as part of its full session, because a demo never pulls companions on its own.

### Loading a whole Congress into a demo's central

A federal bill the demo's instance does not track is a stub in central: a title, a status, and a last action, with no history. Load a whole Congress (the 119th has about 20,300 bills) without touching any other instance that central serves by running `scripts/seed-govinfo-stubs.ts`, which reads GovInfo's public Bill Status zips (no key, no LegiScan request) and inserts only the rows central does not hold. It links no instance, queues nothing, and never changes a bill central already holds, so a second run changes nothing.

```bash
# Count first, from the eight zips GovInfo publishes. Writes nothing.
npx tsx scripts/seed-govinfo-stubs.ts --dry-run
# Then load, leaving out the bills central already holds (one native key like 119/HR3132, or one central bill id, a line each).
npx tsx scripts/seed-govinfo-stubs.ts --remote --skip-file held.txt --db-name <central D1> --env <wrangler environment>
```

A `--remote` write needs both `--db-name` and `--env`, and the script prints the database it is about to write. Run it against the demo's own central, never the primary one. Central must have synced the Congress once, because the script reads the session's id from `provider_ids`. `--from-dir <path>` reads zips you downloaded, and `--local` writes the local database. Link the bills to the demo's instance afterward with `POST /api/tenants/seed-session/<tenant-id>?sessionId=<id>&skipQueue=true`.

Before loading, confirm `CONGRESS_API_KEY` is not set on that central. With a key, the sync adds each bill's meetings to the hash it compares, which the script does not, so the sync would see every stub as changed.

Do not run the GovInfo snapshot sync on that central after the load: no forced sync (`POST /admin/providers/govinfo/sync`), and not the hourly cron (confirm GovInfo does not own US there, or that the cron does not reach it). The sync links every bill it lists to every instance tracking US and queues their keyword matches, so it would link all of the stubs to the demo's instances, which is what the script avoids. It would also rewrite any stub whose file has changed without the dated fields below, since only the script stores them.

The record the script writes keeps each bill's dated status changes and actions, so the freeze below can date a stub: a stub introduced after the date is deleted, and one whose status changed after it gets the earlier status and last action. The sync's records never have these fields, so a production central is unchanged.

### Freezing a dated demo's bills

A demo whose seed declares a date shows the legislature as it stood on that day. Its bills arrive from central in their current state, so once they have all arrived, freeze them. Wait until the instance's queue consumer has been idle (no bill delivery for a few minutes): the step stops deliveries the moment it starts, so a bill still on its way never arrives, and a delivery already being stored can write a status over the one the step set.

The step does a slice of the bills a call (25 rounds of 90 bills by default, about 6 seconds) and answers `done: false` until every bill is done, so a large set takes several calls. Call it until it says `done: true`:

```bash
until curl -sf -X POST "$DEMO/api/internal/demo-freeze" -H "x-admin-secret: $CENTRAL_ADMIN_SECRET" \
    -H "content-type: application/json" -d '{"rounds": 25}' | tee /dev/stderr | grep -q '"done":true'; do sleep 1; done
```

`rounds` is optional (1 to 50, default 25). Each answer carries the running counts for the whole pass and `cursor`, the last bill done. A call that fails (central unreachable, a timeout) changes nothing beyond its last whole round: call again and it resumes there. The instance stops taking deliveries from the first call, but is marked frozen (the `demo_bills_frozen` row) only when the last slice finds no bill left, so `done: true` is the only sign that the whole set was frozen. Each slice costs about 100 D1 queries and calls to central, well inside the 1,000 a Worker invocation may make, which a single pass over about 22,000 bills would not be.

The step deletes every bill introduced after the date, with its comments, votes, and other rows. It sets each remaining bill's status, last action, action history, and texts back to what they were on the date. From then on the instance ignores every bill delivery from central, forced ones included. The answer counts what it deleted and trimmed, and counts the bills it deleted because central could not say what their status was on the date (`unresolvedDropped`: a federal bill whose status has changed since, a Wisconsin bill vetoed since), since a bill showing a later status is worse than a missing one. A bill like that is kept, and named by id in `unresolvedProtected`, when the seed gives it a priority or it carries a comment, vote, position, note, field value, or calendar entry: change the seed or the content, then run the freeze again. It never changes an AI summary: it counts the ones written from a text dated after the date, so you can decide whether to run them again.

Then check the run:

1. Run it again until it says `done: true`. The second pass's answer should report `deleted: 0` and `trimmed: 0`. If it reports more, a delivery was still being stored during the first run, and the second run has now corrected it.
2. Compare the counts with central. The first answer's `bills` (which includes the deleted ones) should equal the number of bills central links to the instance: `SELECT COUNT(*) FROM bill_tenants WHERE tenant_id = '<tenant-id>'` on central's database. So should the second answer's `bills` plus the first answer's `deleted`. A smaller number means some bills had not arrived when the step stopped deliveries. In that case undo the step (below), let the deliveries finish, and run it again.

This route, with `CENTRAL_ADMIN_SECRET`, is the only way to run the step today. The instance's `CentralApi` binding has a `demoFreeze({ rounds })` method that runs one slice of the same step, but nothing calls it yet, so an instance that holds no `CENTRAL_ADMIN_SECRET` cannot be frozen until central gains a route that does.

It is safe to run again, including after a run that failed partway: the next run finishes it. It refuses to run on anything but a demo whose seed has a date. To undo it, delete the `demo_bills_frozen` row (and the `demo_freeze_progress` row, if a freeze was left unfinished) from the instance's `association_config` table, then have central send the bills again (`POST /api/tenants/reprocess/<tenant-id>` on central, repeated with the `nextOffset` it returns until `hasMore` is false). Central still links the deleted bills to the instance, so they come back.

## Choosing the demo content

The demo's content — its personas, county names, comments, calendar events, keywords, AI context, and tag taxonomy — is data, described by a *seed*. Seeds live in `api/src/lib/demoSeeds/`, one module each, and are registered in `api/src/lib/demoSeeds/index.ts`. `api/src/lib/demoReset.ts` is the machinery that writes a seed to the database; it holds no content of its own.

`DEMO_SEED` picks which seed a tenant uses, by registry key:

```toml
DEMO_MODE = "true"
DEMO_SEED = "lake-michigan"
```

Leave `DEMO_SEED` out and the tenant gets `lake-michigan`, a Great Lakes water policy team tracking bills across Michigan, Wisconsin, Illinois, Indiana, and Congress. `lake-michigan-2026-03` is the same team on a fixed date, March 6, 2026, with only real legislative activity: every action and hearing is on the day it happened (see "A dated demo" below). An unrecognized value fails the reset loudly rather than falling back, so a tenant pinned to a seed that no longer exists stops resetting until you change or remove `DEMO_SEED`.

### A dated demo

A seed may declare a `date` (a calendar day) and an optional `timeZone` (default `America/Chicago`). That is the seed's "today", the Demo date. `lake-michigan-2026-03` declares 2026-03-06. On a demo running a dated seed:

- The reset counts every seeded day offset (`daysAgo`, `offsetDays`, `createdDaysAgo`) from the start of that date instead of from the real clock, so seeded timestamps are the same on every reset.
- `GET /api/config` carries `demoDate` and `demoOffsetDays`, the whole days between today in the seed's time zone and the date. Both are absent on every other instance, so a normal instance and an undated seed read the real clock.
- The web app measures relative times from the real clock minus that offset (`displayNow` in `web/src/lib/time.ts`), so a comment seeded two days before the date reads "2d ago".
- A visitor's writes (comment, vote, reaction, note, priority, position, custom field value, and the feed events, activity lines, and notifications they make) are stamped with the demo's now: the real instant minus the offset, never earlier than the start of the date (`api/src/lib/demoClock.ts`).
- The calendar treats the date as today. The agenda and month view mark it, the month view opens on its month and the Today button returns there, and an event before it reads as past (`todayIso` in `web/src/lib/calendarGrid.ts`). On the server, every window that decides what is upcoming counts from the date at both ends (`demoToday` in `api/src/lib/demoClock.ts`): the calendar's default 90 days back and 365 ahead, the 30-day upcoming count and sidebar hearings, the subscribed feed's week back, and the two-day grace for a cancelled event. A hearing dated after the window but before the real day is not upcoming.

The server and database clocks are not moved, and sessions, rate limits, caches, and the reset schedule stay on the real clock. The offset is whole days, so the demo's time of day is the real time of day, and the demo's now is the real now moved back that many days.

The seed writes `ai_context`, `relevance_question`, `tag_taxonomy`, and `keywords` itself on every reset, so a demo tenant's content comes entirely from its seed module — there's no separate configuration step.

A seed also carries the team field changes its bills show as activity lines in the comment thread: who set a priority, official position, or custom field, from what to what, and how many days ago. Every reset deletes all of a demo's field changes, including the ones visitors made by changing a priority, position, or custom field, and writes the seed's back, so a thread never keeps a line about a change the page no longer shows. The reset also deletes the `grouped` and `split` events that record companion groups, so a demo shows no grouping line: such a line is dated when the group formed, while the seeded comments are re-dated on every reset, so it would drift out of step with them and then vanish. The groups themselves are not touched. Write each field's changes so its newest one ends on the value the seed sets for it. A change on a bill the tenant doesn't have is skipped, like the rest of a seed's bill rows.

A seed can also engage the companion side of a group. Lake Michigan carries comments, reactions, member votes, and a note on the identical companions of four tracked bills (Wisconsin AB131 and SB56, and the federal HB284 and HB6668), so once those companions are delivered into the tenant, each group's page shows comments from both bills in one thread, the line that says comments and votes are shared with the companion, and the companion badges. Until a companion is in the tenant, its rows are skipped, like the rest of a seed's bill rows. A demo also hides the title-matched suggestion, the line an admin's bill page shows when another bill looks like a companion, so a reset never leaves one for a visitor to act on.

A seed can also carry activity on bills with no priority (`noPriorityEvents`), so the feed shows its daily row ("Updates on N bills with no priority"). A demo's central runs no crons, so the other bills it delivers never move on their own. Lake Michigan gives twelve of them a handful of their own real actions (each verbatim from the bill's stored history, shown on a recent day, in the order the bill took them). The reset writes those events, then one `no_priority_updates` row for each UTC day they were stored on, at the day's first event, as the queue processor does. A day gets a row only if the tenant holds one of its bills and has analyzed it, and a delivered bill is analyzed only when it matches the demo's keywords, so a seed picks bills that do (a test runs the keyword matcher on each). These bills have no priority, comment, vote, or position, so each lands in the row and none gets a card of its own. Write them to the feed's rhythm: the row never leads a day, rows come about one for every three to five of the team's cards, most days have two or more bills, and an occasional day has one, which the feed draws as that bill's full card.

A seed also carries its saved views, four named bill-list filters written for that demo's audience. The view switcher shows nothing on an instance with no views, so without them a visitor would never see the feature. Every reset deletes all of a demo's saved views and writes the seed's back, so a view added, changed, or removed between resets does not survive. Each view stores the bill list's own query string, and each combines several filters the way a team would (for example, a custom field plus an official position). At most one is an OR view: `match=any` across two or more filter dimensions, the OR group operator. Write views from what the seed itself installs (priorities, positions, custom field values), so each returns bills whatever the AI tagged. Do not filter on a subject: a seed writes none, a bill page shows subjects as the legislature's, and an operator can hide them for a whole tenant. A test checks that every view returns at least one bill, that each dimension of the OR view does on its own, and that no view uses a subject.

### Adding another demo

1. Copy the `lakeMichigan/` folder in `api/src/lib/demoSeeds/` to a new folder and edit it. It exports a `DemoSeed`: the type is the contract, and its comments explain the conventions (day offsets, timestamp format, mention markup, saved views). The seed's `slug` is the key operators will type.
2. Register it in `DEMO_SEEDS` in `api/src/lib/demoSeeds/index.ts` under that key.
3. Choose its scope. A multi-state seed lists its states in `stateCoverage`, as Lake Michigan does. A single-state seed sets `stateCoverage: null` and relies on the tenant's `STATE` var, and the reset then writes no coverage list.
4. Deploy the tenant with `DEMO_MODE = "true"` and `DEMO_SEED = "<your key>"` in its vars.

## Wiring a demo site into the deploy smoke check

The central deploy ends with an optional post-deploy smoke check (`smoke:central`) that exercises the bill-text path end to end through the tenant-to-central binding — the one path that quietly returns 403 if the deny-by-default surface (`central/src/lib/tenantSurface.ts`) is missing an allowlist entry. It's **opt-in via `SMOKE_BASE_URL`**:

- **`SMOKE_BASE_URL` unset (the default)** → the check is skipped (exit 0). A deployment without a demo site won't fail its deploy here.
- **`SMOKE_BASE_URL` set to a `DEMO_MODE` tenant** (inline in the `smoke:central` script, or exported by your deploy environment) → the check runs against it. A demo tenant is the easiest target because its shared auto-login session needs no cookie. To probe a normal tenant instead, also set `SMOKE_COOKIE` to a valid session cookie.
