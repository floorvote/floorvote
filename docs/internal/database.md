# Database and migrations

How the tenant and central D1 schemas change, and the traps in writing a migration. `AGENTS.md` lists the short rules; this page holds the detail behind them.

## Where things live

Tenant migrations: `api/migrations/`. Central migrations: `central/migrations/`. Schema source of truth: `api/src/db/schema.ts` (tenant), `central/src/db/schema.ts` (central).

Always add new migration files. Never edit existing ones.

```bash
# Tenant
cd api && npm run migrate:local    # local D1
cd api && npm run migrate:remote   # production D1

# Central
cd central && npm run migrate:local
cd central && npm run migrate:remote
```

## Migrating bundled legal documents

Tenant migration 0137 adds runtime storage. Use these steps for instances that bundled either document in the web build, even if acceptance was disabled. An instance with members but no legal documents or acceptance requirement needs no import. For regular publication, see [Legal documents](../content/setup/legal.md).

Work from `api/`. Check the account, environment, database and files for **one instance at a time**. Back up the database and keep the exact documents from the deployed build. Leave the existing `LEGAL_TERMS_UPDATED` unchanged, including an empty or unset value. Using today's date would prompt members again.

1. Check pending migrations and apply them through migration 0137 before switching Workers. Review other pending migrations for any separate rollout requirements.
2. Publish the two files in order, Terms first. The example uses the old file locations. The command reads the chosen environment's date and D1 binding from `wrangler.toml`. It prints hashes and visibility flags after checking the saved publication.
3. Compare the hashes with the approved files after converting CRLF and CR line endings to LF. Run the deployment check, then deploy. Automated deployments need the same initial publication. The deploy script stops before changing an armed instance if the pair for its date is missing.

```sh
npx wrangler d1 migrations list DB --env example --remote
npx wrangler d1 migrations apply DB --env example --remote
node legal.mjs publish example --remote "members=../docs/legal/TERMS OF USE.md" "members=../docs/legal/PRIVACY POLICY.md"
node legal.mjs check example --remote
npm run deploy:tenant -- example
```

Use `--local` instead of `--remote` for local migration and publication tests. Skip the deployment step locally. A plain path defaults to members only. To retain signed-out access to either document, use `public=path.md` for that file on **every** publication. With acceptance disabled, use `off` in either position to omit that document. If a checkout still contains legacy files, explicitly publish `off off` for an instance that should use neither.

Verify both URLs signed out and signed in. Check that a member who already accepted continues straight into the app and that someone who still needs to accept can open both links. A tab left open across the upgrade may need a reload. Previously distributed JavaScript can still contain old text. Switching to members-only delivery cannot recall copies.

The migration leaves the two hashes on historical acceptance rows null. New acceptances record the SHA-256 hashes of the normalized text. A rollback to a pre-migration Worker can expose the bundled documents again.

## Table names

The tenant login table is `user_sessions` (renamed from `sessions` by migration 0130, #1211), so a bare `sessions` can only mean central's legislative sessions.

## Semicolons in SQL comments

Keep `;` out of SQL comments in `api/migrations/`. The api test helper (`parseMigration` in `api/test/helpers.ts`) splits a file on `;` before it strips comments, so the words after the semicolon run as SQL. Every test that calls `applyMigrations()` then fails with a syntax error that points at the prose, not the cause. A period or an em dash does the same job.

## Migrations with triggers

A migration with a trigger (0103 is the first) registers in `applyMigrations` through `splitStatements`, not `parseMigration`, which would split the trigger's body apart. Wrangler ends a `CREATE TRIGGER` at the first `END` that follows a `;` and is followed by `;` (whitespace between, any case), and `splitStatements` follows the same rule. A migration that rebuilds `bills` must keep 0113's six group-tags triggers (which replaced 0106's, which replaced 0103's) and `idx_bills_group_tags`: drop the three on `bill_texts` (`bill_texts_group_tags_insert`, `_update`, `_delete`, whose bodies read `bills`, so the rename that puts the new table in place would fail on them) before the rename, then recreate all six, those three and `bills_group_tags_insert`, `_update`, `_delete`, and nothing may write `bills` with `INSERT OR REPLACE`, which skips the delete trigger and leaves a stale group tag that matches. Migration 0126's `group_subjects` triggers (#1030) follow the same rule: `bills_group_subjects_update` and `_delete` on `bills` go with the rebuild and are recreated after it, and the three on `bill_subjects` (`bill_subjects_group_subjects_insert`, `_delete`, and `_update`) read `bills`, so a rebuild of `bills` drops them before the rename and recreates them after, and a rebuild of `bill_subjects` itself drops and recreates those three too. The table itself is kept by those four triggers and nothing else writes it, and an `INSERT OR REPLACE` into `bills` would leave it stale too.

## Tables an instance only copies from central

`legislative_sessions` (0131) is the instance's copy of central's session order, replaced whole every hour by `syncLegislativeSessions` and never written anywhere else. Nothing in it is the instance's own data, so a migration may drop and rebuild it freely, and an instance with no rows is a valid state that every reader handles (see "The instance's copy" under "Session order and current sessions" in `sync-pipeline.md`).

## Numbers and names a downstream fork owns

A downstream fork applied its own migrations in production, and moving it onto upstream depends on these staying free (`docs/internal/fork-upgrade.md`):

- Central 0022, 0023, and 0024 and tenant 0071, 0072, and 0074 are reserved forever. Skip them.
- Numbers 0900 and up, in both folders, are left for fork-only migrations (`0900_oca_*`). Upstream never uses them.
- Upstream never creates, alters, or drops the fork's tables and columns, and never assumes they exist or don't. Central: `council_events`, `council_committees`, `council_directory`, `council_committee_history`, `council_changes`, and `people.term_start`, `people.term_end`, and `people.seated`. Tenant: `deep_analyses`, `team_links`, `crm_people`, `crm_contacts`, and `crm_followups`. Pick other names, and never `INSERT … SELECT` from a table that may not exist.
