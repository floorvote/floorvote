---
title: "Optional features"
description: "Optional add-ons for FloorVote deployments: superadmin dashboard, GitHub Actions deploys, Congress from GovInfo, Turnstile login protection, and public demo sites."
---

# Optional features

None of the features in this section are required to run FloorVote. A deployment with just your [central service](/setup/) and one or more [team instances](/setup/tenants) already has full bill tracking, AI summaries, voting, comments, email digests, and hearing calendars.

Skip all of these during your initial setup and come back only when you need one:

- **[Superadmin dashboard & observability](/setup/superadmin)** — cross-team admin dashboard with operator sign-in to each team, D1 anomaly watch, and email delivery/suppression panels. Useful once you operate multiple teams.
- **[Deploying with GitHub Actions](/setup/github-actions)** — trigger deploys manually from GitHub instead of from a local laptop.
- **[Data directly from legislatures](/setup/legislature-data)** — read bills directly from select legislatures and Congress instead of LegiScan (using zero LegiScan calls).
- **[Turnstile](/setup/turnstile)** — add a Cloudflare Turnstile human-check to sign-in screens on top of the built-in per-IP rate limiter.
- **[Public demo site](/setup/demo)** — run a public, auto-login showcase instance that resets on a schedule.

## Turning off team discussion

Some teams don't want member comments and votes stored in the cloud. To turn them off for one team, add this to that team's `[env.<slug>.vars]` in `api/wrangler.toml` and redeploy:

```toml
DISCUSSION_FEATURES = "off"
```

Members then see no comments, reactions, attachments, or member votes, FloorVote saves no new ones and sends no reply or mention emails, and the daily engagement counts your central service collects leave them out. Private notes stay on, since only their author sees them. Nothing already stored is deleted: remove the line and redeploy, and everything comes back. Deleting stored comments and votes is a separate step, done outside the app.
