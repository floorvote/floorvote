---
title: "Adding a team workspace"
description: "Create a private team instance on Cloudflare with scripts/new-instance.sh: AI setup, the one-time config files, provisioning, verification, and first sign-in."
---

# Adding a team

Each team gets its own private instance (called a *tenant* in the code and docs): one Cloudflare Worker, one D1 database, and one queue. The Worker serves both the API and the web app. All bill data comes from your [central service](/setup/); a team never calls LegiScan itself.

This page uses `scripts/new-instance.sh`, which does nearly all the work. If you'd rather see or run every command by hand, use the [manual team setup reference](/setup/tenants-manual).

Steps 1 and 2 happen once. For every team after the first, start at Step 3.

## Before you start

You should already have everything on the [setup checklist](/setup/#before-you-start-what-to-gather). In particular:

- Your [central service](/setup/) is deployed, and its health check answers `"status":"ok"`.
- `CLOUDFLARE_API_TOKEN` is set in your terminal (the deploy token from [central setup](/setup/#step-2-create-two-cloudflare-api-tokens)).
- Your sending domain is on Cloudflare and verified in Cloudflare Email Service.
- You have your central service's `ADMIN_SECRET` at hand. The script asks for it.
- Your terminal is in the `floorvote` folder.

## Step 1: Set up AI (once)

Each team's Worker sends bills to Google Gemini for summaries, scores, and tags. The requests go through a **Cloudflare AI Gateway**, which every team shares. Create it once:

1. In the Cloudflare dashboard, go to **AI → AI Gateway → Create Gateway**. Name it (for example, `floorvote`) and note its slug. This is `CF_AIG_GATEWAY`.
2. Open the gateway's **Settings**. Make sure **Authenticated Gateway** is on (it is by default on new gateways), then click **Create authentication token → Create an AI Gateway authentication token**. Save the token now; Cloudflare shows it once. This is `CF_AIG_TOKEN`, and the script asks for it.

> [!IMPORTANT]
> **You must also fund the AI.** FloorVote calls Google Gemini through the gateway without sending a provider key of its own. With no key stored, requests bill against **Unified Billing** prepaid credits, and an empty balance returns `HTTP 402 — Insufficient wholesale credits`. The app shows no error when this happens: bills arrive with no summary or score, and only the Worker logs say why.
>
> Choose one of two options:
> - **Load Cloudflare credits** under **AI → AI Gateway → Credits**. Turn on auto top-up so the balance can't run dry. See [How much does it cost?](/overview/how-much-does-it-cost#ai-bill-summaries) for billing details.
> - **Bring your own key (BYOK):** store a Google AI Studio key on the gateway under the **`default` alias**, so Google bills you directly. Any other alias is ignored on this path.
>
> The gateway's **Workers AI Billing** toggle (Standard vs. Unified) applies only to `@cf/…` models and does not affect Gemini.

## Step 2: Prepare the setup files (once)

`new-instance.sh` reads its shared settings from two files that stay on your computer and are never committed. Create them once; every team you add reuses them.

1. Make your team config file from the example. The script adds a section to it for each team:

   ```bash
   cp api/wrangler.example.toml api/wrangler.toml
   ```

2. Generate a superadmin keypair. The script needs the public key even if you never turn on the [superadmin dashboard](/setup/superadmin):

   ```bash
   node scripts/gen-superadmin-keys.mjs
   ```

   Save both printed keys in your password manager. You'll paste the public one in the next step.

3. Make the script's settings file from the example, then open `scripts/.env.ops` in a text editor and fill in the required values. Each one is explained in the file:

   ```bash
   cp scripts/.env.ops.example scripts/.env.ops
   ```

   | Setting | Where to find it |
   |---|---|
   | `CF_ACCOUNT_ID` | `npx wrangler whoami` |
   | `ACCOUNT_SUBDOMAIN` | The middle part of your central service's address: `floorvote-central-legiscan.<this>.workers.dev` |
   | `CF_AIG_GATEWAY` | The gateway slug from Step 1 |
   | `SUPERADMIN_JWT_PUBLIC_KEY` | The public key you just generated, as one line in single quotes |
   | `APP_DOMAINS` | Your domain. Each team's site will be `https://<slug>.<your domain>`. |
   | `EMAIL_FROM` | The address emails come from, on your verified domain |

   It's also worth setting `ALERT_EMAILS` to your own address, so you hear about failed jobs and email outages.

If the team wants automatic bill coverage to begin in a particular year, [set the first year in central](/setup/operating#choosing-the-first-year-of-bill-coverage) before the next step.

## Step 3: Run `new-instance.sh`

`scripts/new-instance.sh` creates the team's database, queue, shared dead-letter queue, and optional comment-attachments storage. It then adds the team's section to `api/wrangler.toml`, sets up the database tables, deploys the Worker, sets its secrets, connects it to the central service, creates the first admin account (the founding owner), and runs an end-to-end check.

Choose a short **slug** for the team, using lowercase letters, digits, and hyphens. It becomes part of the team's address and of its resource names.

Check your settings first. This creates nothing:

```bash
./scripts/new-instance.sh --slug ri --states RI --name "Rhode Island Policy Coalition" \
  --admin-email owner@example.org --admin-name "Jane Doe" --preflight-only
```

Then run the same command without `--preflight-only`. The script asks for your central `ADMIN_SECRET` and `CF_AIG_TOKEN`, then for two optional keys (`GEMINI_API_KEY` and `RESEND_API_KEY`; press Enter to skip either), whether to send an anonymous setup report, and finally `Proceed? [y/N]`.

Written out, a single-state team looks like this:

```bash
./scripts/new-instance.sh \
  --slug ri \
  --states RI \
  --name "Rhode Island Policy Coalition" \
  --admin-email owner@example.org \
  --admin-name "Jane Doe"
```

For a multi-state team, list the state codes separated by commas (`US` is Congress):

```bash
./scripts/new-instance.sh \
  --slug midwest \
  --states "IL,IN,MI,WI,US" \
  --name "Great Lakes Policy Team" \
  --admin-email owner@example.org \
  --admin-name "Jane Doe"
```

Useful flags:
- `--from-step N`: resume after a failure without repeating the steps that finished.
- `--no-attachments`: skip the private storage bucket for files attached to comments.
- `--seed-dir <path> --session-id <id>`: load past bills from an unzipped LegiScan bulk download during setup.

> [!NOTE]
> **Renamed resources?** By default every Cloudflare resource is prefixed `floorvote-`. If your deployment uses a custom prefix, keep it consistent everywhere and make sure it matches `TENANT_QUEUE_PREFIX` on central.

> [!TIP]
> **Optional email fallback (`RESEND_API_KEY`).** `RESEND_API_KEY` is worth setting even on Cloudflare Email Service, and is required if you set `EMAIL_PROVIDER="resend"`. The `EMAIL` binding goes first only with `EMAIL_PROVIDER="cloudflare"`. Otherwise Resend goes first and needs `RESEND_API_KEY`, and a bound `EMAIL` binding is the fallback. With both configured, an email the first provider fails to send is retried once through the other one: Resend when the first is Cloudflare, Cloudflare when the first is Resend.
>
> **Which emails fall back.** Sign-in, account, notification, and operator email falls back. That covers login and invite links, the email-change emails, mention and reply emails, and mail to operators and admins (feedback, invite-bounce notices, job alerts, and sample emails). Digests and week-ahead mail never do, so an outage on the first provider can't push a whole recipient list onto the second and use up its quota. An address that can't receive mail (it bounced or reported spam) is never retried through the other provider either.
>
> The hourly email-health check alerts `ALERT_EMAILS` through the healthy provider first, then the failing one. An outage's alerts, from the first to the recovery, arrive as one email conversation in Outlook and Apple Mail. A scheduled job that fails (the digest or the week-ahead email) emails `ALERT_EMAILS` too, as `cron failed: <job> on <host>`, and `resolved: <job> on <host>` once it next runs and does its work, also in one conversation. With only one provider configured, there is no fallback, and the alert goes through the same provider that is failing. `EMAIL_FROM` must be verified on both providers for fallback to work.

## Step 4: Sign in and configure the team

Open the instance's URL in a browser, enter the founding owner's email, and click the magic link to sign in. Open **Settings → Config**.

A new instance starts with blank keywords and default AI instructions:

- **Explore first (recommended):** Leave keywords blank while bills load. Every bill arrives as a monitored bill at zero AI cost. Browse the corpus, then enter both your **Bill keywords** (click **Save keywords and sync**) and your **AI instructions** (context, relevance question, and tag list; click **Save AI instructions**). Remember that those two sections save separately.
- **Keywords already known:** Set keywords and AI instructions before seeding so matching bills are analyzed on the first pass.

> [!TIP]
> **Analyzed or monitored?** A bill that matches a keyword is analyzed by AI. Every other bill is monitored: searchable and kept current, but without AI analysis and cost. How much data a monitored bill carries depends on [where its state's data comes from](/setup/legislature-data#providers-and-their-keys). See [Set keywords](/overview/what-can-it-do#set-keywords-for-the-topics-you-care-about).

> [!NOTE]
> Setting keywords to a single `*` analyzes *every* bill in your covered states. FloorVote asks for confirmation and shows the bill count before queuing, since every analyzed bill uses AI credits.

While you're in **Settings**, set **What you call your group** under **Labels** (team, association, coalition, etc.) and invite your members under **Members**.

## When do bills start arriving?

- **State already tracked by another team on central:** the next scheduled full-sync pass links bills automatically (typically within a few hours).
- **Brand-new state, not seeded:** central discovers the active session on its daily pass (worst case ~24 hours).
- **Want full session history immediately:** pass `--seed-dir` and `--session-id` to `new-instance.sh`, or follow [Step 12 in the manual reference](/setup/tenants-manual#step-12-seed-the-active-session-s).

## Verify an instance end to end

Several configuration mistakes fail silently (the site loads, but bills never arrive or email never sends). `new-instance.sh` runs `scripts/verify-instance.sh` automatically at the end, and you can run it by hand after any deploy:

```bash
./scripts/verify-instance.sh [slug]          # four free checks
./scripts/verify-instance.sh [slug] --ai     # also analyze one bill (one AI call)
```

| Check | What it proves |
|---|---|
| **Health and build** | The instance answers `/api/health` with the expected build SHA (tries custom domain, then `workers.dev`). |
| **Registration** | Central knows the instance, its states and keywords, is bound to it, and has a queue for delivery. |
| **Queue delivery** | Central delivers one stored bill through the real queue and the instance reads it back (without tracking it). |
| **AI analysis** | Runs one stored bill through your AI Gateway without saving (off by default by hand; on in `new-instance.sh`). |
| **Email** | Sends a sample digest to the first address in `ALERT_EMAILS` (or `--to <email>`), never to team members. |

Run `./scripts/verify-instance.sh --help` for override flags (`--central-url`, `--expect-build`, etc.). Central's `ADMIN_SECRET` comes from `central/.dev.vars`, the environment, or a hidden prompt. `--admin-secret` takes the path of a file holding it, or `-` to read it from stdin, so the secret never appears on a command line.

## The optional setup report

Because FloorVote runs on your own Cloudflare account, the FloorVote maintainers never see an install. To help the maintainers see whether setup works and which steps trip people up, `scripts/new-instance.sh` asks once before it runs whether to send an anonymous four-field report when setup finishes (defaults to No):

```json
{
  "event": "tenant_setup",
  "outcome": "verified",
  "step": "verify",
  "version": "2026-10-21"
}
```

It never includes your slug, states, team name, email, Cloudflare account ID, or URLs. (Cloudflare, which hosts `floorvote.org`, may keep standard request logs briefly like any web host.)

- **No terminal, no question.** In CI or non-interactive shells, it sends nothing unless `FLOORVOTE_INSTALL_PING=yes` is set.
- **Remember your choice:** Set `FLOORVOTE_INSTALL_PING=yes` or `no` in your environment or `scripts/.env.ops`. `--preflight-only` and Ctrl-C never send, and a network error never affects setup.

## Next steps

- **[Manual team setup reference](/setup/tenants-manual)**: every underlying command, `wrangler.toml` block, and session-seeding path in full detail.
- **[Operating your deployment](/setup/operating)**: superadmin dashboard, upgrades, custom logos, model selection, and day-2 maintenance.
