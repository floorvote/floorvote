# FloorVote: instructions for coding agents

This file is for coding agents (Claude Code reads it through `CLAUDE.md`; Codex, Gemini, Cursor, and others read it directly). People should start with the [README](README.md) and the [Contributing guide](https://floorvote.org/docs/contributing/). This file is the one home for coding conventions.

Keep this file to rules, commands, and pointers. Background and reasoning belong in the human docs or `docs/internal/`, linked from here (see "Where instructions live" below).

## Read first

- [`CONTEXT.md`](CONTEXT.md): the domain glossary. Use its terms in issues, PRs, code, tests, and copy, and avoid the words it marks "Avoid."
- [`docs/internal/README.md`](docs/internal/README.md): the index of maintainer docs. Before changing an area, read its page: `sync-pipeline.md` for providers and sync, `database.md` for migrations, `configuration.md` for secrets and vars, `emails.md` for any email, `dates.md` for timestamps.
- [`docs/agents/`](docs/agents/): how engineering skills use this repo. `issue-tracker.md` (GitHub Issues through `gh`), `triage-labels.md` (the five triage labels and issue types), and `domain.md` (read `CONTEXT.md` first; decisions live in issues and PR descriptions, not ADR files).

## What this is

Legislative bill tracking for teams. Each organization gets an isolated deployment (Cloudflare Worker + D1 + R2 + Queue). A shared central Worker ingests bills from a data provider (LegiScan by default, or a legislature's own feed for the states that have one) and fans them out to tenant Workers. Each tenant serves both the Hono API and the React SPA.

```
api/        Tenant Worker (Hono + Drizzle + D1)
central/    Central Worker (standalone package, separate npm install)
web/        React 19 + Vite 8 + React Router 7 frontend
shared/     Shared modules (bill model, feed utils, markdown, tokens)
scripts/    Seeders and dev tooling
docs/content/  Published docs site (VitePress), written for people
docs/internal/ Maintainer docs (not published), for people and agents
docs/agents/   Configuration for agent skills
```

This is the canonical project layout. The README intentionally does not duplicate it.

## Architecture invariants

- **Central/tenant split.** `central/` owns all legislative API calls and stores bill text in R2. Central does no AI processing. Tenants receive bills via per-tenant queues and run all AI (summary + tags + relevance) using each org's configured context and taxonomy. Tenants never call legislative APIs directly.
- **Per-org isolation.** Every org is a separate wrangler environment with its own D1, Queue, and Worker. No shared multi-tenant database.
- **Binding-authenticated RPC.** Tenant→central uses the `TenantApi` WorkerEntrypoint via service bindings. Central→tenant uses the `CentralApi` entrypoint. Neither direction transmits a shared secret. A consumer Worker on the same account that reads engagement stats (every tenant's daily `tenant_stats` rows) binds to central's separate `StatsApi` entrypoint and calls `tenantStatsSince("YYYY-MM-DD")`; it has no HTTP route, and tenants never bind to it.
- **Bill pipeline.** (1) Central hourly cron → per-state keyword union filter → queue matching bills to ingestor. (2) Ingestor → fetch bill + text from the state's provider (LegiScan by default) → store in R2 → notify tenants. (3) Tenant queue consumer → fetch from central → run AI → upsert to tenant D1. The full pipeline (cron passes, ingestor fast/full path, deduplication, tenant message flags) is in [`docs/internal/sync-pipeline.md`](docs/internal/sync-pipeline.md).

### Providers

Central reads legislative data through providers in `central/src/providers/`, with LegiScan the default.

- A provider calls its API and maps responses into the shapes in `providers/types.ts`, and core writes the results.
- ESLint lets provider code import only `providers/sdk.ts`, and core import providers only through the registry, `providers/index.ts` (`central/eslint-provider-boundary.mjs`).
- A provider's `ctx.env` holds only the env keys it declares in `envKeys`.
- Its `vocabulary.ts` gives every status it writes a label, common stage, rank, and terminal flag, and its bill and event types a label. Its relationship labels map there to `identical`, `package`, or `related` kinds, by name and with per-state overrides, and central attaches the kind when it serves a bill's related bills.
- FloorVote writes no explainer for what a status, bill type, or event type means: only an extra may carry a hover, and it may say only where its data comes from.
- Fields only one provider publishes are declared in the vocabulary as extras, each with a `placement` (`meta` row item, `detail` line, `flag` plain text beside the body label, or `panel` fold-out, the default) that the generic bill page follows. Extras are never sorted, filtered, notified on, or sent to AI. Every provider keeps a field inventory its mapping test checks fixtures against (see "Provider extras" in `docs/internal/sync-pipeline.md`).
- A provider that publishes the legislature's own calendar implements `listBodyEvents` (body events: hearings, roundtables, and meetings, with or without bills, shown on instances' calendars as each instance's event rules choose; see "Body events" in `docs/internal/sync-pipeline.md`).
- Instances gate features on each state's capabilities, never its name.
- Central's `state_providers` table records which provider each state syncs from, and a state with no row is LegiScan's. A cutover (`central/src/lib/cutover.ts`) moves a state instances already track to another provider, keeping every bill's handle and never writing to an instance's database.
- DC (LIMS), Maryland (MGA), Virginia (LIS), Pennsylvania (General Assembly), California (bulk data), Alabama (ALISON API), Montana (Legislature's APIs), Michigan (status files), Minnesota (Bill Status API), Washington (web services), Connecticut (data files), North Dakota (JSON files), and Congress (GovInfo Bill Status) are opt-in providers, off until an admin claim gives them a state, and synced as snapshots by `cron/sync-snapshots.ts`. Their sections in `docs/internal/sync-pipeline.md` ("DC Council (LIMS)", "Maryland (MGA)", "Virginia (LIS)", "Pennsylvania (General Assembly)", "California (bulk data)", "Alabama (ALISON API)", "Montana (Legislature's APIs)", "Michigan (status files)", "Minnesota (Bill Status API)", "Washington (web services)", "Connecticut (data files)", "North Dakota (JSON files)", "Congress (GovInfo Bill Status)") cover each mapping; DC's also covers its fail-closed rules and the re-ingest a LIMS mapping change needs.

## Stack

| Layer | Technology |
|---|---|
| Backend | Hono 4.13 on Cloudflare Workers |
| Database | Cloudflare D1 (SQLite via Drizzle ORM) |
| Storage | Cloudflare R2 (bill text) |
| Queues | Cloudflare Queues (ingestor + per-tenant delivery) |
| Frontend | React 19 + React Router 7 + Vite 8 (Workers Assets) |
| Email | Cloudflare Email Service or Resend, through one purpose-level sender (`shared/emailSender.ts`). With both configured, `EMAIL_PROVIDER` picks the first one tried and the other is the fallback for sign-in, account, notification, and operator email. Digests and week-ahead mail never fall back |
| AI | Google Gemini 2.5 Flash via Cloudflare AI Gateway. `api/src/lib/llm.ts` holds the default; override per env with the `GEMINI_MODEL` and `GEMINI_THINKING_BUDGET` vars |
| Legislative data | LegiScan by default, plus opt-in providers for DC (LIMS), Maryland (MGA), Virginia (LIS), Pennsylvania (General Assembly), California (bulk data), Alabama (ALISON API), Montana (Legislature's APIs), Michigan (status files), Minnesota (Bill Status API), Washington (web services), Connecticut (data files), North Dakota (JSON files), and Congress (GovInfo) |
| Testing | Vitest + @cloudflare/vitest-plugin; Vitest + jsdom |

---

## Commands

```bash
npm run dev:local    # seeded DB, auto-login, ports 8787 + 5173
cd api && npm test   # real D1 bindings, not mocks
cd central && npm test
cd web && npm test

# Typecheck, one per package (the same commands CI runs)
cd api && npx tsc --noEmit -p tsconfig.build.json
cd central && npx tsc --noEmit -p tsconfig.build.json
cd web && npx tsc --noEmit

# One test file, from its package directory
npx vitest run <file>

# The scripts project, from the repo root (also `npm run test:scripts`); includes the docs link check
npx vitest run --project scripts

# Enable the repo's git hooks, once per clone (commit-msg warns on a missing Signed-off-by)
git config core.hooksPath .githooks

# Deploy a tenant (from api/): builds web, runs migrations, deploys
npm run deploy:tenant -- <env-name>

# Deploy central (from central/)
npm run deploy:central      # `npm run deploy` is an alias
```

`central/` is a standalone package: run `npm install` there separately. While iterating, run the narrow check for the package you're in; CI runs the full lint and test jobs (`.github/workflows/ci.yml`). Migration commands are in [`docs/internal/database.md`](docs/internal/database.md). Docs-site preview commands are at the end of [`docs/internal/README.md`](docs/internal/README.md).

For local dev: `cp api/.dev.vars.example api/.dev.vars` (and `central/.dev.vars.example` if working on central). Every key is optional for `npm run dev:local`; the file just needs to exist.

## Rules

Code comments cite these by number, so append new rules at the end and never renumber.

1. Import colors/radii/font sizes from `web/src/styles/tokens.ts`. Spacing is raw numbers.
2. Register Material Symbols icons in `icon_names=` in `web/index.html` before use.
3. Never edit existing migration files — create new ones.
4. Timestamps: `datetime('now')` in SQL, never ISO. Frontend: `feedTsToEpoch`. A `new Date().toISOString()` that is never stored needs a same-line `// ts-write-ok: <reason>`. The guard `scripts/verify-timestamp-writes.ts` enforces this in CI; run it locally with `npm run verify:timestamps` (see `docs/internal/dates.md`).
5. Relevance scores are 1–10, not 0–100.
6. Tenants never call legislative APIs directly — all data flows through central.
7. Use `apiFetchForLoader` in route loaders, not raw `apiFetch`.
8. Every color works in both light and dark mode: use a token, never a literal. No full-page spinners on navigation.
9. Never run `wrangler deploy` directly — use `npm run deploy:tenant`.
10. Don't mock D1 in tests — use real @cloudflare/vitest-plugin bindings.
11. Don't leave `web/dist` around during local dev — it breaks the Vite `/api` proxy.
12. Stub `fetch` per test with `stubFetch` (`api/test/helpers.ts`). An unstubbed request fails the test and names its URL (`api/test/setup.ts`).
13. Send requests that start background work (`ctx.waitUntil`, such as email) through `appFetch`, not `SELF.fetch`. The work then finishes, and a failure in it fails the test.
14. Read and write comments, their reactions, attachments, notifications, and mutes, and member votes only in `api/src/discussion/`, and reach that module from elsewhere only through `api/src/discussion/index.ts`, so every read honors the instance's discussion setting. The exceptions are the few reads that keep stored discussion from being dropped (`UNCHECKED_EXPORTS`), which only the files listed for them may use. ESLint enforces this (`api/eslint-discussion-boundary.mjs`).

### Deploying and configuration

- `deploy.sh` builds the frontend, applies pending D1 migrations, and deploys the Worker. Running `wrangler deploy --env <tenant>` directly skips migrations and the web build (Rule 9).
- **Deploy ordering:** central first when adding endpoints tenants need; tenants first when removing endpoints; central first as safe default.
- **Any release upgrades to the latest in one deploy.** Operators may skip releases, and they shouldn't have to read release notes to do it safely. A change that would otherwise need an in-between release (a removed config path or npm script, a dropped column an older Worker still reads) either keeps working across the skip, or adds a check that stops the deploy before it changes anything and prints the fix, as `central/scripts/check-config.mjs` does. Data must come through unchanged. A brief window of errors while the new Worker goes live is acceptable, since `deploy.sh` applies migrations first.
- Tenant configuration lives in `api/wrangler.toml` (one wrangler environment per tenant) and central's in `central/wrangler.toml`; `*.example.toml` are the documented templates. Every secret and var is listed in [`docs/internal/configuration.md`](docs/internal/configuration.md). When you add, rename, or remove one, update that page, the example file, and the setup guide in `docs/content/setup/` in the same change.

### Database

- Always add new migration files; never edit existing ones (Rule 3).
- Keep `;` out of SQL comments in `api/migrations/`: the test helper splits on `;` before stripping comments.
- Before writing a migration that adds a trigger or rebuilds `bills`, `bill_texts`, or `bill_subjects`, read "Migrations with triggers" in [`docs/internal/database.md`](docs/internal/database.md). Never write `bills` with `INSERT OR REPLACE`.
- Skip central migration numbers 0022–0024 and tenant 0071, 0072, and 0074, and never use 0900 or above in either folder: a downstream fork owns them. Never create, alter, drop, or assume the existence of the fork's tables and columns listed in `docs/internal/database.md`, and never `INSERT … SELECT` from a table that may not exist.

### LegiScan API quota

10,000 calls/month on the free tier. Never bulk-queue bills to the ingestor without `skipFetch: true`. Safe bulk operations: `reprocess` (zero API calls), `redownload-texts` (`skipFetch: true`, downloads from legislature site).

### Styling

Inline `style={{}}` backed by design tokens from `web/src/styles/tokens.ts` (`color`, `radius`, `fontSize`, `fontWeight`, `shadow`). ESLint blocks raw hex colors and raw `borderRadius`/`fontSize`/`fontWeight` values. Spacing (padding, margin, gap) is intentionally NOT tokenized — use raw numbers.

**Color modes.** The app has light and dark modes, chosen per browser in Account → Appearance (System, the default, follows the device). In the web build each `color` token is a CSS variable (`color.textPrimary` is `var(--fv-text-primary)`), defined for both modes in a `<style>` that `web/vite.config.ts` writes into `index.html`; dark mode is the `dark` class on `<html>`. `shared/tokens.ts` keeps the literal light values, which the API's emails use. Shared modules that import it (chip colors, event lines, mention pills) get the variables when bundled into the web app. That swap is a Vite resolve plugin in `web/vite.config.ts`: it applies only to imports from inside `shared/`. Web code imports `web/src/styles/tokens.ts`, never `shared/tokens.ts` directly, or it gets light-only literals.

To add a color token, add its light value to `color` in `shared/tokens.ts` and its dark value to `darkColor` in `web/src/styles/colorModes.ts` (TypeScript requires both). In dark mode, tinted fills go dark and text goes light; put text on a colored fill in `textOnFill`, never `white`, which is the card surface. If it's a text color, add its pair to the contrast test in `web/src/styles/tokens.test.ts`. In SVG, set colors through `style`, not the `fill`/`stroke` attributes, so the variable resolves.

Brand colors in dark mode: Honey (`accentAmber`, `#e8a33d`) is the same in both modes, because it fills the logo mark, which is never recolored. The wordmark's "Floor" (`wordmarkFloor`) is navy on the light page and white on the dark one, the brand's on-dark lockup, as on the navy sidebar. The legacy amber `#f59e0b` is retired in both palettes. `web/src/styles/themeLiterals.test.ts` fails on raw hex, white text, or faint black hover fills in app code.

Material Symbols icons use an explicit allowlist in `web/index.html` — add new icons to the `icon_names=` query param before using them. Unregistered icons silently render as their literal name text.

### Explanations

`InfoTooltip` (ⓘ) is for explaining how FloorVote works: what a field does, who can change it, where data comes from. FloorVote writes no explanation of what a status, bill type, or event type means, so those get no hover. A provider's extra may carry a provenance note (where its data comes from) on the term itself, opening above (below only where there is no room above), with no ⓘ. A term that only restates its label gets no hover. Use `HoverTooltip` (`web/src/components/HoverTooltip.tsx`) with its `describe` option for those: the term becomes a dotted-underlined toggletip button like the ⓘ (hover and focus preview it, click, tap, Enter, or Space pins it open or closed, Escape closes it), with a screen-reader copy of the text, opening above by default. The cursor is the pointer, never `help`. A chip or other control that is already interactive passes `describe={{ interactive: true }}` and keeps its own click, with no underline. A dotted underline always means this: a trigger with a dotted underline is a button that opens on click or tap, never a hover-only span. For a rich panel rather than a sentence (the change log), pass `toggletip` with the underlined text as the child instead of `describe`.

### Navigation

In-app page transitions hold the current page with a wait cursor while the destination loads, then swap. Never show a full-page spinner during navigation.

Route loaders must use `apiFetchForLoader` (not raw `apiFetch`) — a raw 401 bypasses auth and crashes the app.

### Conventions

- **This repo is public.** Issues, PRs, commits, code, comments, tests, and docs never name a tenant, customer, or member, or the place they're in when that would identify them. When a report includes real tenant content, invent the example text and copy only the shape of the bug: its length, punctuation, and structure.
- **Issues** take one GitHub issue type, one triage label, and any of the `user-facing`, `operator-facing`, and `security` labels ([`docs/agents/triage-labels.md`](docs/agents/triage-labels.md)).
- **Sign-offs.** Never add a `Signed-off-by` trailer for a person. A sign-off is that person certifying the commit, so only they add it.
- **Working in a fork.** If your checkout carries operator-specific files not tracked upstream (e.g. deploy configs, an internal ops runbook), decide up front whether a change belongs upstream or stays fork-only before creating a worktree or branch — see [Forking and operator overlays](https://floorvote.org/docs/contributing/#forking-and-operator-overlays).
- **Button labels.** A label ends in a single ellipsis character (`…`) when its click opens a step that asks for input or a choice, or shows something new, before the action happens ("Feedback…" opens a form). A confirmation that only warns does not count, since the label already says what will happen ("Delete role" keeps its plain label); if a confirmation would reveal something new, show it beside the button instead, as the bulk bar does with its AI analysis count.

## Where instructions live

Each audience has its own files, and each fact has one home.

| Audience | Files |
|---|---|
| Coding agents | `AGENTS.md` (this file: rules, commands, pointers), `CLAUDE.md` (imports this file), `docs/agents/` (skill configuration) |
| People evaluating, hosting, or operating FloorVote | `README.md`, `docs/content/` (the published docs site) |
| People contributing code | `CONTRIBUTING.md`, `docs/content/contributing/` |
| Maintainers and agents both | `docs/internal/` (technical depth), `CONTEXT.md` (glossary) |

- Write nothing addressed to agents in `README.md` or `docs/content/`. Write human docs for a reader who doesn't know the stack, in prose that explains why.
- Keep this file terse: imperative rules and pointers. Move explanations, rationale, and long reference tables to `docs/internal/` and link them. Relocate technical depth; don't delete it.
