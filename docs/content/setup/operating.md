---
title: "Operating your deployment"
description: "Day-to-day operation of a running FloorVote deployment: adding states, adding teams, upgrading, monitoring, summary citations, custom logos, and model selection."
---

# Operating your deployment

Once your central service and at least one team are running, this page covers day-to-day operations: growing your deployment, keeping it up to date, and tuning team instances. For optional add-ons like the superadmin dashboard or GitHub Actions deploys, see [Optional features](/setup/optional).

## Legal documents

Each instance stores its own Markdown in D1. The login page links only to documents you explicitly publish as public. Signed-in members can read both documents before accepting them and from the sidebar afterward. Demos show neither. If you don't supply documents, leave `LEGAL_TERMS_UPDATED` unset.

### Upgrade an existing instance

Work from `api/`. Check the account, environment, database and files for **one instance at a time**. Back up the database and keep the exact documents from the deployed build. Leave the existing `LEGAL_TERMS_UPDATED` unchanged, including an empty or unset value. Using today's date would prompt members again.

1. Check pending migrations and apply them through migration 0137 before switching Workers. Review other pending migrations for any separate rollout requirements.
2. Publish the two files in order, Terms first. The example uses the old file locations. The command reads the chosen environment's date and D1 binding from `wrangler.toml`. It prints hashes and visibility flags after checking the saved publication.
3. Compare the hashes with the approved files after converting CRLF and CR line endings to LF. Run the deployment check, then deploy. Automated deployments need the same initial publication. The deploy script stops before changing an armed instance if the pair for its date is missing.

```sh
npx wrangler d1 migrations list DB --env example --remote
npx wrangler d1 migrations apply DB --env example --remote
node legal.mjs publish example --remote "members=../docs/legal/TERMS OF USE.md" "members=../docs/legal/PRIVACY POLICY.md"
node legal.mjs check example --remote
npm run deploy:tenant -- example
```

Use `--local` instead of `--remote` for local migration and publication tests. Skip the deployment step locally. A plain path defaults to members only. To retain signed-out access to either document, use `public=path.md` for that file on **every** publication. With acceptance disabled, use `off` in either position to omit that document. If a checkout still contains legacy files, explicitly publish `off off` for an instance that should use neither.

Verify both URLs signed out and signed in. Check that a member who already accepted continues straight into the app and that someone who still needs to accept can open both links. A tab left open across the upgrade may need a reload. Previously distributed JavaScript can still contain old text. Switching to members-only delivery cannot recall copies.

### Publish edits

For a correction, keep the same date and run the publish command with both files. The pair takes effect together without rebuilding the app. Each publication selects two SHA-256 hashes and records its publication time. An identical revision reuses the stored text. Earlier acceptance rows retain their dates and timestamps with unknown hashes. New acceptances record the pair presented. A stale form asks the member to review again.

For a material change, set a **later** `LEGAL_TERMS_UPDATED` in the local environment configuration, publish both files under that date, then deploy the configuration. The running Worker continues to serve the pair for its own date until the switch. The date identifies a version and takes effect on deployment, even if it is in the future. Use a distinct date for each required acceptance. Clearing the setting selects the separate set of documents published with acceptance disabled.

To correct a mistaken publication, republish the approved files with the intended visibility for that date. Retain the history. Before rolling back a Worker, check which date and visibility it will serve. A build from before this upgrade may expose bundled documents again.

## Choosing the first year of bill coverage

By default an instance can receive bills from every session central syncs for its states. To start with a particular cycle, set a fixed first year on that instance in central's D1 database. For example, 2027 includes a 2026–27 session and all later sessions. It skips a session ending in 2026 even if that session is still marked active. Central uses the session end year recorded by the provider. A bill filed in 2026 can therefore qualify.

For a new team, after central has migration 0057 and **before deploying the tenant**, run this SQL in central's D1 console with the team's slug and name. The empty state list keeps the row out of state sync until registration supplies the states. Registration preserves the year.

```sql
INSERT INTO tenants (tenant_id, name, state_coverage, coverage_start_year)
VALUES ('example', 'Example Team', '[]', 2027);
```

