---
title: "Setup at a glance: what running FloorVote involves"
description: "What you need to deploy and operate FloorVote on Cloudflare: accounts, the three-stage setup, and ongoing maintenance."
---

# How hard is it to set up?

Deploying FloorVote is a technical task. You create resources in Cloudflare, set up DNS and secrets, and run setup scripts from a terminal, so it's more involved than signing up for a hosted service. In exchange, **there are no servers, Docker containers, or database hosts to keep running**: everything runs on Cloudflare's managed services, in your own Cloudflare account.

That also means FloorVote needs Cloudflare. It can't run on your own server today. [Does FloorVote require Cloudflare?](/overview/does-it-need-cloudflare) explains why and what would change that.

## What you need before starting

In short:

- **A Cloudflare account** on the [Workers Paid](https://www.cloudflare.com/plans/developer-platform/) plan ($5/month), with R2 turned on.
- **A domain you control**, so FloorVote can send sign-in links and digests from it. Your organization's existing domain works, and the app can live on a subdomain of it, like `bills.yourdomain.org`.
- **A LegiScan account** and API key (free tier to start; some legislatures can also be read [directly](/setup/legislature-data)).
- **A way to pay for AI summaries:** prepaid Cloudflare AI Gateway credits or a Google AI Studio API key. $10 is a good start; it should be enough for about 2,000 bill summaries.
- **A computer with a terminal, Git, and Node.js 22 or newer** (macOS, Linux, or Windows with WSL).

The setup guide's [checklist](/setup/#before-you-start-what-to-gather) has the complete list, with how to get each item.

## What setup looks like

FloorVote splits into one shared **central service** (which pulls bill data from data providers like LegiScan or directly from legislatures and stores bill text) and one or more **team instances** (called *tenants*, each with its own database, users, keywords, and AI instructions).

```mermaid
flowchart LR
  S1["1. Deploy central service\n(one time)"] --> S2["2. Add a team\n(scripts/new-instance.sh)"]
  S2 --> S3["3. Configure in browser\n(keywords, AI, invite team)"]
```

1. **Deploy the central service (one time):** Create a database, a storage bucket, and a queue in Cloudflare, fill in one config file, store your LegiScan key and an admin password, and run one deploy command. See [Set up FloorVote](/setup/).
2. **Add a team workspace:** Create a Cloudflare AI Gateway once, then run `./scripts/new-instance.sh`. The script creates the team's database and queue, deploys its site, connects it to the central service, creates the first admin account, and checks that bills and email reach it. See [Adding a team](/setup/tenants).
3. **Configure in the browser:** Open the team's URL, sign in with a magic link, optionally seed historical bills for the active session, set your keywords and AI instructions, and invite your members.

## Ongoing operations

Once FloorVote is running, day-to-day maintenance is light, but someone technical should own it:

- **Upgrading:** Pulling new releases from GitHub and redeploying central and each team (including checking for ordered database migrations).
- **Monitoring:** Watching `ALERT_EMAILS` for cron or email-delivery issues, and keeping an eye on LegiScan API quota and AI Gateway credits.
- **Growing:** Onboarding new legislative sessions, adding states, or spinning up additional team workspaces.

## Who should set it up?

If you or a teammate are comfortable with Git, DNS records, and running commands in a terminal, the [setup guide](/setup/) walks through every step. Coding agents like Claude Code can also help run the setup from the repository.

If you don't have technical staff to deploy and maintain it, [reach out to us](https://floorvote.org/#contact) to discuss options for getting started.
