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

## Turning off team discussion

Some teams don't want member comments and votes stored in the cloud. To turn them off for one team, add this to that team's `[env.<slug>.vars]` in `api/wrangler.toml` and redeploy:

```toml
DISCUSSION_FEATURES = "off"
```

`"false"`, `"0"`, and `"no"` work too, in any capitalization. No line at all leaves them on. A value FloorVote doesn't recognize (say `"disabled"`) stops the deploy with a message, rather than quietly leaving discussion on, so a typo can't undo the setting. An empty value counts as no line.

Members then see no comments, reactions, attachments, or member votes, FloorVote saves no new ones and sends no reply or mention emails, and the daily engagement counts your central service collects leave them out. Private notes stay on: in the app only their author sees them, though an admin's data export includes them, as it always has.

Turning discussion off deletes nothing: remove the line and redeploy, and everything stored comes back. A bill that holds stored comments or votes stays tracked while discussion is off, the same as it would with discussion on. Stored comments and votes can still be deleted in the ways they could before:

- An owner's **Clear all member interactions** on the Config page deletes them.
- Deleting a member deletes theirs, and deleting a draft bill deletes the ones on it. While discussion is off, every draft delete asks for confirmation, since nothing shows whether a draft has any.
- Linking a draft to its filed bill moves them to the filed bill. Where a member voted on both, or muted both, the draft's copy is dropped and the filed bill's is kept.

Deleting all stored comments and votes on purpose is a separate step, done outside the app.