For an existing instance, use the following SQL. To restore unrestricted coverage, replace 2027 with `NULL`. Verify the row before starting a seed.

```sql
UPDATE tenants SET coverage_start_year = 2027 WHERE tenant_id = 'example';
SELECT tenant_id, coverage_start_year FROM tenants WHERE tenant_id = 'example';
```

The year stays fixed across rollovers. It applies to automatic bill links, deliveries and session seeds. An explicit manual pick can still receive updates when central ingests that bill. Central continues discovering sessions and serving other teams. The Bills page’s session year filter still groups by start year.

Changing the setting leaves existing bills, links and member work intact. Let running syncs and queued deliveries finish before assessing the result. Older bills already delivered stay visible, but automatic links stop receiving updates, including new texts, status changes and votes. Review older tracked bills before raising the year. Make any that still need deliveries manual picks and confirm that central will keep syncing their sessions. A manual pick alone does not schedule a session pull. If you widen coverage, seed any newly eligible sessions you need immediately, since an unchanged snapshot might supply no new records.

## Adding a new state to an existing tenant

Update `state_coverage` in the tenant's `association_config` (the same `INSERT OR REPLACE` as [Step 4b](/setup/tenants-manual#step-4b-seed-the-state-list-multi-state-teams-only)), and run `force-register` ([Step 8](/setup/tenants-manual#step-8-register-the-tenant-with-central)) so central hears about it now instead of at the tenant's next daily registration. Then load that state's bills into central (see the seeding steps in [Step 12](/setup/tenants-manual#step-12-seed-the-active-session-s)). Central will then notify the tenant of any bills matching its keywords.

## Adding another tenant

Each new organization or topic focus is another tenant. Follow [Adding a team](/setup/tenants) again — you reuse the same account-level Cloudflare credentials every time, so the per-tenant work is small.

## Upgrading

Pull the latest code and redeploy. Always use the deploy scripts so migrations and the frontend build run:

```bash
git pull origin main
npm ci
cd central && npm ci && npm run deploy:central

# Repeat for each tenant
cd ../api && npm run deploy:tenant -- org-nj
```

> [!NOTE]
> **Deploy central before the tenants.** Superadmins sign in to an instance through central's dashboard, and an upgraded instance's operator sign-in needs an upgraded central to answer it. Until both are upgraded, superadmins can still sign in to any instance with an emailed link, as members do.

