---
title: "Manual team setup (reference)"
description: "Step-by-step manual reference for provisioning a FloorVote team instance on Cloudflare: D1, Queues, R2, wrangler.toml, migrations, central binding, and session seeding."
---

# Manual team setup (reference)

This page is the step-by-step manual reference behind `scripts/new-instance.sh`. For the recommended automated flow (plus AI Gateway setup, email fallback rules, and end-to-end verification), see [Adding a team](/setup/tenants).

Throughout, replace `[slug]` with a lowercase identifier for the team (e.g. `org-nj`) and `[STATE]` with its two-letter abbreviation.

> [!NOTE]
> **Renamed resources?** The commands below prefix resources with `floorvote-`. If your deployment uses a custom prefix, substitute it consistently everywhere and make sure it matches `TENANT_QUEUE_PREFIX` on your central service.

For which pieces can be scripted versus created by hand in the dashboard, see [`docs/internal/tenant-automation.md`](https://github.com/floorvote/floorvote/blob/main/docs/internal/tenant-automation.md) in the repository.

## Prerequisites

- Your [central service](/setup/) is deployed and running.
- `CLOUDFLARE_API_TOKEN` is exported in your shell.
- Your Cloudflare AI Gateway is created and funded, with `CF_AIG_TOKEN` and gateway slug handy (see [One-time AI Gateway setup](/setup/tenants#step-1-set-up-ai-once)).

## Step 1: Create a database

```bash
npx wrangler d1 create floorvote-[slug]
```

Save the `database_id` from the output.

## Step 2: Create a queue

```bash
npx wrangler queues create floorvote-[slug]-queue
```

Every tenant's queue consumer names a shared dead-letter queue. Create it once before your first tenant (a deploy fails if it does not exist):

```bash
npx wrangler queues create floorvote-dlq
```

## Step 2b: Create a bucket for comment attachments (optional)

Members can attach files to comments once the instance has a bucket bound. Skip this step (and the bucket block in Step 3) to leave attachments off.

```bash
npx wrangler r2 bucket create floorvote-[slug]-files
```

Leave the bucket private — do not turn on public access or an `r2.dev` URL. Files pass through the instance's Worker, so no CORS rule or API token is needed.

## Step 3: Add a config block to `api/wrangler.toml`

Copy `CF_ACCOUNT_ID`, `CF_AIG_GATEWAY`, `CENTRAL_API_URL`, and `SUPERADMIN_JWT_PUBLIC_KEY` from an existing tenant block — they are identical across teams. See `api/wrangler.example.toml` for a documented template.

> [!NOTE]
> **Your first tenant?**
> - `CENTRAL_API_URL` — your central Worker's URL from [central setup](/setup/).
> - `CF_ACCOUNT_ID` — your Cloudflare account ID (`npx wrangler whoami`).
> - `CF_AIG_GATEWAY` — your AI Gateway slug.
> - `SUPERADMIN_JWT_PUBLIC_KEY` — optional; generated with `node scripts/gen-superadmin-keys.mjs` when you enable the [superadmin dashboard](/setup/superadmin). (Required if you use `scripts/new-instance.sh`.)

> [!IMPORTANT]
> The shared top-level `[assets]` block in `api/wrangler.toml` must include `run_worker_first = ["/api/*"]`:
>
> ```toml
> [assets]
> directory = "../web/dist"
> binding = "ASSETS"
> not_found_handling = "single-page-application"
> run_worker_first = ["/api/*"]
> ```
>
> Without it, browser navigations to `/api/*` (such as opening a bill text in a new tab) serve the SPA shell instead of hitting the Worker.

```toml
[env.[slug]]
name = "floorvote-[slug]"
routes = [{ pattern = "[slug].[your-domain]", custom_domain = true }]

[env.[slug].define]
BUILD_SHA = "'dev'"

[env.[slug].vars]
APP_URL = "https://[slug].[your-domain]"
ASSOCIATION_NAME = "[Full Organization Name]"

# optional — footer credit and links
OPERATOR_NAME = "Your Operator Name"
OPERATOR_URL = "https://example.org"
OPERATOR_CONTACT_EMAILS = "support@example.org"
OPERATOR_SOURCE_URL = "https://github.com/yourorg/floorvote"

# e.g. "NJ"; leave "" for a multi-state team
STATE = "[STATE]"

TENANT_ID = "[slug]"
CENTRAL_API_URL = "https://<your-central>.workers.dev"
AI_GATEWAY_ENABLED = "true"
CF_ACCOUNT_ID = "<your-account-id>"
CF_AIG_GATEWAY = "<your-gateway-slug>"

# optional — override the default analysis model and thinking budget
# GEMINI_MODEL = "gemini-2.5-flash"
# GEMINI_THINKING_BUDGET = "0"

# "cloudflare" (default); Resend is also supported as an optional fallback
EMAIL_PROVIDER = "cloudflare"

# comma-separated bare addresses for cron-failure and email-outage alerts
ALERT_EMAILS = "ops@example.org"

# omit if serving on *.workers.dev
APP_DOMAINS = "[your-domain]"

# sender address (domain must be verified)
EMAIL_FROM = "notifications@[your-domain]"

# optional — dedicated subdomain for digest/week-ahead mail
EMAIL_FROM_BULK = "notifications@mail.[your-domain]"

# optional — copy verbatim from central's superadmin keypair
SUPERADMIN_JWT_PUBLIC_KEY = '<your-ES256-public-JWK>'

# optional — see the Turnstile page
TURNSTILE_SITE_KEY = "<your-turnstile-site-key>"

[[env.[slug].d1_databases]]
binding = "DB"
database_name = "floorvote-[slug]"
database_id = "<database-id-from-step-1>"
migrations_dir = "migrations"

# Comment attachments (optional; omit to disable)
[[env.[slug].r2_buckets]]
binding = "ATTACHMENTS_BUCKET"
bucket_name = "floorvote-[slug]-files"

[[env.[slug].queues.producers]]
binding = "BILL_QUEUE"
queue = "floorvote-[slug]-queue"

[[env.[slug].queues.consumers]]
queue = "floorvote-[slug]-queue"
max_batch_size = 10
max_batch_timeout = 30
max_concurrency = 3
dead_letter_queue = "floorvote-dlq"

# Login rate limiter — unique integer namespace_id per tenant
[[env.[slug].ratelimits]]
name = "LOGIN_RATE_LIMITER"
namespace_id = "<unique-integer>"
  [env.[slug].ratelimits.simple]
  limit = 10
  period = 60

# One-click mute link limiter — unique integer namespace_id per tenant
[[env.[slug].ratelimits]]
name = "MUTE_LINK_RATE_LIMITER"
namespace_id = "<another-unique-integer>"
  [env.[slug].ratelimits.simple]
  limit = 120
  period = 60

# Object-level authorization: props.tenantId MUST equal TENANT_ID above
[[env.[slug].services]]
binding = "CENTRAL"
service = "<your-central-worker-name>"
entrypoint = "TenantApi"
props = { tenantId = "[slug]" }

[[env.[slug].send_email]]
name = "EMAIL"

[env.[slug].triggers]
# daily — digest and week-ahead emails
# hourly — re-queues bills whose AI analysis the gateway shed
crons = ["0 11 * * *", "0 * * * *"]
```

> [!IMPORTANT]
> Register **both** crons. The Worker dispatches on the cron string, so leaving out the hourly cron means rate-limited AI analyses stay un-analyzed until retried by hand. (A [demo tenant](/setup/demo) is the one exception.)

`api/wrangler.toml` is gitignored because it holds your account and database IDs. Set `WRANGLER_BACKUP_DIR` so `npm run deploy:tenant` saves a backup copy after each deploy.

## Step 4: Run migrations

From `api/`:

```bash
npx wrangler d1 migrations apply floorvote-[slug] --remote --env [slug]
```

> [!WARNING]
> Always use `migrations apply`, never `d1 execute` with raw SQL files. When **upgrading** an existing deployment, check the comment block at the top of each new migration file for ordering requirements relative to deploying the Worker.

## Step 4b: Seed the state list (multi-state teams only)

Single-state teams skip this — the `STATE` var is enough. For a multi-state team, from `api/`:

```bash
npx wrangler d1 execute floorvote-[slug] --remote --env [slug] \
  --command "INSERT OR REPLACE INTO association_config (key, value) VALUES ('state_coverage', '[\"NJ\",\"RI\",\"WY\",\"WI\"]')"
```

If the team wants automatic bill coverage to begin in a particular year, [set the first year in central](/setup/operating#choosing-the-first-year-of-bill-coverage) before the next step.

## Step 5: Deploy the worker

From `api/`:

```bash
npm run deploy:tenant -- [slug]
```

This builds the frontend, applies pending migrations, and deploys the Worker. Never run `wrangler deploy --env [slug]` directly.

## Step 6: Set the tenant secrets

Set secrets **after** the first deploy (from `api/`):

```bash
npx wrangler secret put CF_AIG_TOKEN --env [slug]
```

If you set `TURNSTILE_SITE_KEY` in Step 3, also set `TURNSTILE_SECRET_KEY`:

```bash
npx wrangler secret put TURNSTILE_SECRET_KEY --env [slug]
```

> [!WARNING]
> **Set both halves of Turnstile together.** With only the sitekey, protection is silently off; with only the secret, every login is rejected.

Optional secrets:
- `RESEND_API_KEY` — required if `EMAIL_PROVIDER="resend"`, and recommended as an email fallback alongside Cloudflare Email Service (see [email fallback rules](/setup/tenants#step-3-run-new-instance-sh)).
- `GEMINI_API_KEY` — only read if `AI_GATEWAY_ENABLED="false"`. (Never set `LEGISCAN_API_KEY` on a tenant.)

## Step 7: Bind the tenant on central

Add the per-tenant service binding to `central/wrangler.toml` (binding name is `TENANT_` + slug uppercased, hyphens as underscores):

```toml
[[env.legiscan.services]]
binding = "TENANT_[SLUG_UPPERCASED]"
service = "floorvote-[slug]"
entrypoint = "CentralApi"
```

Redeploy central:

```bash
cd central && npm run deploy:central
```

## Step 8: Register the tenant with central

Export your central URL and admin secret once so the commands here and in Step 12 are copy-pasteable:

```bash
export CENTRAL="https://<your-central>.workers.dev"
export ADMIN_SECRET="<central ADMIN_SECRET>"
```

Trigger registration and verify health:

```bash
curl -X POST "$CENTRAL/api/tenants/[slug]/force-register" \
  -H "x-admin-secret: $ADMIN_SECRET"

# Expected response: { "ok": true }
curl https://[slug].[your-domain]/api/health
```

## Step 9: Custom domain (optional)

If your domain's DNS is in Cloudflare and you included `routes = [{ pattern = "[slug].[your-domain]", custom_domain = true }]` in Step 3, Cloudflare provisions the subdomain and TLS certificate automatically. For external DNS, add a CNAME pointing to `floorvote-[slug].<your-account>.workers.dev`.

To serve on `*.workers.dev` instead, omit `routes` and `APP_DOMAINS` and point `APP_URL` at the `workers.dev` URL (you still need a verified domain for `EMAIL_FROM`).

## Step 10: Create the founding owner

There is no self-signup. From `api/`, insert the first user with `role = 'owner'` (only an owner can grant the owner role):

```bash
npx wrangler d1 execute floorvote-[slug] --remote --env [slug] \
  --command "INSERT INTO users (id, email, name, role) VALUES ('$(uuidgen)', '<owner-email>', '<owner-name>', 'owner')"
```

Leave `$(uuidgen)` as written (or substitute any UUID if your shell lacks `uuidgen`).

## Step 11: Configure the instance

Sign in at `APP_URL` via magic link and open **Settings → Config**, or seed `association_config` directly from `api/`:

| Key | Example |
|---|---|
| `keywords` | `["election","voter","ballot","polling","absentee","referendum"]` |
| `ai_context` | `"You are analyzing bills for an association of local election officials..."` |
| `relevance_question` | `"Is this bill relevant to local election administration?..."` |
| `state_coverage` | `["NJ"]` — or `["*"]` for all states, `["*","US"]` for all states plus Congress |
| `tag_taxonomy` | `["Voter Registration","Ballot Access","Election Funding"]` |

```bash
npx wrangler d1 execute floorvote-[slug] --remote --env [slug] \
  --command "INSERT OR REPLACE INTO association_config (key, value) VALUES
    ('keywords', '[\"election\",\"voter\",\"ballot\"]'),
    ('ai_context', 'You are analyzing bills for an association of local election officials.'),
    ('relevance_question', 'Is this bill relevant to local election administration?'),
    ('state_coverage', '[\"NJ\"]')"
```

Blank `ai_context`, `relevance_question`, or `tag_taxonomy` fall back to generic defaults. Blank `keywords` means every bill arrives as a [monitored bill](/overview/what-can-it-do#set-keywords-for-the-topics-you-care-about) at zero AI cost until you save keywords and sync. Keyword matching checks title, abstract, and bill number (whole words by default; `*` to widen, `#` for a digit). A new keyword can be at most 60 characters with at most 3 wildcards (`*` or `#`), and adding a longer or wilder one is refused with a message that names it. A keyword already saved keeps working, whatever its size. A sole `*` keyword analyzes every bill.

## Step 12: Seed the active session(s)

Seeding loads a full legislative session at once — matching bills are analyzed, and the rest arrive as monitored bills.

### Path A: central already has the session

Find the session ID in central's `sessions` table (from `central/`):

```bash
npx wrangler d1 execute central-bills-ls --remote --env legiscan \
  --command "SELECT session_id, session_name, year_start, sine_die FROM sessions WHERE state = '[STATE]' ORDER BY year_start DESC"
```

Page through `seed-session` until `"done": true` (uses zero LegiScan API calls):

```bash
OFFSET=0
while true; do
  RESP=$(curl -s -X POST "$CENTRAL/api/tenants/seed-session/[slug]?sessionId=[sessionId]&offset=$OFFSET&limit=500" \
    -H "x-admin-secret: $ADMIN_SECRET")
  echo "$RESP"
  DONE=$(echo "$RESP" | python3 -c "import sys,json; print(json.load(sys.stdin).get('done',''))")
  NEXT=$(echo "$RESP" | python3 -c "import sys,json; print(json.load(sys.stdin).get('nextOffset') or '')")
  if [ "$DONE" = "True" ] || [ -z "$NEXT" ]; then break; fi
  OFFSET=$NEXT
done
```

> [!NOTE]
> **If the queue rate-limits you (HTTP 429):** add `&skipQueue=true` to finish linking from the reported `offset`, then run `curl -X POST "$CENTRAL/api/tenants/reprocess/[slug]" -H "x-admin-secret: $ADMIN_SECRET"` once headroom clears.

### Path B: brand-new state (central has no bills yet)

Download the session zip from [legiscan.com/gaits/datasets](https://legiscan.com/gaits/datasets), extract it into a gitignored folder (`bulkseeds/`), read `session_id` from any extracted bill JSON (or use `--from-api` on smaller states to list sessions), and run:

```bash
CENTRAL_API_URL="$CENTRAL" CENTRAL_ADMIN_SECRET="$ADMIN_SECRET" \
npx tsx scripts/seed-legiscan.ts \
  --from-dir bulkseeds/RI_2026/RI/2026-2026_Regular_Session \
  --state RI \
  --session-id 2253 \
  --tenant [slug] \
  --remote
```

> [!WARNING]
> **Throughput:** Remote D1 seeding runs at ~45 bills/minute over HTTP.
>
> | Session size | Expect roughly |
> |---|---|
> | ~1,000 bills | 20 min |
> | ~4,000 bills | 1.5 hr |
> | ~12,000 bills | 4 hr |
>
> Run large states in `tmux` or backgrounded to a log, and seed multiple states **sequentially** (never in parallel). Seeding is idempotent — re-run the same command to resume an interrupted run. Per-legislator vote records are skipped by default (`--with-individual-votes` to include, `--skip-votes` to skip roll calls).

> [!NOTE]
> **Central's sync waits for the seed.** New sessions are created with `sync_enabled = 0` until seeding completes so hourly sync does not spend LegiScan calls mid-seed. If you abandon a seed and want sync on anyway:
> ```bash
> npx wrangler d1 execute central-bills-ls --remote --env legiscan \
>   --command "UPDATE sessions SET sync_enabled = 1 WHERE session_id = [sessionId]; DELETE FROM settings WHERE key = 'seed_pending_session:[sessionId]'"
> ```

## Step 13: Link bills (only if you skipped `--tenant`)

If you ran Path B without `--tenant`, link the seeded session by paging through `POST $CENTRAL/api/tenants/seed-session/[slug]?sessionId=[sessionId]` as in Path A.

Finally, run `./scripts/verify-instance.sh [slug] --ai` (see [Verify an instance end to end](/setup/tenants#verify-an-instance-end-to-end)).
