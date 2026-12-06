<p align="center">
  <a href="https://floorvote.org">
    <img alt="FloorVote" src=".github/assets/floorvote-wordmark-readme.svg" width="400">
  </a>
</p>

<p align="center">
  <strong>Free, open source legislative tracking for teams.</strong>
</p>

<p align="center">
  <a href="https://floorvote.org">Website</a> ·
  <a href="https://demo.floorvote.org">Live Demo</a> ·
  <a href="https://floorvote.org/docs/">Docs</a> ·
  <a href="https://floorvote.org/docs/setup/">Setup Guide</a> ·
  <a href="https://floorvote.org/docs/contributing/">Contributing</a>
</p>

---

FloorVote is an open source bill tracker for teams monitoring legislation across all 50 states, DC, and Congress — with cited AI summaries, relevance scores, member voting, comments, official team positions, email digests, and hearing calendars.

Each team gets a private, isolated instance with its own database, fed by a single shared central service running on your own Cloudflare account. For a product tour and feature overview, see **[floorvote.org](https://floorvote.org)** or **[What can FloorVote do?](https://floorvote.org/docs/overview/what-can-it-do)**.

Development supported by the [Bipartisan Policy Center](https://bipartisanpolicy.org).

---

## Quickstart

### Run locally

Prerequisites: Node.js 22+, npm.

```bash
npm ci
cd central && npm ci && cd ..
cp api/.dev.vars.example api/.dev.vars
npm run dev:local
```

Open `http://localhost:5173`. `dev:local` seeds a fresh local D1 database and signs you in automatically in demo mode. See [Contributing](https://floorvote.org/docs/contributing/) for running tests and working on `central/`.

### Deploy

FloorVote runs on Cloudflare (Workers, D1, R2, Queues, and Email Service). You need a **Cloudflare Workers Paid** account, a **domain you control** for verified email sending, a **LegiScan API key** (optional free direct feeds also exist for [select legislatures](https://floorvote.org/docs/setup/legislature-data)), and **AI funding** (Cloudflare AI Gateway credits or a Google AI Studio key).

- **[Setup at a glance](https://floorvote.org/docs/overview/how-hard-is-it-to-set-up)** — accounts, deployment flow, and ongoing operations
- **[Central service setup](https://floorvote.org/docs/setup/)** — one-time central Worker deployment
- **[Adding a team](https://floorvote.org/docs/setup/tenants)** — automated team provisioning with `scripts/new-instance.sh`
- **[Cost breakdown](https://floorvote.org/docs/overview/how-much-does-it-cost)** — Cloudflare, AI, and LegiScan tiers

---

## Architecture

```mermaid
flowchart TB
  API["LegiScan API\n(+ optional direct feeds)"] -->|hourly cron| C
  subgraph C ["Central service — one per operator"]
    CW["Worker + D1 + R2 + Queues"]
  end
  C -->|per-tenant queue| TA["Tenant A — Worker + D1 + Queue"]
  C -->|per-tenant queue| TB["Tenant B — Worker + D1 + Queue"]
```

- **Central** — one per operator. Makes every legislative API call and stores all bill text in R2 and D1, so provider traffic, caching, and quota stay in one place however many teams you run. Does no AI processing.
- **Tenants** — one per team. Each runs AI analysis (summary with bill-text citations, tags, relevance score) using its own configured instructions, keeps its own isolated D1 database, serves the React app via Workers Assets, and never calls legislative APIs directly.

Tenant and central communicate over Cloudflare service bindings in both directions, with no shared secret in transit. For the full pipeline — cron passes, ingestor, deduplication, and queue boundaries — see [Architecture](https://floorvote.org/docs/architecture/).

---

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Hono on Cloudflare Workers (`api/` tenant Worker, `central/` central Worker) |
| Database | Cloudflare D1 (SQLite via Drizzle ORM) — isolated database per team and for central |
| Storage | Cloudflare R2 — bill text on central; optional comment attachments per tenant |
| Queues | Cloudflare Queues — central ingestor and per-tenant bill delivery |
| Frontend | React 19 + React Router 7 + Vite 8, served via Workers Assets |
| Email | Cloudflare Email Service, with Resend available as an optional fallback |
| AI | Google Gemini 2.5 Flash via Cloudflare AI Gateway (overridable via `GEMINI_MODEL` and `GEMINI_THINKING_BUDGET`; default in [`api/src/lib/llm.ts`](api/src/lib/llm.ts)) |
| Legislative data | LegiScan by default, plus opt-in direct providers for select legislatures ([Data directly from legislatures](https://floorvote.org/docs/setup/legislature-data)) |
| Testing | Vitest with `@cloudflare/vitest-pool-workers` (real D1 bindings); Vitest + jsdom for `web/` |

---

## Repository layout

| Path | Contents |
|---|---|
| `api/` | Tenant Worker (Hono API, Drizzle migrations, queue consumer, AI analysis, email jobs) |
| `web/` | React SPA served by each tenant Worker |
| `central/` | Central Worker (provider sync, ingestor, R2 bill storage, optional superadmin dashboard) |
| `shared/` | Shared types, filter logic, AI defaults, email helpers, and security headers |
| `docs/` | VitePress documentation site published at `floorvote.org/docs/` |
| `scripts/` | Provisioning (`new-instance.sh`), verification (`verify-instance.sh`), and seeding scripts |

---

## Acknowledgments

FloorVote is created and maintained by [Will Adler](https://github.com/wtadler) of the [Bipartisan Policy Center Elections Project](https://bipartisanpolicy.org/policy-area/governance/elections/).

Contributions (including [data providers](https://floorvote.org/docs/setup/legislature-data) for DC, Maryland, and Virginia) from [Joshua Miller](https://github.com/anotherpanacea-eng) of [Open City Advocates](https://www.opencityadvocates.org/).

Architecture and security have been reviewed and strengthened through a volunteer engagement with [U.S. Digital Response](https://www.usdigitalresponse.org/) (volunteer: [Larry Hitchon](https://github.com/lhitchon)).

FloorVote was developed using [Claude Code](https://claude.com/claude-code), the [superpowers plugin](https://github.com/obra/superpowers), and [mattpocock/skills](https://github.com/mattpocock/skills).

---

## License

FloorVote is open source under [AGPL-3.0](LICENSE). Contributions are accepted under the [Developer Certificate of Origin](DCO) — sign your commits with `git commit -s`. If you run a modified version as a network service, the AGPL requires you to offer your users the corresponding source.

Bill data from [LegiScan](https://legiscan.com) is licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
