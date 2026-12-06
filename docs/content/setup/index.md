---
title: "Set up FloorVote on Cloudflare"
description: "Install FloorVote in your own Cloudflare account, in order: what to gather first, the tools you need, and how to deploy the central service that feeds every team."
---

# Set up FloorVote

This guide installs FloorVote in your own Cloudflare account. Follow it top to bottom. Each step assumes the ones before it are done.

Setup happens in three stages:

1. **Deploy the central service** (this page). You do this once.
2. **[Add a team](/setup/tenants).** You repeat this for each team that will use FloorVote.
3. **Configure the team in your browser:** keywords, AI instructions, and members. The end of the team page covers this.

If you haven't decided whether FloorVote fits your organization yet, read [How hard is it to set up?](/overview/how-hard-is-it-to-set-up) and [Does FloorVote require Cloudflare?](/overview/does-it-need-cloudflare) first.

## How the pieces fit together

```mermaid
flowchart TB
  API["LegiScan API\n(+ optional direct feeds)"] -->|hourly| C
  subgraph C ["Central service, one per installation"]
    CW["Worker + D1 + R2 + Queues"]
  end
  C -->|per-team queue| TA["Team A: Worker + D1 + Queue"]
  C -->|per-team queue| TB["Team B: Worker + D1 + Queue"]
```

- **The central service** downloads bill data from LegiScan (and from any legislature feeds you turn on), stores the bill text, and sends each team the bills that match its keywords. One central service can feed any number of teams.
- **Each team instance** has its own database, members, votes, comments, and AI instructions, and serves the web app your members use. The code and these docs call a team instance a *tenant*.

## Words you'll see

You don't need to know these tools already; this table says what each one does here.

| Term | What it is |
|---|---|
| **Terminal** | The app where you type commands. On macOS it's called Terminal. On Windows, install [WSL](https://learn.microsoft.com/windows/wsl/install) and use its Ubuntu terminal. Every command in a gray box below goes here. |
| **Git** | Downloads FloorVote's code, and later its updates. |
| **Node.js** | Runs JavaScript programs on your computer. FloorVote's setup tools are written in JavaScript and need Node.js 22 or newer. |
| **npm** | The package installer that comes with Node.js. `npm ci` downloads the exact library versions FloorVote is tested with. |
| **npx** | Also comes with Node.js. It runs a tool that `npm ci` installed inside the project, so `npx wrangler` runs the project's copy of Wrangler. |
| **Wrangler** | Cloudflare's command-line tool. It creates databases and queues in your account and uploads FloorVote to Cloudflare. You don't install it separately: `npm ci` installs it. |
| **Worker** | A program that runs on Cloudflare's servers. FloorVote is one Worker for the central service plus one per team. |
| **D1, R2, Queues** | Cloudflare's database (D1, which is SQLite), file storage (R2), and message queues (Queues, which pass bills from the central service to each team). |
| **Secret** | A password or key stored in Cloudflare, out of your code. You set secrets with `npx wrangler secret put`, which asks you to paste the value. |

## Before you start: what to gather

This is everything you need for the central service **and** your first team, in one list. Gather it all before Step 1 so you don't have to stop partway.

### Accounts and services

