---
title: "Adding a team workspace"
description: "Create a private team instance on Cloudflare using scripts/new-instance.sh: AI Gateway setup, automated provisioning, verification, and first-login configuration."
---

# Adding a team

Each team gets its own isolated instance (called a *tenant*): one Cloudflare Worker, one D1 database, and one Queue. The Worker serves both the API and the React app, and all bill data flows from your [central service](/setup/) — teams never call LegiScan directly.

This page walks through the recommended scripted setup using `scripts/new-instance.sh`. If you prefer to inspect or run every step by hand, see the [Manual team setup reference](/setup/tenants-manual).

## One-time Cloudflare AI Gateway setup

AI analysis runs on each team's Worker through a single shared **Cloudflare AI Gateway**. Set this up once and reuse it for every team:

1. In the Cloudflare dashboard, go to **AI → AI Gateway → Create Gateway**, name it (e.g. `floorvote`), and note its slug (`CF_AIG_GATEWAY`).
2. Open your gateway's **Settings**, make sure **Authenticated Gateway** is turned on (enabled by default on new gateways), and click **Create authentication token → Create an AI Gateway authentication token** (it gets the **Run** permission — save it now, it is shown once). This is your `CF_AIG_TOKEN`.

> [!IMPORTANT]
> **A gateway and token are not enough — you also need AI funding.** FloorVote calls Google Gemini through the gateway without sending a provider key of its own. With no key stored, requests bill against **Unified Billing** prepaid credits, and an empty balance returns `HTTP 402 — Insufficient wholesale credits`. This fails silently from the app's point of view (bills arrive with no summary or score; check Worker logs if AI looks inert).
>
> Choose one of two options:
> - **Load Cloudflare credits** under **AI → AI Gateway → Credits** (set auto top-up so it cannot run dry; see [How much does it cost?](/overview/how-much-does-it-cost#ai-bill-summaries) for billing details).
> - **Bring your own key (BYOK):** store a Google AI Studio key on the gateway under the **`default` alias** so Google bills you directly (any other alias is ignored on this path).
>
> The gateway's **Workers AI Billing** toggle (Standard vs. Unified) applies only to `@cf/…` models and does not affect Gemini.

## Prerequisites

- Your [central service](/setup/) is deployed and running.
- `CLOUDFLARE_API_TOKEN` is exported in your shell (same deploy token from central setup).
- Your AI Gateway is created and funded, with `CF_AIG_TOKEN` ready.
- Your sending domain is verified in Cloudflare Email Service.
- **One-time repo files for `new-instance.sh`:**
  1. Copy `api/wrangler.example.toml` to `api/wrangler.toml` (gitignored; the script appends each team's config block to it).
  2. Generate a superadmin keypair with `node scripts/gen-superadmin-keys.mjs` (even if you don't enable the superadmin dashboard yet, `new-instance.sh` expects the public key in `scripts/.env.ops`).
  3. Copy `scripts/.env.ops.example` to `scripts/.env.ops` (gitignored) and fill in the required values (`CF_ACCOUNT_ID`, `ACCOUNT_SUBDOMAIN`, `CF_AIG_GATEWAY`, `SUPERADMIN_JWT_PUBLIC_KEY`, `APP_DOMAINS`, `EMAIL_FROM`). Every team you add reuses that file.

## 1. Provision the team with `new-instance.sh`

`scripts/new-instance.sh` automates the full tenant setup: it creates the D1 database, queue, shared dead-letter queue, and optional comment-attachments R2 bucket, appends the config block to `api/wrangler.toml`, runs migrations, deploys the Worker, sets secrets, binds and registers the team on central, creates the founding owner, and runs end-to-end verification.

Single-state team:

```bash
./scripts/new-instance.sh \
  --slug ri \
  --states RI \
  --name "Rhode Island Policy Coalition" \
  --admin-email owner@example.org \
  --admin-name "Jane Doe"
```

Multi-state team (pass comma-separated state codes; `US` is Congress):

```bash
./scripts/new-instance.sh \
  --slug midwest \
  --states "IL,IN,MI,WI,US" \
  --name "Great Lakes Policy Team" \
  --admin-email owner@example.org \
  --admin-name "Jane Doe"
```

Useful flags:
- `--from-step N` — resume after a failure without re-running completed steps.
- `--preflight-only` — validate prerequisites and config without creating any resources.
- `--no-attachments` — skip the private R2 bucket for comment file attachments.
- `--seed-dir <path> --session-id <id>` — preload historical bills from an extracted LegiScan bulk zip during setup.

> [!NOTE]
> **Renamed resources?** By default every Cloudflare resource is prefixed `floorvote-`. If your deployment uses a custom prefix, keep it consistent everywhere and make sure it matches `TENANT_QUEUE_PREFIX` on central.

> [!TIP]
> **Optional email fallback (`RESEND_API_KEY`).** `RESEND_API_KEY` is worth setting even on Cloudflare Email Service, and is required if you set `EMAIL_PROVIDER="resend"`. The `EMAIL` binding goes first only with `EMAIL_PROVIDER="cloudflare"`. Otherwise Resend goes first and needs `RESEND_API_KEY`, and a bound `EMAIL` binding is the fallback. With both configured, an email the first provider fails to send is retried once through the other one: Resend when the first is Cloudflare, Cloudflare when the first is Resend.
>
> **Which emails fall back.** Sign-in, account, notification, and operator email falls back. That covers login and invite links, the email-change emails, mention and reply emails, and mail to operators and admins (feedback, invite-bounce notices, job alerts, and sample emails). Digests and week-ahead mail never do, so an outage on the first provider can't push a whole recipient list onto the second and use up its quota. An address that can't receive mail (it bounced or reported spam) is never retried through the other provider either.
>
> The hourly email-health check alerts `ALERT_EMAILS` through the healthy provider first, then the failing one. An outage's alerts, from the first to the recovery, arrive as one email conversation in Outlook and Apple Mail. A scheduled job that fails (the digest or the week-ahead email) emails `ALERT_EMAILS` too, as `cron failed: <job> on <host>`, and `resolved: <job> on <host>` once it next runs and does its work, also in one conversation. With only one provider configured, there is no fallback, and the alert goes through the same provider that is failing. `EMAIL_FROM` must be verified on both providers for fallback to work.

## 2. Sign in and configure the team

Open the instance's URL in a browser, enter the founding owner's email, and click the magic link to sign in. Open **Settings → Config**.

A new instance starts with blank keywords and default AI instructions:

- **Explore first (recommended):** Leave keywords blank while bills load or seed — every bill arrives as a monitored bill at zero AI cost. Browse the corpus, then enter both your **Bill keywords** (click **Save keywords and sync**) and your **AI instructions** (context, relevance question, tag taxonomy — click **Save AI instructions**). Remember that those two sections save separately.
- **Keywords already known:** Set keywords and AI instructions before seeding so matching bills are analyzed on the first pass.

> [!NOTE]
> Setting keywords to a single `*` analyzes *every* bill in your covered states. FloorVote asks for confirmation and shows the bill count before queuing, since every analyzed bill uses AI credits.

While you're in **Settings**, set **What you call your group** under **Labels** (team, association, coalition, etc.) and invite your members under **Members**.

## 3. When do bills start flowing in?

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

Run `./scripts/verify-instance.sh --help` for override flags (`--central-url`, `--admin-secret`, `--expect-build`, etc.).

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

- **[Manual team setup reference](/setup/tenants-manual)** — every underlying command, `wrangler.toml` block, and session-seeding path in full detail.
- **[Operating your deployment](/setup/operating)** — superadmin dashboard, upgrades, custom logos, model selection, and day-2 maintenance.