> [!NOTE]
> **Superadmin accounts after this upgrade.** This only matters if you run the [superadmin dashboard](/setup/superadmin); if you don't, there is nothing to do.
>
> When an instance upgrades, it looks once at its admin accounts that nobody invited. Those whose address is on the superadmin list are marked as [accounts that come from the list](/setup/superadmin#accounts-that-come-from-the-list). Everyone in that group (admins with no inviter) is signed out once, and signs in again with an emailed link or, for superadmins, from the dashboard.
>
> An account made for someone who was already off the list before you upgraded can't be told apart from an admin who set the instance up, so it isn't marked. To check, list the candidates on each instance, from `api/`:
>
> ```bash
> npx wrangler d1 execute floorvote-[slug] --remote --env [slug] \
>   --command "SELECT email, name, last_active FROM users WHERE role = 'admin' AND invited_by IS NULL AND superadmin_provisioned = 0 AND deactivated_at IS NULL"
> ```
>
> Deactivate, from the instance's **Members** page, any account in that list that shouldn't be there.

> [!NOTE]
> **Analyses on bills an instance never tracked.** Before an older release, one instance asking central to analyze a bill made every other instance linked to that bill analyze it too, so an instance could hold a summary, relevance score, and tags on bills that match none of its keywords. This upgrade clears them once, on each instance: a bill with an analysis, no keyword or manual match, no tracked bill in its companion group, no priority, and no engagement goes back to reading as an unanalyzed bill. A bill pulled in beside a tracked one keeps its analysis, and tracked bills are not touched. A bill with a priority, a vote, an official position, a comment, or a note is left as it is, because the upgrade can't change what central knows about its match type. An admin can track it or leave it. To see the counts on an instance, run this before you deploy. It only reads:
>
> ```bash
> npx wrangler d1 execute floorvote-[slug] --remote --env [slug] \
>   --command "WITH a AS (SELECT id, (priority IS NOT NULL OR EXISTS (SELECT 1 FROM member_votes v WHERE v.bill_id = bills.id) OR EXISTS (SELECT 1 FROM official_positions o WHERE o.bill_id = bills.id) OR EXISTS (SELECT 1 FROM comments c WHERE c.bill_id = bills.id AND c.deleted_at IS NULL) OR EXISTS (SELECT 1 FROM notes n WHERE n.bill_id = bills.id AND n.content <> '')) AS engaged FROM bills WHERE match_type IS NULL AND (ai_processed_at IS NOT NULL OR tenant_summary IS NOT NULL OR ai_skip_reason IS NOT NULL OR relevance_score IS NOT NULL) AND NOT (group_key IS NOT NULL AND EXISTS (SELECT 1 FROM bills g WHERE g.group_key = bills.group_key AND g.match_type IS NOT NULL))) SELECT COALESCE(SUM(engaged = 0), 0) AS bills_to_clear, COALESCE(SUM(engaged), 0) AS kept_bills_left FROM a"
> ```
>
> After upgrading, the first count is zero. The second stays until an admin tracks those bills or removes their priority and engagement.

> [!NOTE]
> **Check where your central settings live.** Older versions of `central/wrangler.example.toml` put a few optional settings only in the top-level block, outside `[env.legiscan]`: `DEAD_LETTER_QUEUE`, `EMAIL_FROM`, `ALERT_EMAILS`, and the dead-letter `[[queues.consumers]]` entry. Wrangler doesn't carry top-level vars or queue consumers into an environment, so if you filled any of these in at the top level, your central never used them. Job-failure alerts went nowhere and email used the default sender. Move them into `[env.legiscan.vars]` and `[[env.legiscan.queues.consumers]]`, then redeploy. Keep the top-level `name` and compatibility settings, which the `legiscan` environment inherits. The rest of the old top-level block (its `main`, D1, R2, queue, cron, and `[vars]` entries) is unused and can be deleted.

## Monitoring

Each tenant Worker exposes `GET /api/health`. On the LegiScan central, the health check is also `GET /api/health` (the bare `/health` path is served by the admin dashboard). The central worker pulls aggregate engagement stats from each tenant once a day, over the tenant's service binding on central (`TENANT_<ID>`, which the setup script adds). A tenant with no binding is skipped, and central's log names the binding it expects.

## Summary citations

A summary citation takes a reader from a statement in an AI summary to the bill text behind it. (Underneath, each statement is a "claim" and its citation a "claim link", the terms the instance's settings route uses.) When an instance analyzes a bill, it asks the model, in the same call, for a short quote from the bill that supports each claim in the summary. The instance then looks for each quote in the text the reader sees, and records how it matched. On an HTML bill, clicking a statement opens the bill text at that passage, highlighted. On a PDF, it opens the cited page, with the quote shown beside the link. A statement whose quote can't be found is shown as plain text, with no link.

Links arrive with a bill's next analysis. Summaries already written are not backfilled, and a bill with no claim sources reads exactly as it did before.

### The setting

**Summary citations** is a per-instance setting, on by default. An admin can turn it off under **Settings → Config → AI instructions**. With the setting off, new analyses don't ask for claim sources and store none, and existing links show as plain text. Turning it back on shows the stored links again, and new analyses ask again.

### What it costs

Asking for claim sources adds a modest number of output tokens to each analysis — see [How much does it cost?](/overview/how-much-does-it-cost#ai-bill-summaries) for the measured figure.

### Relevance scores

Any change to the analysis prompt can shift relevance scores slightly on re-analyzed bills, which may nudge a few borderline bills across a digest threshold.

### Reading the counts

Central's dashboard shows, for each instance, how its stored claim sources resolved. Open **Tenants**, choose the instance, and find **Summary citations**, beside the instance's AI instructions status. Central asks the instance, which scans its bills at most every 30 minutes and reuses the answer in between. The section says how old the counts are, and the cut-off count is always current. When central can't ask, because it has no binding for the instance or the instance hasn't been upgraded to this release, the section says "unavailable" with the reason.

Each claim source is counted once, by how its quote matched:

| Status | What it means |
|---|---|
| **Exact** | Found character for character. |
| **Normalized** | Found after folding spacing, curly quotes, and dashes, and ignoring retained redline markup. |
| **Fuzzy** | Found by a close match (similarity of 0.8 or more), as when line numbers or a running header sit inside the passage. |
| **Anchored** | Only the first or last 32 characters of a long quote matched, so the link lands near the passage but not on all of it. |
| **Ungrounded** | Not found, or the quote was empty. The claim shows as plain text. |
| **Unverified** | A PDF quote. The instance extracts no PDF text, so it can't check the quote, and the link goes by the cited page. This is expected, not a failure. |

Two more signals sit beside the table:

- **Asked, none stored** counts analyses that asked for claim sources and got nothing usable back. Each stored `[]`.
- **Cut off, retried without claim sources** counts analyses whose response ran out of output inside the claim sources. The instance asks once more without them and stores the summary, so the bill is fine but has no links. These retries also leave no list on the bill, so they are counted under **No list stored** along with bills analyzed before summary citations, bills analyzed with the setting off, and bills analyzed on their title and abstract alone. The retry count starts from the release that added it. Each retry also logs `did not parse with claim sources asked; retrying without them`.

For a healthy HTML instance, most quotes resolve as exact, normalized, or fuzzy; a large ungrounded share is worth investigating. Very long bills cap fuzzy-matching work (exact and normalized matches are never affected).

The counts are read from the bills, so you can also query them directly:

```bash
npx wrangler d1 execute floorvote-[slug] --remote --env [slug] \
  --command "SELECT json_extract(j.value, '$.status') AS status, COUNT(*) AS n FROM bills b, json_each(b.claim_sources) j WHERE json_valid(b.claim_sources) GROUP BY status"

# Responses cut off inside claim sources and retried without them
npx wrangler d1 execute floorvote-[slug] --remote --env [slug] \
  --command "SELECT value FROM association_config WHERE key = 'claim_sources_cutoff_retries'"
```

Counts cover only bills analyzed since the instance began asking for claim sources, so they grow as bills are analyzed again.

## Custom operator logos

To show your organization's logo in the app, add `web/public/operator-logo.svg` before deploying (the deploy bundles it in). If it is absent, no logo renders (a harmless `404` for `/operator-logo.svg` in the browser network log is expected).

Because the app supports light and dark mode, you can also add an optional `web/public/operator-logo-dark.svg` for dark mode. When present, dark mode uses it and light mode uses `operator-logo.svg`; when absent, both modes use `operator-logo.svg`. Check contrast against each background.

## Hiding subjects

Bills show the subject terms their legislature assigned whenever the provider supplies them, and the Bills page has a Subject filter. If a state's terms are too coarse to be useful, set `subjects_suppressed_states` in `association_config` to a JSON list of state codes (or `["*"]` for all states):

```bash
npx wrangler d1 execute floorvote-[slug] --remote --env [slug] \
  --command "INSERT OR REPLACE INTO association_config (key, value) VALUES ('subjects_suppressed_states', '[\"NJ\"]')"
```

Hidden states' subjects disappear from bill pages, the Subject filter, and admin exports without redeploying. Delete the row to restore them.

## Choosing the analysis model

The bill analysis model and thinking budget both have built-in defaults, so you do not need to set either. Two optional per-tenant vars override them:

```toml
GEMINI_MODEL = "<model-name>"         # unset = built-in default
GEMINI_THINKING_BUDGET = "-1"         # "-1" lets Gemini size it, "0" disables thinking
```

`GEMINI_MODEL` takes Google's own model name (not Cloudflare's `google/...` catalog prefix), since FloorVote calls Gemini through the gateway's pass-through endpoint. See Google's [Gemini model list](https://ai.google.dev/gemini-api/docs/models) and Cloudflare's [AI Gateway models](https://developers.cloudflare.com/ai/models/).

**When to consider a different model.** For ordinary topical tags, the default is usually fine. For strict *mechanical* tags ("amends a section of chapter X"), a newer thinking-enabled model can be substantially more accurate, though at higher per-bill cost. Compare on a representative sample of your own bills before switching.
