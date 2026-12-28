# Release notes: next release

Releases are published as GitHub Releases (the first is `v2026.10.0`), and the repository holds no release notes file. This page holds the draft entries for the next release, so they're reviewed with the code that earns them. When the release is cut, paste the entries into the release body and clear this page.

Keep each entry to what a deployer or an admin needs: what changed, what to do, and anything that moves. Name no instance or tenant.

## A new bill is no longer lost when its analysis is shed

A bill an instance had never stored, delivered while the AI provider was shedding (429 or 503) on every queue retry, used to be dead-lettered and lost (#1189). The instance now stores the bill, unanalyzed, before it retries, so the hourly AI heal analyzes it once the provider recovers, and the operator dashboard counts it as stalled while it waits. It is listed as a tracked bill with no analysis until then, and it is announced as a new match only once it is analyzed. Nothing to do on deploy. A bill lost this way before the upgrade stays missing until central sends it again; to find one, compare central's matched bills for the instance with the instance's own and re-send the missing ones with central's reprocess.

## Every Congress bill fully ingested

If Congress syncs from GovInfo, every Congress bill now gets a full ingest whether or not it matches an instance's keywords, as Maryland, Virginia, and DC bills already do, so instances covering Congress receive every bill's history, sponsors, votes, and texts. Analysis is unchanged: AI still runs only on keyword and manual matches, and untracked bills send members no notifications. A central whose Congress is still on LegiScan sees no change.

- **Bind `GOVINFO_INGESTOR_QUEUE` for the full pace.** Without it, the backfill below goes to the shared ingest queue, ahead of every instance's LegiScan bills, so central keeps at most 200 of these first ingests waiting there (in place of 2,000), and the backfill takes about ten times as long. Any provider with a queue of its own is held to the same 200 while its queue is unbound. Changed bills already ingested are queued in full either way. To bind it, create the queue (`wrangler queues create central-govinfo-ingestor`), uncomment its producer and consumer in `central/wrangler.toml` as in `wrangler.example.toml`, with `max_concurrency = 1`, and deploy central.
- **A backfill over about four days.** The bills GovInfo hasn't fully ingested, including every untracked bill the cutover moved from LegiScan (about 20,000 for the 119th Congress), are queued at most 2,000 a pass, counting the ones still waiting in the queue. GovInfo passes three times a day (5, 13, and 23 ET), so expect GovInfo's ingest queue, and each covering instance's queue, to stay busy for about four days with `CONGRESS_API_KEY` set. Without the key, each moved bill's first ingest waits for a calendar that never comes and runs three times before it settles, so the backfill takes about ten days. A run that waits uses up none of the bill's three tries.
- **A given-up bill leaves the States page's waiting count.** A moved bill whose first ingest failed three times is no longer counted as waiting, so the count can reach zero.
- **A cutover of another state paces its untracked bills too.** Moving Maryland, Virginia, or DC to its own provider used to queue every untracked moved bill's first ingest in the cutover's first pass. They now take their turn from the provider's per-pass budget (500 for Maryland and Virginia, 200 for DC), and each gets a status stub while it waits. Tracked bills are still queued at once.
- **More storage.** Central's D1 grows by about 45 to 90 MB, and its R2 by about 2.6 to 5.8 GB of bill PDFs, for the 119th Congress. Each instance covering Congress grows too, by roughly 30 MB: an estimate scaled from the 12 to 15 MB measured for about 9,500 fully ingested bills (#831). GovInfo spends no LegiScan calls.

## The tenant login table is now `user_sessions`

Migration 0130 renames each tenant's login table from `sessions` to `user_sessions`, so a bare `sessions` can only mean legislative sessions. Every row and index is kept, and nobody is signed out. `deploy.sh` applies the migration before the new Worker is live, so signed-in requests may fail for about a minute during a deploy.

- **Rolling the Worker back past this release breaks sign-in.** The older Worker reads `sessions`, so every signed-in request fails until you roll forward again or run `ALTER TABLE user_sessions RENAME TO sessions`.
- **Forks that query the table themselves** must change `sessions` to `user_sessions` in their own queries and migrations. Central's `sessions` table (legislative sessions) keeps its name.

## Saved views that combine a year with OR now list fewer bills

The Session year and Session filters now always narrow, as search, My bills, New matches, Not yet voted, and Drafts already did (#1221). The Any of and All of toggle governs only the other filter groups. A saved view that picks a year and other filters with the toggle on OR used to list that year's bills plus every bill that met the other filters from any year. It now lists only that year's bills that meet any of the other filters, so such a view, and its digest news, shows fewer bills. Nothing is rewritten: a view keeps its stored query. To restore the old result, remove the year from the view, or save a view for each year.

The Bills page's filter bar changes with it. It shows the picked years and sessions, then the scope filters that are on, as chips joined by a fixed AND, then the other groups in one bracket opened by an ANY OF or ALL OF toggle. With fewer than two other groups there is no bracket and no toggle. The mobile filter sheet shows the same bar.

## A picked year now includes two-year sessions that met that year

The year filter now means a year sessions met in, not the year a session started (#1330). Picking 2026 lists a 2025–26 session's bills as well as a 2026 session's, so a saved view, a bookmark, or a digest that picks a year may list more bills than before, never fewer. Nothing is rewritten: a view keeps its stored query. Drafts still match their own year.

The year joins a new session status filter (`sessionStatus=current` or `past`) and the named-session filter (`sessionName`, now written `XX:<session name>`; a name without a state still matches it in every state) as one Session filter: their picks combine with OR, and the filter as a whole always narrows, as the year did before. A session is current as the instance's copy of central's session order says; drafts count as current. Before an instance's first copy arrives, and for a state the copy doesn't list, a session is current when it ends this year or later. The facets response counts Current and Past (`sessionStatus`), each year sessions met in (`year`), and each named session (`sessionName`, keyed `XX:<name>`, with `sessionInfo` naming its state and whether it is current). The Bills page's menu for it comes in a later release. Nothing to do on deploy.

## Analyses left on bills an instance never tracked are cleared

Until #1095, central told every instance linked to a bill to analyze it whenever one instance asked (a bulk seed, a keyword sync, a promotion), so an instance could hold a summary, score, and tags on bills that match none of its keywords. They looked tracked, sorted by a score nobody asked for, and turned off the bill list's tracked-first shortcut (#1293). Migration 0136 clears them once on each instance (#1297): a bill with an analysis, no match type, no tracked bill in its companion group, no priority, and no engagement (vote, official position, comment, or note) loses its summary, score, tags, claim sources, and AI status, the same as a bill that stops being tracked (#1296). A pulled companion of a tracked bill keeps its analysis, and tracked bills are untouched. A prioritized or engaged bill is left as it is, because a migration can't tell central about a match type change, so an admin decides. To count what an instance will clear, run the read-only query under "Upgrading" in `docs/content/setup/operating.md` before deploying. Nothing to do after: the migration is idempotent, and a cleared bill is analyzed again only if it later matches.
