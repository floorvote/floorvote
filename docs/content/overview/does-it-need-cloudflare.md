---
title: "Does FloorVote require Cloudflare?"
description: "Why FloorVote runs on Cloudflare today, which parts depend on it, which already have alternatives, and what running it on your own server would take."
---

# Does FloorVote require Cloudflare?

**Yes, for now.** A production FloorVote installation runs on Cloudflare's developer platform, in a Cloudflare account that you own. There is no supported way yet to run it on your own Linux server, in Docker, or on another cloud.

If your organization needs to run software on its own hardware, that rules FloorVote out for now. This page explains why it works this way, which parts depend on Cloudflare, and what moving off it would involve.

## Why Cloudflare

FloorVote gives every team its own database, queue, and web app, plus a shared service that downloads bill data on a schedule. Running that on servers would mean keeping a machine patched, a database backed up, a job scheduler alive, and a mail server trusted, for every installation.

Cloudflare's platform supplies each of those as a managed service in one account. That lets an organization with one part-time technical person run FloorVote without operating servers, and it keeps the base cost at $5 a month. The tradeoff is that the code uses Cloudflare's services directly.

You still own your installation. It runs in your account, your data sits in your databases, and the FloorVote maintainers have no access to it.

## What depends on Cloudflare

| What FloorVote needs | What it uses now | Already has an alternative? | What a non-Cloudflare version could use |
|---|---|---|---|
| Run the app and API | Cloudflare Workers | No | Node.js. The API is written in [Hono](https://hono.dev), which also runs on Node. |
| Database | Cloudflare D1 | No | A SQLite file. D1 is SQLite, and the Drizzle ORM the code uses supports plain SQLite too. |
| File storage for bill text | Cloudflare R2 | No | Any S3-compatible storage, or a folder on disk |
| Background jobs | Cloudflare Queues | No | A job queue such as one backed by Redis or by the database itself |
| Hourly and daily tasks | Cloudflare cron triggers | No | `cron` or a systemd timer running a script |
| Central service talking to teams | Cloudflare service bindings | No | Authenticated HTTP calls |
| Serve the web app | Workers static assets | No | Any web server. The app builds to plain files. |
| Send email | Cloudflare Email Service | **Yes:** [Resend](https://resend.com) | Also SMTP, which would be new work |
| AI summaries | Cloudflare AI Gateway | **Partly:** the code can call Google directly with a Google AI Studio key, but the setup script assumes the gateway, so this takes a manual config change | Other AI providers would be new work |
| Limit repeated sign-in attempts | Cloudflare rate-limiting bindings | No | A rate limiter in the app or in a reverse proxy |
| Cache bill lists and bill text | Cloudflare's cache API | No | An in-memory or Redis cache |
| Bot protection on sign-in | Cloudflare Turnstile | Optional; you can leave it off | Leave it off |

The legislative data side (LegiScan and the direct legislature feeds) has nothing to do with Cloudflare.

## What running elsewhere would take

Most of FloorVote's code, including the bill matching, AI analysis, voting, comments, and email content, is ordinary TypeScript that would run the same on any host. The Cloudflare-specific parts are the places where that code reads from the database, stores a file, queues a job, caches a result, or is woken by a timer.

A self-hosted version would need a thin layer that offers those same operations on top of SQLite, disk or S3 storage, a job queue, and cron. There is a partial precedent: `npm run dev:local` runs a team's app on one computer, with sample data, using Miniflare (Cloudflare's local simulator) and SQLite files on disk. It skips the central service, and it's a development tool that isn't built or tested for production. Still, it shows that the Cloudflare dependency is confined to a few layers of the code.

Nobody has done this work yet. If your organization needs FloorVote to run on its own hardware, please [open an issue](https://github.com/floorvote/floorvote/issues) describing what you'd run it on. Knowing who needs it, and where, helps the maintainers decide whether and how to build it.

## What this means if you're evaluating FloorVote

- If a Cloudflare account is fine for you, see [How hard is it to set up?](/overview/how-hard-is-it-to-set-up) and [How much does it cost?](/overview/how-much-does-it-cost).
- If you need to self-host on your own hardware today, FloorVote can't do that yet.
- If you're not sure, the [live demo](https://demo.floorvote.org) and the [local copy](/contributing/#local-development) let you try it without any account.