- [ ] **A Cloudflare account on the [Workers Paid plan](https://www.cloudflare.com/plans/developer-platform/)** ($5/month). The free plan can't send email, and members sign in through emailed links.
- [ ] **R2 turned on** in that account. In the Cloudflare dashboard, open **R2 → Overview** and activate it. This is free to start, but you can't create storage until you do it.
- [ ] **A domain you control, set up for email in Cloudflare.** Sign-in links and digests must come from an address on a verified domain; a `*.workers.dev` address can't send. Your organization's existing domain works. Add the domain to your Cloudflare account so Cloudflare manages its DNS, then open **Email Service → Email Sending** in the dashboard and onboard it. Cloudflare adds the email DNS records for you. See Cloudflare's [Send emails guide](https://developers.cloudflare.com/email-service/get-started/send-emails/) for details.
  - Having Cloudflare manage DNS means pointing the domain's nameservers at Cloudflare. For your organization's main domain, check with whoever runs its website and email first. Many installations register a separate, inexpensive domain just for FloorVote instead.
  - The setup script assumes this domain is on Cloudflare: it serves each team's site at `https://<team>.<your domain>`. Without that, you can still send email through [Resend](https://resend.com) (`--email-provider resend`) and serve the site on a `workers.dev` address, but you'll finish setup with the [manual reference](/setup/tenants-manual).
- [ ] **A LegiScan API key.** [Register at LegiScan](https://legiscan.com/user/register), confirm your account, then generate a key at [legiscan.com/legiscan](https://legiscan.com/legiscan). The free tier covers many smaller installations ([tier details](/overview/how-much-does-it-cost#legiscan-free-for-most-paid-for-heavy-users)). Some legislatures can also be read [directly](/setup/legislature-data), without LegiScan.
- [ ] **A way to pay for AI summaries.** When you add your first team, you'll create a Cloudflare AI Gateway in the dashboard and fund it with either prepaid Cloudflare credits or a Google AI Studio API key. About $10 covers roughly 2,000 bill summaries ([cost details](/overview/how-much-does-it-cost#ai-bill-summaries)).

> [!IMPORTANT]
> LegiScan provides bill data through its API but is not involved with FloorVote. Please don't contact LegiScan for help with FloorVote.

### On your computer

- [ ] **macOS, Linux, or Windows with WSL**, with a terminal.
- [ ] **Git.** Check with `git --version`. macOS offers to install it the first time you run that command. On Linux and WSL, use your package manager (for example, `sudo apt install git`).
- [ ] **Node.js 22 or newer**, which includes npm and npx. Check with `node --version`. If it's missing or older than 22, install the LTS version from [nodejs.org](https://nodejs.org/), or use a version manager such as [nvm](https://github.com/nvm-sh/nvm).
- [ ] **Access to the npm registry.** `npm ci` downloads libraries from `registry.npmjs.org`. If your network blocks it, ask your IT team to allow it, or point npm at your organization's internal mirror with `npm config set registry <mirror URL>`. FloorVote has no offline installer.
- [ ] **`curl`, `openssl`, `python3`, and `unzip`.** These come with macOS and most Linux distributions. On Ubuntu or WSL, `sudo apt install curl openssl python3 unzip` adds any that are missing.
- [ ] **A plain-text editor** for the config files, such as VS Code, nano, or TextEdit in plain-text mode.

### Keep a password manager open

Setup creates several keys that Cloudflare shows only once. Save each one as you go:

| Value | Created in | Used for |
|---|---|---|
| Deploy token (`CLOUDFLARE_API_TOKEN`) | Step 2 | Letting Wrangler change your Cloudflare account |
| Queue token (`CF_QUEUES_TOKEN`) | Step 2 | Letting the central service deliver bills to teams |
| D1 `database_id` | Step 3 | `central/wrangler.toml` |
| `ADMIN_SECRET` | Step 5 | Protecting the central service's admin routes |
| Central service address | Step 6 | Adding teams (its middle part is your `ACCOUNT_SUBDOMAIN`) |
| AI Gateway token (`CF_AIG_TOKEN`) | [Adding a team](/setup/tenants) | AI summaries |

## Step 1: Install FloorVote's code and tools

In your terminal, download the code and install its dependencies, including Wrangler:

```bash
git clone https://github.com/floorvote/floorvote.git
cd floorvote
npm ci
cd central && npm ci && cd ..
```

The central service is a separate package, which is why it needs its own `npm ci`.

> [!NOTE]
> Use `npm ci`, not `npm install`. `npm ci` installs the exact versions in the project's lockfile, the ones FloorVote is tested with. Every command below uses `npx wrangler` so you run that same tested version of Wrangler.

All commands in this guide run from the `floorvote` folder you just created, unless a step says to change into `central/`.

## Step 2: Create two Cloudflare API tokens

An API token is a key that lets a program act on your Cloudflare account. You need two. In the Cloudflare dashboard, open **My Profile → API Tokens → Create Token**.

**The deploy token (`CLOUDFLARE_API_TOKEN`)** lets Wrangler on your computer create resources and deploy.

1. Click **Use template** next to **Edit Cloudflare Workers**.
2. Add three permissions (group / resource / access):
   - **Account** / **D1** / **Edit**
   - **Account** / **Queues** / **Edit**
   - **Zone** / **DNS** / **Edit** (for team sites on your own domain)
3. Under **Account Resources**, select your account.
4. Click **Continue to summary → Create Token**, and save the token.
5. Make it available in your terminal. Add this line to `~/.zshrc` (macOS) or `~/.bashrc` (Linux and WSL), then open a new terminal window and `cd` back into the `floorvote` folder:

```bash
export CLOUDFLARE_API_TOKEN="paste-your-token-here"
```

API tokens don't expire. If you'd rather not store one, `npx wrangler login` signs you in through your browser instead, but that sign-in expires from time to time.

**The queue token (`CF_QUEUES_TOKEN`)** is a narrow token the central service keeps, so it can deliver bills to each team's queue.

1. Back on **Create Token**, scroll to **Custom token** and click **Get started**.
2. Add one permission: **Account** / **Queues** / **Edit**, for your account.
3. Click **Continue to summary → Create Token**, and save the token. You'll use it in Step 5.

> [!WARNING]
> Cloudflare shows each token's value only once. Save it in your password manager before you leave the page.

## Step 3: Create the central service's database, storage, and queue

Run these from the `floorvote` folder:

```bash
npx wrangler d1 create central-bills-ls --location enam
npx wrangler r2 bucket create central-bill-texts-ls
npx wrangler queues create central-legiscan-ingestor
```

The first command prints a `database_id`. Save it for Step 4.

> [!IMPORTANT]
> Keep the names exactly as shown, including the `-ls` ending. The deploy command looks for a database named `central-bills-ls`, and the example config uses these names for the bucket and queue.

> [!TIP]
> `--location` picks the region where the database lives: `enam` is eastern North America, `wnam` is western North America. Choose the one nearest your users; Cloudflare lists all of them in its [D1 location guide](https://developers.cloudflare.com/d1/configuration/data-location/). Changing it later means recreating the database and reloading its data.

## Step 4: Fill in the central service's config file

The central service reads its settings from `central/wrangler.toml`. Make your copy from the example:

```bash
cp central/wrangler.example.toml central/wrangler.toml
```

Open `central/wrangler.toml` in a text editor and fill in the `[env.legiscan]` section. It should look like this, with your own values in place of the `<…>` placeholders:

```toml
[env.legiscan]
name = "floorvote-central-legiscan"
main = "src/index.ts"

[env.legiscan.vars]
# optional: shown as a credit in each team's footer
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

- **`CF_ACCOUNT_ID`:** run `npx wrangler whoami` and copy the Account ID it prints.
- **`database_id`:** the value you saved in Step 3.

The example file also describes optional settings. You can leave those alone for now.

> [!NOTE]
> If you're reusing a config from an older FloorVote release, the deploy checks it first. When it names a path that has since moved, the deploy stops before changing anything and prints the line to change.

## Step 5: Set the central service's secrets

Change into the `central` folder:

```bash
cd central
```

Generate a strong admin password and save it in your password manager as `ADMIN_SECRET`:

```bash
openssl rand -base64 32
```

Now store three secrets in Cloudflare. Each command asks you to paste the value:

```bash
npx wrangler secret put ADMIN_SECRET --env legiscan       # the value you just generated
npx wrangler secret put LEGISCAN_API_KEY --env legiscan   # your LegiScan key
npx wrangler secret put CF_QUEUES_TOKEN --env legiscan    # the queue token from Step 2
```

Since you haven't deployed yet, Wrangler asks whether to create the Worker and add the secret. Answer **yes**.

> [!IMPORTANT]
> The central service needs both `CF_QUEUES_TOKEN` and `CF_ACCOUNT_ID` to deliver bills. Without them, a team signs up without any error but never receives a bill.

## Step 6: Deploy the central service

Still in `central/`, run:

```bash
npm run deploy:central
```

This sets up the database tables and uploads the central service to Cloudflare. When it finishes, it prints the service's address, which looks like `https://floorvote-central-legiscan.<your-subdomain>.workers.dev`. Save it. When you add a team, the setup script needs the part between `floorvote-central-legiscan.` and `.workers.dev`.

## Step 7: Check that it's running

Ask the central service for its health status, using your own address:

```bash
curl https://floorvote-central-legiscan.<your-subdomain>.workers.dev/api/health
```

You should see:

```json
{"status":"ok","operator":"Your Organization Name"}
```

The central service now checks for new bills every hour.

Return to the `floorvote` folder before you continue:

```bash
cd ..
```

## Optional: load past bills now

If you already know which legislative sessions your teams will track, you can load LegiScan's bulk downloads into the central service now. This uses none of your LegiScan API calls. You can also skip it and load them when you [add your first team](/setup/tenants).

Download the session zip files from [legiscan.com/gaits/datasets](https://legiscan.com/gaits/datasets), unzip them, and run the loader. For example, for Rhode Island's 2026 session:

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
> Loading writes to your Cloudflare database over the internet, so a large session can take hours. See [Step 12 in the manual reference](/setup/tenants-manual#path-b-brand-new-state-central-has-no-bills-yet) for time estimates and for the `--from-api` option.

## Optional: read a legislature's own data

Every state starts on LegiScan, and you don't need to change anything to stay on it. For some legislatures, FloorVote can read the legislature's own data instead and use no LegiScan calls at all. See [Data directly from legislatures](/setup/legislature-data).

## Next: add your first team

Continue to **[Adding a team](/setup/tenants)**. That page creates your first team's site, its first admin account, and its AI setup.

Later, you may want:

- **[Operating your deployment](/setup/operating):** adding states, upgrading, monitoring, and tuning.
- **[Optional features](/setup/optional):** a superadmin dashboard, deploys from GitHub Actions, Congress from GovInfo, Turnstile, and public demo sites.

> [!NOTE]
> **About LegiScan's limits and license.** Your LegiScan plan sets a monthly limit on API calls, which the central service tracks in its `legiscan_monthly_limit` setting ([tier details](/overview/how-much-does-it-cost#legiscan-free-for-most-paid-for-heavy-users)). LegiScan's bill data is licensed CC BY 4.0, so any screen that shows it must credit the source. FloorVote does this for you. More operational notes are in [`docs/internal/legiscan-notes.md`](https://github.com/floorvote/floorvote/blob/main/docs/internal/legiscan-notes.md).
