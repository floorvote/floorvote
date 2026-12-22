---
title: "Optional features"
description: "Optional add-ons for FloorVote deployments: superadmin dashboard, GitHub Actions deploys, Congress from GovInfo, Turnstile login protection, legal documents, and public demo sites."
---

# Optional features

None of the features in this section are required to run FloorVote. A deployment with just your [central service](/setup/) and one or more [team instances](/setup/tenants) already has full bill tracking, AI summaries, voting, comments, email digests, and hearing calendars.

Skip all of these during your initial setup and come back only when you need one:

- **[Superadmin dashboard & observability](/setup/superadmin)** — cross-team admin dashboard with operator sign-in to each team, D1 anomaly watch, and email delivery/suppression panels. Useful once you operate multiple teams.
- **[Deploying with GitHub Actions](/setup/github-actions)** — trigger deploys manually from GitHub instead of from a local laptop.
- **[Data directly from legislatures](/setup/legislature-data)** — read bills directly from select legislatures and Congress instead of LegiScan (using zero LegiScan calls).
- **[Turnstile](/setup/turnstile)** — add a Cloudflare Turnstile human-check to sign-in screens on top of the built-in per-IP rate limiter.
- **[Legal documents](/setup/legal)** — publish your Terms of Use and Privacy Policy and choose when members must accept them.
- **[Public demo site](/setup/demo)** — run a public, auto-login showcase instance that resets on a schedule.
