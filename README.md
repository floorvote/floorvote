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

FloorVote is a bill tracker for advocacy groups, coalitions, and policy teams. It watches legislation in all 50 states, DC, and Congress, picks out the bills that match your keywords, and gives your team one shared place to read, discuss, vote on, and take positions on them.

You host it yourself, so your team's discussions and votes stay in a database you control. One installation can serve many teams, each with its own private workspace.

Development supported by the [Bipartisan Policy Center](https://bipartisanpolicy.org).

## Features

- **Bill coverage** for all 50 states, DC, and Congress, from [LegiScan](https://legiscan.com) or, for [select legislatures](https://floorvote.org/docs/setup/legislature-data), straight from the legislature's own data.
- **Keyword matching** that pulls the bills your team cares about out of everything introduced.
- **AI summaries with citations.** Each sentence of a summary links to the passage of the bill it describes. Your team writes its own instructions for what counts as relevant, and the AI scores and tags bills to match.
- **Member votes, comments, and official positions**, so a team can talk a bill through and record where it stands.
- **Email digests and hearing alerts** that each member tunes for themselves.
- **Hearing calendars** and a team calendar for your own events.
- **Private workspaces.** Each team gets its own database, member list, and settings. Teams on the same installation never see each other's data.

See [What can FloorVote do?](https://floorvote.org/docs/overview/what-can-it-do) for the full tour, or try the [live demo](https://demo.floorvote.org).

## Requirements

FloorVote runs on [Cloudflare's developer platform](https://developers.cloudflare.com/workers/), deployed into **your own Cloudflare account**. It does not run on a Linux server or in Docker today. [Does FloorVote require Cloudflare?](https://floorvote.org/docs/overview/does-it-need-cloudflare) explains why, which parts are tied to Cloudflare, and what it would take to run elsewhere.

To deploy it you need:

| What | Why | Cost |
|---|---|---|
| A Cloudflare account on the Workers Paid plan | Hosts the app, its databases, file storage, and email | $5/month base |
| A domain you control | Sign-in links and digests must come from a verified address | Your organization's domain works; otherwise about $10/year |
| A LegiScan API key | Bill data for most legislatures | Free tier (10,000 calls a month) usually covers a handful of states |
| AI funding | Bill summaries | About $10 per 2,000 bills summarized, through Cloudflare AI Gateway credits or a Google AI Studio key |
| A computer with a terminal, Git, and Node.js 22 or newer | You run the setup commands from here | Free |

macOS, Linux, and Windows through WSL all work for the setup computer. Node.js includes `npm`, the package installer the setup commands use. See [How much does it cost?](https://floorvote.org/docs/overview/how-much-does-it-cost) for the details, including when LegiScan's paid tier makes sense.

## Install

Setup takes three stages. The [setup guide](https://floorvote.org/docs/setup/) walks through each one in order, starting with a single checklist of everything to gather first.

1. **Deploy the central service, once.** This is the shared piece that downloads bill data for every team. You create a database, a storage bucket, and a queue in Cloudflare, add your LegiScan key, and run one deploy command.
2. **Add a team.** `scripts/new-instance.sh` creates the team's database and queue, deploys its site, creates the first admin account, and checks that bills and email reach it.
3. **Configure it in the browser.** Sign in, set your keywords and AI instructions, and invite your members.

To add more teams later, repeat step 2.

## Try it on your own computer

You can run a full copy locally, with sample data and no Cloudflare account, to look around or work on the code:

```bash
git clone https://github.com/floorvote/floorvote.git
cd floorvote
npm ci
cd central && npm ci && cd ..
cp api/.dev.vars.example api/.dev.vars
npm run dev:local
```

Then open `http://localhost:5173`. You are signed in automatically. See [Contributing](https://floorvote.org/docs/contributing/) for tests and development.

## How it works

```mermaid
flowchart TB
  API["LegiScan API\n(+ optional direct feeds)"] -->|hourly| C
  subgraph C ["Central service, one per installation"]
    CW["Worker + D1 + R2 + Queues"]
  end
  C -->|per-team queue| TA["Team A: Worker + D1 + Queue"]
  C -->|per-team queue| TB["Team B: Worker + D1 + Queue"]
```

- **Central service:** one per installation. It makes every call to LegiScan and the legislatures and stores all bill text, so your API quota stays in one place however many teams you run. It does no AI work.
- **Team instances** (called *tenants* in the code and docs): one per team. Each runs AI analysis with its own instructions, keeps its own database, and serves the web app. A team instance never calls a legislative API itself.

[Architecture](https://floorvote.org/docs/architecture/) covers the full pipeline.

## Tech stack

| Layer | Technology |
|---|---|
| Backend | [Hono](https://hono.dev) on Cloudflare Workers (`api/` team instance, `central/` central service) |
| Database | Cloudflare D1 (SQLite, through Drizzle ORM), one database per team plus one for central |
| Storage | Cloudflare R2 for bill text, plus optional comment attachments per team |
| Queues | Cloudflare Queues for bill ingest and delivery to each team |
| Frontend | React 19, React Router 7, and Vite 8, served as Workers static assets |
| Email | Cloudflare Email Service or [Resend](https://resend.com), either one first with the other as fallback |
| AI | Google Gemini 2.5 Flash, through Cloudflare AI Gateway or a direct Google key ([`api/src/lib/llm.ts`](api/src/lib/llm.ts)) |
| Legislative data | LegiScan, plus opt-in direct providers for DC, Maryland, Virginia, and Congress |
| Testing | Vitest, with real D1 databases for `api/` and `central/` and jsdom for `web/` |

## Repository layout

| Path | Contents |
|---|---|
| `api/` | Team instance: API, database migrations, queue consumer, AI analysis, email jobs |
| `web/` | React app that each team instance serves |
| `central/` | Central service: data providers, bill ingest, bill text storage, optional superadmin dashboard |
| `shared/` | Code both sides use: types, filters, AI defaults, email helpers, security headers |
| `docs/` | Documentation site, published at [floorvote.org/docs](https://floorvote.org/docs/) |
| `scripts/` | Setup (`new-instance.sh`), checks (`verify-instance.sh`), and data seeding |

## Getting help

- **Setup questions and bugs:** open a [GitHub issue](https://github.com/floorvote/floorvote/issues).
- **Security reports:** see [SECURITY.md](SECURITY.md). Please don't file these as public issues.
- **No technical staff to run it?** [Get in touch](https://floorvote.org/#contact) to talk about options.

## Acknowledgments

FloorVote is created and maintained by [Will Adler](https://github.com/wtadler) of the [Bipartisan Policy Center Elections Project](https://bipartisanpolicy.org/policy-area/governance/elections/).

Contributions (including [data providers](https://floorvote.org/docs/setup/legislature-data) for DC, Maryland, and Virginia) from [Joshua Miller](https://github.com/anotherpanacea-eng) of [Open City Advocates](https://www.opencityadvocates.org/).

Architecture and security have been reviewed and strengthened through a volunteer engagement with [U.S. Digital Response](https://www.usdigitalresponse.org/) (volunteer: [Larry Hitchon](https://github.com/lhitchon)).

FloorVote was developed using [Claude Code](https://claude.com/claude-code), the [superpowers plugin](https://github.com/obra/superpowers), and [mattpocock/skills](https://github.com/mattpocock/skills).

## License

FloorVote is open source under [AGPL-3.0](LICENSE). Contributions are accepted under the [Developer Certificate of Origin](DCO); sign your commits with `git commit -s`. If you run a modified version as a network service, the AGPL requires you to offer your users the corresponding source.

Bill data from [LegiScan](https://legiscan.com) is licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
