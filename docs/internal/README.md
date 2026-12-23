# FloorVote internal docs

These pages are **not** part of the published docs site (`floorvote.org/docs`). They live in the repository for maintainers and coding agents alike, and hold the technical depth that's too detailed for the public pages. Write them for a person; `AGENTS.md` points agents at the page for each area.

Where other material lives: `AGENTS.md` and `docs/agents/` are for coding agents only, and `README.md` and `docs/content/` are for people evaluating, hosting, or contributing to FloorVote. The "Where instructions live" section of `AGENTS.md` has the full split.

Rule: relocate technical depth here — don't delete it.

The two interactive HTML companions are the exception: GitHub renders `.html` as source, so they live in `docs/content/public/internal/` and are served as standalone pages at `floorvote.org/docs/internal/`. They are not sidebar pages, and the markdown here remains the source of truth.

| File | What it covers |
|---|---|
| `sync-pipeline.md` | Code-grounded provider → tenant sync pipeline (LegiScan, plus the DC, Maryland, and Virginia providers; cron, ingestor, dedup, queues). |
| `direct-sources.md` | Proposal, superseded by #283 where they differ: reading official feeds directly (DC, Maryland, Virginia), source provenance, and the shared committee, membership, event and label model. |
| `state-data-sources.md` | Survey of all 50 legislatures' feeds, keys, and terms (December 2026): what to build next, how each state was checked, and the Virginia terms question. |
| `legiscan-api.md` | LegiScan API reference (machine-derived from the LegiScan manual PDF). |
| `emails.md` | The email-shell contract — follow it when adding an email type. |
| `calendar.md` | ICS calendar feed capability-URL security model. |
| `turnstile.md` | Turnstile and login rate-limiting internals. |
| `dates.md` | Date and time storage and display convention. |
| `database.md` | Migrations: where they live, the `;`-in-comments and trigger traps, and the numbers and tables a downstream fork owns. |
| `configuration.md` | Every tenant and central secret and var, and what each is for. |
| `domains-and-email.md` | `APP_DOMAINS` / `EMAIL_FROM` nuance (CORS, cookie scope, domain migration). |
| `tenant-automation.md` | What can and can't be scripted when adding a tenant (agent-facing), and how `verify-instance.sh` checks a new instance. |
| `legiscan-member-votes.md` | Weekly per-member votes from LegiScan's bulk datasets, and backfilling older sessions. |
| `legiscan-notes.md` | LegiScan operational + licensing notes (quota, `skipFetch`, attribution). |
| `rebranding.md` | Renaming resources via `RESOURCE_PREFIX` for forks. |
| `fork-upgrade.md` | Moving a fork that runs DC on LIMS onto upstream: the rehearsal script, deploy order, and what to cherry-pick. |
| `release-notes-next.md` | Draft entries for the next GitHub release, reviewed with the code that earns them, then pasted into the release body. |
| `openstates.md` | The removed OpenStates central: where to find it (`openstates-final` tag), what it knew, and why it was removed. |

The contributor-facing guide to adding a provider is published on the docs site (`docs/content/contributing/providers.md`). It links here for the internals.

## Previewing the docs site locally

Neither command publishes — only `wrangler deploy` and the deploy scripts do.

- Content, with hot reload: `npm run docs:dev`, then open localhost:5173/docs/.
- The Worker actually serving the built assets: `npm run docs:build`, then `npx wrangler dev -c docs/wrangler.toml`, then open localhost:8788/docs/. Use this one to check routing and `not_found_handling`, which the dev server does not model.
- Deploy: `npm run docs:deploy`. It builds and deploys the `floorvote-docs` Worker, which registers the `/docs` and `/docs/*` routes on the floorvote.org zone.
