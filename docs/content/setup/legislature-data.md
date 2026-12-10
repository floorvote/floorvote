---
description: "Which data providers FloorVote has, the API key each needs, and how to switch a state or Congress from LegiScan to a legislature's own data."
---

# Using data directly from legislatures

Every state, DC, and Congress syncs from [LegiScan](https://legiscan.com) by default, and you don't need to do anything to stay on it. For a few legislatures, FloorVote can read the legislature's own data instead. This is optional, and you can switch one state at a time.

## Providers and their keys

This table lists every provider FloorVote has. It doesn't say which one your deployment uses: every state starts on LegiScan until you switch it.

Two columns show how providers differ for a team:

- **Bills no team tracks** is what a bill holds when no team's keywords match it. "Full data" means its history, sponsors, votes, and text, the same as a tracked bill. AI analysis runs only on tracked bills either way.
- **Syncs** is how often central reads the provider, unless you change a session's hours on the dashboard.

<!-- provider-table:start. Generated from central/src/providers: change a provider, then run `npm run gen:state-coverage`. -->
| Provider | ID | Covers | API key | Bills no team tracks | Syncs | Maintainers |
| --- | --- | --- | --- | --- | --- | --- |
| LegiScan | [`legiscan`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/legiscan) | All 50 states, the District of Columbia, and Congress | [`LEGISCAN_API_KEY`](https://legiscan.com/legiscan) | Status and latest action | 3 times a day, and 7 lighter checks of tracked bills | [@wtadler](https://github.com/wtadler) |
| GovInfo Bill Status | [`govinfo`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/govinfo) | United States (Congress) (US) | Optional: [`CONGRESS_API_KEY`](https://api.congress.gov/sign-up/) adds committee hearings and markups | Full data | 3 times a day | [@wtadler](https://github.com/wtadler) |
| DC Council | [`lims`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/lims) | District of Columbia (DC) | [`LIMS_API_KEY`](https://lims.dccouncil.gov/api/help/index.html) | Full data | Every hour | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Maryland General Assembly | [`mga`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/mga) | Maryland (MD) | None | Full data | Every hour | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Virginia General Assembly | [`lis`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/lis) | Virginia (VA) | Optional: [`LIS_API_KEY`](https://lis.virginia.gov/developers) adds bill text (non-commercial use only) | Full data | Every hour | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
<!-- provider-table:end -->

Set a key as a secret on central, from inside `central/`:

```bash
wrangler secret put LIS_API_KEY --env legiscan
```

Use your central's environment name if it isn't `legiscan`. Setting a key doesn't move a state. Only switching does.

Maintainers review changes to their provider's code. To add a provider for another legislature, see [Adding a data provider](/contributing/providers).

## Switch a state no one tracks yet

If no instance has bills from the state yet, switch it with one call, using the provider's ID from the table:

```bash
curl -X POST "$CENTRAL/api/admin/state-providers/VA" \
  -H "x-admin-secret: $ADMIN_SECRET" -H "content-type: application/json" \
  -d '{"provider":"lis"}'
```

The state syncs from its new provider at the next pass. The dashboard's States page shows it as "Claimed". If instances already track bills from the state, central refuses and names them. Use a cutover instead.

## Move bills teams already track

A cutover moves a state's bills and legislators to the new provider. Each bill keeps its page, link, comments, and votes, and nothing is written to any instance's database.

1. **Set the provider's keys** from the table.
2. **Bind the provider's ingest queue** (`MGA_INGESTOR_QUEUE`, `LIS_INGESTOR_QUEUE`, `LIMS_INGESTOR_QUEUE`, or `GOVINFO_INGESTOR_QUEUE`) before you cut over. Create the queue (`wrangler queues create central-govinfo-ingestor`, for example), uncomment its producer and consumer in `central/wrangler.toml` as in `wrangler.example.toml`, and deploy central. Without it, the cutover's work delays every other state's bills.
3. **Run the dry run.** It changes nothing and reports which bills and legislators match, which don't, and how calendars will change:

   ```bash
   curl -X POST "$CENTRAL/api/admin/state-providers/VA/cutover" \
     -H "x-admin-secret: $ADMIN_SECRET" -H "content-type: application/json" \
     -d '{"provider":"lis"}' > cutover-dry-run.json
   ```

   It can take several minutes.
4. **Confirm** with the same request and `?confirm=true`. A demo or seeded deployment that should keep only the bills it has uses `?confirm=true&sync=false`.
5. **Ask each team's admin to re-pick committees in their event rules,** since the new provider has its own committee ids.

> [!NOTE]
> After a cutover to a provider with "Full data" above, bills no team tracks fill in gradually: central fetches tracked bills first, then the rest a batch per sync. A Congress of about 20,000 bills takes about four days with a Congress.gov key and about ten without. Until a bill's turn, it shows its new status with whatever history it had.

To undo, call `POST /api/admin/state-providers/<STATE>/undo-cutover`, which is a dry run until you add `?confirm=true`.

For what a cutover does to calendars, ids, URLs, and queues, see the [sync pipeline notes](https://github.com/floorvote/floorvote/blob/main/docs/internal/sync-pipeline.md).

## Congress

GovInfo's Bill Status data comes from the Government Publishing Office and the Library of Congress. It spends no LegiScan calls, and it adds Congressional Research Service summaries, links between identical House and Senate bills, member votes, and bill text formatted as in the printed bill.

- **Bills and votes need no key.** Committee hearings and markups need the optional `CONGRESS_API_KEY`. Without it, Congress's calendars stay empty.
- **Before a cutover, let the first read of committee meetings finish,** if you set the key. Once the key is set, central reads Congress's committee meetings in the background, which takes a day or two. A cutover before then can lose hearings that bills carried over from LegiScan. The read is done when this returns a row:

  ```bash
  npx wrangler d1 execute central-bills-ls --remote --env legiscan \
    --command "SELECT key FROM provider_cache WHERE provider = 'govinfo' AND key LIKE 'warm/%'"
  ```

- **A cutover moves the current Congress.** Earlier Congresses' bills stay on LegiScan's data.
- **Bill text** is formatted from the XML GovInfo publishes beside each PDF. When the XML can't be used, as for public laws, central stores the PDF instead.
- **Instances credit "Congress.gov"** for Congress in the footer's "Data:" line, in place of LegiScan.

## Virginia

Bills, votes, and committee dockets come from the Legislative Information System's public data files and need no key. Bill text needs the optional `LIS_API_KEY`, and the LIS API's terms allow non-commercial use only, so setting the key accepts them. Without it, Virginia bills have no text.

## DC

DC's Council data needs `LIMS_API_KEY`. Central refuses to switch DC until it's set.
