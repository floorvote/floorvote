---
description: "How to move Congress (US) from LegiScan to GovInfo Bill Status: the switch or cutover, the optional Congress.gov key for committee meetings, what changes when the 120th Congress begins, the session slug, and the data credit."
---

# Congress from GovInfo

By default, Congress (`US`) syncs from LegiScan, like every other state. This page covers the opt-in alternative: the `govinfo` provider, which reads the official, public-domain Bill Status data that GovInfo publishes for the Government Publishing Office (GPO) and the Library of Congress. It spends no LegiScan calls on Congress, and it adds what LegiScan's Congress data lacks: Congressional Research Service summaries, the official relationship between identical House and Senate bills, member votes named by Bioguide id, and committee codes that stay the same from one Congress to the next.

Nothing here is required. A deployment that does nothing keeps syncing Congress from LegiScan, and the rest of this page doesn't apply to it. Moving Congress is one admin call to central: a *switch* when no instance tracks Congress yet, or a *cutover* when some do. Both are below. (The dashboard's States page calls a switched state "Claimed".)

## What it needs

- **Bills and votes need no key.** Bills come from GovInfo's Bill Status bulk files. Each House and Senate roll call a bill links comes from the House Clerk's and the Senate's own files, which name every member's vote.
- **Committee meetings need an optional key.** Hearings, markups, and meetings come from the Congress.gov API, which needs a free api.data.gov key. Without one, Congress's bills and votes still sync, and every calendar for Congress stays empty. Sign up at [api.congress.gov/sign-up](https://api.congress.gov/sign-up/), then set it as a secret on central, from inside `central/`:

  ```bash
  wrangler secret put CONGRESS_API_KEY --env legiscan
  ```

  Use your central's environment name if it isn't `legiscan`. Central sends the key only in an `X-Api-Key` header to `api.congress.gov`, never in an address, a log, or anything it stores. It asks for no more than 10 requests a minute.

## Turn it on when no one tracks Congress yet

