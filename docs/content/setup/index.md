---
title: "Set up your central service on Cloudflare"
description: "Deploy FloorVote's central service to your own Cloudflare account: the shared Worker that pulls legislative data and feeds every team instance."
---

# Set up your central service

FloorVote runs on your own Cloudflare account — using Workers, D1, R2, Queues, and Email Service together so you don't have to maintain separate servers, databases, or mail infrastructure. For a high-level view of accounts, architecture, and ongoing maintenance before you start, see [How hard is it to set up?](/overview/how-hard-is-it-to-set-up).

This page sets up your **central service** — the one shared Worker that pulls legislative data and feeds it to your teams. Once it is running, you [add one or more teams](/setup/tenants) (called *tenants*).

## Accounts and prerequisites

Before you start, make sure you have:

- **A Cloudflare account** on the [**Workers Paid**](https://www.cloudflare.com/plans/developer-platform/) plan ($5/month). The Free plan cannot send email to your members, and magic-link sign-in requires email.
- **R2 storage enabled** on that account — a one-time step in the dashboard under **R2 → Overview** (free tier available, but a bucket cannot be created until R2 is activated).
- **A domain you control** for verified email sending (magic-link logins and digests require a verified domain; `*.workers.dev` cannot send email). Your organization's existing domain works fine.
- **A LegiScan account and API key** — register at [legiscan.com/user/register](https://legiscan.com/user/register), confirm your account, and generate an API key at [legiscan.com/legiscan](https://legiscan.com/legiscan). The free tier covers many smaller deployments ([tier details](/overview/how-much-does-it-cost#legiscan-free-for-most-paid-for-heavy-users)); optional free direct feeds also exist for select legislatures ([Data directly from legislatures](/setup/legislature-data)).
- **Node.js 22+ and Git**, with the repository cloned and dependencies installed via `npm ci`:

```bash
git clone https://github.com/floorvote/floorvote.git
cd floorvote
npm ci
cd central && npm ci && cd ..
```

> [!NOTE]
> Use `npm ci`, not `npm install`. The repository ships a lockfile; `npm ci` installs the exact tested versions, including `wrangler` (Cloudflare's command-line tool). All commands below use `npx wrangler` so you run that pinned version automatically — matching the project's own scripts.

> [!IMPORTANT]
> LegiScan provides bill data through their API but is not involved with FloorVote. Please do not contact LegiScan for help with FloorVote.

## How it fits together

```mermaid
flowchart TB
  API["LegiScan API\n(+ optional direct feeds)"] -->|hourly cron| C
  subgraph C ["Central service — one per operator"]
    CW["Worker + D1 + R2 + Queues"]
  end
  C -->|per-tenant queue| TA["Team A — Worker + D1 + Queue"]
  C -->|per-tenant queue| TB["Team B — Worker + D1 + Queue"]
```

- **Central service** — one per operator. It makes every legislative API call and stores all bill text, so provider traffic, caching, and quota stay in one place no matter how many teams you run. You deploy this below.
- **Team instances (tenants)** — one per team or topic. Each has its own database, users, votes, comments, and AI instructions, and never calls LegiScan directly. You add these on the [next page](/setup/tenants).

## Cloudflare API tokens

Create two Cloudflare API tokens up front under **My Profile → API Tokens → Create Token** so you don't have to jump back to the dashboard mid-setup:

1. **Deploy token (`CLOUDFLARE_API_TOKEN`)** — kept on your own machine for `wrangler` to create resources and deploy Workers.
   - Click **Use template** next to **"Edit Cloudflare Workers"** and add three permissions (group / resource / access):
     - **Account** / **D1** / **Edit**
     - **Account** / **Queues** / **Edit**
     - **Zone** / **DNS** / **Edit** (for custom domains on team instances)
   - Under **Account Resources**, select your account, then click **Continue to summary → Create Token** and export it in your shell:

```bash
# in ~/.zshrc or ~/.bashrc — API tokens don't expire
export CLOUDFLARE_API_TOKEN="..."
```

   Alternatively, `npx wrangler login` signs in through your browser, though that session expires periodically.

2. **Queue delivery token (`CF_QUEUES_TOKEN`)** — a narrow runtime token stored as a secret on central (Step 3) so central can deliver bills to each team's queue.
   - On the **Create Token** page, scroll to **Custom token → Get started** and add one permission: **Account** / **Queues** / **Edit** (scoped to your account).
   - Click **Continue to summary → Create Token** and keep it handy for Step 3 below.

> [!WARNING]
> **Save each token as you create it.** Cloudflare displays a token's value only once. Store each one in a password manager immediately.

> [!NOTE]
> You'll create one additional token (`CF_AIG_TOKEN`) inside AI Gateway Settings when [adding your first team](/setup/tenants). Optional observability tokens for the superadmin dashboard are covered in [Superadmin & observability](/setup/superadmin).

## Deploy the central service

### 1. Provision Cloudflare resources

From the repository root:

```bash
npx wrangler d1 create central-bills-ls --location enam
npx wrangler r2 bucket create central-bill-texts-ls
npx wrangler queues create central-legiscan-ingestor
```

Save the `database_id` from the D1 output for Step 2.

> [!IMPORTANT]
> **The `-ls` suffix is required.** `npm run deploy:central` applies migrations to a database named `central-bills-ls`, and the example config names the bucket and queue the same way.

> [!TIP]
> `--location` sets the D1 primary region (for example, `enam` for Eastern North America or `wnam` for Western North America — see Cloudflare's [D1 data location hints](https://developers.cloudflare.com/d1/configuration/data-location/) for all regions). Pick the hint nearest your users; changing it later requires recreating the database and reseeding.

### 2. Configure `central/wrangler.toml`

Copy `central/wrangler.example.toml` to `central/wrangler.toml` and fill in your values. The core LegiScan environment block:

```toml
[env.legiscan]
name = "floorvote-central-legiscan"
main = "src/index.ts"

[env.legiscan.vars]
# optional — shown as a credit in each team's footer
OPERATOR_NAME = "Your Organization Name"
CF_ACCOUNT_ID = "<YOUR_CLOUDFLARE_ACCOUNT_ID>"

[[env.legiscan.d1_databases]]
binding = "DB"
database_name = "central-bills-ls"
database_id = "<YOUR_D1_DATABASE_ID>"
migrations_dir = "migrations"

[[env.legiscan.r2_buckets]]
binding = "BILLS_BUCKET"
bucket_name = "central-bill-texts-ls"

[[env.legiscan.queues.producers]]
binding = "INGESTOR_QUEUE"
queue = "central-legiscan-ingestor"

[[env.legiscan.queues.consumers]]
queue = "central-legiscan-ingestor"
max_batch_size = 5
max_batch_timeout = 30

[env.legiscan.triggers]
crons = ["0 * * * *"]
```

Get `CF_ACCOUNT_ID` from `npx wrangler whoami`. See `central/wrangler.example.toml` for the complete template and optional bindings.

> [!NOTE]
> Older configs that reference `src/index-legiscan.ts` and `migrations-legiscan` still work as aliases for `src/index.ts` and `migrations`, so switch when convenient.

### 3. Set central secrets

From inside `central/`, generate a strong `ADMIN_SECRET` and save it to your password manager:

```bash
openssl rand -base64 32
```

Set the three required secrets (each command prompts for its value):

```bash
npx wrangler secret put ADMIN_SECRET --env legiscan
npx wrangler secret put LEGISCAN_API_KEY --env legiscan
npx wrangler secret put CF_QUEUES_TOKEN --env legiscan
```

- `CF_QUEUES_TOKEN` — paste the narrow **Queues: Edit** token you created above. Without both `CF_QUEUES_TOKEN` and `CF_ACCOUNT_ID`, a team registers cleanly but never receives bills.

> [!NOTE]
> Because the Worker has not been deployed yet, `wrangler` will ask whether to create it and add the secret. Answer **yes**.

> [!TIP]
> Central also supports an optional superadmin dashboard and observability panels. You don't need them to get running — see [Superadmin & observability](/setup/superadmin).

### 4. Deploy and run migrations

From `central/`:

```bash
npm run deploy:central
```

This applies D1 migrations and deploys the Worker. Note the deployed URL (`https://floorvote-central-legiscan.<your-subdomain>.workers.dev`) — you'll use it as `CENTRAL_API_URL` when adding teams.

### 5. Verify

```bash
curl https://floorvote-central-legiscan.<your-subdomain>.workers.dev/api/health
# → {"status":"ok","operator":"Your Organization Name"}
```

Your central service is now running and syncing on an hourly schedule.

## Optional: preload historical bills now

If you already know which sessions your teams will track, you can load LegiScan's bulk JSON datasets into central now using **zero API calls**, or skip this and load them when you [add your first team](/setup/tenants).

Download the session zip(s) from [legiscan.com/gaits/datasets](https://legiscan.com/gaits/datasets), extract them, and run the seeder:

```bash
unzip -q RI_2026-*.zip -d bulkseeds/RI_2026
find bulkseeds/RI_2026 -name "bill" -type d
# → bulkseeds/RI_2026/RI/2026-2026_Regular_Session/bill

npx tsx scripts/seed-legiscan.ts \
  --from-dir bulkseeds/RI_2026/RI/2026-2026_Regular_Session \
  --state RI \
  --session-id 2253 \
  --remote
```

> [!CAUTION]
> **Speed:** Seeding writes to remote D1 over HTTP, so a large state session can take hours. See [Step 12 in the manual reference](/setup/tenants-manual#path-b-brand-new-state-central-has-no-bills-yet) for timing estimates and `--from-api` caveats.

## Optional: use a legislature's own data

Every state starts on LegiScan, and **you don't need to do anything to stay on it**. For jurisdictions with a direct provider, FloorVote can read the legislature's own data instead of LegiScan, using zero LegiScan API calls — see [Data directly from legislatures](/setup/legislature-data).

## Next steps

- **[Adding a team](/setup/tenants)** — create your first team workspace (next required step).
- **[Operating your deployment](/setup/operating)** — day-2 tasks (adding states, upgrading, monitoring, tuning).
- **[Optional features](/setup/optional)** — superadmin dashboard, GitHub Actions deploys, Congress from GovInfo, Turnstile, and public demo sites.

> [!IMPORTANT]
> **Using LegiScan data:** Your API plan sets a monthly call budget tracked against central's `legiscan_monthly_limit` setting ([tier details](/overview/how-much-does-it-cost#legiscan-free-for-most-paid-for-heavy-users)). Bill data is licensed CC BY 4.0, so any UI displaying it carries a data-source credit (FloorVote handles this by default). Deeper operational notes live in [`docs/internal/legiscan-notes.md`](https://github.com/floorvote/floorvote/blob/main/docs/internal/legiscan-notes.md).
