---
description: "How to sync Congress (US) from GovInfo instead of LegiScan: the optional Congress.gov key for committee meetings, switching, and moving bills teams already track."
---

# Congress from GovInfo

By default, Congress (`US`) syncs from LegiScan, like every other state. You can switch it to the `govinfo` provider, which reads the official, public-domain Bill Status data that GovInfo publishes for the Government Publishing Office and the Library of Congress. It spends no LegiScan calls on Congress, and it adds Congressional Research Service summaries, links between identical House and Senate bills, member votes, and bill text formatted as in the printed bill.

This is optional. If you do nothing, Congress keeps syncing from LegiScan.

## What it needs

- **Bills and votes need no key.**
- **Committee hearings and markups need an optional key** from the Congress.gov API, free at [api.congress.gov/sign-up](https://api.congress.gov/sign-up/). Without it, Congress's calendars stay empty. Set it on central, from inside `central/`:

  ```bash
  wrangler secret put CONGRESS_API_KEY --env legiscan
  ```

  Use your central's environment name if it isn't `legiscan`. Once the key is set, central reads Congress's committee meetings in the background. The first read takes a day or two.

## Switch when no one tracks Congress yet

If no instance has Congress bills yet, switch `US` with one call:

```bash
curl -X POST "$CENTRAL/api/admin/state-providers/US" \
  -H "x-admin-secret: $ADMIN_SECRET" -H "content-type: application/json" \
  -d '{"provider":"govinfo"}'
```

Congress then syncs from GovInfo at the next full pass. To start now, call `POST /api/admin/providers/govinfo/sync` with the same header. The dashboard's States page shows the state as "Claimed".

If instances already track Congress bills from LegiScan, central refuses the switch and names them. Use a cutover instead.

## Move bills teams already track

A cutover moves Congress's bills and legislators to GovInfo. Each bill keeps its page, link, comments, and votes, and nothing is written to any instance's database.

1. **Bind GovInfo's queue.** Create it (`wrangler queues create central-govinfo-ingestor`), uncomment `GOVINFO_INGESTOR_QUEUE`'s producer and consumer in `central/wrangler.toml` (as in `wrangler.example.toml`), and deploy central. Without it, the cutover's work delays every other state's bills.
2. **If you want committee meetings, set the key and let the first read finish.** A cutover before then can lose hearings that bills carried over from LegiScan. The read is done when this returns a row for the current Congress:

   ```bash
   npx wrangler d1 execute central-bills-ls --remote --env legiscan \
     --command "SELECT key FROM provider_cache WHERE provider = 'govinfo' AND key LIKE 'warm/%'"
   ```

3. **Run the dry run.** It changes nothing and reports which bills and legislators match, which don't, and how calendars will change:

   ```bash
   curl -X POST "$CENTRAL/api/admin/state-providers/US/cutover" \
     -H "x-admin-secret: $ADMIN_SECRET" -H "content-type: application/json" \
     -d '{"provider":"govinfo"}' > us-cutover-dry-run.json
   ```

   It takes several minutes.
4. **Confirm** with the same request and `?confirm=true`. A demo or seeded deployment that should keep only the bills it has uses `?confirm=true&sync=false`.
5. **Ask each team's admin to re-pick committees in their event rules,** since GovInfo uses its own committee ids.

To undo, call `POST /api/admin/state-providers/US/undo-cutover`, which is a dry run until you add `?confirm=true`.

A cutover moves the Congress in session that day. Bills from earlier Congresses stay on LegiScan's data.

For what a cutover does to calendars, ids, URLs, and queues, see the [sync pipeline notes](https://github.com/floorvote/floorvote/blob/main/docs/internal/sync-pipeline.md).

## Bill text

Bill text is stored as formatted HTML, built from the XML that GovInfo publishes beside each PDF, so readers see sections, headings, and tables as in the printed bill. When the XML can't be used, as for public laws, central stores the PDF instead.

## The credit

Once Congress syncs from GovInfo, an instance that covers `US` credits "Congress.gov" for it in the footer's "Data:" line, in place of LegiScan.