If no instance has Congress bills linked, a switch is enough. Set the key first if you want the calendar (see [Committee meetings](#committee-meetings-and-the-first-read)), then switch `US` with the admin secret:

```bash
curl -X POST "$CENTRAL/api/admin/state-providers/US" \
  -H "x-admin-secret: $ADMIN_SECRET" -H "content-type: application/json" \
  -d '{"provider":"govinfo"}'
```

Central answers 200, and the state starts syncing from GovInfo once at least one active instance covers `US`. The hourly job does its first full read at its next full pass (5, 13, and 23 Eastern), or you can start it now with `POST /api/admin/providers/govinfo/sync`, which reads in full. A full read of the 119th Congress downloads eight zip files, 54 MB in all, and takes a few seconds of CPU, so no `cpu_ms` limit needs to change.

If an instance does track Congress bills from LegiScan, central answers 409 and names the instances and how many bills they track. The row doesn't change. Only a cutover moves those bills.

## Move a deployment that already tracks Congress

A cutover moves Congress's bills and legislators to GovInfo without writing to any instance's database. Each matched bill keeps its row and its handle, so every instance's copy and every link to it stay as they are. There is no dashboard control for it: the switch and the cutover are admin routes, called with `x-admin-secret`, and the States page on the dashboard shows the result ("Claimed" or "Cut over", with the date).

1. **Bind GovInfo's ingest queue (`GOVINFO_INGESTOR_QUEUE`) before you cut over.** Create the queue (`wrangler queues create central-govinfo-ingestor`), uncomment its producer and consumer in your `central/wrangler.toml` (copied from `wrangler.example.toml`), keep the consumer at `max_concurrency = 1`, and deploy central. Without the binding, GovInfo's ingests share central's queue with LegiScan's bills, and every instance's LegiScan ingests wait behind the cutover's.
2. **Set `CONGRESS_API_KEY` first, and wait for the `warm/119` row before you confirm,** if you want committee meetings. Once the key is set and an instance covers `US`, central's hourly job reads Congress's committee meetings into its cache while LegiScan still owns `US`. It shows them nowhere and changes no bill until the switch. The first read takes one to two days. [Committee meetings](#committee-meetings-and-the-first-read) explains how to check for the row and why the wait matters.
3. **Run the dry run.** It reads GovInfo's files for the current Congress and matches them to the bills and legislators central holds, and it writes nothing but the API call log:

   ```bash
   curl -X POST "$CENTRAL/api/admin/state-providers/US/cutover" \
     -H "x-admin-secret: $ADMIN_SECRET" -H "content-type: application/json" \
     -d '{"provider":"govinfo"}' > us-cutover-dry-run.json
   ```

   The dry run reads about 850 bill files and their roll calls in one request, which takes about eleven minutes. A read that fails for a moment (a 502, 503, or 504, a 429, or a dropped connection) is tried again, up to three times in all, with a pause of a few seconds. Any other failure, or a third failure of the same read, stops the dry run with nothing changed, and you can run it again.

4. **Read the report.** It lists the bills that matched and the ones that didn't on each side, the legislators matched by Bioguide id and by name (name matches are weak when chamber and district don't both confirm), any ambiguous or conflicting matches, the tracked bills whose keywords the new titles won't match, and, once the `warm/119` row exists, the calendar entries that keep their identity, are cancelled, or are added. Before the row exists, the calendar part counts no bills. Every legislator LegiScan holds a Bioguide id for is matched on it, whether or not they sponsor a bill the plan reads, and keeps their person id, so no member ends up with a second `people` row. Those GovInfo names on no bill read show LegiScan's name. A legislator with no Bioguide id is matched by name against the sponsors of the tracked bills. Members of earlier Congresses move too and lose LegiScan's profile link on their old bills, as every matched legislator does.
5. **Confirm.** The same request with `?confirm=true` carries out the cutover and starts GovInfo's first sync. The response says how many bills and legislators moved, and whether that sync worked. If it reports an error, the cutover stands, and the hourly sync tries again. That sync covers bills only. Congress's committee meetings reach instances' calendars with the next hourly body-event job, or at once if you run `POST /api/admin/providers/govinfo/sync` right after you confirm.
6. **Undo it if needed.** `POST /api/admin/state-providers/US/undo-cutover` is a dry run too, and `?confirm=true` puts Congress back on LegiScan.

**A demo or seeded deployment** should keep exactly the bills it holds, so it confirms with `?confirm=true&sync=false`. The cutover then moves the bills and legislators as usual and skips GovInfo's first sync, which would create every bill GovInfo lists for the Congress (about 20,000) and send them to instances. Instead it queues a first ingest for each moved bill only, and it writes GovInfo's sessions with their sync switched off, so no scheduled pass brings in the rest either. The response reports `sync: { skipped: true, ingestsQueued, tracked, untracked, sessionsSyncOff }`. If you later want the whole Congress, turn each GovInfo session's **sync enabled** switch back on under **Sync schedules** in Settings, or send `PUT /admin/dash/sync/session/:sessionId` (authenticated with `Authorization: Bearer $ADMIN_SECRET`, not `x-admin-secret`) with `{"syncEnabled":true,"fullSyncHoursEt":[5,13,23],"rawSyncHoursEt":[]}`, and the next full pass brings in every bill. Undoing the cutover switches the sync it turned off back on. If the response carries an `error` in place of the counts, the cutover stands but some first ingests may not have been queued. Don't run a sync. Queue each moved bill with `POST /api/admin/reingest-bill/:id`, which runs the same quiet first ingest.

The first sync queues a first ingest only for the moved bills an instance tracks, and for the identical companions of tracked bills, on GovInfo's own queue when it's bound. Each reads the bill's file and roll calls and downloads its texts, and makes no LegiScan calls. Every other moved bill reaches instances as a monitor stub with GovInfo's status, and keeps LegiScan's history, sponsors, calendar, texts, supplements, amendments, and votes until an instance tracks it. Its first GovInfo ingest then replaces them with GovInfo's, just as quietly, so no bill's page goes empty along the way, and a bill that is never ingested again keeps LegiScan's. The dashboard's States page counts only the moved bills still queued ("waiting for first ingest"). After a cutover, ask the admin of each instance that covers Congress to re-pick the committees in their event rules, because GovInfo mints its own committee ids. The [sync pipeline notes](https://github.com/floorvote/floorvote/blob/main/docs/internal/sync-pipeline.md) cover what a cutover does to calendars, ids, and queues in full.

## Bill text

Each text version of a bill is stored as formatted HTML, rendered from the XML that GovInfo publishes beside each PDF, so members read sections, numbering, headings, tables, and quoted amendments, with the quotation marks the printed bill has, and a summary's citations highlight the passage in the text. Central checks that every word of the XML is in the page, in order, and stores the PDF instead, as before, whenever the XML can't be used: public laws, which have no bill XML, a few very large omnibus bills, and any file that fails the check. A text already stored as a PDF stays one until it is fetched again by force (`POST /api/admin/refetch-bill-text/:billId`), which converts it.

## Committee meetings and the first read

Once `CONGRESS_API_KEY` is set and at least one active instance covers `US`, central reads committee meetings every hour and keeps them in its `provider_cache` table, so it never reads a meeting twice. It does this whether GovInfo or LegiScan owns `US`. While LegiScan owns it, the meetings only fill that cache: central shows them on no calendar and attaches them to no bill until you switch. The 119th Congress had 2,767 meetings in October 2026. A pass reads at most 60 meeting details an hour, paced at 10 requests a minute, so the first full read takes about one to two days after the key is set. To start the first pass now rather than at the next hour, run `POST /api/admin/providers/govinfo/sync` with the admin secret. While LegiScan owns `US` it syncs no bills, and it answers when the pass ends, up to about eight minutes later. Its answer's `warmed` list says how the pass went: `{"state":"US","ok":true,"warm":false}` while meetings remain to be read, `"warm":true` once the row is written, and `"ok":false` with the error when the pass failed (an `HTTP 403` means the key was refused). If warming keeps failing, the hourly job emails the addresses in `ALERT_EMAILS` once it has failed for four hours (`cron failed: govinfo-body-events`, naming the Congress and the error), again every four hours while it goes on, and once more (`resolved: govinfo-body-events`) when a pass works again, all in one email conversation in Outlook and Apple Mail. Without a key, nothing warms and nothing alerts.

Until that read finishes, GovInfo can't say a bill has no meeting, because the meeting may be one not read yet. Central marks the read as finished by writing a `warm/<congress>` row for `govinfo` into `provider_cache`: `warm/119` for the 119th Congress, which is the row a cutover before January 3, 2027 needs. **When you cut over, wait for that row before you confirm.** A cutover on or after January 3, 2027 plans against the 120th Congress and needs `warm/120` instead. `warm/119` stays in the table until March, so finding it then says nothing about the 120th. If GovInfo owns `US` before the row exists:

- Bills sync with no calendar at all, which central treats as no word on the entries a bill already has.
- A bill that moved in a cutover keeps the hearings it carried from LegiScan, but only for so long. After three ingests with no calendar, central stops waiting and cancels them, so a busy bill that is ingested that often before the read finishes loses its LegiScan hearings. The meetings the read finds are added to its calendar afterward.

Check for the row with:

```bash
npx wrangler d1 execute central-bills-ls --remote --env legiscan \
  --command "SELECT key, updated_at FROM provider_cache WHERE provider = 'govinfo' AND key = 'warm/119'"
```

Use your central's database and environment names. A switch made after the row exists gives each moved bill its calendar on its first ingest. If you switched first, every record changes once when the row appears, so tracked bills are ingested again, now with their calendars. A meeting that can't be read three passes in a row is set aside and the operators get one email, and it counts as read for this purpose, so one broken meeting can't hold every calendar back.

## Cutting over after the 120th Congress begins

There's no deadline, but the date of a cutover decides which Congress it moves. A cutover reads GovInfo's files for the Congress in session that day, and the 120th Congress begins at noon on January 3, 2027.

- **Before January 3, 2027,** the cutover moves the 119th Congress's bills to GovInfo.
- **On or after it,** the cutover moves the 120th Congress's bills. The 119th's stay on LegiScan's data, as they were on the day of the cutover, since LegiScan stops syncing Congress then. The 119th Congress has ended by then, so little changes on its bills afterwards, but a late action, such as a law signed or numbered after the cutover, won't reach them. Teams keep every bill, comment, and link either way.
- **LegiScan creates its 120th Congress session around the same day.** Each session gets a URL slug that is unique within its state (see [The session slug](#the-session-slug)). Whichever session is created first takes the plain slug, `120th-congress`, and the other gets `120th-congress-2`. Once GovInfo owns `US`, LegiScan no longer syncs it, so a cutover that lands before LegiScan creates the 120th leaves the 120th Congress the plain slug. If LegiScan has already created its session and put bills in it that GovInfo doesn't match, that session holds the plain slug, and every 120th Congress link ends in `-2`. A cutover gives GovInfo's session the plain slug when LegiScan's holds no bills afterwards (see below).

## The session slug

A session's slug is unique within its state and never changes, with one exception: a cutover.

When every bill of LegiScan's 119th Congress session moves to GovInfo, which is the usual case, the cutover gives GovInfo's session the plain slug and renames LegiScan's, in the same batch as the move. LegiScan's session becomes `119th-congress-legiscan`, GovInfo's becomes `119th-congress`, and no moved bill's URL changes: `/US/119th-congress/HB1` still reaches it. The same holds for a session LegiScan created but put no bills in, such as an early 120th Congress. The dry run says which slug each new session will get, and which old session is renamed, under `slugs`. An undo puts both slugs back.

When some of LegiScan's bills stay behind because GovInfo has no matching bill, LegiScan's session keeps `119th-congress` and GovInfo's becomes `119th-congress-2`, so a moved bill's URL changes to `/US/119th-congress-2/HB1` the next time it reaches an instance. Old links keep working: each instance falls back to the slug the session's name asks for, as long as no other bill answers to the same address. The same happens on a switch if LegiScan has synced Congress here, since its session already holds the plain slug. A deployment that never did gives GovInfo's session `119th-congress`.

## The credit

An instance whose coverage includes `US` shows this credit in its footer's "Data:" line once `US` syncs from GovInfo, beside the credits for its other states' providers:

> Congress.gov

The name links to https://www.congress.gov. The bill data is the Library of Congress's Bill Status data, the same data Congress.gov shows, and GovInfo is the bulk channel it comes through, so the credit names Congress.gov, short like LegiScan's. It doesn't imply that FloorVote publishes official data. The demo seed names the same credit for Congress and LegiScan for its states. Until then, the instance credits LegiScan for Congress instead.
